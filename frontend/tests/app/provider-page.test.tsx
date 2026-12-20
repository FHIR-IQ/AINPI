import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createRequire } from 'module';

// Synthetic, check-digit-valid NPIs and made-up names only. No network, no BigQuery.
const NPI = '1234567893';
const ORG = '2000000002';
const NOW = '2026-12-15T12:00:00.000Z';

vi.mock('next/headers', () => ({ headers: () => new Headers() }));
vi.mock('@/components/Navbar', () => ({ default: () => <nav /> }));
const { enforce, getProfile } = vi.hoisted(() => ({ enforce: vi.fn(), getProfile: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimitFromHeaders: enforce }));
vi.mock('@/lib/provider-profile', () => ({ getProviderProfile: getProfile }));

import ProviderPage, { metadata as pageMetadata } from '@/app/provider/[npi]/page';
import VerifySheetPage, { metadata as verifyMetadata } from '@/app/provider/[npi]/verify/page';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import robots from '@/app/robots';
import type { ProviderProfile, ProfileDeps } from '@/lib/provider-profile';
import type { DigestRow } from '@/lib/provider-digest';
import type { CmsIndividual, CmsOrganization, CmsPerson, CmsRecord } from '@/lib/cms-fhir';
import type { NppesDetail } from '@/lib/nppes-crosscheck';
import type { History } from '@/lib/provider-history';
import { lists } from '../profile-fixtures';

type Res = Record<string, unknown>;

const allow = { ok: true, caller: {}, units: 1 };
const refuse = (status = 429, retry = '42') => ({
  ok: false,
  caller: {},
  units: 1,
  response: new Response('{}', { status, headers: { 'retry-after': retry } }),
});

// ---- fixtures, built through the real builder so the record check is real ----

