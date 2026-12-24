import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import Navbar from '@/components/Navbar';
import { MORE_NAV, PRIMARY_NAV } from '@/components/nav-items';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  // preventDefault after the component's own handler, so jsdom does not try to navigate.
  default: ({
    prefetch,
    onClick,
    ...rest
  }: {
    prefetch?: boolean;
    href: string;
    children: React.ReactNode;
    onClick?: (e: React.MouseEvent) => void;
  }) => (
    <a
      data-prefetch={String(prefetch)}
      onClick={(e) => {
        onClick?.(e);
        e.preventDefault();
      }}
      {...rest}
    />
  ),
}));

// The 13 items the nav carried before the More menu ('/' became '/#landscape').
const OLD_HREFS = [
  '/', '/map', '/findings', '/npi', '/rural-health', '/find', '/explorer',
  '/networks', '/states', '/for-state-medicaid', '/primer', '/methodology', '/developer',
];

describe('nav data', () => {
  it('lists the five primary links in order', () => {
    expect(PRIMARY_NAV.map((i) => i.label)).toEqual(['Search', 'Findings', 'States', 'Networks', 'Data & API']);
    expect(PRIMARY_NAV.map((i) => i.href)).toEqual(['/npd', '/findings', '/states', '/networks', '/developer']);
  });

  it('lists the eleven More links in order', () => {
    expect(MORE_NAV.map((i) => i.href)).toEqual([
      '/#landscape', '/map', '/npi', '/find', '/explorer', '/rural-health',
      '/for-state-medicaid', '/primer', '/methodology', '/readings', '/plan-directories',
    ]);
  });

  it('keeps every page the old nav reached', () => {
    const all = new Set([...PRIMARY_NAV, ...MORE_NAV].map((i) => i.href));
    for (const href of OLD_HREFS) expect(all.has(href === '/' ? '/#landscape' : href)).toBe(true);
  });
});

describe('Navbar More menu', () => {
  it('opens on click, shows eleven links, closes on Escape and returns focus', () => {
    render(<Navbar />);
    const more = screen.getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('more-menu')).toBeNull();

    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByTestId('more-menu');
    expect(more.getAttribute('aria-controls')).toBe(menu.id);
    expect(within(menu).getAllByRole('link')).toHaveLength(11);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('more-menu')).toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(more);
  });

  it('closes when a link inside it is clicked', () => {
    render(<Navbar />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(within(screen.getByTestId('more-menu')).getByRole('link', { name: 'Map' }));
    expect(screen.queryByTestId('more-menu')).toBeNull();
  });

  it('closes on an outside click', () => {
    render(<Navbar />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('more-menu')).toBeNull();
  });
});

