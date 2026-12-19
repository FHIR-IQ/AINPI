import { describe, expect, it } from 'vitest';
import { AFFILIATION_WHERE, fieldChecklist, STATE_TEXT, whereLinks, type ChecklistField, type ChecklistRow } from '@/lib/field-checklist';
import { buildProfileView, type ProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { CheckRow } from '@/lib/record-check';
import { FIX_LINKS } from '@/lib/fix-links';
import { buildProfile, cmsOrg, cmsPerson, digest, digestRow, nppes, NOW } from '../profile-fixtures';

const tax = { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' };
const here = { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: '2155550100', fax: null };

async function person(): Promise<{ p: ProviderProfile; v: ProfileView }> {
  const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ primary_taxonomy: tax, practice_location: here }) });
  return { p, v: buildProfileView(p) };
}
const field = (rows: ChecklistRow[], f: ChecklistField) => rows.find((r) => r.field === f)!;
const withRow = (p: ProviderProfile, fact: CheckRow['fact'], verdict: CheckRow['verdict'], summary = 's'): ProviderProfile => ({
  ...p,
  record_check: { ...p.record_check, rows: p.record_check.rows.map((r) => (r.fact === fact ? { ...r, verdict, summary } : r)) },
});

describe('fieldChecklist', () => {
  it('an individual has six rows, an organization three', async () => {
    const { p, v } = await person();
    expect(fieldChecklist(p, v).map((r) => r.field)).toEqual(['specialty', 'practice_address', 'phone', 'endpoint', 'affiliation', 'new_patients']);
    const o = await buildProfile(cmsOrg());
    expect(fieldChecklist(o, buildProfileView(o)).map((r) => r.field)).toEqual(['practice_address', 'phone', 'endpoint']);
  });

  it('on the record: specialty, address and phone name their value and source, with nowhere to add', async () => {
    const { p, v } = await person();
    const rows = fieldChecklist(p, v);
    const s = field(rows, 'specialty');
    expect(s.state).toBe('on_record');
    expect(s.value).toContain('per NPPES');
    expect(s.where).toEqual([]);
    expect(field(rows, 'practice_address').state).toBe('on_record');
    const ph = field(rows, 'phone');
    expect(ph.state).toBe('on_record');
    expect(ph.value).toMatch(/^\(?215\)?[- ]?555-0100/);
    expect(ph.value).toContain('NPPES');
    expect(ph.value).not.toMatch(/\(phone\)|nppes\)/);
  });

  it('an archived release: a field absent from it and from NPPES could not be checked, with the release named', async () => {
    // CMS answers that it has no current record; the digest holds a past release with no codes, address or roles.
    const p = await buildProfile(
      { checked: true, found: false, fetched_at: NOW },
      { fetchNppes: async () => nppes(), ...digest(digestRow({ release_date: '2026-12-10' })) },
    );
    expect(p.record_source.kind).toBe('archive');
    const v = buildProfileView(p);
    expect(v.header.archived).toBe(true);
    expect(v.header.unread).toBe(false);
    const rows = fieldChecklist(p, v);
    for (const f of ['specialty', 'practice_address', 'phone', 'affiliation'] as const) {
      const r = field(rows, f);
      expect(r.state, f).toBe('not_checked');
      expect(r.note, f).toContain('2026-12-10 release');
      expect(r.where, f).toEqual([]);
      expect(r.where_text, f).toBeNull();
    }
    expect(field(rows, 'affiliation').note).not.toContain('read in full');
  });

  it('an archived release with only a mail address: the practice address is missing, not unchecked', async () => {
    const p = await buildProfile(
      { checked: true, found: false, fetched_at: NOW },
      { fetchNppes: async () => nppes(), ...digest(digestRow({ release_date: '2026-12-10' })) },
    );
    const v = buildProfileView(p);
    const mailOnly: ProfileView = { ...v, header: { ...v.header, location: 'PO Box 1, Testville, PA', mail_only: true } };
    const r = field(fieldChecklist(p, mailOnly), 'practice_address');
    expect(r.state).toBe('missing');
    expect(r.note).toBe('Only an address for mail is listed.');
    expect(whereLinks(r)).toEqual([FIX_LINKS.nppes]);
  });

  it('an archived release does not hide what NPPES holds', async () => {
    const p = await buildProfile(
      { checked: true, found: false, fetched_at: NOW },
      { fetchNppes: async () => nppes({ primary_taxonomy: tax, practice_location: here }), ...digest(digestRow({ release_date: '2026-12-10' })) },
    );
    const rows = fieldChecklist(p, buildProfileView(p));
    expect(field(rows, 'specialty').state).toBe('on_record');
    expect(field(rows, 'practice_address').state).toBe('on_record');
    expect(field(rows, 'phone').state).toBe('on_record');
  });

  it('missing only when every source was read, with where to add it from FIX_LINKS', async () => {
    const { p, v } = await person();
    const bare: ProfileView = { ...v, header: { ...v.header, specialty: null, specialty_source: null } };
    const s = field(fieldChecklist(p, bare), 'specialty');
    expect(s.state).toBe('missing');
    expect(s.value).toBeNull();
    expect(whereLinks(s)).toEqual([FIX_LINKS.nppes]);
  });

  it('a source not read is "could not be checked", never missing, and offers nowhere to add', async () => {
    const { p, v } = await person();
    const unread: ProfileView = {
      ...v,
      header: { ...v.header, specialty: null, location: null, phone: null, unread: true },
      unread: { ...v.unread, specialty: true },
      details: v.details.map((d) => (d.label === 'Phone numbers' ? { ...d, items: [] } : d)),
      affiliations: { ...v.affiliations, items: [], roles_read: false, complete: false },
    };
    const rows = fieldChecklist(withRow(withRow(p, 'reachable', 'not_checked'), 'new_patients', 'not_checked'), unread);
    for (const f of ['specialty', 'practice_address', 'phone', 'endpoint', 'affiliation', 'new_patients'] as const) {
      expect(field(rows, f).state, f).toBe('not_checked');
      expect(field(rows, f).where, f).toEqual([]);
    }
    expect(STATE_TEXT.not_checked).toBe('Could not be checked just now');
  });

  it('a live CMS read that failed is not read as missing', async () => {
    const p = await buildProfile({ checked: false, fetched_at: NOW, reason: 'timeout' }, { fetchNppes: async () => nppes() });
    const rows = fieldChecklist(p, buildProfileView(p));
    expect(rows.filter((r) => r.state === 'missing').map((r) => r.field)).toEqual([]);
  });

  it('a mail-only address is a missing practice address', async () => {
    const { p, v } = await person();
    const r = field(fieldChecklist(p, { ...v, header: { ...v.header, location: '9 Box St', mail_only: true, unread: false } }), 'practice_address');
    expect(r.state).toBe('missing');
    expect(r.note).toBe('Only an address for mail is listed.');
  });

  it('endpoint: a direct link or an active Direct address is on the record; an inferred link or inactive address is listed, not missing', async () => {
    const { p, v } = await person();
    const on = { ...p, endpoints: [{ url: 'https://fhir.example.org/r4', source: 'ndh', tier: 'deterministic' }] };
    expect(field(fieldChecklist(on, v), 'endpoint').value).toBe('1 FHIR endpoint linked directly to this NPI');
    const direct = { ...p, direct_addresses: [{ address: 'a@direct.example.org', organization: null, organization_npi: null, active: true }] };
    expect(field(fieldChecklist(direct, v), 'endpoint').state).toBe('on_record');

    const inferred = withRow({ ...p, endpoints: [{ url: 'https://fhir.example.org/r4', source: 'vendor_file', tier: 'inferred' }] }, 'reachable', 'review');
    const r = field(fieldChecklist(inferred, v), 'endpoint');
    expect(r.state).toBe('not_linked');
    expect(STATE_TEXT[r.state]).toBe('Not linked to this NPI');
    expect(r.note).toContain('inferred');
    expect(whereLinks(r).map((w) => w.label)).toEqual([FIX_LINKS.nppes.label, FIX_LINKS.organization.label]);

    const inactive = withRow({ ...p, direct_addresses: [{ address: 'a@direct.example.org', organization: null, organization_npi: null, active: false }] }, 'reachable', 'none_found');
    const ia = field(fieldChecklist(inactive, v), 'endpoint');
    expect(ia.state).toBe('listed_inactive');
    expect(STATE_TEXT[ia.state]).toBe('Listed, inactive');
    expect(ia.note).toBe('The only Direct address listed is marked inactive.');
    expect(ia.where).toEqual(['nppes', 'organization']);

    // Missing only with no endpoint of any tier and no Direct address of any status.
    const none = field(fieldChecklist(withRow({ ...p, endpoints: [], direct_addresses: [] }, 'reachable', 'none_found'), v), 'endpoint');
    expect(none.state).toBe('missing');
    expect(none.note).toBeNull();
    expect(none.where).toEqual(['nppes', 'organization']);
  });

  it('affiliation: withheld is not checked; an active one is counted, not named; none with every list read is missing', async () => {
    const { p, v } = await person();
    const item = { name: 'Example Clinic', source: 'CMS directory role' as const, npi: null, detail: null, inactive: false, file_note: null, parent: null };
    expect(field(fieldChecklist(p, { ...v, affiliations: { ...v.affiliations, withheld: true, items: [item] } }), 'affiliation').state).toBe('not_checked');
    const on = field(fieldChecklist(p, { ...v, affiliations: { ...v.affiliations, items: [item] } }), 'affiliation');
    expect(on.value).toBe('1 organization, per the CMS directory');
    expect(on.value).not.toContain('Example Clinic');
    const none = field(fieldChecklist(p, { ...v, affiliations: { ...v.affiliations, items: [{ ...item, inactive: true }], roles_read: true, complete: true, medicare_read: true } }), 'affiliation');
    expect(none.state).toBe('missing');
    // No public place to add it is confirmed, so the row links nowhere and says so.
    expect(none.where).toEqual([]);
    expect(whereLinks(none)).toEqual([]);
    expect(none.where_text).toBe(AFFILIATION_WHERE);
    expect(none.where_text).toContain('No public place to add it is confirmed');
  });

  it('new patients follows the record-check row', async () => {
    const { p, v } = await person();
    expect(field(fieldChecklist(withRow(p, 'new_patients', 'not_stated'), v), 'new_patients').state).toBe('missing');
    const said = field(fieldChecklist(withRow(p, 'new_patients', 'ok', 'A record states this provider is accepting new patients.'), v), 'new_patients');
    expect(said.state).toBe('on_record');
    expect(said.value).toBe('A record states this provider is accepting new patients.');
    expect(field(fieldChecklist(withRow(p, 'new_patients', 'review', 'Records disagree.'), v), 'new_patients').state).toBe('on_record');
  });
});
