import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import HomeSearch, { HOME_EXAMPLES } from '@/components/HomeSearch';
import { EMPTY_FORM, formToQuery } from '@/lib/provider-search-params';
import { resolveSearch, searchQueryFromParams } from '@/lib/provider-search';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ prefetch, onClick, ...rest }: { prefetch?: boolean; href: string; children: React.ReactNode; onClick?: (e: React.MouseEvent) => void }) => (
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

afterEach(() => {
  push.mockReset();
  vi.restoreAllMocks();
});

const box = () => screen.getByLabelText(/Name, NPI, organization, city or ZIP/) as HTMLInputElement;

describe('HomeSearch', () => {
  it('pushes a text and state search to /npd', () => {
    render(<HomeSearch />);
    fireEvent.change(box(), { target: { value: 'UPMC' } });
    fireEvent.change(screen.getByLabelText('State'), { target: { value: 'PA' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(push).toHaveBeenCalledWith('/npd?' + formToQuery({ ...EMPTY_FORM, q: 'UPMC', state: 'PA' }));
  });

  it('pushes an NPI as q', () => {
    render(<HomeSearch />);
    fireEvent.change(box(), { target: { value: '1234567893' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(push).toHaveBeenCalledWith('/npd?q=1234567893');
  });

  it('does not push an empty or blank box and keeps focus on it', () => {
    render(<HomeSearch />);
    fireEvent.submit(screen.getByRole('search'));
    fireEvent.change(box(), { target: { value: '   ' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(push).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box());
  });

  it('shows the /npd message on an empty submit and clears it on typing', () => {
    render(<HomeSearch />);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.submit(screen.getByRole('search'));
    expect(screen.getByRole('alert').textContent).toBe('Enter a name, an NPI or a place.');
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(box().getAttribute('aria-describedby')).toContain('search-problem');
    expect(push).not.toHaveBeenCalled();
    fireEvent.change(box(), { target: { value: 'UPMC' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box().getAttribute('aria-invalid')).toBeNull();
  });

  it('never calls fetch', () => {
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(new Response('{}'));
    render(<HomeSearch />);
    fireEvent.change(box(), { target: { value: 'UPMC' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(spy).not.toHaveBeenCalled();
  });

  it('renders each example as a link to /npd', () => {
    render(<HomeSearch />);
    expect(HOME_EXAMPLES.length).toBeGreaterThanOrEqual(3);
    expect(HOME_EXAMPLES.length).toBeLessThanOrEqual(4);
    for (const ex of HOME_EXAMPLES) {
      const link = screen.getByRole('link', { name: ex.label });
      expect(link.getAttribute('href')).toBe('/npd?' + ex.query);
      expect(link.getAttribute('data-prefetch')).toBe('false');
    }
  });
});

describe('HOME_EXAMPLES', () => {
  const ALLOWED_Q = ['UPMC'];
  it('names no person', () => {
    for (const ex of HOME_EXAMPLES) {
      const sp = new URLSearchParams(ex.query);
      expect(sp.has('family')).toBe(false);
      expect(sp.has('given')).toBe(false);
      const q = sp.get('q');
      if (q !== null) expect(ALLOWED_Q).toContain(q);
    }
  });
  it('each resolves without a refusal', () => {
    for (const ex of HOME_EXAMPLES) {
      expect(() => resolveSearch(searchQueryFromParams(new URLSearchParams(ex.query)))).not.toThrow();
    }
  });
});