const cmsDown: CmsRecord = { checked: false, fetched_at: NOW, reason: 'timeout' };
const cmsMissing: CmsRecord = { checked: true, found: false, fetched_at: NOW };
const nppesDown: NppesDetail = { checked: false, fetched_at: NOW, page_url: 'https://npiregistry.example/x' };
function nppesInd(over: Partial<Extract<NppesDetail, { found: true }>> = {}): NppesDetail {
  return {
    checked: true, found: true, fetched_at: NOW, page_url: 'https://npiregistry.example/x', enumeration_type: 'NPI-1',
    status: 'A', name: { first: 'JANE', middle: null, last: 'EXAMPLE', type: null }, credential: 'MD', other_names: [],
    enumeration_date: null, last_updated: '2026-11-01', primary_taxonomy: { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' },
    practice_location: { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: '555-0100' },
    organization_name: null, license_states: ['PA'], ...over,
  } as NppesDetail;
}
const nppesOrg: NppesDetail = {
  checked: true, found: true, fetched_at: NOW, page_url: 'https://npiregistry.example/o', enumeration_type: 'NPI-2', status: 'A',
  name: { first: null, middle: null, last: null, type: null }, credential: null, other_names: [], enumeration_date: null,
  last_updated: null, practice_location: null, primary_taxonomy: null, organization_name: 'EXAMPLE CLINIC', license_states: [],
} as NppesDetail;

function newPt(code: string): Res {
  return {
    url: 'http://example/base-ext-newpatients',
    extension: [{ url: 'acceptingPatients', valueCodeableConcept: { coding: [{ code }] } }],
  };
}
function cmsInd(opts: { newpt?: string; unnamed?: number } = {}): CmsRecord {
  const roles: Res[] = [
    { resourceType: 'PractitionerRole', active: true, organization: { reference: `Organization/${ORG}`, display: 'Example Clinic' }, ...(opts.newpt ? { extension: [newPt(opts.newpt)] } : {}) },
  ];
  // A role that names no organization (a network membership) is not an affiliation; one giving only an NPI is counted.
  for (let i = 0; i < (opts.unnamed ?? 0); i++) roles.push({ resourceType: 'PractitionerRole', active: true }, { resourceType: 'PractitionerRole', active: true, organization: { identifier: { value: '2000000044' } } });
  return {
    checked: true, found: true, fetched_at: NOW, kind: 'individual',
    resource: {
      resourceType: 'Practitioner', id: NPI,
      name: [{ use: 'official', family: 'Example', given: ['Jane'] }],
      telecom: [{ system: 'phone', value: '555-0100' }],
      qualification: [
        { code: { coding: [{ code: '207Q00000X', display: 'Family Medicine' }] } },
        { identifier: [{ value: 'L1' }], issuer: { reference: 'Organization/State-PA' }, code: { coding: [{ code: '207Q00000X' }] } },
      ],
    },
    roles,
    organizations: [],
    locations: [
      { resourceType: 'Location', name: 'Old Office', status: 'inactive', address: { line: ['9 Old Rd'], city: 'Oldtown', state: 'PA', postalCode: '19001' } },
      { resourceType: 'Location', name: 'Main Office', status: 'active', address: { line: ['1 Test St'], city: 'Testville', state: 'PA', postalCode: '19000' }, telecom: [{ system: 'phone', value: '555-0100' }] },
    ],
    endpoints: [],
    partial: false,
    roles_read: 'whole',
    locations_read: 'whole',
  } as CmsRecord;
}
const SITE: Res = { resourceType: 'Location', name: 'Clinic Site', status: 'active', address: { line: ['5 Org Way'], city: 'Orgville', state: 'PA', postalCode: '190021234' }, telecom: [{ system: 'phone', value: '2155550100' }] };
const whole = <T,>(items: T[]) => ({ checked: true, complete: true, total: items.length, items });
const UNREAD = { checked: false, complete: false, total: null, items: [] };
const worker = (npi: string | null, name: string | null, over: Partial<CmsPerson> = {}): CmsPerson => ({
  npi, name, active: true, specialties: [], npis_on_record: npi ? [npi] : [], ...over,
});
function cmsOrg(over: Partial<CmsOrganization> = {}, resource: Res = {}): CmsOrganization {
  return {
    checked: true, found: true, fetched_at: NOW, kind: 'organization',
    resource: {
      resourceType: 'Organization', id: ORG, name: 'EXAMPLE CLINIC OF TESTVILLE LLC',
      type: [{ coding: [{ code: 'prov', display: 'Healthcare Provider' }] }], ...resource,
    },
    staff: whole<CmsPerson>([]), locations: whole([SITE]), partial: false, ...over,
  };
}

function drow(release: string, over: Partial<DigestRow> = {}): DigestRow {
  return {
    npi: NPI, release_date: release, kind: 'individual', active: true,
    names: [{ use: 'official', family: 'Example', given: ['Jane'], period_end: null }],
    addresses: [{ use: null, type: null, line: ['7 Archive Ave'], city: 'Oldtown', state: 'PA', postal_code: '19001' }],
    taxonomy_codes: [], role_orgs: [{ org_npi: ORG, org_name: 'Archive Clinic', active: true, new_patients: null }],
    new_patients: null, identity_verified: null, medicare_enrolled: null,
    medicare_groups: [{ org_pac_id: '1', org_name: 'Medicare Group LLC', city: 'Testville', state: 'PA', zip: '19000', specialty: 'Family Medicine' }],
    medicare_accepts_assignment: null, telehealth: true, gender: null, credentials: ['MD'],
    family_norm: null, given_norm: null, state: null, city: null, zip5: null, lat: null, lng: null, ...over,
  };
}

async function build(over: Partial<ProfileDeps>, npi = NPI): Promise<ProviderProfile> {
  const actual = await vi.importActual<typeof import('@/lib/provider-profile')>('@/lib/provider-profile');
  const d = {
    getSuppressedNpis: async () => new Set<string>(),
    getOrgSuppressedNpis: async () => new Set<string>(),
    fetchCms: async () => cmsMissing,
    fetchNppes: async () => nppesDown,
    lookupDigest: async () => ({ checked: true as const, rows: [] }),
    lookupExclusions: async () => lists(),
    loadOrgIndex: async () => ({ index: {} as never, stale: false, loadedAt: 0 }),
    lookupOrg: () => ({ npi: ORG, found: false, names: [], state: null, states: [], endpoints: [], release_date: '', notes: '' }),
    now: () => NOW,
    ...over,
  } as ProfileDeps;
  const out = await actual.getProviderProfile(npi, d);
  if (out.status !== 'ok') throw new Error('fixture: ' + out.status);
  return out.profile;
}

const liveInd = () =>
  build({
    fetchCms: async () => cmsInd({ newpt: 'newpt', unnamed: 2 }),
    fetchNppes: async () => nppesInd(),
    lookupDigest: async () => ({ checked: true, rows: [drow('2026-11-03'), drow('2026-12-10')] }),
  });

function headingsOf(c: HTMLElement): string[] {
  return [...c.querySelectorAll('h1, h2')].map((h) => h.textContent ?? '');
}

beforeEach(() => {
  enforce.mockReset();
  getProfile.mockReset();
  enforce.mockResolvedValue(allow);
});

describe('crawl controls', () => {
  it('rate limited page makes no outbound calls', async () => {
    enforce.mockResolvedValue(refuse(429, '42'));
    const { container } = render(await ProviderPage({ params: { npi: NPI } }));
    expect(getProfile).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Too many lookups from this address; try again in 42 seconds');
    expect(enforce.mock.calls[0][1]).toBe('/provider');
    expect(enforce.mock.calls[0][2]).toEqual({ shape: 'provider/profile' });
  });

  it('rate limited verify sheet makes no outbound calls either', async () => {
    enforce.mockResolvedValue(refuse(429, '7'));
    const { container } = render(await VerifySheetPage({ params: { npi: NPI } }));
    expect(getProfile).not.toHaveBeenCalled();
    expect(container.textContent).toContain('try again in 7 seconds');
  });

  it('noindex metadata present', () => {
    expect(pageMetadata.robots).toEqual({ index: false, follow: false });
    expect(verifyMetadata.robots).toEqual({ index: false, follow: false });
  });

  it('robots disallows /provider/', () => {
    const r = robots();
    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    expect(rules.some((x) => [x.disallow].flat().includes('/provider/'))).toBe(true);
  });

  it('next.config sets X-Robots-Tag on /provider/:path* and redirects /npd?npi=', async () => {
    const cfg = createRequire(import.meta.url)('../../next.config.js');
    const headers = await cfg.headers();
    const h = headers.find((x: { source: string }) => x.source === '/provider/:path*');
    expect(h.headers).toContainEqual({ key: 'X-Robots-Tag', value: 'noindex, nofollow' });
    const redirects = await cfg.redirects();
    const r = redirects.find((x: { source: string }) => x.source === '/npd');
    expect(r.destination).toBe('/provider/:npi');
    expect(r.permanent).toBe(false);
    // Only a 10-digit value redirects; a malformed one stays on /npd.
    const re = new RegExp(`^${r.has[0].value}$`);
    expect(r.has[0].key).toBe('npi');
    expect(re.test('1234567893')).toBe(true);
    expect(re.test('12345')).toBe(false);
    expect(re.test('1234567893x')).toBe(false);
    expect(re.test('12345678901')).toBe(false);
  });

  it('invalid, suppressed and unknown NPIs are a 404 after the limiter', async () => {
    for (const status of ['invalid', 'suppressed', 'not_found']) {
      getProfile.mockResolvedValue({ status });
      await expect(ProviderPage({ params: { npi: NPI } })).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_NOT_FOUND') });
    }
  });
});

describe('record source banner', () => {
  it('archive banner shows release date', async () => {
    const p = await build({ fetchCms: async () => cmsDown, lookupDigest: async () => ({ checked: true, rows: [drow('2026-10-07'), drow('2026-12-10')] }) });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('Showing the CMS record as of 2026-12-10; the live record could not be read at 2026-12-15 12:00 UTC.');
    expect(container.textContent).not.toMatch(/read live/i);
  });

  it('archive after CMS answered with no record says so, not "could not be read"', async () => {
    const p = await build({ fetchCms: async () => cmsMissing, lookupDigest: async () => ({ checked: true, rows: [drow('2026-12-10')] }) });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('The CMS directory has no current record of this NPI.');
    expect(container.textContent).not.toContain('could not be read at');
  });

  it('none shows its reason and no live label', async () => {
    const p = await build({ fetchCms: async () => cmsDown, fetchNppes: async () => nppesInd(), lookupDigest: async () => ({ checked: false }) });
    expect(p.record_source.kind).toBe('none');
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain(p.record_source.kind === 'none' ? p.record_source.reason : '');
    expect(screen.getByRole('status').textContent).toMatch(/could not be read/);
  });

  it('live shows no banner', async () => {
    render(<ProviderRecordView profile={await liveInd()} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('individual profile', () => {
  it('follows the spec order and labels each affiliation by source', async () => {
    const { container } = render(<ProviderRecordView profile={await liveInd()} />);
    const hs = headingsOf(container);
    const order = [
      'Jane Example',
      'Record check',
      'Practices and affiliations',
      'Locations',
      'Details on the record',
      'What changed across releases',
      'For providers: what to fix and where',
      'Where this data comes from',
    ];
    const idx = order.map((o) => hs.findIndex((h) => h.startsWith(o)));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    // The endpoints section names each affiliated organization too, so the affiliation is read in its own section.
    const affiliations = within(container.querySelector('#affiliations-title')!.closest('section')!);
    expect(affiliations.getByText('Example Clinic').parentElement?.textContent).toContain('CMS directory role');
    expect(screen.getByText('Medicare Group LLC').parentElement?.textContent).toContain('Medicare clinician file');
    // header facts
    expect(container.textContent).toContain('Family Medicine');
    expect(container.textContent).toContain('1 Test St, Testville, PA 19000');
    expect(container.textContent).toContain(NPI);
    expect(screen.getByText('Request removal of this page')).toBeTruthy();
    // The verify sheet link now lives in the Download menu.
    expect(screen.queryByRole('link', { name: /Verify sheet/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /download/i }));
    expect(screen.getByRole('link', { name: /Verify sheet/ }).getAttribute('href')).toBe(`/provider/${NPI}/verify`);
    expect(screen.getByText('Print')).toBeTruthy();
  });

  it('roles that give only an organization NPI are one count line; roles naming no organization are not counted', async () => {
    render(<ProviderRecordView profile={await liveInd()} />);
    const sec = screen.getByRole('heading', { name: 'Practices and affiliations' }).closest('section')!;
    expect(sec.querySelectorAll('li').length).toBe(2); // Example Clinic + Medicare Group LLC
    // Two of the four organization-less roles carry an NPI; the other two name nothing.
    expect(sec.textContent).toContain("2 roles in the CMS record give an organization's NPI and no name");
  });

  it('shows a verdict as a labelled badge; not checked differs from none found and ok', async () => {
    // NPPES down: identity is not checked. Exclusions index answers none found.
    const p = await build({ fetchCms: async () => cmsInd(), fetchNppes: async () => nppesDown });
    render(<ProviderRecordView profile={p} />);
    const identity = screen.getByText('Identity').closest('li')!;
    const excl = screen.getByText('Exclusions').closest('li')!;
    expect(within(identity).getByText('Not checked').className).toMatch(/dashed/);
    expect(within(excl).getByText('None found').className).not.toMatch(/dashed/);
    expect(within(identity).queryByText('OK')).toBeNull();
    expect(within(identity).getByText('Not checked').textContent).not.toBe(within(excl).getByText('None found').textContent);
  });

  it('new patients shows its summary with no OK badge, even when the answer is "not accepting"', async () => {
    const p = await build({ fetchCms: async () => cmsInd({ newpt: 'nopt' }), fetchNppes: async () => nppesInd() });
    render(<ProviderRecordView profile={p} />);
    const row = screen.getByText('Accepting new patients', { selector: 'div' }).closest('li')!;
    expect(within(row).queryByText('OK')).toBeNull();
    expect(row.textContent).toContain('not accepting new patients');
    expect(within(row).getByText('As stated')).toBeTruthy();
  });

  it('"not stated" reads as not stated in any federal file in the header', async () => {
    const p = await build({ fetchCms: async () => cmsInd(), fetchNppes: async () => nppesInd() });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('Not stated in any federal file');
  });

  it('a fix target with no url is plain text; one with a url is a link', async () => {
    // Specialty from NPPES that the CMS record lacks makes a failed row with nppes + (license) targets.
    const p = await build({
      fetchCms: async () => cmsInd(),
      fetchNppes: async () => nppesInd({ license_states: ['NY'], primary_taxonomy: { code: '363L00000X', desc: 'Nurse Practitioner', state: 'PA' } }),
    });
    render(<ProviderRecordView profile={p} />);
    const fix = screen.getByRole('heading', { name: 'For providers: what to fix and where' }).closest('section')!;
    expect(within(fix).getByText('Your state licensing board').closest('a')).toBeNull();
    for (const a of within(fix).getAllByText('NPPES (update your NPI record)')) {
      expect(a.closest('a')?.getAttribute('href')).toBe('https://nppes.cms.hhs.gov/');
    }
    // Only failed rows appear.
    expect(within(fix).queryByText('Exclusions')).toBeNull();
  });

  it('parity note carries the sentence and the CMS link', async () => {
    const p = await liveInd();
    render(<ProviderRecordView profile={p} />);
    const sec = screen.getByRole('heading', { name: 'What this page does not show' }).closest('section')!;
    expect(sec.textContent).toContain("CMS's site shows these when it has them. This page does not, for the reason given:");
    expect(sec.textContent).toContain('Board certifications: not in the public data this page reads.');
    expect(within(sec).getByRole('link').getAttribute('href')).toBe(`https://directory.cms.gov/provider/${NPI}`);
  });

  it('headline prefers the current NPPES name when CMS lists a former name first, and says which', async () => {
    const cms = cmsInd();
    if (cms.checked && cms.found && cms.kind === 'individual') {
      cms.resource.name = [
        { use: 'official', family: 'Former', given: ['Jane'] },
        { use: 'official', family: 'Example', given: ['Jane'] },
      ];
    }
    const nppes = nppesInd({ other_names: [{ first: 'JANE', middle: null, last: 'FORMER', type: 'Former Name' }] });
    render(<ProviderRecordView profile={await build({ fetchCms: async () => cms, fetchNppes: async () => nppes })} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Jane Example');
    expect(document.body.textContent).toContain('The CMS directory lists this provider first as Jane Former.');
  });

  it('CMS text is rendered as text and an unsafe value never becomes an href', async () => {
    const cms = cmsInd();
    if (cms.checked && cms.found && cms.kind === 'individual') {
      cms.roles = [{ active: true, organization: { reference: `Organization/${ORG}`, display: '<img src=x onerror=alert(1)>' } }];
    }
    const lookupOrg = () => ({
      npi: ORG, found: true, names: [], state: null, states: [], release_date: '', notes: '',
      endpoints: [{ base_url: 'javascript:alert(1)', vendor: null, source: 'ndh', sources: ['ndh'], ndh: null, vendor_file: null }],
    });
    const p = await build({ fetchCms: async () => cms, fetchNppes: async () => nppesInd(), lookupOrg: lookupOrg as never });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.textContent).toContain('javascript:alert(1)');
    // Only links within the site, to https pages, or to mail and phone: an allow list also stops data: and vbscript:.
    for (const a of container.querySelectorAll('a')) expect(a.getAttribute('href')).toMatch(/^(https:\/\/|\/|#|mailto:|tel:)/);
  });
});

describe('a person whose roles or locations were not read', () => {
  const show = async (over: Partial<CmsIndividual>, resource: Res = {}) => {
    const c = cmsInd() as CmsIndividual;
    const p = await build({
      fetchCms: async () => ({ ...c, partial: true, ...over, resource: { ...c.resource, qualification: [], ...resource } }),
      fetchNppes: async () => nppesInd({ practice_location: null, primary_taxonomy: null }),
    });
    return render(<ProviderRecordView profile={p} />).container;
  };
  const sectionOf = (c: HTMLElement, id: string) => c.querySelector(`#${id}`)!.closest('section')!.textContent!;
  const NONE = 'No practice or group is named in the sources read.';

  it('an unread role list is said to be unread, in every place that rests on it', async () => {
    const c = await show({ roles: [], locations: [], roles_read: 'unread', locations_read: 'unread' });
    expect(sectionOf(c, 'affiliations-title')).toContain('The CMS practice list could not be read, so it is not shown.');
    expect(sectionOf(c, 'affiliations-title')).not.toContain(NONE);
    const header = c.querySelector('header')!.textContent!;
    expect(header).toContain('SpecialtyCould not be read just now');
    expect(header).toContain('Practice locationCould not be read just now');
    expect(header).not.toContain('Not stated in any federal file');
    const facts = sectionOf(c, 'locations-title');
    expect(facts).toContain('The locations in the CMS record could not be read just now, so none is shown.');
    expect(sectionOf(c, 'details-title')).toContain('SpecialtiesCould not be read just now');
    expect(facts).not.toContain('No location is listed');
  });

  it('a role list read in part never says there is no practice', async () => {
    const c = await show({ roles: [], locations: [], roles_read: 'part', locations_read: 'part' });
    expect(sectionOf(c, 'affiliations-title')).toContain('Not every practice in the CMS record was read, so some may be missing.');
    expect(sectionOf(c, 'affiliations-title')).not.toContain(NONE);
  });

  it('a practice whose record was not returned is not "no practice"', async () => {
    const c = await show({ roles: [{ active: true, organization: { reference: `Organization/${ORG}` } }] });
    expect(sectionOf(c, 'affiliations-title')).toContain('1 practice in the CMS record could not be read just now.');
    expect(sectionOf(c, 'affiliations-title')).not.toContain(NONE);
  });

  it('facts from a source that was not read are not called "none"', async () => {
    const p = await build({ fetchCms: async () => cmsDown, fetchNppes: async () => nppesDown, lookupDigest: async () => ({ checked: false }) });
    const { container } = render(<ProviderRecordView profile={p} />);
    const facts = sectionOf(container, 'locations-title');
    expect(facts).toContain('could not be read just now');
    const details = sectionOf(container, 'details-title');
    expect(details).toContain('LicensesCould not be read just now');
    expect(facts + details).not.toMatch(/none listed|Not listed|Not stated|No spoken language|No location/);
  });

  it('whole and empty lists still say none', async () => {
    const c = await show({ roles: [], locations: [], partial: false });
    expect(sectionOf(c, 'affiliations-title')).toContain(NONE);
    expect(c.querySelector('header')!.textContent).toContain('SpecialtyNot listed');
    expect(sectionOf(c, 'locations-title')).toContain('No location is listed in the sources read.');
  });
});

describe('history', () => {
  function withHistory(p: ProviderProfile, h: History | null): ProviderProfile {
    return { ...p, history: h };
  }
  const hist = (pct: number | null): History => ({
    releases: ['2026-10-07', '2026-11-03'], first_seen: '2026-10-07', absent_from: [],
    entries: [{ from_release: '2026-10-07', to_release: '2026-11-03', changes: [{ field: 'address', change: 'changed', before: '1 A St', after: '2 B St', directory_wide_pct: pct }] }],
  });

  it('a positive directory-wide rate is explained', async () => {
    const { container } = render(<ProviderRecordView profile={withHistory(await liveInd(), hist(25))} />);
    expect(container.textContent).toContain('CMS changed this field for about 25% of providers between these releases');
    expect(container.textContent).toContain('Address: 1 A St to 2 B St');
  });

  it('a null or zero rate says nothing about the rate and never prints 0%', async () => {
    for (const pct of [null, 0]) {
      const { container, unmount } = render(<ProviderRecordView profile={withHistory(await liveInd(), hist(pct))} />);
      expect(container.textContent).not.toContain('CMS changed this field');
      expect(container.textContent).not.toContain('0%');
      unmount();
    }
  });

  it('shows at most 5 values for each group, and how many more there are', async () => {
    const street = (n: number) => `${n} Test St, Testville, PA 19000`;
    const changes = (n: number, change: 'added' | 'removed') =>
      Array.from({ length: n }, (_, i) => ({
        field: 'address' as const, change, before: change === 'removed' ? street(i + 1) : null, after: change === 'added' ? street(i + 1) : null, directory_wide_pct: null,
      }));
    const h = { ...hist(null), entries: [{ from_release: '2026-10-07', to_release: '2026-11-03', changes: [...changes(6, 'added'), ...changes(5, 'removed')] }] };
    const first5 = [1, 2, 3, 4, 5].map(street).join('; ');
    for (const variant of ['page', 'sheet'] as const) {
      const p = withHistory(await liveInd(), h);
      const { container, unmount } = render(<ProviderRecordView profile={p} variant={variant} />);
      if (container.querySelector('#history-title')) {
        expect(container.textContent).toContain(`Address: added ${first5} and 1 more. removed ${first5}.`);
      }
      expect(container.textContent).not.toContain(`added ${first5}; `);
      expect(JSON.stringify(p)).toContain(street(6));
      unmount();
    }
  });

  it('states where Medicare group history starts, and that a missing history could not be read', async () => {
    const p = await build({ fetchCms: async () => cmsInd(), fetchNppes: async () => nppesInd(), lookupDigest: async () => ({ checked: false }) });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('Medicare group history starts at 2026-12-10');
    expect(container.textContent).toContain('The release history could not be read.');
  });
});

describe('organization profile', () => {
  const REMOVED = '1234567802';
  const KIM = '1234567810';
  const buildOrg = (cms: CmsRecord, over: Partial<ProfileDeps> = {}) =>
    build({ fetchCms: async () => cms, fetchNppes: async () => nppesOrg, ...over }, ORG);
  const show = async (cms: CmsRecord, over: Partial<ProfileDeps> = {}, variant: 'page' | 'sheet' = 'page') =>
    render(<ProviderRecordView profile={await buildOrg(cms, over)} variant={variant} />).container;
  const section = (c: HTMLElement, title: string) =>
    [...c.querySelectorAll('h2')].find((h) => h.textContent === title)!.closest('section')!;
  const PEOPLE = 'People who work here, according to the CMS file';
  const LOCATIONS = 'Locations this organization manages';
  const crowd = (n: number) => Array.from({ length: n }, (_, i) => worker(String(3000000000 + i), `PERSON${i} TEST`));

  it('shows header, record check, endpoints, people, locations and sources, with no individual-only sections or removal link', async () => {
    const container = await show(cmsOrg());
    const hs = headingsOf(container);
    expect(hs[0]).toBe('Example Clinic of Testville LLC');
    const order = ['Record check', 'Electronic endpoints', PEOPLE, LOCATIONS, 'What changed across releases', 'Where this data comes from'].map((h) => hs.indexOf(h));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(hs).not.toContain('Practices and affiliations');
    const note = screen.getByRole('heading', { name: 'What this page does not show' }).closest('section')!;
    expect(note.textContent).toContain('Authorized official');
    expect(note.textContent).not.toContain('License numbers');
    expect(within(note).getByRole('link').textContent).toBe('Open this NPI on the CMS site');
    expect(within(note).getByRole('link').getAttribute('href')).toBe(`https://directory.cms.gov/organization/${ORG}`);
    // The gap note names the Medicare files CMS's billing affiliations differ from; no section shows a Medicare fact.
    const outsideNote = container.cloneNode(true) as HTMLElement;
    outsideNote.querySelector('#parity-title')?.closest('section')?.remove();
    outsideNote.querySelector('#profile-data')?.remove(); // the download's JSON, not shown
    expect(outsideNote.textContent?.match(/Accepting new patients|License|Medicare|Telehealth/)).toBeNull();
    expect(screen.queryByText('Request removal of this page')).toBeNull();
    expect(section(container, 'Record check').querySelectorAll('ul > li')).toHaveLength(5);
    const header = container.querySelector('header')!.textContent!;
    expect(header).toContain('TypeHealthcare Provider');
    expect(header).toContain(ORG);
  });

  it('organization profile lists managed locations', async () => {
    const sec = section(await show(cmsOrg({ locations: whole([SITE, { resourceType: 'Location', name: 'ANNEX' }]) })), LOCATIONS);
    expect(sec.textContent).toContain('2 locations.');
    expect(sec.querySelectorAll('li')[0].textContent).toBe('Clinic Site: 5 Org Way, Orgville, PA 19002-1234 · (215) 555-0100');
    expect(sec.querySelectorAll('li')[1].textContent).toBe('Annex: no address listed');
  });

  it('a location named by its own street line shows that line once', async () => {
    const at = (line: string[], name: string): Res => ({ resourceType: 'Location', name, address: { line, city: 'Testville', state: 'PA', postalCode: '19000' } });
    const sec = section(await show(cmsOrg({ locations: whole([at(['1625 SE 3rd Ave', 'Ste 709'], '1625 S.E. 3RD AVE'), at(['1 Test St'], '1 Test St Clinic')]) })), LOCATIONS);
    expect([...sec.querySelectorAll('li')].map((l) => l.textContent)).toEqual([
      '1625 SE 3rd Ave, Ste 709, Testville, PA 19000', '1 Test St Clinic: 1 Test St, Testville, PA 19000',
    ]);
  });

  it('shows 50 locations at most, with the number CMS lists', async () => {
    const many = Array.from({ length: 100 }, () => SITE);
    const sec = section(await show(cmsOrg({ locations: { checked: true, complete: false, total: 1293, items: many } })), LOCATIONS);
    expect(sec.querySelectorAll('li')).toHaveLength(50);
    expect(sec.textContent).toContain('CMS lists 1,293 locations here; the first 50 are shown.');
  });

  it('an unread list says so and an empty one says none; the two never share words', async () => {
    const unread = await show(cmsOrg({ staff: UNREAD, locations: UNREAD, partial: true }));
    const none = await show(cmsOrg({ locations: whole<Res>([]) }));
    expect(section(unread, PEOPLE).textContent).toContain('This list could not be read just now, so it is not shown.');
    expect(section(unread, LOCATIONS).textContent).toContain('This list could not be read just now, so it is not shown.');
    expect(unread.textContent).toContain('CMS did not return all of this record just now, so some people or locations may be missing.');
    expect(section(none, PEOPLE).textContent).toContain('The CMS file names nobody at this organization.');
    expect(section(none, LOCATIONS).textContent).toContain('The CMS file lists no location that this organization manages.');
    expect(none.textContent).not.toContain('could not be read just now');
    expect(unread.textContent).not.toMatch(/names nobody|lists no location/);
  });

  it('people are linked by NPI, with their specialty, and marked when not active', async () => {
    const sec = section(await show(cmsOrg({ staff: whole([
      worker(NPI, 'PAT Q DOE', { specialties: [{ code: '207Q00000X', display: null }] }),
      worker(KIM, null),
      worker(null, 'SAM ROE'),
      worker('2000000028', 'LEE MCPOE', { active: false }),
    ]) })), PEOPLE);
    const li = [...sec.querySelectorAll('li')];
    expect(li.map((l) => l.textContent)).toEqual([
      `Pat Q DoeNPI ${NPI}Family Medicine`,
      `Name not returned by CMSNPI ${KIM}`,
      'Sam Roe',
      'Lee McPoe (not active)NPI 2000000028',
    ]);
    expect(li.map((l) => l.querySelector('a')?.getAttribute('href') ?? null)).toEqual([
      `/provider/${NPI}`, `/provider/${KIM}`, null, '/provider/2000000028',
    ]);
    expect(sec.textContent).toContain('4 people.');
    expect(sec.textContent).toContain('The CMS file lists roles, not employment.');
  });

  it('says how much of a longer list is shown, without a number CMS did not give', async () => {
    const paged = (total: number | null) => cmsOrg({ staff: { checked: true, complete: false, total, items: crowd(90) } });
    const known = section(await show(paged(658)), PEOPLE);
    expect(known.querySelectorAll('li')).toHaveLength(50);
    expect(known.textContent).toContain('CMS lists 658 roles here; the first 50 people are shown.');
    const unknown = section(await show(paged(null)), PEOPLE);
    expect(unknown.textContent).toContain('CMS lists more roles here than could be read in full; the first 50 people are shown.');
    const few = section(await show(cmsOrg({ staff: { checked: true, complete: false, total: 120, items: crowd(1) } })), PEOPLE);
    expect(few.textContent).toContain('CMS lists 120 roles here; the first person is shown.');
    const whole60 = section(await show(cmsOrg({ staff: whole(crowd(60)) })), PEOPLE);
    expect(whole60.textContent).toContain('60 people. The first 50 are shown.');
    expect(whole60.querySelectorAll('li')).toHaveLength(50);
  });

  it.each(['page', 'sheet'] as const)('a removed person leaves the %s exactly as if CMS had never listed them', async (variant) => {
    const removal = { getSuppressedNpis: async () => new Set([REMOVED]) };
    const gone = worker(REMOVED, 'SAM ROE');
    const html = async (cms: CmsRecord) => (await show(cms, removal, variant)).innerHTML;
    // A one-person practice.
    expect(await html(cmsOrg({ staff: whole([gone]) }))).toBe(await html(cmsOrg()));
    // A short list.
    const two = [worker(NPI, 'PAT DOE'), worker(KIM, 'KIM POE')];
    expect(await html(cmsOrg({ staff: whole([two[0], gone, two[1]]) }))).toBe(await html(cmsOrg({ staff: whole(two) })));
    // A list longer than was read.
    const paged = (items: CmsPerson[]) => cmsOrg({ staff: { checked: true, complete: false, total: 658, items } });
    expect(await html(paged([gone, ...crowd(60)]))).toBe(await html(paged(crowd(60))));
    // Nobody left of a list longer than was read: the same as a failed read.
    expect(await html(paged([gone]))).toBe(await html(cmsOrg({ staff: UNREAD, partial: true })));
  });

  it('the address is its own, else the NPPES practice location, else a managed location, and says which', async () => {
    const practice = { line: '8 Registry Rd', city: 'Testville', state: 'PA', postal_code: '190001234', phone: '2155550111' };
    const nppes = { fetchNppes: async () => ({ ...nppesOrg, practice_location: practice }) as NppesDetail };
    const header = async (cms: CmsRecord, over: Partial<ProfileDeps> = {}) =>
      [...(await show(cms, over)).querySelectorAll('header dl > *')].map((x) => x.textContent).join('|');
    const own = cmsOrg({}, {
      address: [
        { use: 'billing', type: 'postal', line: ['PO Box 1'], city: 'Billtown', state: 'NJ', postalCode: '07030' },
        { use: 'work', type: 'physical', line: ['3 Own St'], city: 'Testville', state: 'PA', postalCode: '19000' },
      ],
      telecom: [{ system: 'phone', value: '2155550122' }],
    });
    expect(await header(own, nppes)).toContain('Address|3 Own St, Testville, PA 19000|Phone on the record|(215) 555-0122');
    expect(await header(cmsOrg(), nppes)).toContain('Practice location in NPPES|8 Registry Rd, Testville, PA 19000-1234|Phone in NPPES|(215) 555-0111');
    expect(await header(cmsOrg())).toContain('A location it manages|5 Org Way, Orgville, PA 19002-1234|Phone there|(215) 555-0100');
    expect(await header(cmsOrg({ locations: whole<Res>([]) }))).toContain('Address|Not listed|Phone on the record|Not listed');
  });

  it('an archived organization shows its archived address and no list CMS was not read for', async () => {
    const container = await show(cmsDown, {
      fetchNppes: async () => nppesOrg,
      lookupDigest: async () => ({ checked: true, rows: [drow('2026-12-10', { npi: ORG, kind: 'organization', names: [{ use: null, family: 'EXAMPLE CLINIC', given: [], period_end: null }], role_orgs: null, medicare_groups: null })] }),
    });
    expect(container.querySelector('h1')!.textContent).toBe('Example Clinic');
    expect(container.querySelector('header')!.textContent).toContain('7 Archive Ave, Oldtown, PA 19001');
    expect(section(container, PEOPLE).textContent).toContain('This list could not be read just now, so it is not shown.');
    expect(section(container, LOCATIONS).querySelectorAll('li')).toHaveLength(0);
    // The NPPES source row was read live; nothing about the CMS record may say so.
    for (const el of [container.querySelector('header')!, section(container, PEOPLE), section(container, LOCATIONS)]) {
      expect(el.textContent).not.toMatch(/read live/i);
    }
    expect(container.textContent).toContain('Archived release 2026-12-10');
  });

  it('header facts from a CMS record that was not read say so, never "Not listed"', async () => {
    const down = await show(cmsDown, { fetchNppes: async () => ({ ...nppesOrg, practice_location: null }) as never });
    expect(down.querySelector('header')!.textContent).toContain('TypeCould not be read just now');
    expect(down.querySelector('header')!.textContent).toContain('Phone on the recordCould not be read just now');
    expect(down.querySelector('header')!.textContent).not.toContain('Not listed');
    const bare = await show(cmsOrg({}, { type: undefined, telecom: undefined }));
    expect(bare.querySelector('header')!.textContent).toContain('TypeNot listed');
  });

  it('a person whose CMS record was not read has no header fact called "Not listed"', async () => {
    const p = await build({ fetchCms: async () => cmsDown, fetchNppes: async () => ({ checked: false, fetched_at: NOW, page_url: '' }) });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.querySelector('header')!.textContent).toContain('SpecialtyCould not be read just now');
    expect(container.querySelector('header')!.textContent).not.toMatch(/Not listed|No active location/);
  });

  it('an organization CMS has no record of has no list to show', async () => {
    const container = await show(cmsMissing);
    for (const t of [PEOPLE, LOCATIONS]) {
      expect(section(container, t).textContent).toContain('The CMS directory has no current record of this organization, so there is no list to show.');
    }
  });
});

describe('names read the same as in search', () => {
  it('sets CMS capitals in upper and lower case on the profile, and leaves the JSON as written', async () => {
    const c = cmsInd() as CmsIndividual;
    c.resource.name = [{ use: 'official', family: "O'EXAMPLE", given: ['JANE'] }];
    c.roles = [{ active: true, organization: { reference: `Organization/${ORG}`, display: 'EXAMPLE CLINIC OF TESTVILLE LLC' } }];
    const p = await build({
      fetchCms: async () => c, fetchNppes: async () => nppesInd({ name: { first: 'JANE', middle: null, last: "O'EXAMPLE", type: null } }),
      lookupDigest: async () => ({ checked: true, rows: [
        drow('2026-11-03', { role_orgs: [], names: [{ use: null, family: 'FORMER', given: ['JANE'], period_end: null }] }),
        drow('2026-12-10', { role_orgs: [{ org_npi: ORG, org_name: 'EXAMPLE CLINIC OF TESTVILLE LLC', active: true, new_patients: null }], names: [{ use: null, family: 'EXAMPLE', given: ['JANE'], period_end: null }] }),
      ] }),
    });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.querySelector('h1')!.textContent).toBe("Jane O'Example, MD");
    expect(within(container.querySelector('#affiliations-title')!.closest('section')!).getAllByText('Example Clinic of Testville LLC')).toHaveLength(1);
    const history = container.querySelector('#history-title')!.closest('section')!.textContent!;
    expect(history).toContain('added Example Clinic of Testville LLC');
    expect(history).not.toMatch(/FORMER|EXAMPLE/);
    expect(JSON.stringify(p)).toContain("O'EXAMPLE");
  });
});

describe('verify sheet', () => {
  it('renders the record check and full record, stamped, with the JSON link, and no history or fix list', async () => {
    getProfile.mockResolvedValue({ status: 'ok', profile: await liveInd() });
    const { container } = render(await VerifySheetPage({ params: { npi: NPI } }));
    const hs = headingsOf(container);
    expect(hs).toContain('Record check');
    expect(hs).toContain('Practices and affiliations');
    expect(hs).not.toContain('What changed across releases');
    expect(container.textContent).toContain('Checked 2026-12-15 12:00 UTC');
    expect(screen.getByText('The same record as JSON').getAttribute('href')).toBe(`/api/npd/search?npi=${NPI}`);
    expect(container.querySelector('.print\\:hidden')).toBeTruthy();
  });
});

describe('live-smoke fixes', () => {
  const liveWith = (mut: (c: CmsIndividual) => void, nppes: NppesDetail = nppesInd()) => {
    const c = cmsInd() as CmsIndividual;
    mut(c);
    return build({ fetchCms: async () => c, fetchNppes: async () => nppes, lookupDigest: async () => ({ checked: true, rows: [drow('2026-12-10')] }) });
  };

  it('a partial CMS read shows one notice above the affiliations, on the page and the verify sheet', async () => {
    const p = await liveWith((c) => { c.partial = true; });
    const { container, unmount } = render(<ProviderRecordView profile={p} />);
    const notice = 'CMS did not return all of this record just now, so some practices or locations may be missing. Reload in a few minutes.';
    expect(container.textContent).toContain(notice);
    expect(container.textContent!.split(notice).length).toBe(2);
    // The section nav also names "Practices and affiliations", so compare with the section itself.
    const noticeEl = [...container.querySelectorAll('[role="status"]')].find((e) => e.textContent === notice)!;
    expect(noticeEl.compareDocumentPosition(container.querySelector('#affiliations-title')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    const sheet = render(<ProviderRecordView profile={p} variant="sheet" />);
    expect(sheet.container.textContent).toContain(notice);
    sheet.unmount();
    const full = render(<ProviderRecordView profile={await liveInd()} />);
    expect(full.container.textContent).not.toContain('did not return all of this record');
  });

  it('header phone belongs to the location shown, else is labelled as the record phone', async () => {
    const a = render(<ProviderRecordView profile={await liveWith(() => {})} />);
    expect(a.container.textContent).toContain('Phone555-0100');
    a.unmount();
    // Active location has no phone, and the record carries another number.
    const p = await liveWith((c) => {
      c.locations = [{ resourceType: 'Location', status: 'active', address: { line: ['1 Test St'], city: 'Testville', state: 'PA', postalCode: '19000' } }];
      c.resource.telecom = [{ system: 'phone', value: '3055550100' }];
    });
    const { container } = render(<ProviderRecordView profile={p} />);
    const dts = [...container.querySelectorAll('header dt')].map((d) => d.textContent);
    expect(dts).toContain('Phone on the record');
    expect(dts).not.toContain('Phone');
    expect(container.querySelector('header')!.textContent).toContain('(305) 555-0100');
  });

  it('formats ten-digit phones and nine-digit ZIPs, and leaves other lengths alone', async () => {
    const p = await liveWith((c) => {
      c.locations = [{ resourceType: 'Location', status: 'active', address: { line: ['1 Test St'], city: 'T', state: 'PA', postalCode: '710404916' }, telecom: [{ system: 'phone', value: '3055550100' }] },
        { resourceType: 'Location', status: 'active', address: { line: ['2 Test St'], city: 'T', state: 'PA', postalCode: '19000' }, telecom: [{ system: 'phone', value: '5550100' }] }];
    });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('PA 71040-4916');
    expect(container.textContent).toContain('(305) 555-0100');
    expect(container.textContent).toContain('5550100');
    expect(container.textContent).not.toContain('(555) 0100');
  });

  it('drops a location name that repeats its street line, and "Active first" without status or a second place', async () => {
    const p = await liveWith((c) => {
      c.locations = [{ resourceType: 'Location', name: '1 Test St', address: { line: ['1 Test St'], city: 'T', state: 'PA', postalCode: '19000' } }];
    });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).not.toContain('1 Test St: 1 Test St');
    expect(container.textContent).not.toContain('Active first');
    const two = render(<ProviderRecordView profile={await liveInd()} />);
    expect(two.container.textContent).toContain('Active first');
  });

  it('an archive profile shows taxonomy codes, with the known name, when there is no display text', async () => {
    const p = await build({
      fetchCms: async () => cmsDown,
      lookupDigest: async () => ({ checked: true, rows: [drow('2026-12-10', { taxonomy_codes: ['207R00000X', '999Z00000X'] })] }),
    });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('Internal Medicine');
    expect(container.textContent).toContain('Taxonomy code 999Z00000X');
    expect(container.textContent).not.toMatch(/Specialty\s*Not listed/);
  });

  it('withheld affiliations are said to be unavailable', async () => {
    const p = await build({
      fetchCms: async () => cmsInd(), fetchNppes: async () => nppesInd(),
      getOrgSuppressedNpis: async () => { throw new Error('x'); },
    });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('Affiliations could not be shown right now');
    expect(container.textContent).not.toContain('Example Clinic');
  });

  it('history: one line per field, rate sentence once, names de-duplicated, codes named', async () => {
    const h: History = {
      releases: ['2026-10-07', '2026-11-03'], first_seen: '2026-10-07', absent_from: [],
      entries: [{
        from_release: '2026-10-07', to_release: '2026-11-03',
        changes: [
          { field: 'name', change: 'changed', before: 'Smith, Jane; Smith, Jane', after: 'Smith, Jane; SMITH, JANE', directory_wide_pct: 34 },
          { field: 'specialty', change: 'added', before: null, after: '207Q00000X', directory_wide_pct: 8 },
          { field: 'specialty', change: 'added', before: null, after: '207R00000X', directory_wide_pct: 8 },
          { field: 'specialty', change: 'removed', before: '363L00000X', after: null, directory_wide_pct: 8 },
          { field: 'address', change: 'added', before: null, after: '1 A St, T, PA 710404916', directory_wide_pct: null },
        ],
      }],
    };
    const { container } = render(<ProviderRecordView profile={{ ...(await liveInd()), history: h }} />);
    const sec = container.querySelector('#history-title')!.closest('section')!;
    const lis = [...sec.querySelectorAll('ol ul > li')].map((l) => l.textContent ?? '');
    expect(lis.length).toBe(3);
    expect(lis[0]).toContain('Name: name labels changed, names did not.');
    expect(lis[1]).toContain('Specialty: added Family Medicine (207Q00000X); Internal Medicine (207R00000X). removed Nurse Practitioner (363L00000X)');
    expect(sec.textContent!.split('CMS changed this field').length).toBe(3); // name and specialty, once each
    expect(lis[2]).toContain('71040-4916');
  });

  it('sources panel splits the clinician file from the archived releases, and dates NPPES by fetch', async () => {
    const { container } = render(<ProviderRecordView profile={await liveInd()} />);
    const src = container.querySelector('#data-sources-title')!.closest('section')!;
    const names = [...src.querySelectorAll('dt')].map((d) => d.textContent ?? '');
    expect(names.some((n) => n.startsWith('CMS Doctors and Clinicians file') && n.includes('Joined to CMS release 2026-12-10'))).toBe(true);
    expect(names.some((n) => n.startsWith('Archived CMS releases') && n.includes('Newest archived release 2026-12-10'))).toBe(true);
    const clin = [...src.querySelectorAll('div')].find((d) => d.textContent?.startsWith('CMS Doctors and Clinicians file'))!;
    expect(clin.textContent).not.toContain('release history');
    const nppes = names.find((n) => n.startsWith('NPPES registry'))!;
    expect(nppes).toContain('Read live 2026-12-15 12:00 UTC');
    expect(nppes).toContain('Record last updated 2026-11-01');
  });

  it('keeps ISO dates on one line', async () => {
    const { container } = render(<ProviderRecordView profile={await liveInd()} />);
    const spans = [...container.querySelectorAll('span.whitespace-nowrap')].map((s) => s.textContent);
    expect(spans).toContain('2026-12-15');
  });
});

describe('fix round 1: affiliation counts', () => {
  it('counts roles with no reference and unreadable practices separately, distinct, and never a hidden one', async () => {
    const c = cmsInd() as CmsIndividual;
    c.roles = [
      { active: true, organization: { reference: `Organization/${ORG}`, display: 'Example Clinic' } },
      { active: true },
      { active: true },
      { active: true, organization: { identifier: { value: '2000000044' } } },
      { active: true, organization: { display: '' } },
      { active: true, organization: { reference: 'Organization/2000000010' } },
      { active: true, organization: { reference: 'Organization/2000000010' } },
      { active: true, organization: { reference: 'Organization/2000000028' } },
      { active: true, organization: { reference: 'Organization/2000000036' } }, // hidden
    ];
    const p = await build({
      fetchCms: async () => c, fetchNppes: async () => nppesInd(),
      getOrgSuppressedNpis: async () => new Set(['2000000036']),
    });
    const { container } = render(<ProviderRecordView profile={p} />);
    const t = container.textContent!;
    // Three roles name no organization and are not counted; one gives an NPI only.
    expect(t).toContain("1 role in the CMS record gives an organization's NPI and no name");
    expect(t).toContain('2 practices in the CMS record could not be read just now.');
    expect(t).not.toContain('2000000036');
  });
  it('unnamed practices in an archived record are not called a failed live read', async () => {
    const p = await build({
      fetchCms: async () => cmsDown,
      lookupDigest: async () => ({ checked: true, rows: [drow('2026-12-10', { role_orgs: [{ org_npi: ORG, org_name: null, active: true, new_patients: null }] })] }),
    });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('1 practice in the 2026-12-10 release has no name there, so it is not shown.');
    expect(container.textContent).not.toContain('in the CMS record could not be read just now');
  });
  it('one unreadable practice reads in the singular', async () => {
    const c = cmsInd() as CmsIndividual;
    c.roles = [{ active: true, organization: { reference: 'Organization/2000000010' } }];
    const p = await build({ fetchCms: async () => c, fetchNppes: async () => nppesInd() });
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain('1 practice in the CMS record could not be read just now.');
    expect(container.textContent).not.toContain('and no name');
  });
});
