/**
 * Navigation lists, shared by the desktop bar and (later) the phone menu.
 *
 * Six slots on the bar: the five primary links, then "More". Every page that
 * was reachable from the old 13-item bar is in one of the two lists, so
 * nothing became unreachable. Landscape is the homepage section, so it points
 * at the `#landscape` anchor rather than at `/`.
 */
export type NavItem = { href: string; label: string };

export const PRIMARY_NAV: NavItem[] = [
  { href: '/npd', label: 'Search' },
  { href: '/findings', label: 'Findings' },
  { href: '/states', label: 'States' },
  { href: '/networks', label: 'Networks' },
  { href: '/developer', label: 'Data & API' },
];

/**
 * "For States" (/for-state-medicaid) is the plain-language explainer for
 * state Medicaid CMOs; "States" (/states) is the audit data. They are different
 * pages and both stay.
 */
export const MORE_NAV: NavItem[] = [
  { href: '/#landscape', label: 'Landscape' },
  { href: '/map', label: 'Map' },
  { href: '/npi', label: 'NPI check' },
  { href: '/find', label: 'Find care' },
  { href: '/explorer', label: 'Explore' },
  { href: '/rural-health', label: 'Rural health' },
  { href: '/for-state-medicaid', label: 'For States' },
  { href: '/primer', label: 'Primer' },
  { href: '/methodology', label: 'Methodology' },
  { href: '/readings', label: 'Readings' },
  { href: '/plan-directories', label: 'Plan directories' },
];
