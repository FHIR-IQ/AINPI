/**
 * Release-to-release change history for one NPI, built from digest rows
 * (`provider-digest.ts`). Pure: no I/O.
 *
 * Two things a reader must not mistake for something the provider did:
 *  - CMS often rewrites one field for a large share of ALL providers in a
 *    single release. Each change carries `directory_wide_pct`, the share of
 *    providers of the same kind whose field changed in that release pair
 *    (DIRECTORY_WIDE_PCT). Null means not measured, never 0.
 *  - A release with no row for the NPI is "absent", not a removal followed by
 *    a re-add. Absent releases are listed in `absent_from`.
 *
 * A null field on a row means malformed or missing (see DigestRow). It is
 * skipped for that pair; it is never treated as an empty list.
 */
import type { DigestRow } from '@/lib/provider-digest';

export type HistoryField =
  | 'name' | 'address' | 'affiliation' | 'specialty' | 'active' | 'new_patients' | 'medicare_group';

export interface HistoryChange {
  field: HistoryField;
  change: 'added' | 'removed' | 'changed';
  before: string | null;
  after: string | null;
  /** Share (percent) of providers of this kind whose field changed in this release pair; null = not measured. */
  directory_wide_pct: number | null;
}
export interface HistoryEntry { from_release: string; to_release: string; changes: HistoryChange[] }
export interface History { releases: string[]; first_seen: string; entries: HistoryEntry[]; absent_from: string[] }

/**
 * Every release before 2026-12-10 was built from the same December Medicare
 * file, so a Medicare-group difference between two of them is not a change in
 * the data. Compare only pairs where both releases are on or after this date.
 */
export const MEDICARE_GROUP_FIRST_RELEASE = '2026-12-10';

/**
 * Share of providers whose field changed in a release pair, keyed
 * `<from>|<to>` then kind then field. Measured 2026-12-15 by running
 * `buildHistory` over every row of `cms_npd.provider_npi_digest` with
 * npi_bucket 100..103 (a sample of NPIs, all five archived releases),
 * counting providers of a kind present in BOTH releases of the pair whose
 * entry carries at least one change of the field. Providers with a null
 * (malformed or unpublished) field on either side count in the denominator and
 * as unchanged, so a rate for a sparsely published field is a floor.
 * Sample: 10,152 NPIs (7,370 to 7,716 individuals and 1,941 to 2,029 organizations per pair).
 * Organizations carry no roles, taxonomy or new-patients data, so those fields
 * are left out for them (not measured). Individual new_patients is published on
 * only about a quarter of rows, so its 0 is a floor. No pair has medicare_group
 * (no two releases are both on or after MEDICARE_GROUP_FIRST_RELEASE).
 * Whole percentages, one decimal below 1%. Only consecutive archived releases
 * are keyed; a pair spanning a gap has no entry (null). A kind or field with
 * no entry was not measured.
 */
export const DIRECTORY_WIDE_PCT: Record<string, Record<string, Partial<Record<HistoryField, number>>>> = {
  '2026-05-08|2026-08-20': {
    individual: { name: 35, address: 25, affiliation: 20, specialty: 24, active: 0, new_patients: 0 },
    organization: { name: 26, address: 31, active: 0 },
  },
  '2026-08-20|2026-10-07': {
    individual: { name: 3, address: 36, affiliation: 11, specialty: 14, active: 0, new_patients: 0 },
    organization: { name: 5, address: 17, active: 0 },
  },
  '2026-10-07|2026-11-03': {
    individual: { name: 34, address: 1, affiliation: 0.9, specialty: 8, active: 0, new_patients: 0 },
    organization: { name: 0.2, address: 0.7, active: 0 },
  },
  '2026-11-03|2026-12-10': {
    individual: { name: 5, address: 3, affiliation: 2, specialty: 6, active: 0, new_patients: 0 },
    organization: { name: 0.9, address: 5, active: 0 },
  },
};

// ---- normalization ---------------------------------------------------------

