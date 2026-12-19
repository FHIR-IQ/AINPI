import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { gzipSync } from 'zlib';
import {
  createEnrichmentReader,
  enrollmentFacts,
  ENROLLMENT_MAX_AGE_DAYS,
  type EnrichmentLookup,
  type EnrichmentSource,
  type EnrollmentSourceKey,
} from '@/lib/provider-enrichment';
import { dayDate, digitalContact, enrichmentView, quarterOf } from '@/lib/enrichment-view';
import { profileSummary } from '@/lib/profile-summary';
import { buildProfileView } from '@/lib/provider-view';
import type { NppesDetail } from '@/lib/nppes-crosscheck';
import { buildProfile, cmsOrg, cmsPerson, nppes, nppesOrg, NOW } from '../profile-fixtures';

// Every clock in this file is pinned. NOW is 2026-12-15T12:00Z.
const T = Date.parse(NOW);
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(T - n * DAY).toISOString().slice(0, 10);
const S = (as_of: string): EnrichmentSource => ({ as_of, rows: 1, url: 'https://x.test' });
const KEYS: EnrollmentSourceKey[] = ['order_referring', 'fiss_attending', 'opt_out', 'revalidation', 'deactivated', 'no_digital_contact'];
const fresh = (over: Partial<Record<EnrollmentSourceKey, EnrichmentSource>> = {}) =>
  ({ ...Object.fromEntries(KEYS.map((k) => [k, S(daysAgo(5))])), ...over }) as Record<EnrollmentSourceKey, EnrichmentSource>;
const REC = {
  or: { b: true, d: false, h: true, p: false, s: false },
  ar: 1,
  oo: { start: '2026-01-01', end: '2028-01-01', order_refer: true },
  rv: [{ due: '2027-05-31', state: 'PA', type: 'Non-DME Part B' }, { due: 'TBD', state: 'NJ', type: 'DME' }],
  dx: '2026-12-01',
  ndc: 1,
};

describe('enrollmentFacts', () => {
  it('the limits are the spec values', () => {
    expect(ENROLLMENT_MAX_AGE_DAYS).toEqual({
      order_referring: 30, fiss_attending: 30, opt_out: 75, revalidation: 60, deactivated: 60, no_digital_contact: 150, ppef: 130,
    });
  });

  it('reads every field of a fresh record', () => {
    const e = enrollmentFacts(REC, fresh(), T);
    expect(e.order_referring).toEqual({ state: 'found', as_of: daysAgo(5), value: REC.or });
    expect(e.fiss_attending).toEqual({ state: 'found', as_of: daysAgo(5), value: true });
    expect(e.opt_out).toEqual({ state: 'found', as_of: daysAgo(5), value: REC.oo });
    expect(e.revalidation.state === 'found' && e.revalidation.value).toEqual(REC.rv);
    expect(e.deactivated).toEqual({ state: 'found', as_of: daysAgo(5), value: '2026-12-01' });
    expect(e.no_digital_contact).toEqual({ state: 'found', as_of: daysAgo(5), value: true });
  });

  it('an NPI absent from a read file is none, never not checked', () => {
    const e = enrollmentFacts(undefined, fresh(), T);
    for (const k of KEYS) expect(e[k]).toEqual({ state: 'none', as_of: daysAgo(5) });
  });

  it('a file missing from the build is not checked, never none', () => {
    const e = enrollmentFacts(REC, {}, T);
    for (const k of KEYS) expect(e[k]).toEqual({ state: 'not_checked', reason: 'missing', as_of: null });
  });

  it.each(KEYS)('%s: on the limit is read, one day past is old', (k) => {
    const limit = ENROLLMENT_MAX_AGE_DAYS[k];
    expect(enrollmentFacts(REC, fresh({ [k]: S(daysAgo(limit)) }), T)[k].state).toBe('found');
    expect(enrollmentFacts(REC, fresh({ [k]: S(daysAgo(limit + 1)) }), T)[k])
      .toEqual({ state: 'not_checked', reason: 'old', as_of: daysAgo(limit + 1) });
    // An old file that does not list the NPI is still not checked, not "not listed".
    expect(enrollmentFacts(undefined, fresh({ [k]: S(daysAgo(limit + 1)) }), T)[k].state).toBe('not_checked');
  });

  it('the age is computed from the clock of each lookup', () => {
    const src = fresh({ order_referring: S('2026-12-10') });
    expect(enrollmentFacts(REC, src, Date.parse('2027-01-09T00:00:00Z')).order_referring.state).toBe('found');
    expect(enrollmentFacts(REC, src, Date.parse('2027-01-10T00:00:00Z')).order_referring.state).toBe('not_checked');
  });

  it('an unreadable or future date is undated', () => {
    const e = enrollmentFacts(REC, fresh({ opt_out: S('soon'), revalidation: S(daysAgo(-3)) }), T);
    expect(e.opt_out).toEqual({ state: 'not_checked', reason: 'undated', as_of: null });
    expect(e.revalidation).toMatchObject({ state: 'not_checked', reason: 'undated' });
  });

  it('drops malformed values rather than inventing them', () => {
    const e = enrollmentFacts({ rv: [{ due: 'someday', state: 'PA', type: 'x' }], dx: 'bad', oo: { start: 'x', end: null, order_refer: 'Y' } }, fresh(), T);
    expect(e.revalidation.state).toBe('none');
    expect(e.deactivated.state).toBe('none');
    expect(e.opt_out).toEqual({ state: 'found', as_of: daysAgo(5), value: { start: null, end: null, order_refer: null } });
  });
});

