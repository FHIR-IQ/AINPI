# Search front door (PR 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put provider search at the top of the homepage, cut the main nav from 13 items to six with a More menu, and give the site a working nav on phones.

**Architecture:** The nav lists move into one data module read by the Navbar (desktop row, More menu, mobile sheet). The homepage gains a client `HomeSearch` form that only navigates to `/npd?...`; `/npd` already runs a search from its URL. The homepage stays `force-static`.

**Tech Stack:** Next.js 14 App Router, React 18, TypeScript, Tailwind (project tokens), Vitest + Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-search-front-door-and-profile-story-design.md` (Part 1 only; Parts 2 to 4 are later PRs).

## Global Constraints

- Primary nav, in this order: Search `/npd`, Findings `/findings`, States `/states`, Networks `/networks`, Data & API `/developer`, More (menu).
- More menu holds every other page that is in the nav today: Landscape `/#landscape`, Map `/map`, NPI check `/npi`, Find care `/find`, Explore `/explorer`, Rural health `/rural-health`, For States `/for-state-medicaid`, Primer `/primer`, Methodology `/methodology`. No page that is reachable from the nav today may become unreachable from it.
- The homepage (`frontend/src/app/page.tsx`) keeps `export const dynamic = 'force-static'` and makes no request on load. The search form navigates; it never fetches.
- Example chips name organizations, specialties and places only, never a person's name, and never an NPI of an individual.
- Design system: paper, ink, signal and primary tokens, serif/sans/mono trio, hairlines, 2-3px radii. No default Tailwind blue-gray, `rounded-lg`, or drop shadows. Reuse `.eyebrow`, `.lede`, `.measure`, `.label`, `.input-field`, `.btn-primary`.
- Copy: no em dashes, no marketing language, never imply CMS produced or endorses the site.
- Keyboard: every menu opens with Enter/Space, closes with Escape, and returns focus to the button that opened it. `aria-expanded` and `aria-controls` on each menu button.
- Synthetic, check-digit-valid NPIs only in tests (e.g. `1234567893`). No real person's name in tests or chips.
- Run from `frontend/`: `npx vitest run <file>`, `npm run lint`, `npx tsc --noEmit`. Do not run `npm run build` (it needs production env) or anything that calls BigQuery or a paid service.

## Review Focus

1. A phone-width visitor (below `md`) must reach every page the desktop nav reaches. Test: the mobile sheet lists all primary and More items.
2. Escape inside the More menu or the mobile sheet closes it and focus lands on its button, not on `<body>`. Test in Task 1 and Task 2.
3. An empty or whitespace-only homepage search must not navigate to a bare `/npd?`. Test in Task 3.
4. Each example chip must be a search the server accepts, not one it refuses with `SearchRefused` (for example a name with no place). Test in Task 3.
5. Typing an NPI into the homepage box must reach the profile, the same as on `/npd`. Test in Task 3 (it navigates to `/npd?q=<npi>`, which `/npd` already redirects; assert the URL).

---

### Task 1: Nav data and the desktop nav with a More menu

**Files:**
- Create: `frontend/src/components/nav-items.ts`
- Modify: `frontend/src/components/Navbar.tsx`
- Test: `frontend/tests/components/navbar.test.tsx`

**Interfaces:**
- Produces: `export type NavItem = { href: string; label: string }`; `export const PRIMARY_NAV: NavItem[]` (five links, Search to Data & API, in the order in Global Constraints); `export const MORE_NAV: NavItem[]` (nine links, in the order in Global Constraints). Task 2 renders both lists in the mobile sheet.

- [ ] **Step 1: Write the failing tests** in `navbar.test.tsx`. Mock `next/navigation` (`useRouter` returning `{ push: vi.fn() }`) and `next/link` as a plain `<a>`, as `tests/components/provider-search.test.tsx` does.
  - `PRIMARY_NAV` labels equal `['Search', 'Findings', 'States', 'Networks', 'Data & API']` and hrefs equal `['/npd', '/findings', '/states', '/networks', '/developer']`.
  - `MORE_NAV` hrefs equal `['/#landscape', '/map', '/npi', '/find', '/explorer', '/rural-health', '/for-state-medicaid', '/primer', '/methodology']`.
  - Coverage: the union of both lists' hrefs contains every href of the old 13-item list (`'/'` maps to `'/#landscape'`).
  - Rendered Navbar: a button named "More" with `aria-expanded="false"`; clicking it sets `"true"` and shows nine links; pressing Escape hides them and `document.activeElement` is the More button.
  - Clicking a link inside the More menu closes it.
