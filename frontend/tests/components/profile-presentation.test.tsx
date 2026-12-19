import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import FactChips from '@/components/provider/FactChips';
import FieldChecklist from '@/components/provider/FieldChecklist';
import AskAnAgent from '@/components/provider/AskAnAgent';
import RecordCheckTable from '@/components/provider/RecordCheckTable';
import HistoryList from '@/components/provider/HistoryList';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { buildProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { CheckRow, Fact, RecordCheck, Verdict } from '@/lib/record-check';
import type { History } from '@/lib/provider-history';
import { AFFILIATION_WHERE } from '@/lib/field-checklist';
import { buildProfile, cmsOrg, cmsPerson, digest, digestRow, NOW, nppes } from '../profile-fixtures';

const tax = { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' };
const here = { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: '2155550100', fax: null };
const individual = () => buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ primary_taxonomy: tax, practice_location: here }) });
const withVerdicts = (c: RecordCheck, verdicts: [Fact, Verdict][]): RecordCheck => ({
  ...c,
  rows: c.rows.map((r) => {
    const hit = verdicts.find(([f]) => f === r.fact);
    return hit ? { ...r, verdict: hit[1] } : { ...r, verdict: 'ok' as const };
  }),
});

describe('FactChips', () => {
  it('renders links to the rows, and each target id exists in the record check', async () => {
    const p = await individual();
    const check = withVerdicts(p.record_check, [['exclusions', 'problem'], ['specialty', 'review'], ['reachable', 'not_checked']]);
    const { container } = render(
      <>
        <FactChips check={check} />
        <RecordCheckTable check={check} />
      </>,
    );
    const nav = container.querySelector('nav[aria-label="Record check rows to look at"]')!;
    const links = [...nav.querySelectorAll('a')];
    expect(links.map((a) => a.textContent)).toEqual(['Specialty: Review', 'Exclusions: Problem', 'Reachable electronically: Not checked']);
    for (const a of links) expect(container.querySelector(a.getAttribute('href')!)).toBeTruthy();
    expect(nav.querySelector('ul')).toBeTruthy();
    expect(nav.innerHTML).not.toMatch(/rounded-full|rounded-lg|shadow|amber/);
    for (const a of links) expect(a.className).toContain('focus-visible:outline-primary-600');
    // A row takes focus when a chip is followed, so the next Tab starts from the row.
    for (const a of links) expect(container.querySelector(a.getAttribute('href')!)!.getAttribute('tabindex')).toBe('-1');
  });

  it('renders nothing when every row is settled', async () => {
    const p = await individual();
    const { container } = render(<FactChips check={withVerdicts(p.record_check, [])} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('RecordCheckTable source line', () => {
  it('prints every source with its own date on every row, without a disclosure', async () => {
    const p = await individual();
    const { container } = render(<RecordCheckTable check={p.record_check} />);
    expect(container.querySelector('details')).toBeNull();
    const rows = [...container.querySelectorAll('li[id^="check-"]')];
    expect(rows.length).toBe(p.record_check.rows.length);
    for (const li of rows) expect(li.textContent).toMatch(/Sources?:/);
    expect(container.textContent).toContain('NPPES registry, as of 2026-12-15');
  });

  it('a row with no source says so', () => {
    const row: CheckRow = { fact: 'identity', verdict: 'ok', summary: 's', detail: null, sources: [], fix_at: [] };
    const { container } = render(<RecordCheckTable check={{ kind: 'individual', rows: [row], checked_at: NOW }} />);
    expect(container.textContent).toContain('Sources: None named for this row.');
  });

  it('a CMS read that failed carries no date', async () => {
    const p = await buildProfile({ checked: false, fetched_at: NOW, reason: 'timeout' }, { fetchNppes: async () => nppes() });
    const { container } = render(<RecordCheckTable check={p.record_check} />);
    expect(container.textContent).not.toContain('CMS National Provider Directory, as of');
    expect(container.textContent).toContain('CMS National Provider Directory, date not available');
  });
});

describe('FieldChecklist', () => {
  it('is a table with column and row headers, and no meter, percentage or score', async () => {
    const p = await individual();
    const { container } = render(<FieldChecklist profile={p} view={buildProfileView(p)} />);
    const table = container.querySelector('table')!;
    expect([...table.querySelectorAll('thead th')].map((t) => t.textContent)).toEqual(['Field', 'Status', 'Where to add it']);
    expect([...table.querySelectorAll('tbody th[scope="row"]')].map((t) => t.textContent)).toEqual([
      'Specialty', 'Practice address', 'Phone', 'Direct address or FHIR endpoint', 'Organization affiliation', 'Accepting new patients',
    ]);
    expect(container.querySelector('meter, progress')).toBeNull();
    expect(container.textContent).not.toMatch(/%|score|\d+ of \d+/i);
  });

  it('a source not read reads "Could not be checked just now", never "Missing"', async () => {
    const p = await buildProfile({ checked: false, fetched_at: NOW, reason: 'timeout' }, { fetchNppes: async () => ({ checked: false, page_url: 'https://npiregistry.example/x' }) as never });
    const { container } = render(<FieldChecklist profile={p} view={buildProfileView(p)} />);
    const cells = [...container.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td')!.textContent ?? '');
    expect(cells.every((c) => c.startsWith('Could not be checked just now'))).toBe(true);
    expect(container.querySelector('tbody')!.textContent).not.toContain('Missing');
  });

  it('a missing field links where to add it', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ practice_location: here }) });
    const v = buildProfileView(p);
    const { container } = render(<FieldChecklist profile={p} view={{ ...v, header: { ...v.header, specialty: null, specialty_source: null } }} />);
    const spec = [...container.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('th')!.textContent === 'Specialty')!;
    expect(spec.textContent).toContain('Missing');
    expect(spec.querySelector('a')!.getAttribute('href')).toBe('https://nppes.cms.hhs.gov/');
  });

  it('rows keep together in print', async () => {
    const p = await individual();
    const { container } = render(<FieldChecklist profile={p} view={buildProfileView(p)} />);
    for (const tr of container.querySelectorAll('tbody tr')) expect(tr.className).toContain('print:break-inside-avoid');
  });

  it('an inferred endpoint reads "Not linked to this NPI" and an inactive Direct address "Listed, inactive", each with where to add', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    const v = buildProfileView(p);
    const endpointRow = (q: ProviderProfile) => {
      const { container, unmount } = render(<FieldChecklist profile={q} view={v} />);
      const tr = [...container.querySelectorAll('tbody tr')].find((t) => t.querySelector('th')!.textContent === 'Direct address or FHIR endpoint')!;
      const out = { status: tr.querySelectorAll('td')[0].textContent ?? '', links: tr.querySelectorAll('td')[1].textContent ?? '' };
      unmount();
      return out;
    };
    const inferred = endpointRow({ ...p, endpoints: [{ url: 'https://fhir.example.org/r4', source: 'vendor_file', tier: 'inferred' }] });
    expect(inferred.status).toMatch(/^Not linked to this NPI/);
    expect(inferred.status).not.toContain('Missing');
    expect(inferred.links).toContain('NPPES');
    const inactive = endpointRow({ ...p, direct_addresses: [{ address: 'a@direct.example.org', organization: null, organization_npi: null, active: false }] });
    expect(inactive.status).toMatch(/^Listed, inactive/);
    expect(inactive.links).toContain('NPPES');
  });

  it('a missing affiliation says no public place to add it is confirmed, with no link', async () => {
    const p = await individual();
    const v = buildProfileView(p);
    const none = { ...v, affiliations: { ...v.affiliations, items: [], no_record: false, roles_read: true, complete: true, medicare_read: true } };
    const { container } = render(<FieldChecklist profile={p} view={none} />);
    const tr = [...container.querySelectorAll('tbody tr')].find((t) => t.querySelector('th')!.textContent === 'Organization affiliation')!;
    expect(tr.textContent).toContain('Missing');
    expect(tr.textContent).toContain(AFFILIATION_WHERE);
    expect(tr.querySelector('a')).toBeNull();
  });
});

