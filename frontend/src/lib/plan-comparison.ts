/**
 * Shape and rules for the health plan directory comparison
 * (public/api/v1/exploratory/plan-directory-comparison.json, written by
 * analysis/plan_directory_compare.py). A file that breaks a rule throws, so the
 * build fails rather than publishing a wrong count about a named company.
 */

export type Outcomes = { in_common: number; none_in_common: number; not_comparable: number };

export type PlanReading = {
  slug: string;
  name: string;
  contracts: string[];
  /** Address pattern of the plan's own index files; `{contract}` is the CMS contract ID. */
  index: string;
  files_dated_from: string | null;
  files_dated_to: string | null;
  clinicians: number;
  in_cms: number;
  not_in_cms: number;
  with_cms_org_role: number;
  zip: Outcomes;
  phone: Outcomes;
};

export type PlanComparisonData = {
  release: string;
  generatedAt: string;
  commit: string;
  plans: PlanReading[];
};

// `read` holds the generator's own control counts and is not shown.
const PLAN_KEYS = new Set([
  'slug', 'name', 'contracts', 'index', 'files_dated_from', 'files_dated_to', 'clinicians',
  'in_cms', 'not_in_cms', 'with_cms_org_role', 'zip', 'phone', 'read',
]);

function fail(message: string): never {
  throw new Error(`[plan-comparison] ${message}`);
}

function count(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) fail(`${label} is not a whole number`);
  return value;
}

function parsePlan(raw: Record<string, unknown>): PlanReading {
  const who = String(raw.slug ?? 'plan');
  for (const key of Object.keys(raw)) if (!PLAN_KEYS.has(key)) fail(`${who}: unexpected key ${key}`);
  if (typeof raw.slug !== 'string' || typeof raw.name !== 'string' || typeof raw.index !== 'string') {
    fail(`${who}: slug, name and index must be text`);
  }
  if (!Array.isArray(raw.contracts) || raw.contracts.length === 0) fail(`${who}: no contracts`);
  const clinicians = count(raw.clinicians, `${who}: clinicians`);
  const outcomes = (field: 'zip' | 'phone'): Outcomes => {
    const o = (raw[field] ?? {}) as Record<string, unknown>;
    const out = {
      in_common: count(o.in_common, `${who}: ${field}.in_common`),
      none_in_common: count(o.none_in_common, `${who}: ${field}.none_in_common`),
      not_comparable: count(o.not_comparable, `${who}: ${field}.not_comparable`),
    };
    if (out.in_common + out.none_in_common + out.not_comparable !== clinicians) {
      fail(`${who}: ${field} outcomes do not add up to clinicians`);
    }
    return out;
  };
  const in_cms = count(raw.in_cms, `${who}: in_cms`);
  const not_in_cms = count(raw.not_in_cms, `${who}: not_in_cms`);
  if (in_cms + not_in_cms !== clinicians) fail(`${who}: in_cms and not_in_cms do not add up to clinicians`);
  return {
    slug: raw.slug,
    name: raw.name,
    index: raw.index,
    contracts: raw.contracts.map(String),
    files_dated_from: typeof raw.files_dated_from === 'string' ? raw.files_dated_from : null,
    files_dated_to: typeof raw.files_dated_to === 'string' ? raw.files_dated_to : null,
    clinicians,
    in_cms,
    not_in_cms,
    with_cms_org_role: count(raw.with_cms_org_role, `${who}: with_cms_org_role`),
    zip: outcomes('zip'),
    phone: outcomes('phone'),
  };
}

export function parsePlanComparison(raw: unknown): PlanComparisonData {
  const file = (raw ?? {}) as Record<string, unknown>;
  if (!Array.isArray(file.plans) || file.plans.length === 0) fail('the file has no plans');
  return {
    release: String(file.release_date ?? fail('no release_date')),
    generatedAt: String(file.generated_at ?? fail('no generated_at')),
    commit: String(file.commit_sha ?? ''),
    plans: file.plans
      .map((p) => parsePlan(p as Record<string, unknown>))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })),
  };
}

/** Shares of the comparable clinicians. Not comparable is never folded into either side. */
export function outcomeShares(o: Outcomes): { comparable: number; inCommon: string | null; none: string | null } {
  const comparable = o.in_common + o.none_in_common;
  if (comparable === 0) return { comparable, inCommon: null, none: null };
  const pct = (n: number) => `${((100 * n) / comparable).toFixed(1)}%`;
  return { comparable, inCommon: pct(o.in_common), none: pct(o.none_in_common) };
}
