import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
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

  it('lists the nine More links in order', () => {
    expect(MORE_NAV.map((i) => i.href)).toEqual([
      '/#landscape', '/map', '/npi', '/find', '/explorer', '/rural-health',
      '/for-state-medicaid', '/primer', '/methodology',
    ]);
  });

  it('keeps every page the old nav reached', () => {
    const all = new Set([...PRIMARY_NAV, ...MORE_NAV].map((i) => i.href));
    for (const href of OLD_HREFS) expect(all.has(href === '/' ? '/#landscape' : href)).toBe(true);
  });
});

describe('Navbar More menu', () => {
  it('opens on click, shows nine links, closes on Escape and returns focus', () => {
    render(<Navbar />);
    const more = screen.getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('more-menu')).toBeNull();

    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByTestId('more-menu');
    expect(more.getAttribute('aria-controls')).toBe(menu.id);
    expect(within(menu).getAllByRole('link')).toHaveLength(9);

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
