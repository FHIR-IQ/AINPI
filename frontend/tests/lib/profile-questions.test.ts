import { describe, expect, it } from 'vitest';
import { commonQuestions } from '@/lib/profile-questions';
import { buildProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { Fact } from '@/lib/record-check';
import { fmtUtc } from '@/lib/format-time';
import { buildProfile, cmsPerson, cmsOrg, nppes, nppesOrg, lists, exclusionHit, digest, digestRow, NPI } from '../profile-fixtures';

const FORBIDDEN = /verified|accurate|confirmed|good standing|score/i;
const FIXED = { q: 'Does AINPI work for CMS?', a: 'No. AINPI is independent research; CMS did not make or review this page.' };
const down = { checked: false as const, fetched_at: '2026-12-15T12:00:00.000Z', reason: 'timeout' as const };

const run = (p: ProviderProfile) => commonQuestions(p, buildProfileView(p));
const rowOf = (p: ProviderProfile, f: Fact) => p.record_check.rows.find((r) => r.fact === f)!;
const dot = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);

describe('commonQuestions', () => {
  it('lists the questions in order, the fixed one last', async () => {
    const p = await buildProfile(cmsPerson({ npi: NPI } as never), { fetchNppes: async () => nppes() });
    const v = buildProfileView(p);
    const name = v.header.name;
    const qs = commonQuestions(p, v);
    expect(qs[0]).toEqual({ q: `What is ${name}'s NPI?`, a: `${name}'s NPI is ${p.npi}.` });
    expect(qs[1].q).toBe(`Is ${name} on a federal exclusion list?`);
    const ex = rowOf(p, 'exclusions');
    expect(ex.verdict).toBe('none_found');
    expect(qs[1].a).toBe(`${dot(ex.summary)} ${ex.detail}`);
    expect(qs[1].a).toContain('Only the NPI was matched');
    expect(qs[2].q).toBe(`Is ${name}'s record in the CMS directory current?`);
    expect(qs[3]).toEqual({
      q: 'How can the record be corrected?',
      a: 'The section "What to fix and where" on this page lists each fact that needs a fix and the place to fix it.',
    });
    expect(qs[qs.length - 1]).toEqual(FIXED);
    expect(qs.length).toBeLessThanOrEqual(6);
  });

  it('live record: identity summary plus the fetch time', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    expect(p.record_source.kind).toBe('live');
    const a = run(p).find((x) => x.q.includes('current?'))!.a;
    const at = (p.record_source as { fetched_at: string }).fetched_at;
    expect(a).toBe(`${dot(rowOf(p, 'identity').summary)} This page shows the record CMS served live at ${fmtUtc(at)}.`);
  });

  it('archive record names the release', async () => {
    const row = digestRow({ release_date: '2026-12-10', taxonomy_codes: ['207Q00000X'] });
    const p = await buildProfile({ checked: true, found: false, fetched_at: '2026-12-15T12:00:00.000Z' }, { fetchNppes: async () => nppes(), ...digest(row) });
    expect(p.record_source.kind).toBe('archive');
    const a = run(p).find((x) => x.q.includes('current?'))!.a;
    expect(a).toBe(`${dot(rowOf(p, 'identity').summary)} CMS could not serve a current record, so this page shows its archived release 2026-12-10.`);
  });

  it('no record: identity summary only', async () => {
    const p = await buildProfile(down, { fetchNppes: async () => nppes() });
    expect(p.record_source.kind).toBe('none');
    const a = run(p).find((x) => x.q.includes('current?'))!.a;
    expect(a).toBe(dot(rowOf(p, 'identity').summary));
  });

  it('the reachable question uses the reachable row', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    const q = run(p).find((x) => x.q.startsWith('Can software reach'))!;
    expect(q.a).toBe(dot(rowOf(p, 'reachable').summary));
  });

  it('leaves out a question whose row is missing', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    const cut = (f: Fact): ProviderProfile => ({ ...p, record_check: { ...p.record_check, rows: p.record_check.rows.filter((r) => r.fact !== f) } });
    expect(run(cut('exclusions')).some((x) => x.q.includes('exclusion list'))).toBe(false);
    expect(run(cut('identity')).some((x) => x.q.includes('current?'))).toBe(false);
    expect(run(cut('reachable')).some((x) => x.q.startsWith('Can software reach'))).toBe(false);
    expect(run(cut('reachable'))[run(cut('reachable')).length - 1]).toEqual(FIXED);
  });

  it('uses "this provider" and "this organization" for a fallback name', async () => {
    const p = await buildProfile(down, { fetchNppes: async () => ({ ...down, page_url: 'x' }) });
    const v = buildProfileView(p);
    expect(v.header.name).toBe(`NPI ${p.npi}`);
    const qs = commonQuestions(p, v);
    expect(qs[0]).toEqual({ q: "What is this provider's NPI?", a: `This provider's NPI is ${p.npi}.` });
    expect(qs.some((x) => x.q.includes('NPI NPI'))).toBe(false);
  });

  it('uses "this organization" for an organization with no name', async () => {
    const p = await buildProfile(cmsOrg({}, { name: undefined }), { fetchNppes: async () => nppesOrg({ organization_name: null }) });
    const v = buildProfileView(p);
    expect(v.header.name).toBe(`NPI ${p.npi}`);
    const qs = commonQuestions(p, v);
    expect(qs[0]).toEqual({ q: "What is this organization's NPI?", a: `This organization's NPI is ${p.npi}.` });
    expect(qs.some((x) => x.q.includes('this provider'))).toBe(false);
  });

  it('no forbidden words or em dashes in any fixture', async () => {
    const ps = [
      await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() }),
      await buildProfile(cmsPerson(), { fetchNppes: async () => nppes(), lookupExclusions: async () => lists([exclusionHit('leie')]) }),
      await buildProfile(down, { fetchNppes: async () => ({ ...down, page_url: 'x' }), lookupExclusions: async () => ({ checked: false }) as never }),
      await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg() }),
    ];
    for (const p of ps) {
      for (const { q, a } of run(p)) {
        expect(q).not.toMatch(FORBIDDEN);
        expect(a).not.toMatch(FORBIDDEN);
        expect(q + a).not.toContain('—');
      }
    }
  });
});
