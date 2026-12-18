import { describe, expect, it } from 'vitest';
import { profileSummary } from '@/lib/profile-summary';
import { buildProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { CheckRow, Fact, Verdict } from '@/lib/record-check';
import { FACT_LABEL } from '@/components/provider/RecordCheckTable';
import { buildProfile, cmsPerson, cmsOrg, nppes, nppesOrg, lists, exclusionHit, place, role, refs, screenDown, ORG } from '../profile-fixtures';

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
  });

  it('only unchecked rows, no Problem or Review', async () => {
    const { p: base, v } = await individual();
    const p = allOk(base);
    const q = withRows(p, [['name', 'not_checked'], ['specialty', 'not_checked'], ['license', 'not_checked']]);
    const s = profileSummary(q, v);
    expect(s[s.length - 1]).toMatch(/^\d fact(s)? could not be checked just now: /);
    expect(s[s.length - 1]).toMatch(/and \d more\.$/);
    expect(profileSummary(withRows(p, [['name', 'not_checked']]), v).pop()).toBe('1 fact could not be checked just now: name.');
  });

  it('no specialty, no place: sentence 1 left out', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    const v = buildProfileView(p);
    const s = profileSummary(p, v);
    expect(s[0]).toBe(rowOf(p, 'identity').summary);
    expect(s.length).toBeGreaterThanOrEqual(2);
  });

  it('organization', async () => {
    const withPlace = await buildProfile(cmsOrg({}, { type: [{ coding: [{ display: 'Healthcare Provider' }] }] }), {
      fetchNppes: async () => nppesOrg({ practice_location: here }),
    });
    const v = buildProfileView(withPlace);
    expect(v.header.organization_type).toBe('Healthcare Provider');
    const s = profileSummary(withPlace, v);
    expect(s[0]).toBe(`Healthcare Provider organization in Testville, PA, per ${v.header.place_source}.`);
    expect(s.length).toBeLessThanOrEqual(4);

    const noType = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg({ practice_location: here }) });
    expect(profileSummary(noType, buildProfileView(noType))[0]).toMatch(/^Organization in Testville, PA, per /);

    const noPlace = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg() });
    const sn = profileSummary(noPlace, buildProfileView(noPlace));
    expect(sn[0]).toBe(rowOf(noPlace, 'identity').summary);
    expect(sn.length).toBeLessThanOrEqual(4);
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