// ---- the reader carries the facts, with its own injected clock ---------------

const ENV = { R2_ACCOUNT_ID: 'acct', R2_ENRICH_BUCKET: 'bkt', R2_ENRICH_RO_KEY_ID: 'kid', R2_ENRICH_RO_SECRET: 'sec' };
const BUILD = '20261218T1719Z';
const P = `/bkt/enrichment/${BUILD}`;
const json = (o: unknown) => Buffer.from(JSON.stringify(o));
const gz = (o: unknown) => gzipSync(json(o));

describe('createEnrichmentReader: enrollment', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { spy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => spy.mockRestore());

  it('returns the facts and reads a file as old on a later clock', async () => {
    const files: Record<string, Buffer> = {
      '/bkt/enrichment/current.json': json({ build: BUILD }),
      [`${P}/manifest.json`]: json({ sources: { order_referring: S('2026-12-10'), no_digital_contact: S('2026-09-30') } }),
      [`${P}/npi/${1234567893 % 3900}.json.gz`]: gz({ '1234567893': { or: REC.or, ndc: 1 } }),
    };
    const fetch = (async (url: string | URL | Request) => {
      const v = files[new URL(String(url)).pathname];
      return v ? new Response(new Uint8Array(v), { status: 200 }) : new Response('', { status: 404 });
    }) as typeof globalThis.fetch;
    let clock = Date.parse('2026-12-15T00:00:00Z');
    const read = createEnrichmentReader({ env: ENV, fetch, now: () => clock });
    const a = await read('1234567893', []);
    if (!a.configured || !a.checked) throw new Error('expected checked');
    expect(a.enrollment.order_referring.state).toBe('found');
    expect(a.enrollment.no_digital_contact.state).toBe('found');
    expect(a.enrollment.opt_out).toEqual({ state: 'not_checked', reason: 'missing', as_of: null });
    clock = Date.parse('2027-01-20T00:00:00Z'); // cached objects, new clock: 41 days old
    const b = await read('1234567893', []);
    if (!b.configured || !b.checked) throw new Error('expected checked');
    expect(b.enrollment.order_referring).toEqual({ state: 'not_checked', reason: 'old', as_of: '2026-12-10' });
    expect(b.enrollment.no_digital_contact.state).toBe('found');
  });
});