- [ ] **Step 2: Run** `npx vitest run tests/components/navbar.test.tsx`. Expected: FAIL (module `nav-items` not found).
- [ ] **Step 3: Implement.** Move the lists into `nav-items.ts` (no icons there; keep lucide icons out of the data module or drop them; the desktop row may keep icons only if they still fit at `md` width). In `Navbar.tsx` render `PRIMARY_NAV` in the existing `hidden md:flex` row, then a More disclosure button whose panel is an absolutely positioned list of `MORE_NAV` links (paper background, hairline border, no shadow). Close on Escape (return focus to the button), on outside click, and on link click. Keep the sign-in/out control unchanged. Update the file's doc comment to describe the new structure.
- [ ] **Step 4: Run** the test file again. Expected: PASS. Then `npx vitest run` (whole suite) and `npm run lint`. Expected: no new failures.
- [ ] **Step 5: Commit** `git add` the three files; message "Nav: six items with a More menu".

### Task 2: Mobile nav sheet

**Files:**
- Modify: `frontend/src/components/Navbar.tsx`
- Test: `frontend/tests/components/navbar.test.tsx` (extend)

**Interfaces:**
- Consumes: `PRIMARY_NAV`, `MORE_NAV` from Task 1.

- [ ] **Step 1: Write the failing tests.**
  - A button named "Menu" exists with `aria-expanded="false"` and `aria-controls` pointing at the sheet's id. Its wrapper carries `md:hidden`.
  - Clicking it sets `aria-expanded="true"` and renders a region (`role="dialog"` with `aria-label="Site menu"`, or a labelled `nav`) listing all 14 links (five primary, then a "More" heading, then the nine More links).
  - On open, focus moves to the first link in the sheet.
  - Escape closes the sheet and focus returns to the Menu button.
  - Clicking any link in the sheet closes it.
- [ ] **Step 2: Run** the test file. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the Menu button (visible below `md`, beside the sign-in icon) and a full-width sheet under the 64px bar (`fixed inset-x-0 top-16`, paper background, hairline top border, scrollable if taller than the viewport). Links are at least 44px tall.
- [ ] **Step 4: Run** the test file, the whole suite, and `npm run lint`. Expected: PASS, no new failures.
- [ ] **Step 5: Commit** "Nav: menu sheet for phones".

### Task 3: Homepage search section

**Files:**
- Create: `frontend/src/components/HomeSearch.tsx`
- Modify: `frontend/src/app/page.tsx`
- Modify: `frontend/src/lib/provider-search.ts` (receives `searchQueryFromParams`)
- Modify: `frontend/src/app/api/npd/search/route.ts` (imports it instead of its local `providerQuery`)
- Modify: `frontend/e2e/map-homepage.spec.ts` (the nav-labels test)
- Modify: `CLAUDE.md` (Pages section: one line on the homepage search and the six-item nav)
- Test: `frontend/tests/components/home-search.test.tsx`, `frontend/tests/lib/provider-search-request.test.ts`

**Interfaces:**
- Consumes: `SearchBox` (`components/provider-search/SearchBox.tsx`, props `form`, `set`, `invalid`, optional `errorId`), `EMPTY_FORM`, `formToQuery`, `type SearchForm` from `lib/provider-search-params.ts`, `resolveSearch` and `SearchRefused` from `lib/provider-search.ts`.
- Produces: `export function searchQueryFromParams(sp: URLSearchParams): SearchQuery` in `lib/provider-search.ts`, the body of `providerQuery` (route.ts:179-208) moved unchanged with its helpers (`flag`, `PROVIDER_TYPES`, `DEFAULT_NEAR_MILES`, `DEFAULT_LIMIT` as needed); `route.ts` calls it where it called `providerQuery`. Route files may only export route handlers, which is why it moves to the lib. `export const HOME_EXAMPLES: { label: string; query: string }[]` from `HomeSearch.tsx`, where `query` is the string after `/npd?`.