describe('AskAnAgent', () => {
  it('shows the MCP address, a prompt with this NPI and a link to /developer', () => {
    const { container } = render(<AskAnAgent npi="1234567893" kind="individual" />);
    expect(container.textContent).toContain('https://ainpi.dev/api/mcp');
    expect(container.textContent).toContain('Use the AINPI tools to check NPI 1234567893 for exclusions and endpoints.');
    expect(container.textContent).toContain('lookup_npi');
    expect(container.querySelector('a[href="/developer"]')).toBeTruthy();
    expect(container.querySelector('section')!.className).toContain('print:hidden');
  });
});

describe('HistoryList timeline', () => {
  it('first seen, then each pair with the fields that changed or none', () => {
    const h: History = {
      releases: ['2026-10-07', '2026-11-03', '2026-12-10'], first_seen: '2026-10-07', absent_from: ['2026-05-08'],
      entries: [
        { from_release: '2026-10-07', to_release: '2026-11-03', changes: [{ field: 'address', change: 'changed', before: '1 A St', after: '2 B St', directory_wide_pct: null }] },
        { from_release: '2026-11-03', to_release: '2026-12-10', changes: [] },
      ],
    };
    const { container } = render(<HistoryList history={h} />);
    const items = [...container.querySelectorAll('section > ol > li')].map((li) => li.textContent ?? '');
    expect(items[0]).toContain('2026-10-07');
    expect(items[0]).toContain('First seen in this release.');
    expect(items[1]).toContain('Changed: address.');
    expect(items[1]).toContain('Address: 1 A St to 2 B St');
    expect(items[2]).toContain('No change recorded.');
    expect(container.textContent).toContain('Archived releases that do not hold this NPI: 2026-05-08.');
  });

  it('one release only, and no history at all', () => {
    const one = render(<HistoryList history={{ releases: ['2026-12-10'], first_seen: '2026-12-10', absent_from: [], entries: [] }} />);
    expect(one.container.textContent).toContain('nothing to compare yet');
    one.unmount();
    const none = render(<HistoryList history={null} historyReadable={false} />);
    expect(none.container.textContent).toContain('The release history could not be read.');
  });
});

