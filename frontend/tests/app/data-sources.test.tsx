import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/components/Navbar', () => ({ default: () => null }));

import DataSourcesPage from '@/app/data-sources/page';

function badge(name: string): string {
  const el = card(name).querySelector('span.rounded-full');
  return el?.textContent ?? '';
}

function card(name: string): HTMLElement {
  const h3 = screen.getByRole('heading', { level: 3, name });
  return h3.closest('div.bg-white') as HTMLElement;
}

describe('/data-sources page', () => {
  const ingested = [
    'Medicare Facility Affiliation',
    'Hospital General Information',
    'Medicare Physician & Other Practitioners by Provider',
    'USDA ERS Rural-Urban Continuum Codes',
    'HRSA Health Professional Shortage Areas',
    'Census ZCTA-to-county relationship file',
    'CMS Doctors and Clinicians national file',
    'PECOS enrollment files',
  ];

  it.each(ingested)('lists %s as ingested', (name) => {
    render(<DataSourcesPage />);
    expect(badge(name)).toBe('ingested');
  });

  it('no longer calls Medicare utilization out of scope', () => {
    render(<DataSourcesPage />);
    expect(badge('Medicare Physician & Other Practitioners by Provider')).not.toBe('out-of-scope');
    expect(screen.queryByRole('heading', { level: 3, name: 'CMS Medicare Provider Utilization & Payment' })).toBeNull();
  });

  it('lists Open Payments as limited and names the script', () => {
    render(<DataSourcesPage />);
    const text = card('CMS Open Payments').textContent ?? '';
    expect(badge('CMS Open Payments')).toBe('limited');
    expect(text).toContain('analysis/claims_sources/open_payments.py');
    expect(text).toMatch(/not shown on profiles/);
  });
});