// ---- the page's words ------------------------------------------------------------

const here = { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: null, fax: null };
const tax = { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' };
const lookup = (rec: Record<string, unknown> | undefined, sources = fresh()): EnrichmentLookup => ({
  configured: true, checked: true, build: 'b', sources, hospitals: [], medicare: null, hospital_facts: [], areas: {},
  enrollment: enrollmentFacts(rec, sources, T),
});
const NPPES_NONE: NppesDetail = { checked: true, found: false, fetched_at: NOW, page_url: 'x' };
const person = (e: EnrichmentLookup, nppesOver?: NppesDetail) =>
  buildProfile(cmsPerson(), {
    fetchNppes: async () => nppesOver ?? nppes({ credential: 'MD', primary_taxonomy: tax, practice_location: here }),
    lookupEnrichment: async () => e,
  });
const org = (e: EnrichmentLookup) => buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg(), lookupEnrichment: async () => e });
const viewOf = async (p: Awaited<ReturnType<typeof person>>) => enrichmentView(p, buildProfileView(p))!;

describe('Medicare enrollment section', () => {
  it('dates and quarters read plainly', () => {
    expect(dayDate('2026-12-01')).toBe('December 1, 2026');
    expect(quarterOf('2026-09-30')).toBe('Q3 2026');
  });

  it('individual: four rows in the spec wording', async () => {
    const s = (await viewOf(await person(lookup(REC)))).enrollment;
    expect(s.state).toBe('found');
    expect(s.rows!.map((r) => r.label)).toEqual(['Ordering and referring', 'Attending or rendering on institutional claims', 'Opt-out', 'Revalidation']);
    const [or, ar, oo, rv] = s.rows!;
    expect(or.value).toBe(`May order or refer Part B services and home health, per Medicare's Order and Referring file dated ${dayDate(daysAgo(5))}.`);
    expect(ar.value).toContain("On Medicare's attending and rendering list dated");
    expect(oo.value).toBe(`Opted out of Medicare from January 1, 2026 to January 1, 2028; may still order and refer: yes (Medicare's opt-out list, entries updated through ${dayDate(daysAgo(5))}).`);
    expect(rv.items).toEqual([
      'Due May 31, 2027 for the PA enrollment (Non-DME Part B).',
      'Enrolled, with no due date listed: NJ (DME). CMS sets a due date only within six months, so none is listed yet.',
      `Per Medicare's revalidation due date list dated ${dayDate(daysAgo(5))}.`,
    ]);
    expect(s.source).toContain('CMS Order and Referring');
    expect(s.source).toContain('Matched by NPI only.');
  });

  it('none: not on each file, with its date', async () => {
    const [or, ar, oo, rv] = (await viewOf(await person(lookup(undefined)))).enrollment.rows!;
    const d = dayDate(daysAgo(5));
    expect(or.value).toBe(`Not on Medicare's Order and Referring file dated ${d}: Medicare does not list this NPI as eligible to order or refer.`);
    expect(ar.value).toBe(`Not on Medicare's attending and rendering list dated ${d}.`);
    expect(oo.value).toBe(`Not on Medicare's opt-out list (entries updated through ${d}).`);
    expect(rv.value).toBe(`Not on Medicare's revalidation due date list dated ${d}.`);
  });

  it('an old file says so and is never "not on" it', async () => {
    const sources = fresh({ order_referring: S('2026-10-01'), opt_out: S('2026-09-01') });
    const [or, , oo] = (await viewOf(await person(lookup(undefined, sources)))).enrollment.rows!;
    expect(or.value).toBe("Our copy of Medicare's Order and Referring file is from October 1, 2026, too old to rely on.");
    expect(oo.value).toBe("Our copy of Medicare's opt-out list is from September 1, 2026, too old to rely on.");
  });

  it('a build with none of the files says so once', async () => {
    const s = (await viewOf(await person(lookup(REC, {} as never)))).enrollment;
    expect(s.state).toBe('not_checked');
    expect(s.rows).toBeUndefined();
    expect(s.lines).toEqual(["Medicare's enrollment files could not be read just now."]);
  });

  it('a lookup that was not read: not checked', async () => {
    const s = (await viewOf(await person({ configured: true, checked: false }))).enrollment;
    expect(s.state).toBe('not_checked');
  });

  it('all-N order and referring row is "listed, none of the five"', async () => {
    const [or] = (await viewOf(await person(lookup({ or: { b: false, d: false, h: false, p: false, s: false } })))).enrollment.rows!;
    expect(or.value).toContain('eligible to order or refer none of the five kinds it lists');
  });

  it('an ended or not-yet-started opt-out says so', async () => {
    const ended = (await viewOf(await person(lookup({ oo: { start: '2020-01-01', end: '2022-01-01', order_refer: false } })))).enrollment.rows![2];
    expect(ended.value).toContain('from January 1, 2020 to January 1, 2022, an opt-out that had ended when CMS published the list; may still order and refer: no');
    const later = (await viewOf(await person(lookup({ oo: { start: '2027-01-01', end: '2029-01-01', order_refer: true } })))).enrollment.rows![2];
    expect(later.value).toContain('an opt-out that had not started when CMS published the list');
  });

  it('a due date before the list date is said to be past', async () => {
    const rv = [{ due: '2024-07-31', state: 'PA', type: 'Part A' }];
    const row = (await viewOf(await person(lookup({ rv })))).enrollment.rows![3];
    expect(row.items![0]).toBe('Due July 31, 2024 for the PA enrollment (Part A), a date already past when CMS published the list.');
  });

  it('revalidation shows ten dated enrollments, then a count', async () => {
    const rv = Array.from({ length: 13 }, (_, i) => ({ due: `2027-01-${String(i + 10).padStart(2, '0')}`, state: 'PA', type: `T${i}` }));
    const row = (await viewOf(await person(lookup({ rv })))).enrollment.rows![3];
    expect(row.items!.length).toBe(12);
    expect(row.items![10]).toBe('And 3 more with a due date.');
  });

  it('organization: revalidation only', async () => {
    const s = (await viewOf(await org(lookup(REC)))).enrollment;
    expect(s.rows!.map((r) => r.label)).toEqual(['Revalidation']);
    expect(s.source).not.toContain('Order and Referring');
  });

  it('no forbidden word', async () => {
    const s = (await viewOf(await person(lookup(REC)))).enrollment;
    const t = s.lines.join(' ') + s.source;
    expect(t).not.toMatch(/verified|\bclear\b|\bscore|\brank|\u2014/i);
  });
});