describe('Navbar mobile sheet', () => {
  it('has a Menu button in an md:hidden wrapper, collapsed at first', () => {
    render(<Navbar />);
    const menu = screen.getByRole('button', { name: 'Menu' });
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(menu.closest('.md\\:hidden')).not.toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Site menu' })).toBeNull();
  });

  it('opens a sheet with all 15 links, primary first, then a More label', () => {
    render(<Navbar />);
    const menu = screen.getByRole('button', { name: 'Menu' });
    fireEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    const sheet = screen.getByRole('navigation', { name: 'Site menu' });
    expect(menu.getAttribute('aria-controls')).toBe(sheet.id);
    const links = within(sheet).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      ...PRIMARY_NAV.map((i) => i.href),
      ...MORE_NAV.map((i) => i.href),
    ]);
    const heading = within(sheet).getByText('More');
    expect(within(sheet).queryByRole('heading')).toBeNull();
    const lists = within(sheet).getAllByRole('list');
    expect(lists).toHaveLength(2);
    expect(lists[1].getAttribute('aria-labelledby')).toBe(heading.id);
    expect(lists[0].querySelectorAll('li')).toHaveLength(5);
    expect(lists[1].querySelectorAll('li')).toHaveLength(11);
    // The heading sits between the fifth and sixth link.
    expect(links[4].compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heading.compareDocumentPosition(links[5]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('moves focus to the first link on open', () => {
    render(<Navbar />);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    const first = within(screen.getByRole('navigation', { name: 'Site menu' })).getAllByRole('link')[0];
    expect(document.activeElement).toBe(first);
  });

  it('closes on Escape and returns focus to the Menu button', () => {
    render(<Navbar />);
    const menu = screen.getByRole('button', { name: 'Menu' });
    fireEvent.click(menu);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('navigation', { name: 'Site menu' })).toBeNull();
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(menu);
  });

  it('closes when a link in the sheet is clicked', () => {
    render(<Navbar />);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Site menu' })).getByRole('link', { name: 'Map' }));
    expect(screen.queryByRole('navigation', { name: 'Site menu' })).toBeNull();
  });

  it('keeps the More menu and the sheet from being open together', () => {
    render(<Navbar />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    expect(screen.queryByTestId('more-menu')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Site menu' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('navigation', { name: 'Site menu' })).toBeNull();
    expect(screen.getByTestId('more-menu')).toBeTruthy();
  });

  it('closes on an outside press', () => {
    render(<Navbar />);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('navigation', { name: 'Site menu' })).toBeNull();
  });

  it('closes when the viewport reaches md', () => {
    let handler: ((e: { matches: boolean }) => void) | undefined;
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: (_: string, h: typeof handler) => { handler = h; },
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
    try {
      render(<Navbar />);
      fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
      expect(screen.getByRole('navigation', { name: 'Site menu' })).toBeTruthy();
      act(() => handler?.({ matches: true }));
      expect(screen.queryByRole('navigation', { name: 'Site menu' })).toBeNull();
    } finally {
      // @ts-expect-error jsdom has no matchMedia; restore that
      delete window.matchMedia;
    }
  });

  it('positions the sheet against the sticky nav, not the viewport', () => {
    render(<Navbar />);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    const cls = screen.getByRole('navigation', { name: 'Site menu' }).className;
    expect(cls).toContain('absolute');
    expect(cls).toContain('top-full');
    expect(cls).not.toContain('fixed');
  });

  it('closes when focus moves outside, without taking focus back', () => {
    render(
      <>
        <Navbar />
        <button type="button">elsewhere</button>
      </>,
    );
    const menu = screen.getByRole('button', { name: 'Menu' });
    fireEvent.click(menu);
    const sheet = screen.getByRole('navigation', { name: 'Site menu' });
    const links = within(sheet).getAllByRole('link');
    const last = links[links.length - 1];
    const other = screen.getByRole('button', { name: 'elsewhere' });
    act(() => last.focus());
    // Moving between links inside the sheet keeps it open.
    fireEvent.blur(last, { relatedTarget: links[0] });
    expect(screen.getByRole('navigation', { name: 'Site menu' })).toBeTruthy();
    act(() => other.focus());
    fireEvent.blur(last, { relatedTarget: other });
    expect(screen.queryByRole('navigation', { name: 'Site menu' })).toBeNull();
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(other);
  });

  it('closes the More menu when focus moves outside it', () => {
    render(
      <>
        <Navbar />
        <button type="button">elsewhere</button>
      </>,
    );
    const more = screen.getByRole('button', { name: 'More' });
    fireEvent.click(more);
    const links = within(screen.getByTestId('more-menu')).getAllByRole('link');
    const last = links[links.length - 1];
    const other = screen.getByRole('button', { name: 'elsewhere' });
    act(() => last.focus());
    act(() => other.focus());
    fireEvent.blur(last, { relatedTarget: other });
    expect(screen.queryByTestId('more-menu')).toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(other);
  });

  it('closes the More menu when the viewport drops below md', () => {
    let handler: ((e: { matches: boolean }) => void) | undefined;
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: (_: string, h: typeof handler) => { handler = h; },
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
    try {
      render(<Navbar />);
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      expect(screen.getByTestId('more-menu')).toBeTruthy();
      act(() => handler?.({ matches: false }));
      expect(screen.queryByTestId('more-menu')).toBeNull();
    } finally {
      // @ts-expect-error jsdom has no matchMedia; restore that
      delete window.matchMedia;
    }
  });
});