const norm = (s: string | null | undefined): string =>
  (s ?? '').toLowerCase().replace(/['\u2019]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const zip5 = (s: string | null | undefined): string => {
  const d = (s ?? '').replace(/\D/g, '');
  return d.length >= 5 ? d.slice(0, 5) : d;
};
const join = (parts: Array<string | null | undefined>, sep: string): string =>
  parts.map((p) => (p ?? '').trim()).filter(Boolean).join(sep);

interface Item { key: string; text: string }

/** Set diff by key. First text seen for a key wins. */
function setChanges(
  field: HistoryField, before: Item[], after: Item[],
): Array<Omit<HistoryChange, 'directory_wide_pct'>> {
  const b = new Map<string, string>();
  for (const i of before) if (!b.has(i.key)) b.set(i.key, i.text);
  const a = new Map<string, string>();
  for (const i of after) if (!a.has(i.key)) a.set(i.key, i.text);
  const out: Array<Omit<HistoryChange, 'directory_wide_pct'>> = [];
  for (const [k, t] of b) if (!a.has(k)) out.push({ field, change: 'removed', before: t, after: null });
  for (const [k, t] of a) if (!b.has(k)) out.push({ field, change: 'added', before: null, after: t });
  return out;
}

// ---- per-field extractors; null = skip this pair ---------------------------

function nameLists(r: DigestRow): { key: string; text: string } | null {
  if (!r.names) return null;
  const parts = r.names.map((n) => ({
    key: `${norm(n.family)}|${norm((n.given ?? []).join(' '))}`,
    text: join([n.family, (n.given ?? []).join(' ')], ', '),
  }));
  return { key: parts.map((p) => p.key).join('\n'), text: parts.map((p) => p.text).join('; ') };
}

function addressItems(r: DigestRow): Item[] | null {
  if (!r.addresses) return null;
  return r.addresses.map((a) => {
    const line = (a.line ?? []).join(' ');
    return {
      key: [norm(line), norm(a.city), norm(a.state), zip5(a.postal_code)].join('|'),
      text: join([join([...(a.line ?? [])], ', '), a.city, join([a.state, a.postal_code], ' ')], ', '),
    };
  });
}

function specialtyItems(r: DigestRow): Item[] | null {
  if (!r.taxonomy_codes) return null;
  return r.taxonomy_codes.map((c) => ({ key: c.trim().toUpperCase(), text: c.trim() }));
}

/** Active affiliations only (active !== false), identified by org_npi, else normalized org_name. */
function affiliationItems(r: DigestRow): Item[] | null {
  if (!r.role_orgs) return null;
  const out: Item[] = [];
  for (const o of r.role_orgs) {
    const npi = (o.org_npi ?? '').trim();
    const name = (o.org_name ?? '').trim();
    if (!npi && !name) continue;
    if (o.active === false) continue;
    out.push({
      key: npi ? `npi:${npi}` : `name:${norm(name)}`,
      text: name && npi ? `${name} (NPI ${npi})` : name || `NPI ${npi}`,
    });
  }
  return out;
}

function medicareItems(r: DigestRow): Item[] | null {
  if (!r.medicare_groups) return null;
  const out: Item[] = [];
  for (const g of r.medicare_groups) {
    const pac = (g.org_pac_id ?? '').trim();
    const name = (g.org_name ?? '').trim();
    if (!pac && !name) continue;
    const where = join([g.city, g.state], ', ');
    out.push({
      key: pac ? `pac:${pac}` : `name:${norm(name)}`,
      text: join([name || `PAC ${pac}`, where], ' - '),
    });
  }
  return out;
}

type Raw = Omit<HistoryChange, 'directory_wide_pct'>;

function diffRows(from: DigestRow, to: DigestRow): Raw[] {
  const out: Raw[] = [];

  const n1 = nameLists(from), n2 = nameLists(to);
  if (n1 && n2 && n1.key !== n2.key) {
    out.push({ field: 'name', change: 'changed', before: n1.text, after: n2.text });
  }

  const a1 = addressItems(from), a2 = addressItems(to);
  if (a1 && a2) out.push(...setChanges('address', a1, a2));

  const r1 = affiliationItems(from), r2 = affiliationItems(to);
  if (r1 && r2) out.push(...setChanges('affiliation', r1, r2));

  const s1 = specialtyItems(from), s2 = specialtyItems(to);
  if (s1 && s2) out.push(...setChanges('specialty', s1, s2));

  if (from.active !== null && to.active !== null && from.active !== to.active) {
    out.push({
      field: 'active', change: 'changed',
      before: from.active ? 'active' : 'inactive', after: to.active ? 'active' : 'inactive',
    });
  }

  if (from.new_patients !== null && to.new_patients !== null && from.new_patients !== to.new_patients) {
    out.push({
      field: 'new_patients', change: 'changed',
      before: from.new_patients ? 'accepting new patients' : 'not accepting new patients',
      after: to.new_patients ? 'accepting new patients' : 'not accepting new patients',
    });
  }

  if (from.release_date >= MEDICARE_GROUP_FIRST_RELEASE && to.release_date >= MEDICARE_GROUP_FIRST_RELEASE) {
    const m1 = medicareItems(from), m2 = medicareItems(to);
    if (m1 && m2) out.push(...setChanges('medicare_group', m1, m2));
  }
  return out;
}

// ---- public ----------------------------------------------------------------

function nonNullCount(r: DigestRow): number {
  return Object.values(r).filter((v) => v !== null).length;
}

export function buildHistory(rows: DigestRow[], archivedReleases: readonly string[]): History {
  // One row per release; on a duplicate keep the more complete one (first seen on a tie).
  const byRelease = new Map<string, DigestRow>();
  for (const r of rows) {
    if (!r.release_date) continue;
    const cur = byRelease.get(r.release_date);
    if (!cur || nonNullCount(r) > nonNullCount(cur)) byRelease.set(r.release_date, r);
  }
  const releases = [...byRelease.keys()].sort();
  const archived = [...new Set(archivedReleases)].sort();
  const absent_from = archived.filter((d) => !byRelease.has(d));

  const entries: HistoryEntry[] = [];
  for (let i = 1; i < releases.length; i++) {
    const from = byRelease.get(releases[i - 1])!;
    const to = byRelease.get(releases[i])!;
    const ia = archived.indexOf(from.release_date), ib = archived.indexOf(to.release_date);
    const consecutive = ia >= 0 && ib === ia + 1;
    const table = consecutive ? DIRECTORY_WIDE_PCT[`${from.release_date}|${to.release_date}`] : undefined;
    const perField = table?.[to.kind];
    entries.push({
      from_release: from.release_date,
      to_release: to.release_date,
      changes: diffRows(from, to).map((c) => ({ ...c, directory_wide_pct: perField?.[c.field] ?? null })),
    });
  }

  return { releases, first_seen: releases[0] ?? '', entries, absent_from };
}
