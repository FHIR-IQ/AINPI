# Profile frame (PR 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `/provider/<npi>` tell its story before it shows the evidence. The page gets a breadcrumb, a templated summary, a fix card, a section nav grouped by source and a Download menu (CSV and JSON built in the browser). It ends with common questions. No new data.

**Architecture:** The summary, the common questions and both exports are pure functions of the `ProviderProfile` the page already built, plus the `ProfileView` derived from it. So they are tested without rendering and can never state what the page does not show. Small presentational components render them. Two client components exist only for behaviour: the Download menu and the section nav. `ProviderRecordView` reorders its sections and lays them out against a left column on `lg`. No new request, query or data source.

**Tech Stack:** Next.js 14 App Router, React 18, TypeScript, Tailwind (project tokens), Vitest + Testing Library (jsdom).

**Spec:** `docs/superpowers/specs/2026-12-17-search-front-door-and-profile-story-design.md` (on branch `search-profile-design`, PR #248), Part 3 "The profile", "The summary", "Common questions", Testing, Delivery order item 2.

## Global Constraints

- No new request of any kind. Both downloads are built in the browser from the profile object the page already rendered, "never by a second request".
- `/provider/[npi]` stays `noindex`, `force-dynamic` and rate-limited. Do not touch `load.tsx`, the rate limit or `getProviderProfile`.
- Copy: no em dashes, no marketing language. The summary, fix card and common questions never use "verified", "accurate", "confirmed", "good standing" or "score". Verdict words are fixed: OK, Problem, Review, Not checked, Not stated, None found (and "As stated" for new patients via `badgeFor`). Never imply CMS made or endorses the page.
- Fixed question, verbatim: "Does AINPI work for CMS?" answered "No. AINPI is independent research; CMS did not make or review this page."
- Three states rule: a source that was not read is never described as a clean result.
- Design system: `paper`, `ink`, `signal`, gray hairlines, `eyebrow`, 2-3px radii. No `rounded-lg` and no shadows. The new nav and menu follow the Navbar's disclosure pattern: native buttons, `aria-expanded`, `aria-controls`, Escape closes and returns focus.
- Synthetic NPIs only (`tests/profile-fixtures.ts`: `NPI = '1234567893'`, `ORG = '2000000002'`). No `npm run build`, no Playwright, no network, no BigQuery.
- Context group (Hospitals, Medicare patients, Area) is not rendered in this PR; its group must not appear in the nav.
- Verify sheet (`variant="sheet"`): today's content and order, plus the summary at the top. No section nav, no fix card, no Download menu, no common questions.

## Rulings made while planning (from the spec's open ends)

- Summary sentences 2 and 3 are the record check's own `identity` and `exclusions` row summaries, used verbatim. They already name their sources the way the row does, so the summary cannot disagree with the row.
- The organization summary has four sentences: type and place, identity, exclusions, verdicts. The spec example's people and location counts and parent are left out: the parent arrives with PR 3/4, and four sentences is the spec's cap.
- Common questions: up to five templated plus the fixed one.
- The specialty crumb is shown only when both its code and a state are known, because the `/npd` link needs a state. The organization breadcrumb has no specialty crumb.
- The record check's page actions keep Print. The "Verify sheet" link moves into the Download menu.
- Section-nav links target the existing `h2` ids (`affiliations-title`, ...). New sections get ids in the same style.

## Review Focus

1. **Every source not read** (CMS, NPPES and exclusions all failed): the summary still has 2+ sentences, and none reads as a clean result. Pinned in Task 1.
2. **A CSV cell starting with `=`, `+`, `-` or `@`** (a value from a source record) must not run as a formula in a spreadsheet. Pinned in Task 2.
3. **The JSON download contains nothing the API would not return** (withheld affiliations, suppressed people). It is exactly `{ type: 'provider_profile', data: profile }`. Pinned in Task 2.
4. **A section that does not render** (ParityNote with no gaps; an organization's sections) must not get a nav link that goes nowhere. Pinned in Task 5.
5. **A profile with no specialty and no place, whose name falls back to "NPI 1234567893"**: the summary starts at identity and the questions read naturally. Pinned in Tasks 1 and 3.

---

### Task 1: View fields and the summary

**Files:**
- Modify: `frontend/src/lib/provider-view.ts` (`ProfileView['header']` and `buildProfileView`)
- Create: `frontend/src/lib/profile-summary.ts`
- Test: `frontend/tests/lib/profile-summary.test.ts`, plus a case in an existing view test if one fits

**Interfaces:**
- Produces: `ProfileView['header']` gains:
  - `city: string | null`
  - `state: string | null` (two letters, upper case)
  - `place_source: 'the CMS directory' | 'NPPES' | null`, from the same place the header location shows
  - `specialty_code: string | null`, the NUCC code behind `header.specialty`
  - `specialty_source: 'the CMS directory' | 'NPPES' | null`
- Produces: `profileSummary(profile: ProviderProfile, view: ProfileView): string[]`. It returns two to four sentences, each ending in a period.

- [ ] **Step 1: Write the failing tests** in `profile-summary.test.ts`. Build profiles with the helpers in `tests/profile-fixtures.ts` (`buildProfile`, `cmsPerson`, `nppes`, `lists`, `exclusionHit`, `cmsOrg`, `nppesOrg`, `screenDown`). Read how `tests/app/provider-page.test.tsx` builds them, then:
  - `individual, all OK`: sentence 1 is `${specialty} practicing in ${city}, ${state}, per ${place_source}.` when both are known. Sentence 2 equals the `identity` row's `summary`, sentence 3 equals the `exclusions` row's `summary`, and the last is `Every other fact on the record check reads OK.`.
  - `excluded`: an LEIE hit. Sentence 3 equals the exclusions row summary. The last sentence starts `1 fact has a problem:` or `2 facts have a problem:`, matching the count.
  - `review rows`: with three Review rows the clause is `3 facts need review: <label a>, <label b> and 1 more.`. Labels are `FACT_LABEL[fact]` from `components/provider/RecordCheckTable` in lower case, at most two named. Problems come first when both exist: `1 fact has a problem: license. 2 facts need review: specialty, name.`. That counts as one or two sentences, and the total must not pass four.
  - `all not checked`: CMS, NPPES and exclusions all failed, so the identity and exclusions sentences are their not-checked row summaries. No sentence contains "OK" or "no exclusion". There are at least 2 sentences.
  - `only unchecked rows, no Problem or Review`: the last sentence is `N facts could not be checked just now: <labels>.` (same two-plus-"and N more" rule).
  - `no specialty, no place`: sentence 1 is left out and the summary has at least 2 sentences.
  - `organization`: sentence 1 is `${organization_type} organization in ${city}, ${state}, per ${place_source}.`. With no type it is `Organization in ...`. With no place, sentence 1 is left out. The org summary has the same identity, exclusions and verdict sentences, and at most 4 sentences.
  - `forbidden words`: across every fixture above, the joined output matches none of `/verified|accurate|confirmed|good standing|score/i`, and none contains `—`.
  - `header fields`: for the all-OK individual, `view.header.state === 'PA'` (or whatever the fixture's place is), `view.header.specialty_code` equals the code behind `view.header.specialty`, and both sources are set.
- [ ] **Step 2: Run** `cd frontend && npx vitest run tests/lib/profile-summary.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Add the header fields in `buildProfileView`** where `headSpecialty` and the shown place (`shown` / the NPPES `registry` place) are chosen. Set each one together with its source, so the field and its source always describe the same value. Then **implement `profileSummary`**. A source that answered is written out as above. Plain specialty words come from `header.specialty`, never the code.
- [ ] **Step 4: Run** the test file, then `npx vitest run tests/app/provider-page.test.tsx tests/lib` (existing view consumers). Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Profile: summary sentences from the record's own rows"`.

### Task 2: Record-check CSV and profile JSON

**Files:**
- Create: `frontend/src/lib/profile-export.ts`
- Test: `frontend/tests/lib/profile-export.test.ts`

**Interfaces:**
- Consumes: `badgeFor`, `FACT_LABEL` from `@/components/provider/RecordCheckTable` (keep them there); `FIX_LINKS` from `@/lib/fix-links`.
- Produces:
  - `recordCheckCsv(profile: ProviderProfile): string`
  - `profileJson(profile: ProviderProfile): string`
  - `exportFileName(profile: ProviderProfile, kind: 'csv' | 'json'): string`, returning `ainpi-<npi>-record-check.csv` or `ainpi-<npi>.json`

- [ ] **Step 1: Write the failing tests**:
  - `header rows`: line 1 is `NPI,<npi>,Checked at,<record_check.checked_at>`. Line 2 is `Fact,Verdict,Summary,Sources,Source dates,Fix at`.
  - `one row per fact`: data rows equal `record_check.rows.length`, in the same order. Verdict is `badgeFor(row).label`, so the new-patients OK row reads `As stated`.
  - `sources and dates`: sources are names joined with `; `. Dates are `<name>: <as_of>`, or `<name>: no date` when `as_of` is null, joined with `; `. Fix at is each `FIX_LINKS[t].url`, or its `label` when `url` is null, joined with `; `.
  - `quoting`: a summary containing a comma, a double quote or a newline is wrapped in quotes with inner quotes doubled (RFC 4180). Lines end `\r\n`.
  - `formula guard`: a cell whose first character is `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`. The NPI and dates still start with a digit and are untouched.
  - `json`: `JSON.parse(profileJson(p))` deep-equals `{ type: 'provider_profile', data: p }` for an individual and for an organization with affiliations withheld (`screenDown`).
  - `file names`: as in Interfaces.
- [ ] **Step 2: Run** `npx vitest run tests/lib/profile-export.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three functions. `profileJson` uses `JSON.stringify(value, null, 2)`.
- [ ] **Step 4: Run** the test file. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Profile: record-check CSV and JSON export"`.

### Task 3: Breadcrumb, summary block, fix card, common questions

**Files:**
- Create:
  - `frontend/src/lib/profile-questions.ts`
  - `frontend/src/components/provider/ProfileBreadcrumb.tsx`
  - `frontend/src/components/provider/ProfileSummary.tsx`
  - `frontend/src/components/provider/FixCard.tsx`
  - `frontend/src/components/provider/CommonQuestions.tsx`
- Test: `frontend/tests/lib/profile-questions.test.ts`, `frontend/tests/components/profile-frame.test.tsx`

**Interfaces:**
- Consumes: `profileSummary`, the Task 1 header fields, `FACT_LABEL`, `npiPath` from `@/lib/provider-view`.
- Produces:
  - `commonQuestions(profile: ProviderProfile, view: ProfileView): { q: string; a: string }[]`. Up to five templated entries, then the fixed one last.
  - Components (server components, no `'use client'`):
    - `<ProfileBreadcrumb view kind />`
    - `<ProfileSummary profile view />`, rendering a `<p>` of the sentences joined by spaces, with an `eyebrow` label "Summary"
    - `<FixCard check />`, which renders nothing when there is no Problem or Review row
    - `<CommonQuestions profile view />`, a section with `h2 id="questions-title"` "Common questions" and a `<dl>`

- [ ] **Step 1: Write the failing tests.**

  `profile-questions.test.ts`:
  - The questions, in order:
    1. `What is <name>'s NPI?` → `<name>'s NPI is <npi>.`
    2. `Is <name> on a federal exclusion list?` → the exclusions row summary.
    3. `Is <name>'s record in the CMS directory current?` → the identity row summary, plus ` This page shows the record CMS served live at <fmtUtc time>.` for `record_source.kind === 'live'`, ` CMS could not serve a current record, so this page shows its archived release <release>.` for `archive`, and nothing more for `none`.
    4. `How can the record be corrected?` → `The section "What to fix and where" on this page lists each fact that needs a fix and the place to fix it.`
    5. `Can software reach <name> electronically?` → the `reachable` row summary.
    6. The fixed question, verbatim from Global Constraints.
  - A question whose row is missing from the record check is left out.
  - When the name is the fallback `NPI <npi>`, the questions use "this provider" (individual) or "this organization" in place of the name. The NPI question then reads `What is this provider's NPI?`.
  - The forbidden-words regex from Task 1 matches no question or answer, for every fixture.

  `profile-frame.test.tsx`:
  - Breadcrumb:
    - It is `nav[aria-label="Breadcrumb"]` with an `ol`.
    - The crumbs are `Provider search` (`/npd`), the state (`/npd?state=PA`), the specialty (`/npd?state=PA&specialty=<code>`) and the name, which has `aria-current="page"` and no link.
    - With no state there is no state crumb and no specialty crumb. An organization has no specialty crumb.
  - FixCard:
    - With one Problem and one Review it shows `Is this your record? 2 things to check`, names both facts with `FACT_LABEL`, and links `#fix-list-title`.
    - It renders nothing when every row is OK, Not stated, None found or Not checked.
  - ProfileSummary renders exactly the `profileSummary` sentences.
  - CommonQuestions renders one `dt` and one `dd` per question.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.** Crumb links use `next/link` with `prefetch={false}`. A state or specialty is encoded with `encodeURIComponent`. FixCard wording is for a provider. The card is a bordered box in `border-signal` for Problem, or amber for Review only, matching the badge tones.
- [ ] **Step 4: Run** both files. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Profile: breadcrumb, summary, fix card, common questions"`.

### Task 4: Download menu

**Files:**
- Create: `frontend/src/components/useDismiss.ts`, moving the `useDismiss` hook out of `Navbar.tsx` unchanged (Navbar imports it).
- Create: `frontend/src/components/provider/ProfileDownloads.tsx` (`'use client'`)
- Test: `frontend/tests/components/profile-downloads.test.tsx`; `tests/components/navbar.test.tsx` must still pass.

**Interfaces:**
- Consumes: `recordCheckCsv`, `profileJson`, `exportFileName` (Task 2); `npiPath`.
- Produces: `<ProfileDownloads profile={ProviderProfile} />`. This is a disclosure button "Download" with `aria-controls="download-menu"`. It opens a `<ul id="download-menu">` with three items:
  - `Record check (CSV)`: a button.
  - `Full record (JSON)`: a button.
  - `Verify sheet (print)`: a `next/link` link to `/provider/<npi>/verify` with `prefetch={false}` and `rel="nofollow"`.

- [ ] **Step 1: Write the failing tests**:
  - The menu is closed at first. Clicking Download opens it with `aria-expanded="true"`. Escape closes it and returns focus to the button. A mousedown outside closes it.
  - Clicking `Record check (CSV)`:
    - `URL.createObjectURL` is called once, with a Blob whose text equals `recordCheckCsv(profile)` and whose type is `text/csv;charset=utf-8`.
    - A temporary `<a download>` gets `exportFileName(profile,'csv')` and is clicked.
    - `URL.revokeObjectURL` is called.
    - `fetch` is never called (spy on `global.fetch`).
  - The JSON item does the same with `application/json` and `profileJson`.
  - The Verify sheet link's href is `/provider/1234567893/verify`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Stub `URL.createObjectURL` and `URL.revokeObjectURL` in the test, because jsdom lacks them. In the component, guard their absence so they never throw during render. The button style matches `PRINT_BTN` in `ProviderRecordView`.
- [ ] **Step 4: Run** the new test and `tests/components/navbar.test.tsx`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Profile: Download menu built in the browser"`.

### Task 5: Section nav, new order and layout

**Files:**
- Create: `frontend/src/components/provider/ProfileSectionNav.tsx` (`'use client'`)
- Modify:
  - `frontend/src/components/provider/ProviderRecordView.tsx`
  - `frontend/src/components/provider/ProfileHeader.tsx`, adding an optional `actions?: React.ReactNode` rendered to the right of the eyebrow and h1
  - `frontend/src/components/provider/ProfileSections.tsx` and the other section `h2`s, adding `scroll-mt-20`
  - `frontend/src/app/provider/[npi]/page.tsx`, changing `main` to `max-w-6xl`
  - repo-root `CLAUDE.md`, one sentence in the `/provider/[npi]` entry
- Test:
  - `frontend/tests/components/profile-section-nav.test.tsx`
  - Update the order assertions in `tests/app/provider-page.test.tsx:485` and `tests/components/profile-parity-b.test.tsx:81` only where the spec's new order requires it.

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `type NavSection = { id: string; label: string; group: 'On the CMS record' | 'Context' | 'Change and corrections' | 'About this page' }`
  - `<ProfileSectionNav sections={NavSection[]} layout="column" | "row" />`

**New page order (`variant="page"`):**
1. `ProfileBreadcrumb`
2. `ProfileHeader` with `actions={<ProfileDownloads profile />}`
3. `ProfileSummary`
4. `FixCard`
5. `RecordCheckTable` (actions: Print only)
6. `PartialNotice`
7. The section nav (`layout="row"`, `lg:hidden`)
8. Then the sections:
   - Individual: Affiliations, Locations, Details, Endpoints, History, FixList, ParityNote, DataSources, CommonQuestions, RemovalRequestLink.
   - Organization: Endpoints, OrganizationSections (People, Locations), Details, History, FixList, ParityNote, DataSources, CommonQuestions.

On `lg` the view is a grid `lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8`. The left cell holds `<ProfileSectionNav layout="column">` in a `hidden lg:block` sticky `top-20` wrapper; the right cell holds everything above.

**Sheet order:** the summary first, then today's content and order, unchanged.

- [ ] **Step 1: Write the failing tests** (`profile-section-nav.test.tsx`):
  - Render `ProviderRecordView` for an individual fixture and for an organization fixture.
  - Every `a[href^="#"]` inside `nav[aria-label="On this page"]` points at an id that exists in the rendered document.
  - Group headings appear in spec order. No group is shown that has no section; the `Context` label is absent.
  - With `parity_gaps: []` there is no "What this page does not show" link.
  - Individual nav labels in order: Practices and affiliations, Locations, Details on the record, Electronic endpoints, What changed across releases, What to fix and where, What this page does not show, Data sources, Common questions.
  - Organization order: Electronic endpoints, People who work here, Locations, Details on the record, then the same last five.
  - With no `IntersectionObserver` on `window`, rendering does not throw. With a stub observer that reports `#details-title` intersecting, that link gets `aria-current="location"` and no other link has it.
  - Order on the page: breadcrumb, h1, Summary, fix card, Record check, then the first section, in document order.
  - `variant="sheet"` has the summary before the record check, and no section nav, no fix card, no Download button and no Common questions.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `ProviderRecordView` builds the `NavSection[]` from the same conditions it uses to render each section, so a link cannot exist without its section. Links stay plain anchors, so they work without JavaScript. The observer runs in `useEffect`, only when `IntersectionObserver` exists, and disconnects on unmount. CLAUDE.md sentence: "The page opens with a breadcrumb, a summary built by `lib/profile-summary.ts` from the record check's own rows, a fix card and a Download menu (CSV and JSON built in the browser from the rendered profile, never a second request); sections are grouped in a section nav."
- [ ] **Step 4: Run** the new test, then the full suite `npx vitest run`, `npx tsc --noEmit`, and `npx eslint` on changed files. Expected: all pass. Existing profile tests pass after the order updates, and no assertion is weakened beyond the order change.
- [ ] **Step 5: Commit** `git commit -m "Profile: section nav and the new order"`.
