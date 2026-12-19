import { describe, expect, it } from 'vitest';
import { profileSummary } from '@/lib/profile-summary';
import { buildProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { CheckRow, Fact, Verdict } from '@/lib/record-check';
import { FACT_LABEL } from '@/lib/record-check-labels';
import { whole, buildProfile, digest, digestRow, cmsPerson, cmsOrg, nppes, nppesOrg, lists, exclusionHit, place, role, refs, screenDown, ORG } from '../profile-fixtures';

const tax = { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' };
const here = { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: null, fax: null };
const goodNppes = () => nppes({ credential: 'MD', primary_taxonomy: tax, practice_location: here });
const down = { checked: false as const, fetched_at: '2026-12-15T12:00:00.000Z', reason: 'timeout' as const };

async function individual(over: Parameters<typeof buildProfile>[1] = {}) {
  const p = await buildProfile(cmsPerson(), { fetchNppes: async () => goodNppes(), ...over });
  return { p, v: buildProfileView(p) };
}
const withRows = (p: ProviderProfile, verdicts: [Fact, Verdict][]): ProviderProfile => ({
  ...p,
  record_check: {
    ...p.record_check,
    rows: p.record_check.rows.map((r) => {
      const hit = verdicts.find(([f]) => f === r.fact);
      return hit ? { ...r, verdict: hit[1] } : r;
    }),
  },
});
const allOk = (p: ProviderProfile): ProviderProfile => ({
  ...p,
  record_check: { ...p.record_check, rows: p.record_check.rows.map((r) => ({ ...r, verdict: 'ok' as const })) },
});
const rowOf = (p: ProviderProfile, f: Fact): CheckRow => p.record_check.rows.find((r) => r.fact === f)!;
const CLEAN = 'No fact on the record check has a problem or needs review.';
const FORBIDDEN = /verified|accurate|confirmed|good standing|score/i;

const fixtures: Record<string, () => Promise<string[]>> = {};
const reg = (name: string, f: () => Promise<{ p: ProviderProfile }>) => {
  fixtures[name] = async () => {
    const { p } = await f();
    return profileSummary(p, buildProfileView(p));
  };
};

describe('profileSummary', () => {
  it('individual, all OK', async () => {
    const { p: base, v } = await individual();
    const p = allOk(base);
    const s = profileSummary(p, v);
    expect(v.header.specialty).toBeTruthy();
    expect(s[0]).toBe(`${v.header.specialty} practicing in Testville, PA, per ${v.header.place_source}.`);
    expect(s[1]).toBe(rowOf(p, 'identity').summary);
    expect(s[2]).toBe(rowOf(p, 'exclusions').summary);
    expect(s[3]).toBe('No fact on the record check has a problem or needs review.');
    expect(s.length).toBe(4);
  });

  it('excluded: LEIE hit', async () => {
    const { p, v } = await individual({ lookupExclusions: async () => lists([exclusionHit('leie')]) });
    const s = profileSummary(p, v);
    expect(s).toContain(rowOf(p, 'exclusions').summary.replace(/\.?$/, '.'));
    const n = p.record_check.rows.filter((r) => r.verdict === 'problem').length;
    expect(n).toBeGreaterThan(0);
    expect(s[s.length - 1].startsWith(n === 1 ? '1 fact has a problem:' : `${n} facts have a problem:`)).toBe(true);
    expect(s.length).toBeLessThanOrEqual(4);
  });

  it('review rows: three Review rows', async () => {
    const { p, v } = await individual();
    const q = withRows(p, [['name', 'review'], ['specialty', 'review'], ['license', 'review']]);
    const rows = q.record_check.rows.filter((r) => r.verdict === 'review');
    const [a, b] = rows;
    const s = profileSummary(q, v);
    expect(rows.length).toBe(3);
    expect(s[s.length - 1]).toContain(`3 facts need review: ${FACT_LABEL[a.fact].toLowerCase()}, ${FACT_LABEL[b.fact].toLowerCase()} and 1 more.`);
  });

  it('problems and review share one sentence, problems first', async () => {
    const { p, v } = await individual();
    const q = withRows(p, [['license', 'problem'], ['specialty', 'review'], ['name', 'review']]);
    const s = profileSummary(q, v);
    expect(s[s.length - 1]).toBe('1 fact has a problem: license; 2 facts need review: name and specialty.');
    expect(s.length).toBeLessThanOrEqual(4);
  });

  it('two problems use the plural', async () => {
    const { p, v } = await individual();
    const q = withRows(p, [['license', 'problem'], ['name', 'problem'], ['specialty', 'ok']]);
    const s = profileSummary(q, v);
    expect(s[s.length - 1]).toBe('2 facts have a problem: name and license.');
  });

  it('all not checked', async () => {
    const p = await buildProfile(down, { fetchNppes: async () => ({ ...down, page_url: 'x' }), lookupExclusions: async () => ({ checked: false }) as never });
    const v = buildProfileView(p);
    const s = profileSummary(p, v);
    expect(s[0]).toBe(rowOf(p, 'identity').summary);
    expect(s[1]).toBe(rowOf(p, 'exclusions').summary);
    expect(s.join(' ')).not.toMatch(/OK|no exclusion/);
    expect(s.length).toBeGreaterThanOrEqual(2);
    expect(s).not.toContain(CLEAN);
    expect(s[s.length - 1]).toContain('could not be checked: ');
  });

  it('only the exclusion lists down', async () => {
    const { p, v } = await individual({ lookupExclusions: async () => ({ checked: false }) as never });
    const s = profileSummary(p, v);
    expect(rowOf(p, 'exclusions').verdict).toBe('not_checked');
    expect(s).toContain(rowOf(p, 'exclusions').summary);
    expect(s).not.toContain(CLEAN);
    expect(s[s.length - 1]).toContain('exclusions');
  });

  it('specialty and place from different sources name both', async () => {
    const loc = place('L1', '9 Main St');
    const p = await buildProfile(
      cmsPerson({ roles: [role(ORG, { location: refs('Location', 'L1') })], locations: [loc] }, { qualification: [{ code: { coding: [{ code: '207R00000X', display: 'Internal Medicine' }] } }] }),
      { fetchNppes: async () => nppes({ primary_taxonomy: null }) },
    );
    const v = buildProfileView(p);
    expect(v.header.specialty_source).toBe('the CMS directory');
    const q = await buildProfile(
      cmsPerson({}, { qualification: [{ code: { coding: [{ code: '207R00000X', display: 'Internal Medicine' }] } }] }),
      { fetchNppes: async () => goodNppes() },
    );
    const vq = buildProfileView(q);
    expect(vq.header.specialty_source).toBe('the CMS directory');
    expect(vq.header.place_source).toBe('NPPES');
    expect(vq.header.zip).toMatch(/^\d{5}$/);
    expect(profileSummary(q, vq)[0]).toBe('Internal Medicine per the CMS directory, practicing in Testville, PA per NPPES.');
  });

  it('a mail-only address claims no place', async () => {
    const mail = { use: 'billing', type: 'postal', line: ['PO Box 1'], city: 'Mailtown', state: 'PA', postalCode: '19001' };
    const p = await buildProfile(cmsPerson({}, { address: [mail] }), { fetchNppes: async () => nppes({ primary_taxonomy: tax }) });
    const v = buildProfileView(p);
    expect(v.header.location_label).toBe('Address on the record');
    expect([v.header.city, v.header.state, v.header.place_source, v.header.zip]).toEqual([null, null, null, null]);
    expect(profileSummary(p, v)[0]).toBe(rowOf(p, 'identity').summary);
    const o = await buildProfile(cmsOrg({}, { address: [mail] }), { fetchNppes: async () => nppesOrg() });
    const vo = buildProfileView(o);
    expect(vo.header.place_source).toBeNull();
    expect(profileSummary(o, vo)[0]).toBe(rowOf(o, 'identity').summary);
  });

  it('an archived record names the release', async () => {
    const row = digestRow({
      release_date: '2026-12-10', taxonomy_codes: ['207Q00000X'],
      addresses: [{ use: 'work', type: 'physical', line: ['2 Old St'], city: 'Oldtown', state: 'pa', postal_code: '19002' }] as never,
    });
    const p = await buildProfile({ checked: true, found: false, fetched_at: '2026-12-15T12:00:00.000Z' }, { fetchNppes: async () => nppes(), ...digest(row) });
    expect(p.record_source.kind).toBe('archive');
    const v = buildProfileView(p);
    expect(v.header.place_source).toBe('the CMS directory release 2026-12-10');
    expect(v.header.specialty_source).toBe('the CMS directory release 2026-12-10');
    expect(v.header.state).toBe('PA');
    expect(profileSummary(p, v)[0]).toBe('Family Medicine practicing in Oldtown, PA, per the CMS directory release 2026-12-10.');
  });

  it('only unchecked rows, no Problem or Review', async () => {
    const { p: base, v } = await individual();
    const p = allOk(base);
    const q = withRows(p, [['name', 'not_checked'], ['specialty', 'not_checked'], ['license', 'not_checked']]);
    const s = profileSummary(q, v);
    expect(s[s.length - 1]).toMatch(/^\d fact(s)? could not be checked: /);
    expect(s[s.length - 1]).toMatch(/and \d more\.$/);
    expect(profileSummary(withRows(p, [['name', 'not_checked']]), v).pop()).toBe('1 fact could not be checked: name.');
  });

  it('no specialty, no place: sentence 1 left out', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    const v = buildProfileView(p);
    const s = profileSummary(p, v);
    expect(s[0]).toBe(rowOf(p, 'identity').summary);
    expect(s.length).toBeGreaterThanOrEqual(2);
  });

  it('organization: NPPES place with a CMS type names both sources', async () => {
    const withPlace = await buildProfile(cmsOrg({}, { type: [{ coding: [{ display: 'Healthcare Provider' }] }] }), {
      fetchNppes: async () => nppesOrg({ practice_location: here }),
    });
    const v = buildProfileView(withPlace);
    expect(v.header.organization_type).toBe('Healthcare Provider');
    expect(v.header.organization_type_source).toBe('the CMS directory');
    expect(v.header.place_source).toBe('NPPES');
    const s = profileSummary(withPlace, v);
    expect(s[0]).toBe('Healthcare Provider organization per the CMS directory, in Testville, PA per NPPES.');
    expect(s.length).toBeLessThanOrEqual(4);

    const noType = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg({ practice_location: here }) });
    expect(profileSummary(noType, buildProfileView(noType))[0]).toBe('Organization in Testville, PA, per NPPES.');

    const noPlace = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg() });
    const sn = profileSummary(noPlace, buildProfileView(noPlace));
    expect(sn[0]).toBe(rowOf(noPlace, 'identity').summary);
    expect(sn.length).toBeLessThanOrEqual(4);
  });

  it('organization: its own address in the CMS record', async () => {
    const own = { type: 'physical', use: 'work', line: ['1 Org St'], city: 'Orgtown', state: 'PA', postalCode: '19000' };
    const p = await buildProfile(cmsOrg({}, { address: [own], type: [{ coding: [{ display: 'Healthcare Provider' }] }] }), { fetchNppes: async () => nppesOrg() });
    const v = buildProfileView(p);
    expect(v.header.location_label).toBe('Address');
    expect(profileSummary(p, v)[0]).toBe('Healthcare Provider organization in Orgtown, PA, per the CMS directory.');
  });

  it('organization: a managed location is not called its address', async () => {
    const loc = place('L1', '2 Loc St', { status: 'active' });
    const p = await buildProfile(cmsOrg({ locations: whole([loc]) }, { type: [{ coding: [{ display: 'Healthcare Provider' }] }] }), { fetchNppes: async () => nppesOrg() });
    const v = buildProfileView(p);
    expect(v.header.location_label).toBe('A location it manages');
    const first = profileSummary(p, v)[0];
    expect(first).toBe('Healthcare Provider organization with a location it manages in Testville, PA, per the CMS directory.');
    expect(first).not.toMatch(/organization in /);
  });

  it('forbidden words and em dashes, across every fixture', async () => {
    reg('ok', async () => individual());
    reg('excluded', async () => individual({ lookupExclusions: async () => lists([exclusionHit('leie')]) }));
    reg('down', async () => ({ p: await buildProfile(down, { fetchNppes: async () => ({ ...down, page_url: 'x' }), lookupExclusions: async () => ({ checked: false }) as never }) }));
    reg('org', async () => ({ p: await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg({ practice_location: here }) }) }));
    reg('screenDown', async () => individual(screenDown));
    for (const [name, f] of Object.entries(fixtures)) {
      const s = await f();
      expect(s.join(' '), name).not.toMatch(FORBIDDEN);
      expect(s.join(' '), name).not.toContain('—');
      for (const x of s) expect(x.endsWith('.'), `${name}: ${x}`).toBe(true);
    }
  });

  it('header fields: place and specialty with their sources', async () => {
    const { v } = await individual();
    expect(v.header.state).toBe('PA');
    expect(v.header.city).toBe('Testville');
    expect(v.header.place_source).toBe('NPPES');
    expect(v.header.specialty_code).toBe('207Q00000X');
    expect(v.header.specialty_source).toBe('NPPES');
  });

  it('header fields: CMS place and CMS specialty', async () => {
    const loc = place('L1', '9 Main St');
    const p = await buildProfile(
      cmsPerson(
        { roles: [role(ORG, { location: refs('Location', 'L1'), specialty: [{ coding: [{ code: '207R00000X', display: 'Internal Medicine' }] }] })], locations: [loc] },
      ),
      { fetchNppes: async () => nppes() },
    );
    const v = buildProfileView(p);
    expect(v.header.place_source).toBe('the CMS directory');
    expect(v.header.state).toBe('PA');
    expect(v.header.specialty_code).toBe('207R00000X');
    expect(v.header.specialty_source).toBe('the CMS directory');
  });

  it('header fields are null together when nothing is known', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    const h = buildProfileView(p).header;
    expect([h.city, h.state, h.place_source, h.specialty_code, h.specialty_source]).toEqual([null, null, null, null, null]);
  });
});