- [ ] **Step 1: Write the failing tests.**
  - `provider-search-request.test.ts`: `searchQueryFromParams(new URLSearchParams('q=UPMC&state=PA'))` returns `q: 'UPMC'`, `state: 'PA'`; `type=bogus` throws `SearchRefused` with code `bad_type`; `q=a&name=b` throws code `two_names`; `miles=5` without `near_zip` throws code `bad_miles`. (These pin the moved behaviour.)
  - `home-search.test.tsx` (mock `next/navigation` and `next/link` as in Task 1; spy on `global.fetch`):
    - Typing `UPMC`, choosing state `PA` and submitting calls `router.push('/npd?' + formToQuery({...EMPTY_FORM, q: 'UPMC', state: 'PA'}))`.
    - Typing `1234567893` and submitting pushes `/npd?q=1234567893`.
    - Submitting with an empty or whitespace-only box does not call `push`, and focus stays on the text box.
    - `fetch` is never called.
    - Each `HOME_EXAMPLES` entry renders as a link to `/npd?<query>`; there are three or four; no label contains a person's name (assert each `query` has no `family=`/`given=` key and its `q`, if any, is in an allowlist written in the test).
    - For each entry, `resolveSearch(searchQueryFromParams(new URLSearchParams(entry.query)))` does not throw.
  - `page.tsx`: a test (in `home-search.test.tsx` or a new `tests/app/home-page.test.tsx`) importing the page module asserts `dynamic === 'force-static'`. Mock `@/lib/load-api-v1`, `@/lib/hub-feed` and `./landscape/landscape-explorer` if rendering; asserting the export alone does not need a render.
- [ ] **Step 2: Run** both new test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Move `providerQuery` into `lib/provider-search.ts` as `searchQueryFromParams`; update `route.ts`. Run `npx vitest run tests/api/npd-search.test.ts tests/api/npd-search-providers.test.ts tests/api/npd-search-profile.test.ts` to confirm the route is unchanged.
  - `HomeSearch.tsx` (`'use client'`): local `SearchForm` state starting at `EMPTY_FORM`; a `<form role="search">` wrapping `SearchBox`; on submit, if `form.q.trim()` is empty, focus `#search-q` and return; otherwise `router.push('/npd?' + formToQuery(form))`. Below it, "Try:" and the example chips as `next/link` links with `prefetch={false}`. Chips: three or four, chosen within the Global Constraints, each a search the test above accepts (suggestions: `q=UPMC&state=PA`; a specialty in a city, e.g. `specialty=207RC0000X&city=Harrisburg&state=PA`; a ZIP-distance search, e.g. `near_zip=17101`). One line under the chips: "Every result shows where each fact came from and what disagrees."
  - `page.tsx`: a new first section in `<main>` with the eyebrow "Provider search", an `h1` "Look up any provider or organization in the CMS directory, checked against other federal sources", and `<HomeSearch />`, set on a hairline-bordered paper panel. The current hero `h1` becomes an `h2` (same text) on a wrapper with `id="landscape"` and `scroll-mt-20` so the sticky bar does not cover it. Nothing else on the page moves or changes.
  - `e2e/map-homepage.spec.ts`: the "nav has exactly 5 items" test now checks the five primary labels from Task 1 and that a "More" button is visible; rename the test to match.
  - `CLAUDE.md`, Pages section, the `/` entry: add one sentence that the homepage opens with a provider search box that navigates to `/npd`, and the main nav is six items (Search, Findings, States, Networks, Data & API, More).
- [ ] **Step 4: Run** the new tests, the whole suite (`npx vitest run`), `npm run lint` and `npx tsc --noEmit`. Expected: PASS, no new failures, no type errors.
- [ ] **Step 5: Commit** "Homepage: provider search as the first section".
