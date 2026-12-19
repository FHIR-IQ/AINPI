import { describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'zlib';
import { render } from '@testing-library/react';
import ProviderRecordView, { sourcesFor } from '@/components/provider/ProviderRecordView';
import { buildProfileView } from '@/lib/provider-view';
import { candidateTaxonomies, PARITY_GAPS } from '@/lib/provider-profile';
import {
  createEnrichmentReader, crosswalkAnswer, enrollmentFacts, CROSSWALK_MAX_AGE_DAYS, CROSSWALK_READ_MS, ENROLLMENT_MAX_AGE_DAYS,
  type CrosswalkAnswer, type EnrichmentLookup, type EnrichmentSource,
} from '@/lib/provider-enrichment';
import { ENROLLMENT_FILES } from '@/lib/enrollment-answer';
import { buildProfile, cmsOrg, cmsPerson, nppes, nppesOrg, NOW } from '../profile-fixtures';

// NOW is 2026-12-15T12:00Z.
const T = Date.parse(NOW);
const S = (as_of: string): EnrichmentSource => ({ as_of, rows: 1, url: 'https://x.test/file.csv' });
const XW = { '207RC0000X': [['06', 'Physician/Cardiovascular Disease (Cardiology)'], ['11', 'Physician/Internal Medicine']], '207Q00000X': [['08', 'Physician/Family Practice']] };
// The manifest's PPEF type table; a shard's `pt` holds indexes into it.
const TYPES = [['14-08', 'PRACTITIONER - FAMILY PRACTICE'], ['33-08', 'ORDER AND REFERRING ONLY - FAMILY PRACTICE'], ['12-70', 'PART B SUPPLIER - CLINIC/GROUP PRACTICE']];
const PT = [0, 1];

function lookup(o: { rec?: Record<string, unknown>; ppef?: string | null; crosswalk?: CrosswalkAnswer }): EnrichmentLookup {
  const sources = o.ppef === null ? {} : { ppef: S(o.ppef ?? '2026-09-29') };
  return {
    configured: true, checked: true, build: 'b', sources, hospitals: [], medicare: null, hospital_facts: [], areas: {},
    enrollment: enrollmentFacts(o.rec, sources, T, TYPES),
    ...(o.crosswalk ? { crosswalk: o.crosswalk } : {}),
  };
}
const checked = (codes: string[]) => crosswalkAnswer(XW, { taxonomy_crosswalk: S('2026-08-01') }, codes, T);
const cardiology = { code: '207RC0000X', desc: 'Cardiovascular Disease', state: 'PA' };
const person = (e: EnrichmentLookup) =>
  buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ primary_taxonomy: cardiology }), lookupEnrichment: async () => e });
const rowOf = (rows: { label: string }[], label: string) => rows.find((r) => r.label === label) as { label: string; items: string[]; empty: string; note: string | null } | undefined;