describe('header place source', () => {
  it('is null whenever city or state is null', async () => {
    const noCity = { ...here, city: null as unknown as string };
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ primary_taxonomy: tax, practice_location: noCity }) });
    const h = buildProfileView(p).header;
    expect(h.city).toBeNull();
    expect(h.place_source).toBeNull();
  });
});

describe('profileSummary: hospital clause', () => {
  const S = (as_of = '2026-12-18') => ({ as_of, rows: 1, url: 'https://x.test' });
  const hosp = (ccn: string, known = true) => ({ known, ccn, name: 'H', city: null, state: null, type: null, ownership: null, rating: null });
  const enr = (hospitals: ReturnType<typeof hosp>[], sources: Record<string, ReturnType<typeof S>> = { facility_affiliation: S(), hospital_general: S() }) =>
    ({ configured: true, checked: true, build: 'b', sources, hospitals, medicare: null, hospital_facts: [], areas: {} }) as never;
  const base = 'Family Medicine practicing in Testville, PA, per';
  async function first(e: unknown) {
    const { p, v } = await individual({ lookupEnrichment: async () => e as never });
    return profileSummary(p, v);
  }
  it('1 hospital', async () => {
    const s = await first(enr([hosp('1')]));
    expect(s[0]).toMatch(new RegExp(`^${base} .*, affiliated with 1 hospital per Medicare's facility affiliation file \\(December 2026\\)\\.$`));
  });
  it('2 hospitals', async () => {
    const s = await first(enr([hosp('1'), hosp('2')]));
    expect(s[0]).toContain('affiliated with 2 hospitals per');
  });
  it('counts unknown CCNs as affiliations', async () => {
    const s = await first(enr([hosp('1'), hosp('2', false)]));
    expect(s[0]).toContain('affiliated with 2 hospitals per');
  });
  it('0 hospitals adds nothing', async () => {
    const s = await first(enr([]));
    expect(s.join(' ')).not.toContain('affiliated with');
  });
  it('not checked adds nothing (lookup down, or a source missing)', async () => {
    expect((await first({ configured: true, checked: false })).join(' ')).not.toContain('affiliated with');
    expect((await first(enr([hosp('1')], { facility_affiliation: S() }))).join(' ')).not.toContain('affiliated with');
  });
  it('unconfigured adds nothing', async () => {
    expect((await first({ configured: false })).join(' ')).not.toContain('affiliated with');
  });
});

