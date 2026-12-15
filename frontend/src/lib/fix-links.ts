/**
 * Where to fix a fact, by system. Each URL is the system's own public page,
 * confirmed with `curl -sI` on `checked_on` (200, or a redirect to the same
 * host). Where no stable public page exists the URL is null and the label names
 * the system; a URL is never guessed. State boards differ by state, and the
 * organization and the practice are people, not sites.
 */
export type FixTarget =
  | 'nppes'
  | 'pecos'
  | 'cms_npd'
  | 'state_board'
  | 'oig'
  | 'sam'
  | 'organization'
  | 'practice';

export const FIX_LINKS: Record<FixTarget, { label: string; url: string | null; checked_on: string }> = {
  nppes: { label: 'NPPES (update your NPI record)', url: 'https://nppes.cms.hhs.gov/', checked_on: '2026-12-15' },
  pecos: { label: 'PECOS (Medicare enrollment)', url: 'https://pecos.cms.hhs.gov/', checked_on: '2026-12-15' },
  cms_npd: { label: 'CMS National Provider Directory', url: 'https://directory.cms.gov/', checked_on: '2026-12-15' },
  state_board: { label: 'Your state licensing board', url: null, checked_on: '2026-12-15' },
  oig: { label: 'HHS OIG exclusions (reinstatement)', url: 'https://oig.hhs.gov/exclusions/', checked_on: '2026-12-15' },
  sam: { label: 'SAM.gov exclusions', url: 'https://sam.gov/', checked_on: '2026-12-15' },
  organization: { label: 'The organization or its EHR vendor', url: null, checked_on: '2026-12-15' },
  practice: { label: 'The practice', url: null, checked_on: '2026-12-15' },
};

/**
 * Where a person can search the two exclusion lists by name. These differ from
 * `FIX_LINKS`, which lead to the pages about getting a listing removed. The
 * same two addresses are used by the /npi pages and the roster check.
 */
export const EXCLUSION_SEARCH = {
  leie: { label: 'OIG LEIE (exclusions.oig.hhs.gov)', url: 'https://exclusions.oig.hhs.gov/' },
  sam: { label: 'SAM exclusions (sam.gov)', url: 'https://sam.gov/search/?index=ex' },
} as const;