describe('crosswalkAnswer', () => {
  it('maps each code asked for, an unlisted one to an empty list, and skips what is not a taxonomy code', () => {
    const x = checked(['207rc0000x', '207RC0000X', '363L00000X', '06']);
    expect(x).toEqual({
      state: 'checked', as_of: '2026-08-01', url: 'https://x.test/file.csv',
      by_taxonomy: {
        '207RC0000X': [{ code: '06', desc: 'Physician/Cardiovascular Disease (Cardiology)' }, { code: '11', desc: 'Physician/Internal Medicine' }],
        '363L00000X': [],
      },
    });
  });
  it('is not checked when the build has no copy, the copy is old or undated, or the file was not read', () => {
    expect(crosswalkAnswer(XW, {}, ['207Q00000X'], T)).toEqual({ state: 'not_checked', reason: 'missing', as_of: null });
    const old = new Date(T - (CROSSWALK_MAX_AGE_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
    expect(crosswalkAnswer(XW, { taxonomy_crosswalk: S(old) }, ['207Q00000X'], T)).toMatchObject({ state: 'not_checked', reason: 'old', as_of: old });
    expect(crosswalkAnswer(XW, { taxonomy_crosswalk: S('2027-01-01') }, ['207Q00000X'], T)).toMatchObject({ state: 'not_checked', reason: 'undated' });
    expect(crosswalkAnswer(null, { taxonomy_crosswalk: S('2026-08-01') }, ['207Q00000X'], T)).toMatchObject({ state: 'not_checked', reason: 'unread' });
    expect(CROSSWALK_MAX_AGE_DAYS).toBe(400);
  });
});

describe('PPEF in the enrollment facts', () => {
  it('found, none, old after 160 days, and missing from a build that predates it', () => {
    expect(enrollmentFacts({ pt: PT }, { ppef: S('2026-09-29') }, T, TYPES).ppef).toEqual({
      state: 'found', as_of: '2026-09-29',
      value: [{ code: '14-08', desc: 'PRACTITIONER - FAMILY PRACTICE' }, { code: '33-08', desc: 'ORDER AND REFERRING ONLY - FAMILY PRACTICE' }],
    });
    expect(enrollmentFacts({}, { ppef: S('2026-09-29') }, T, TYPES).ppef).toEqual({ state: 'none', as_of: '2026-09-29' });
    expect(ENROLLMENT_MAX_AGE_DAYS.ppef).toBe(160);
    expect(enrollmentFacts({ pt: PT }, { ppef: S('2026-07-08') }, T, TYPES).ppef).toMatchObject({ state: 'found' }); // 160 days
    expect(enrollmentFacts({ pt: PT }, { ppef: S('2026-07-07') }, T, TYPES).ppef).toMatchObject({ state: 'not_checked', reason: 'old' });
    expect(enrollmentFacts({ pt: PT }, {}, T, TYPES).ppef).toEqual({ state: 'not_checked', reason: 'missing', as_of: null });
  });
  it('an index the type table cannot answer is not checked, never not listed', () => {
    const src = { ppef: S('2026-09-29') };
    // The build carries the file, so this is unread, never 'missing' (not in the build).
    const unread = { state: 'not_checked', reason: 'unread', as_of: '2026-09-29' };
    for (const types of [undefined, 'junk', [['14-08', 'X'], [5]], [['14-08', 'X']]]) {
      expect(enrollmentFacts({ pt: [0, 1] }, src, T, types).ppef).toEqual(unread);
    }
    // A malformed entry, or the old pair form, cannot be read either: never "not in the file".
    for (const pt of [['x'], [[0]], [], [-1], [0.5], 'junk', [['14-08', 'PRACTITIONER - FAMILY PRACTICE']]]) {
      expect(enrollmentFacts({ pt }, src, T, TYPES).ppef).toEqual(unread);
    }
    // An NPI with no entry needs no table.
    expect(enrollmentFacts({}, src, T).ppef).toEqual({ state: 'none', as_of: '2026-09-29' });
  });
  it('is not one of the six files roster verification and the MCP tool answer for', () => {
    expect(ENROLLMENT_FILES).not.toContain('ppef');
    expect(ENROLLMENT_FILES).toHaveLength(6);
  });
});

describe('the reader and the crosswalk file', () => {
  const ENV = { R2_ACCOUNT_ID: 'acct', R2_ENRICH_BUCKET: 'bkt', R2_ENRICH_RO_KEY_ID: 'kid', R2_ENRICH_RO_SECRET: 'sec' };
  const NPI = '1234567893';
  const P = '/bkt/enrichment/B1';
  const gz = (o: unknown) => gzipSync(Buffer.from(JSON.stringify(o)));
  const files = (sources: Record<string, EnrichmentSource>, xw: Buffer | number) => ({
    '/bkt/enrichment/current.json': Buffer.from(JSON.stringify({ build: 'B1' })),
    [`${P}/manifest.json`]: Buffer.from(JSON.stringify({ sources, ppef_types: TYPES })),
    [`${P}/npi/${Number(NPI) % 3900}.json.gz`]: gz({ [NPI]: { pt: PT } }),
    [`${P}/taxonomy-medicare.json.gz`]: xw,
  });
  function fake(f: Record<string, Buffer | number>) {
    const calls: string[] = [];
    const fn = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      const v = f[path];
      if (v === undefined || typeof v === 'number') return new Response('', { status: typeof v === 'number' ? v : 404 });
      return new Response(new Uint8Array(v), { status: 200 });
    });
    return { fn: fn as unknown as typeof fetch, calls };
  }
  const now = () => T;

  it('reads it for the codes named, beside the shard', async () => {
    const { fn, calls } = fake(files({ ppef: S('2026-09-29'), taxonomy_crosswalk: S('2026-08-01') }, gz(XW)));
    const r = await createEnrichmentReader({ env: ENV, fetch: fn, now })(NPI, [], ['207Q00000X']);
    if (!r.configured || !r.checked) throw new Error('unchecked');
    expect(r.crosswalk).toMatchObject({ state: 'checked', by_taxonomy: { '207Q00000X': [{ code: '08', desc: 'Physician/Family Practice' }] } });
    expect(r.enrollment.ppef).toMatchObject({ state: 'found', value: [{ code: '14-08' }, { code: '33-08' }] });
    expect(calls).toContain(`${P}/taxonomy-medicare.json.gz`);
    // The type table is for reading shards and never goes out with the profile.
    expect(JSON.stringify(r.sources)).not.toContain('PRACTITIONER');
    expect(Object.keys(r.sources.ppef!).sort()).toEqual(['as_of', 'rows', 'url']);
  });

  it('a failed crosswalk read is not checked for the crosswalk alone', async () => {
    const { fn } = fake(files({ ppef: S('2026-09-29'), taxonomy_crosswalk: S('2026-08-01') }, 500));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await createEnrichmentReader({ env: ENV, fetch: fn, now })(NPI, [], ['207Q00000X']);
    if (!r.configured || !r.checked) throw new Error('the rest of the lookup must stand');
    expect(r.crosswalk).toEqual({ state: 'not_checked', reason: 'unread', as_of: '2026-08-01' });
    expect(r.enrollment.ppef.state).toBe('found');
  });

  it('a slow crosswalk read is not checked for the crosswalk alone, within its own limit', async () => {
    const { fn: base } = fake(files({ ppef: S('2026-09-29'), taxonomy_crosswalk: S('2026-08-01') }, gz(XW)));
    const slow = (async (url: string | URL | Request) => {
      if (String(url).includes('taxonomy-medicare')) await new Promise((r) => setTimeout(r, CROSSWALK_READ_MS + 300));
      return base(url);
    }) as typeof fetch;
    const started = Date.now();
    const r = await createEnrichmentReader({ env: ENV, fetch: slow, now })(NPI, [], ['207Q00000X']);
    if (!r.configured || !r.checked) throw new Error('the rest of the lookup must stand');
    expect(r.crosswalk).toEqual({ state: 'not_checked', reason: 'unread', as_of: '2026-08-01' });
    expect(r.enrollment.ppef.state).toBe('found');
    expect(Date.now() - started).toBeLessThan(CROSSWALK_READ_MS + 250);
  }, 10_000);

  it('never fetches it when the manifest has no current copy, or no code is named', async () => {
    for (const [sources, codes, state] of [
      [{}, ['207Q00000X'], 'not_checked'],
      [{ taxonomy_crosswalk: S('2025-01-01') }, ['207Q00000X'], 'not_checked'],
      // A current copy and nothing to look up: answered, with no entry, and no read.
      [{ taxonomy_crosswalk: S('2026-08-01') }, [], 'checked'],
    ] as [Record<string, EnrichmentSource>, string[], string][]) {
      const { fn, calls } = fake(files(sources, gz(XW)));
      const r = await createEnrichmentReader({ env: ENV, fetch: fn, now })(NPI, [], codes);
      if (!r.configured || !r.checked) throw new Error('unchecked');
      expect(r.crosswalk?.state).toBe(state);
      expect(calls).not.toContain(`${P}/taxonomy-medicare.json.gz`);
    }
  });
});

