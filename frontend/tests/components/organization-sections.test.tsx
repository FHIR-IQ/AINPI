import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import OrganizationSections from '@/components/provider/OrganizationSections';
import type { ProviderProfile } from '@/lib/provider-profile';

vi.mock('next/link', () => ({
  default: ({ href, prefetch, children, ...rest }: { href: string; prefetch?: boolean; children: React.ReactNode }) => (
    <a href={href} data-prefetch={String(prefetch)} {...rest}>
      {children}
    </a>
  ),
}));

const cms = {
  checked: true,
  found: true,
  kind: 'organization',
  resource: {},
  partial: false,
  staff: {
    checked: true,
    complete: true,
    total: 2,
    items: [
      { npi: '1234567893', name: 'PAT DOE', active: true, specialties: [] },
      { npi: null, name: 'SAM ROE', active: true, specialties: [] },
    ],
  },
  locations: { checked: true, complete: true, total: 0, items: [] },
};

describe('OrganizationSections', () => {
  it('never prefetches the people it links to: each prefetch would be a profile read', () => {
    const { container } = render(<OrganizationSections profile={{ cms } as unknown as ProviderProfile} />);
    const links = [...container.querySelectorAll('a')];
    // A person with no NPI on record is named but never linked.
    expect(links.map((a) => [a.getAttribute('href'), a.dataset.prefetch])).toEqual([['/provider/1234567893', 'false']]);
    expect(container.textContent).toContain('Sam Roe');
  });
});
