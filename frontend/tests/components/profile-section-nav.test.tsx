import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import type { ProviderProfile } from '@/lib/provider-profile';
import { buildProfile, cmsOrg, cmsPerson } from '../profile-fixtures';

const GAPS = ['Authorized official: not shown'];
const INDIVIDUAL_LABELS = [
  'Practices and affiliations', 'Locations', 'Details on the record', 'Electronic endpoints',
  'Field checklist', 'What changed across releases', 'What to fix and where', 'What this page does not show', 'Data sources', 'Common questions', 'Ask an agent',
];
const ORG_LABELS = ['Electronic endpoints', 'People who work here', 'Locations', 'Details on the record', ...INDIVIDUAL_LABELS.slice(4)];

async function individual(over: Partial<ProviderProfile> = {}): Promise<ProviderProfile> {
  return { ...(await buildProfile(cmsPerson())), parity_gaps: GAPS, ...over };
}
async function organization(over: Partial<ProviderProfile> = {}): Promise<ProviderProfile> {
  return { ...(await buildProfile(cmsOrg())), parity_gaps: GAPS, ...over };
}
/** The first nav in the document is the row layout; both carry the same links. */
const navOf = (c: HTMLElement) => c.querySelector('nav[aria-label="On this page"]')!;
const labels = (c: HTMLElement) => [...navOf(c).querySelectorAll('a')].map((a) => a.textContent);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('section nav', () => {
  it.each([
    ['individual', individual],
    ['organization', organization],
  ] as const)('%s: every link points at an id in the page', async (_k, make) => {
    const { container } = render(<ProviderRecordView profile={await make()} />);
    for (const nav of container.querySelectorAll('nav[aria-label="On this page"]')) {
      const links = [...nav.querySelectorAll('a[href^="#"]')];
      expect(links.length).toBeGreaterThan(0);
      for (const a of links) expect(container.querySelector(a.getAttribute('href')!), a.getAttribute('href')!).not.toBeNull();
    }
  });

  it('individual labels in order', async () => {
    const { container } = render(<ProviderRecordView profile={await individual()} />);
    expect(labels(container)).toEqual(INDIVIDUAL_LABELS);
  });

  it('organization labels in order', async () => {
    const { container } = render(<ProviderRecordView profile={await organization()} />);
    expect(labels(container)).toEqual(ORG_LABELS);
  });

  it('shows the groups in spec order, and no group without a section', async () => {
    const { container } = render(<ProviderRecordView profile={await individual()} />);
    const groups = [...navOf(container).querySelectorAll('[data-nav-group]')].map((g) => g.textContent);
    expect(groups).toEqual(['On the CMS record', 'Change and corrections', 'About this page']);
    expect(navOf(container).textContent).not.toContain('Context');
  });

  it('has no "What this page does not show" link when there are no gaps', async () => {
    const { container } = render(<ProviderRecordView profile={await individual({ parity_gaps: [] })} />);
    expect(labels(container)).not.toContain('What this page does not show');
    expect(container.querySelector('#parity-title')).toBeNull();
  });

  it('has no "What this page does not show" link for an organization with no gaps', async () => {
    const { container } = render(<ProviderRecordView profile={await organization({ parity_gaps: [] })} />);
    expect(labels(container)).not.toContain('What this page does not show');
    expect(container.querySelector('#parity-title')).toBeNull();
  });

  it('prints no navigation, and the row layout is one scrolling row', async () => {
    const { container } = render(<ProviderRecordView profile={await individual()} />);
    expect(container.querySelector('nav[aria-label="Breadcrumb"]')!.className).toContain('print:hidden');
    const navs = [...container.querySelectorAll('nav[aria-label="On this page"]')];
    for (const n of navs) expect(n.closest('.print\\:hidden'), 'a nav wrapper hides in print').not.toBeNull();
    const row = container.querySelector('.lg\\:hidden nav[aria-label="On this page"]') as HTMLElement;
    const strip = row.firstElementChild as HTMLElement;
    expect(strip.className).toContain('overflow-x-auto');
    expect(strip.className).toContain('whitespace-nowrap');
    expect(strip.className).not.toContain('flex-wrap');
    expect(labels(container)).toEqual(INDIVIDUAL_LABELS);
  });

  it('renders with no IntersectionObserver', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    expect('IntersectionObserver' in window ? (window as { IntersectionObserver?: unknown }).IntersectionObserver : undefined).toBeUndefined();
    const { container } = render(<ProviderRecordView profile={await individual()} />);
    expect(navOf(container).querySelector('[aria-current]')).toBeNull();
  });

  it('marks the link of the section the observer reports', async () => {
    // One observer per nav (row and column), each with its own callback.
    const callbacks: IntersectionObserverCallback[] = [];
    const disconnect = vi.fn();
    class Stub {
      constructor(cb: IntersectionObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal('IntersectionObserver', Stub);
    const { container, unmount } = render(<ProviderRecordView profile={await individual()} />);
    const target = container.querySelector('#details-title')!;
    expect(callbacks).toHaveLength(2);
    act(() => {
      for (const cb of callbacks) cb([{ target, isIntersecting: true } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    for (const nav of container.querySelectorAll('nav[aria-label="On this page"]')) {
      const current = [...nav.querySelectorAll('a[aria-current]')];
      expect(current.map((a) => [a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([['#details-title', 'location']]);
    }
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });
});

describe('page order', () => {
  it('breadcrumb, h1, summary, fix card, record check, then the first section', async () => {
    const base = await individual();
    const profile: ProviderProfile = {
      ...base,
      record_check: { ...base.record_check, rows: base.record_check.rows.map((r, i) => (i === 0 ? { ...r, verdict: 'problem' as const } : r)) },
    };
    const { container } = render(<ProviderRecordView profile={profile} />);
    const at = (el: Element | null | undefined) => {
      expect(el).toBeTruthy();
      return [...container.querySelectorAll('*')].indexOf(el!);
    };
    const summary = [...container.querySelectorAll('span.eyebrow')].find((e) => e.textContent === 'Summary');
    const fix = [...container.querySelectorAll('p')].find((p) => p.textContent?.startsWith('Is this your record?'));
    const order = [
      container.querySelector('nav[aria-label="Breadcrumb"]'),
      container.querySelector('h1'),
      summary,
      fix,
      container.querySelector('#record-check-title'),
      container.querySelector('#affiliations-title'),
    ].map(at);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('the Download menu replaces the Verify sheet link beside the record check', async () => {
    const { container } = render(<ProviderRecordView profile={await individual()} />);
    const check = container.querySelector('#record-check-title')!.closest('section')!;
    expect(check.textContent).toContain('Print');
    expect(check.textContent).not.toContain('Verify sheet');
    expect(container.querySelector('header')!.textContent).toContain('Download');
  });

  it('the sheet has the summary before the record check, and none of the page furniture', async () => {
    const { container } = render(<ProviderRecordView profile={await individual()} variant="sheet" />);
    const summary = [...container.querySelectorAll('span.eyebrow')].find((e) => e.textContent === 'Summary')!;
    const check = container.querySelector('#record-check-title')!;
    expect(summary.compareDocumentPosition(check) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('nav[aria-label="On this page"]')).toBeNull();
    expect(container.textContent).not.toContain('Is this your record?');
    expect(container.querySelector('#questions-title')).toBeNull();
    expect(container.textContent).not.toMatch(/Download/);
  });
});