describe('candidateTaxonomies', () => {
  it('takes the CMS qualifications and role specialties, NPPES and the newest digest row', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ primary_taxonomy: cardiology }) });
    const codes = candidateTaxonomies(p.cms, p.nppes, { checked: true, rows: [{ taxonomy_codes: ['363L00000X', 'junk'] } as never] });
    expect(codes).toContain('207RC0000X');
    expect(codes).toContain('363L00000X');
    expect(codes).not.toContain('junk');
  });
});

describe('Medicare codes in Details on the record', () => {
  it('a person: the crosswalk code labelled as derived, and the PPEF type as the file lists it', async () => {
    const v = buildProfileView(await person(lookup({ rec: { pt: PT }, crosswalk: checked(['207RC0000X']) })));
    const derived = rowOf(v.details, 'Medicare specialty code')!;
    expect(derived.items).toEqual([
      "06 Physician/Cardiovascular Disease (Cardiology), from CMS's taxonomy crosswalk for taxonomy 207RC0000X",
      "11 Physician/Internal Medicine, from CMS's taxonomy crosswalk for taxonomy 207RC0000X",
    ]);
    expect(derived.note).toBe("Derived by AINPI from the taxonomy codes listed, through CMS's taxonomy crosswalk of 2026-08-01; not read from this provider's record. Each code and description is printed as the crosswalk gives it, without its footnote markers.");
    expect(derived.items.join(' ')).not.toMatch(/\b14-0/); // the crosswalk carries no provider-type prefix
    expect(rowOf(v.details, 'Medicare enrolled type')!.items).toEqual([
      "14-08 PRACTITIONER - FAMILY PRACTICE, as CMS's enrollment file of 2026-09-29 lists it",
      "33-08 ORDER AND REFERRING ONLY - FAMILY PRACTICE, as CMS's enrollment file of 2026-09-29 lists it",
    ]);
    const ids = v.details.map((r) => r.label);
    expect(ids.indexOf('Medicare specialty code')).toBe(ids.indexOf('Medicare specialty') + 1);
    expect(ids.indexOf('Medicare enrolled type')).toBe(ids.indexOf('Medicare specialty code') + 1);
  });

  it('a person: not listed, not mapped, old, and not read are each said', async () => {
    const none = buildProfileView(await person(lookup({ rec: {}, crosswalk: checked(['207RC0000X']) })));
    expect(rowOf(none.details, 'Medicare enrolled type')!.empty).toBe("Not in CMS's enrollment file of 2026-09-29");
    const unmapped = buildProfileView(await person(lookup({ rec: {}, crosswalk: crosswalkAnswer({}, { taxonomy_crosswalk: S('2026-08-01') }, ['207RC0000X'], T) })));
    expect(rowOf(unmapped.details, 'Medicare specialty code')).toMatchObject({ items: [], empty: "CMS's crosswalk maps none of the taxonomy codes listed" });
    // A listed code the lookup never asked about is not checked, never "maps none".
    const unasked = buildProfileView(await person(lookup({ rec: {}, crosswalk: checked([]) })));
    expect(rowOf(unasked.details, 'Medicare specialty code')).toMatchObject({ items: [], empty: 'Could not be read just now' });
    const old = buildProfileView(await person(lookup({ rec: { pt: PT }, ppef: '2026-07-01' })));
    expect(rowOf(old.details, 'Medicare enrolled type')).toMatchObject({
      items: [], empty: "Not checked: AINPI's copy of CMS's enrollment file is dated 2026-07-01, and a copy more than 160 days old is not relied on",
    });
    // A build without the files says so; a lookup without a crosswalk answer and a failed read: never "not listed".
    const NOT_IN_BUILD = "Not checked: AINPI's current build does not carry this file yet";
    const missing = buildProfileView(await person(lookup({ rec: { pt: PT }, ppef: null, crosswalk: crosswalkAnswer({}, {}, ['207RC0000X'], T) })));
    expect(rowOf(missing.details, 'Medicare enrolled type')!.empty).toBe(NOT_IN_BUILD);
    expect(rowOf(missing.details, 'Medicare specialty code')!.empty).toBe(NOT_IN_BUILD);
    const failed = buildProfileView(await person({ configured: true, checked: false } as EnrichmentLookup));
    expect(rowOf(failed.details, 'Medicare enrolled type')!.empty).toBe('Could not be read just now');
    expect(rowOf(failed.details, 'Medicare specialty code')!.empty).toBe('Could not be read just now');
    // A build that carries PPEF but whose entry for this NPI cannot be read: never "does not carry this file".
    const bad = buildProfileView(await person(lookup({ rec: { pt: [9] } })));
    expect(rowOf(bad.details, 'Medicare enrolled type')!.empty).toBe('Could not be read just now');
  });

  it('the sources list uses the same words for a build without PPEF or the crosswalk', async () => {
    const NOT_IN_BUILD = "Not checked: AINPI's current build does not carry this file yet";
    const asOf = (p: Awaited<ReturnType<typeof person>>) => Object.fromEntries(sourcesFor(p).map((s) => [s.name, s.asOf]));
    const missing = asOf(await person(lookup({ rec: { pt: PT }, ppef: null, crosswalk: crosswalkAnswer({}, {}, ['207RC0000X'], T) })));
    expect(missing['CMS Medicare Fee-For-Service Public Provider Enrollment']).toBe(NOT_IN_BUILD);
    expect(missing['CMS Medicare Provider and Supplier Taxonomy Crosswalk']).toBe(NOT_IN_BUILD);
    // A failed crosswalk read, or an unreadable PPEF entry, still says it could not be read.
    const unread = asOf(await person(lookup({ rec: { pt: [9] }, crosswalk: crosswalkAnswer(null, { taxonomy_crosswalk: S('2026-08-01') }, ['207RC0000X'], T) })));
    expect(unread['CMS Medicare Fee-For-Service Public Provider Enrollment']).toBe('Could not be read');
    expect(unread['CMS Medicare Provider and Supplier Taxonomy Crosswalk']).toBe('Could not be read');
  });

  it('an organization: the PPEF provider type, per the enrollment file', async () => {
    const p = await buildProfile(cmsOrg(), {
      fetchNppes: async () => nppesOrg(),
      lookupEnrichment: async () => lookup({ rec: { pt: [2] } }),
    });
    const v = buildProfileView(p);
    expect(rowOf(v.details, 'Medicare provider type')!.items).toEqual(["12-70 PART B SUPPLIER - CLINIC/GROUP PRACTICE, per CMS's enrollment file of 2026-09-29"]);
    expect(rowOf(v.details, 'Medicare specialty code')).toBeUndefined();
    const { container } = render(<ProviderRecordView profile={p} />);
    expect(container.textContent).toContain("12-70 PART B SUPPLIER - CLINIC/GROUP PRACTICE, per CMS's enrollment file of 2026-09-29");
  });

  it('nothing is added where the enrichment store is not set up', async () => {
    const v = buildProfileView(await buildProfile(cmsPerson()));
    for (const l of ['Medicare specialty code', 'Medicare enrolled type', 'Medicare provider type']) expect(rowOf(v.details, l)).toBeUndefined();
  });

  it('the two gap lines are gone', () => {
    const all = [...PARITY_GAPS.individual, ...PARITY_GAPS.organization].join('\n');
    expect(all).not.toMatch(/^Medicare specialty codes:|^Supplier type/m);
  });
});
