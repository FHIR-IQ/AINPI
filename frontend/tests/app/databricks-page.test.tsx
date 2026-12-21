import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('@/components/Navbar', () => ({ default: () => null }));

import DatabricksPage, { metadata } from '@/app/databricks/page';
import { ARCHIVE_TABLE_COUNT } from '@/data/databricks-archive';
import { ARCHIVED_RELEASES } from '@/lib/release';

describe('/databricks page', () => {
  const { container } = render(<DatabricksPage />);
  const text = (container.textContent ?? '').replace(/\s+/g, ' ');
  const svg = container.querySelector('svg[role="img"]');

  it('states the table count and the catalog the share serves', () => {
    expect(text).toContain(`${ARCHIVE_TABLE_COUNT} tables, each partitioned by release_date. On our side they live in ainpi_r2.ainpi`);
    expect(text).toContain('<your catalog>.ainpi.<table>');
    expect(svg?.getAttribute('aria-label')).toContain('ainpi_r2.ainpi');
    expect(svg?.textContent).toContain('Catalog ainpi_r2.ainpi');
    expect(svg?.textContent).toContain('Cloudflare R2');
    expect(String(metadata.openGraph?.description)).toContain(`${ARCHIVE_TABLE_COUNT} tables`);
  });

  it('names workspace.ainpi only as the staging copy', () => {
    expect(svg?.textContent).toContain('Delta tables workspace.ainpistaging copy');
    expect(text.split('workspace.ainpi').length - 1).toBe(1);
  });

  it('lists every archived release and drops stale claims', () => {
    for (const r of ARCHIVED_RELEASES) expect(text).toContain(r);
    expect(text).not.toMatch(/six tables/i);
    expect(text).not.toContain('within two weeks of publication');
    expect(svg?.textContent).not.toContain('6 tables');
  });

  it('says the derived tables do not all carry every release', () => {
    expect(text).toContain('Derived by AINPI, not CMS files');
    expect(text).toContain('do not all carry every release');
    expect(text).not.toContain('cover fewer releases');
    expect(text).toContain('Built from the 2026-08-20 release');
  });
});