describe('summary: the opt-out clause', () => {
  it('adds the clause with the list month', async () => {
    const p = await person(lookup(REC, fresh({ opt_out: S('2026-12-03') })));
    const first = profileSummary(p, buildProfileView(p))[0];
    expect(first).toContain(", opted out of Medicare from January 1, 2026 to January 1, 2028 per CMS's opt-out list (updated through December 2026).");
  });
  it('nothing for an opt-out that had ended or not started on the list date', async () => {
    for (const oo of [{ start: '2020-01-01', end: '2022-01-01', order_refer: true }, { start: '2027-01-01', end: '2029-01-01', order_refer: true }]) {
      const p = await person(lookup({ ...REC, oo }));
      expect(profileSummary(p, buildProfileView(p)).join(' ')).not.toContain('opted out');
    }
  });
  it('nothing when the list is old or does not list the NPI', async () => {
    for (const e of [lookup(REC, fresh({ opt_out: S('2026-09-01') })), lookup({ ...REC, oo: undefined })]) {
      const p = await person(e);
      expect(profileSummary(p, buildProfileView(p)).join(' ')).not.toContain('opted out');
    }
  });
  it('no other enrollment fact enters the summary', async () => {
    const p = await person(lookup({ ...REC, oo: undefined }));
    const t = profileSummary(p, buildProfileView(p)).join(' ');
    expect(t).not.toMatch(/order|refer|revalidat|digital contact/i);
  });
});