describe('page and print sheet', () => {
  it('the page has chips, the checklist and the agent panel; the sheet has the checklist and no chips or agent panel', async () => {
    const p: ProviderProfile = { ...(await individual()) };
    const check = withVerdicts(p.record_check, [['exclusions', 'problem']]);
    const page = render(<ProviderRecordView profile={{ ...p, record_check: check }} variant="page" />);
    expect(page.container.querySelector('nav[aria-label="Record check rows to look at"]')).toBeTruthy();
    expect(page.container.querySelector('#checklist-title')).toBeTruthy();
    expect(page.container.querySelector('#agent-title')).toBeTruthy();
    page.unmount();
    const sheet = render(<ProviderRecordView profile={{ ...p, record_check: check }} variant="sheet" />);
    expect(sheet.container.querySelector('nav[aria-label="Record check rows to look at"]')).toBeNull();
    expect(sheet.container.querySelector('#checklist-title')).toBeTruthy();
    expect(sheet.container.querySelector('#agent-title')).toBeNull();
    expect(sheet.container.textContent).toMatch(/Sources?:/);
  });
});

describe('copy', () => {
  // The guard reads what renders, in every state, so a banned word from any constant is caught.
  // The record check's own disclaimer, "not a score", is the one allowed use.
  const states = async (): Promise<[string, ProviderProfile][]> => {
    const ok = await individual();
    const unread = await buildProfile({ checked: false, fetched_at: NOW, reason: 'timeout' }, { fetchNppes: async () => ({ checked: false, page_url: 'https://npiregistry.example/x' }) as never });
    const bare = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    const archive = await buildProfile({ checked: true, found: false, fetched_at: NOW }, { fetchNppes: async () => nppes(), ...digest(digestRow({ release_date: '2026-12-10' })) });
    const org = await buildProfile(cmsOrg());
    const inferred: ProviderProfile = { ...bare, endpoints: [{ url: 'https://fhir.example.org/r4', source: 'vendor_file', tier: 'inferred' }] };
    const inactive: ProviderProfile = { ...bare, direct_addresses: [{ address: 'a@direct.example.org', organization: null, organization_npi: null, active: false }] };
    const flagged: ProviderProfile = { ...ok, record_check: withVerdicts(ok.record_check, [['exclusions', 'problem'], ['specialty', 'review'], ['reachable', 'not_checked']]) };
    return [['on record', ok], ['all unread', unread], ['missing', bare], ['archived', archive], ['organization', org], ['inferred', inferred], ['inactive', inactive], ['flagged', flagged]];
  };

  it('no em dashes, no score, no "verified", no endorsement in any rendered state', async () => {
    for (const [name, p] of await states()) {
      const v = buildProfileView(p);
      for (const variant of ['page', 'sheet'] as const) {
        const { container, unmount } = render(
          <>
            {variant === 'page' && <FactChips check={p.record_check} />}
            <RecordCheckTable check={p.record_check} />
            <FieldChecklist profile={p} view={v} />
            {variant === 'page' && <AskAnAgent npi={p.npi} kind={p.kind} />}
            <HistoryList history={p.history} historyReadable={p.digest.checked} />
          </>,
        );
        const text = container.textContent ?? '';
        expect(text.length, name).toBeGreaterThan(0);
        expect(text, `${name} ${variant}`).not.toContain('\u2014');
        expect(text.match(/.{0,60}((?<!not a )\bscore\b|\bverified\b|endorse).{0,30}/i)?.[0] ?? null, `${name} ${variant}`).toBeNull();
        unmount();
      }
    }
  });
});
