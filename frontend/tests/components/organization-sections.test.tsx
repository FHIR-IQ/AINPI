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
    expect(container.textContent).not.toContain('The full list');
  });

  it('points a cut list to the release archive and CMS, never to a bigger page', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ npi: null, name: `P ${i}`, active: true, specialties: [] }));
    const big = { ...cms, staff: { checked: true, complete: false, total: 29775, items: many } };
    const { container } = render(<OrganizationSections profile={{ cms: big } as unknown as ProviderProfile} />);
    expect(container.textContent).toContain('CMS lists 29,775 roles here; the first 50 people are shown.');
    expect(container.textContent).toContain('The full list of people with a role here is in the AINPI release archive');
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/databricks#get');
    expect(hrefs).toContain('https://directory.cms.gov/');
    expect(container.querySelectorAll('li')).toHaveLength(50);
  });
});