describe('identity: the deactivation report', () => {
  const identity = (p: Awaited<ReturnType<typeof person>>) => p.record_check.rows.find((r) => r.fact === 'identity')!;

  it('NPPES silent and a current report lists the NPI: Problem with the date', async () => {
    const r = identity(await person(lookup(REC, fresh({ deactivated: S('2026-12-14') })), NPPES_NONE));
    expect(r.verdict).toBe('problem');
    expect(r.summary).toBe('NPPES deactivated this NPI on December 1, 2026 (NPPES Deactivated NPI Report, December 2026).');
    expect(r.sources.map((s) => s.name)).toContain('NPPES Deactivated NPI Report');
    expect(r.sources.find((s) => s.name === 'NPPES Deactivated NPI Report')!.as_of).toBe('2026-12-14');
  });

  it('an old report or none: today\'s wording', async () => {
    for (const e of [lookup(REC, fresh({ deactivated: S('2026-09-01') })), lookup({ ...REC, dx: undefined }), { configured: true, checked: false } as EnrichmentLookup]) {
      const r = identity(await person(e, NPPES_NONE));
      expect(r.summary).toBe('This NPI is not in NPPES, or it has been deactivated.');
    }
  });

  it('NPPES returns an active record: the report is not used', async () => {
    const r = identity(await person(lookup(REC)));
    expect(r.summary).not.toContain('Deactivated NPI Report');
  });

  it('NPPES unread: the report does not stand in for it', async () => {
    const r = identity(await person(lookup(REC), { checked: false, fetched_at: NOW, page_url: '' }));
    expect(r.verdict).toBe('not_checked');
  });
});

describe('digital contact', () => {
  it('found: the line names the quarter', async () => {
    const p = await person(lookup(REC, fresh({ no_digital_contact: S('2026-09-30') })));
    expect(digitalContact(p)).toEqual({
      both: false,
      line: 'CMS lists this NPI on its public report of providers with no digital contact information in NPPES (Q3 2026).',
    });
  });
  it('both: a Direct address on the page and the NPI on the list', async () => {
    const p = await person(lookup(REC));
    const withDirect = { ...p, direct_addresses: [{ address: 'a@direct.example', organization: null, organization_npi: null, active: true }] } as typeof p;
    const d = digitalContact(withDirect)!;
    expect(d.both).toBe(true);
    expect(d.line).toContain("the report is CMS's reading of NPPES alone");
    expect(d.line).toContain('a Direct address or FHIR endpoint linked to this NPI from other sources');
  });
  it('both: an inactive Direct address alone does not count', async () => {
    const p = await person(lookup(REC));
    const inactive = { ...p, direct_addresses: [{ address: 'a@direct.example', organization: null, organization_npi: null, active: false }] } as typeof p;
    const d = digitalContact(inactive)!;
    expect(d.both).toBe(false);
    expect(d.line).not.toContain('from other sources');
  });
  it('both: an endpoint alone, from any source, is worded without naming the CMS directory', async () => {
    const p = await person(lookup(REC));
    const withEndpoint = { ...p, endpoints: [{ url: 'https://fhir.example/r4', tier: 'inferred', source: 'vendor_file' }] } as unknown as typeof p;
    const d = digitalContact(withEndpoint)!;
    expect(d.both).toBe(true);
    expect(d.line).not.toContain('from the CMS directory');
  });
  it('none, old or unread: nothing', async () => {
    expect(digitalContact(await person(lookup({ ...REC, ndc: undefined })))).toBeNull();
    expect(digitalContact(await person(lookup(REC, fresh({ no_digital_contact: S('2026-06-30') }))))).toBeNull();
    expect(digitalContact(await person({ configured: true, checked: false }))).toBeNull();
  });
});