describe('profileSummary: organization hospital clause', () => {
  const S = (as_of = '2026-11-05') => ({ as_of, rows: 1, url: 'https://x.test' });
  const fact = (ccn: string, o: Record<string, unknown> = {}) =>
    ({ known: true, ccn, name: 'TEST GENERAL', city: 'TESTVILLE', state: 'PA', type: 'Acute Care Hospitals', ownership: null, rating: null, owners: [], individual_owners: 0, ...o });
  const enr = (hospital_facts: ReturnType<typeof fact>[], sources: Record<string, ReturnType<typeof S>> = { hospital_ownership: S(), hospital_general: S() }) =>
    ({ configured: true, checked: true, build: 'b', sources, hospitals: [], medicare: null, hospital_facts, areas: {} }) as never;
  const own = { type: 'physical', use: 'work', line: ['1 Org St'], city: 'Orgtown', state: 'PA', postalCode: '19000' };
  async function first(e: unknown) {
    const p = await buildProfile(cmsOrg({}, { address: [own], type: [{ coding: [{ display: 'Healthcare Provider' }] }] }), {
      fetchNppes: async () => nppesOrg(),
      lookupEnrichment: async () => e as never,
    });
    return profileSummary(p, buildProfileView(p));
  }
  it('one hospital: named, with its source and month', async () => {
    expect((await first(enr([fact('010001')])))[0]).toBe(
      "Healthcare Provider organization in Orgtown, PA, per the CMS directory, enrolled in Medicare for the hospital TEST GENERAL, TESTVILLE, PA, per CMS's hospital enrollment files (November 2026).",
    );
  });
  it('several hospitals: a count', async () => {
    expect((await first(enr([fact('010001'), fact('010002')])))[0]).toContain('enrolled in Medicare for 2 hospitals, per');
  });
  it('one CCN not in Hospital General Information: a count, no name', async () => {
    const u = fact('888888', { known: false, name: null, city: null, state: null, type: null, owners: null, individual_owners: null });
    expect((await first(enr([u])))[0]).toContain('enrolled in Medicare for 1 hospital, per');
  });
  it('nothing when no hospital, a source unread, or the lookup down', async () => {
    expect((await first(enr([]))).join(' ')).not.toContain('enrolled in Medicare');
    expect((await first(enr([fact('010001')], { hospital_ownership: S() }))).join(' ')).not.toContain('enrolled in Medicare');
    expect((await first({ configured: true, checked: false })).join(' ')).not.toContain('enrolled in Medicare');
    expect((await first({ configured: false })).join(' ')).not.toContain('enrolled in Medicare');
  });
});
