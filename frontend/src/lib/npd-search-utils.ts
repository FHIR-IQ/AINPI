/**
 * Shared helpers for NPD search queries.
 * Pure functions: unit-tested in tests/lib/npd-search-utils.test.ts.
 */

/**
 * Parse a FHIR reference string ("ResourceType/ResourceType-<id>") into its ID.
 * Returns the full reference unchanged if the format doesn't match.
 */
export function refToId(reference: string | null | undefined): string | null {
  if (!reference) return null;
  const slash = reference.indexOf('/');
  if (slash < 0) return null;
  return reference.slice(slash + 1);
}

/**
 * Group a flat list of PractitionerRole rows by specialty code so the UI can
 * render "Internal Medicine (3 orgs)" instead of 3 separate rows that all say
 * "Internal Medicine" with a different org each.
 */
export interface RoleRow {
  _specialty_code: string | null;
  _specialty_display: string | null;
  _org_id: string | null;
  _active: boolean | null;
}

export interface GroupedSpecialty {
  code: string;
  display: string;
  role_count: number;
  active_count: number;
  org_ids: string[];
}

export function groupRolesBySpecialty(roles: RoleRow[]): GroupedSpecialty[] {
  const map = new Map<string, GroupedSpecialty>();

  for (const r of roles) {
    const code = r._specialty_code || '(none)';
    if (!map.has(code)) {
      map.set(code, {
        code,
        display: r._specialty_display || '(no display)',
        role_count: 0,
        active_count: 0,
        org_ids: [],
      });
    }
    const g = map.get(code)!;
    g.role_count += 1;
    if (r._active === true) g.active_count += 1;
    if (r._org_id && !g.org_ids.includes(r._org_id)) g.org_ids.push(r._org_id);
  }

  return Array.from(map.values()).sort((a, b) => b.role_count - a.role_count);
}
