# Developer key (PR 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 14-day trial with a free, self-serve developer key that lasts while it is used and lapses after 90 days unused. This is the last blocker for the Claude directory listing.

**Architecture:**
- A new `developer` tier rides on the trial machinery that exists today: the `trial_signups` table, email-only key delivery, the shared daily pool and the reminder cron.
- One pure liveness rule (`keyIsLive`) decides whether a key works. Both `identify()` and the OAuth endpoints use it, and an OAuth refresh counts as use.
- `/trial` moves to `/access`.

**Tech Stack:** Next.js 15 App Router, Prisma against Supabase Postgres, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-developer-access-and-directory-listings-design.md` (sections A and "Builder questions settled").

## Global Constraints

- `DEVELOPER_IDLE_DAYS = 90`. A lapse reminder goes out 10 days before (`LAPSE_REMINDER_DAYS_BEFORE = 10`).
- The tier `developer` is `{ perMinute: 600, perDay: 20_000, survivesBreaker: false }`.
- The pool bucket id stays `pool:trial:d:<utcDay>`. Its members are the tiers `trial` and `developer`.
- `BATCH_LIMITS.developer = 25`.
- The SQL runs by hand, never with `db:push`. `frontend/prisma/sql/developer_keys.sql` must run before the deploy.
- The key goes only into the email and is never returned by a route or logged.
- No email goes to existing trial holders unless they submit the form again.
- Copy: no em dashes, no prices, nothing implying CMS or Anthropic endorsement. Use the word "lapse" for inactivity and "expire" only for old trial keys.
- Tests run with `npx vitest run <file> --environment node` on this machine (jsdom times out). CI runs the full suite.

## Review Focus

1. **A trial holder who submits the form again while their trial key still works** gets that same key converted to `developer`, not a second key and not a refusal. Pinned in Task 3.
2. **A developer key used only through a Claude connector** (OAuth refresh, never a direct call) must not lapse. Pinned in Task 1 (the refresh touches `lastUsedAt`).
3. **A lapsed developer key** must be refused at `identify()`, at `/oauth/authorize` sign-in and at token refresh alike. Pinned in Task 1 (one function, tested for all three callers).
4. **Old trial keys** (tier `trial`, `expiresAt` set) must still expire on their date and still get the 14-day emails. They must not get lapse emails. Pinned in Task 4.
5. **A request for an address whose key was revoked by hand** must not silently re-issue a key. Pinned in Task 3: revoked gets the "already" email and no key.

---

### Task 1: Liveness rule, developer tier, pool and batch limits

**Files:**
- Modify: `frontend/src/lib/oauth-store.ts` (`KeyRow`, `keyIsLive`, `OAuthDb.apiKey`, `refreshTokens`)
- Modify: `frontend/src/lib/rate-limit.ts` (`TIERS`, the pool check, `identify()` uses `keyIsLive`)
- Modify: `frontend/src/lib/roster.ts` (`BATCH_LIMITS`)
- Test: `frontend/tests/lib/key-liveness.test.ts` (new), plus additions to `frontend/tests/lib/oauth.test.ts`

**Interfaces:**
- Produces:
  - `export const DEVELOPER_IDLE_DAYS = 90` and `export const SELF_SERVE_POOL_TIERS = ['trial', 'developer']` in `rate-limit.ts`.
  - `KeyRow` gains `tier: string; createdAt: Date; lastUsedAt: Date | null`.
  - `keyIsLive(k, now)` returns false for a `developer` key with `expiresAt` null whose `max(lastUsedAt ?? createdAt)` is 90 days or more before `now`.
  - `OAuthDb.apiKey.update(a: { where: { id: string }; data: { lastUsedAt: Date } }): Promise<unknown>`.

- [ ] **Step 1: Write failing tests** in `tests/lib/key-liveness.test.ts`:
  - A `developer` key last used 89 days ago is live. At 90 days it is not.
  - With `lastUsedAt` null, the rule falls back to `createdAt`.
  - A `partner` key unused for 400 days is live.
  - A `trial` key with `expiresAt` in the past is not live.
  - `revokedAt` set, or `active` false, is never live.
  - `TIERS.developer` equals `{ name: 'developer', perMinute: 600, perDay: 20_000, survivesBreaker: false }`.
  - `SELF_SERVE_POOL_TIERS` contains both `trial` and `developer`.
  - Every key of `TIERS` other than `anonymous` has a `BATCH_LIMITS` entry.

  In `tests/lib/oauth.test.ts`:
  - `refreshTokens` for a live developer key calls `apiKey.update` with `lastUsedAt` equal to `new Date(now)`.
  - `refreshTokens` for a lapsed developer key returns `invalid_grant` and issues no pair.
  - `keyForSignIn` returns null for a lapsed developer key.
- [ ] **Step 2: Run them and confirm they fail.** `npx vitest run tests/lib/key-liveness.test.ts tests/lib/oauth.test.ts --environment node`
- [ ] **Step 3: Implement.**
  - Move the rule into `keyIsLive`.
  - In `identify()`, replace the inline `live` expression with `keyIsLive(row, Date.now())`.
  - Add the `developer` tier with a comment.
  - Change the pool check to `SELF_SERVE_POOL_TIERS.includes(caller.tier.name)`, keep the bucket id, and change the 503 text to "Self-serve key capacity for today is used up…".
  - Add `developer: 25` to `BATCH_LIMITS`.
  - In `refreshTokens`, after the key is confirmed live, run `void db.apiKey.update(...).catch(() => {})` with `lastUsedAt: new Date(now)`. Do the same in `redeemCode`.
  - Update fake dbs in existing tests to provide `update`, `tier` and `createdAt`.
- [ ] **Step 4: Run the tests again and confirm they pass.** Also run `tests/lib/rate-limit*.test.ts`, `tests/api/oauth*.test.ts` and `tests/lib/roster*.test.ts` with `--environment node`.
- [ ] **Step 5: Commit.** Message: "Add a developer tier whose key lapses after 90 days unused".

### Task 2: SQL and Prisma schema

**Files:**
- Create: `frontend/prisma/sql/developer_keys.sql`
- Modify: `frontend/prisma/schema.prisma` (`TrialSignup`)

**Interfaces:**
- Produces: `TrialSignup.expiresAt` becomes `DateTime?`. It gains `lapseReminderSentAt DateTime? @map("lapse_reminder_sent_at")` and `lapsedSentAt DateTime? @map("lapsed_sent_at")`.

- [ ] **Step 1: Write the SQL.** In one `begin; … commit;`:
  - `alter table public.trial_signups alter column expires_at drop not null`
  - two `add column if not exists ... timestamp(3)`
  - re-assert RLS on, and revoke from `public, anon, authenticated, service_role`

  Write the header in the style of `trial_signups.sql`: run before the deploy, safe to re-run. Add a verification block: `is_nullable = 'YES'` for `expires_at`, the two columns present, and no grants.
- [ ] **Step 2: Update the schema.** Run `npx prisma generate` and confirm it exits 0.
- [ ] **Step 3: Check types.** Run `npx tsc --noEmit -p . 2>&1 | grep -E "trial|oauth|rate-limit|roster"`. Expected: only errors that the following tasks fix. Note them.
- [ ] **Step 4: Commit.** Message: "Let trial_signups hold developer keys with no end date".

### Task 3: Issue and convert developer keys (`startTrial` → `requestDeveloperKey`)

**Files:**
- Modify: `frontend/src/lib/trial.ts`
- Modify: `frontend/src/app/api/v1/trial/route.ts` (calls `requestDeveloperKey`; the admin alert payload drops `expiresAt`)
- Modify: `frontend/src/lib/admin-email.ts` (`sendTrialAlert`'s signature and text, as "developer key")
- Test: `frontend/tests/lib/trial.test.ts`

**Interfaces:**
- Consumes: `keyIsLive` and `KeyRow` from Task 1.
- Produces:
  - `export const DEVELOPER_TIER = 'developer'`
  - `requestDeveloperKey(t, meta, now, db, send, gates): Promise<StartOutcome>`, with `StartOutcome` widened to `{ kind: 'issued'; signupId: string } | { kind: 'converted' } | { kind: 'existing' } | { kind: 'paused' } | { kind: 'send-failed' }`
  - `TrialDb.trialSignup.findUnique` returns `{ id, contactName, apiKeyId, revokedAt } | null`
  - `TrialDb` gains `trialSignup.update` and `apiKey.findUnique(where id): KeyRow | null`
  - `keyEmail(t, key)`, `convertedEmail(contactName, to)`, `alreadyEmail(contactName, to)`
- Keep `startTrial` as a deprecated alias of `requestDeveloperKey` only if another caller remains; otherwise remove it.

**Behaviour, decided:**

| Existing row for the address | Action | Email |
| --- | --- | --- |
| None | Reserve a place under the daily ceiling, issue a `developer` key with `expiresAt` null, create the row with `expiresAt` null | `keyEmail` |
| Row, key live, tier `trial` | Update the key: tier `developer`, `expiresAt` null, `lastUsedAt` now. Update the row: `expiresAt` null, `convertedAt` stays null. Return `converted` | `convertedEmail` (the same key now lasts while used) |
| Row, key live, tier other than trial | Nothing changes. Return `existing` | `alreadyEmail` |
| Row with `revokedAt` set (revoked by hand) | Nothing changes. Return `existing` | `alreadyEmail` |
| Row, key not live (trial expired or developer lapsed), not revoked | Reserve a place under the ceiling. Issue a new `developer` key. Point the row's `apiKeyId` at it and reset `expiresAt`, `reminderSentAt`, `endedSentAt`, `lapseReminderSentAt` and `lapsedSentAt` to null. If the send fails, revoke the new key and restore the old `apiKeyId` | `keyEmail` |

All emails go through `gates.mailOnce`.

- [ ] **Step 1: Write failing tests**, one per table row above. For each, assert the key's tier, that `expiresAt` is null on the key and the row, and that the plaintext appears only in the sent email text and never in the return value.
  - Add the rollback test for the new-key-on-lapsed path.
  - Change the existing "expires in 14 days" test so it expects no expiry.
  - `keyEmail` text contains "90 days" and `https://ainpi.dev/api/account/mcp`, and contains neither "trial" nor "—".
- [ ] **Step 2: Run the tests and confirm they fail.**
- [ ] **Step 3: Implement.** Update `keyEmail` for the developer key: it says the key lasts while used and lapses after 90 days unused. It names both MCP endpoints, plus the Claude connector URL `https://ainpi.dev/api/account/mcp`. Rewrite the file's header comment.
- [ ] **Step 4: Run `tests/lib/trial.test.ts` and `tests/lib/trial-digest.test.ts` and confirm they pass.**
- [ ] **Step 5: Commit.** Message: "Issue lasting developer keys and convert live trial keys in place".

### Task 4: Reminder cron for lapsing developer keys

**Files:**
- Modify: `frontend/src/app/api/v1/admin/trial-reminders/route.ts`
- Modify: `frontend/src/lib/trial.ts` (adds `lapseReminderEmail`, `lapsedEmail` and `lapseDate`)
- Modify: `frontend/src/lib/trial-digest.ts`, only if it reads `expiresAt` as non-null
- Test: `frontend/tests/lib/trial.test.ts` (email text and `lapseDate`), `frontend/tests/api/trial-reminders.test.ts` (new, with a mocked prisma)

**Interfaces:**
- Produces:
  - `lapseDate(k: { createdAt: Date; lastUsedAt: Date | null }): Date`, which is the later of the two plus 90 days
  - `lapseReminderEmail(contactName, organization, to, lapseOn: Date)`
  - `lapsedEmail(contactName, organization, to)`

- [ ] **Step 1: Write failing tests.**
  - With rows mocked, the existing trial queries add `expiresAt: { not: null }`, so they never pick a developer row.
  - A developer row whose key lapses within 10 days and has no `lapseReminderSentAt` is reminded once. The claim is conditional on `lapseReminderSentAt: null`.
  - A developer row whose key has lapsed gets `lapsedEmail` once.
  - A key used after the reminder clears `lapseReminderSentAt` on the next run, so it can be reminded again before a later lapse.
  - A revoked or converted row gets nothing.
  - The run sends at most `MAX_SENDS` emails in total.
- [ ] **Step 2: Run the tests and confirm they fail.**
- [ ] **Step 3: Implement.**
  - Query developer rows: `expiresAt: null, revokedAt: null, convertedAt: null`, joined to their `api_keys` row by `apiKeyId`. Prisma has no relation between them, so use one `findMany` on `apiKey` with `id in [...]`, limited to 500 rows a run and ordered by `createdAt`.
  - Compute the lapse date in code.
  - Claim and release exactly as the trial emails do.
  - Return `{ ok, reminded, ended, lapseReminded, lapsed, failed }`.
- [ ] **Step 4: Run the tests and confirm they pass.**
- [ ] **Step 5: Commit.** Message: "Remind developer key holders before a key lapses for inactivity".

### Task 5: `scripts/trial.ts` for developer keys

**Files:**
- Modify: `frontend/scripts/trial.ts`

- [ ] **Step 1: Change the script.**
  - `list` shows the tier and a state: `developer`, `lapsed`, `trial`, `expired`, `customer` or `revoked`.
  - `extend` on a row with `expiresAt` null sets the key's `lastUsedAt` to now, reactivates it and clears `lapseReminderSentAt` and `lapsedSentAt`. It does not set an expiry. Trial rows keep today's behaviour.
  - `convert` accepts rows of either kind, and refuses `--tier developer`, `trial` and `anonymous`.
  - Update the usage text and the header comment.
- [ ] **Step 2: Check types.** Run `npx tsc --noEmit -p . 2>&1 | grep scripts/trial`. Expected: no output.
- [ ] **Step 3: Commit.** Message: "Let the trial script restore and convert developer keys".

### Task 6: `/access` page, redirect and every text reference

**Files:**
- Move: `frontend/src/app/trial/page.tsx` and `TrialForm.tsx` to `frontend/src/app/access/` (with `git mv`), and rewrite the copy
- Modify: `frontend/next.config.js` (a permanent redirect from `/trial` to `/access`)
- Modify: `frontend/src/app/sitemap.ts`, `frontend/src/components/Footer.tsx`, `frontend/src/app/developer/page.tsx`, `frontend/src/app/oauth/authorize/page.tsx`
- Modify: `frontend/src/lib/mcp-server.ts`:
  - Each tool's config gets a top-level `title: TOOL_ANNOTATIONS[name].title`.
  - The two "a 14-day trial is free at https://ainpi.dev/trial" phrases become "a free developer key is at https://ainpi.dev/access".
- Modify: `frontend/src/lib/roster-run.ts`, `watch.ts`, `marketplace-install.ts`, `digest-news.ts` and `admin-email.ts`. Change only the text that names `/trial` or a 14-day trial for new users. Leave history (changelog entries, digest news items) unchanged.
- Modify: `frontend/public/api/v1/openapi.json`, `docs/privacy.md` (the sign-up paragraph), `docs/changelog.md` (a new 2026-12-22 entry) and `CLAUDE.md` (the `/trial` page entry)
- Test: `frontend/tests/api/mcp-tool-annotations.test.ts` (every tool has a top-level `title` equal to `annotations.title`), `frontend/tests/app/access-page.test.tsx` (new), `frontend/tests/lib/next-config-redirects.test.ts` (new, or extend an existing one)

- [ ] **Step 1: Write failing tests.**
  - Every listed tool's top-level `title` equals `annotations.title`.
  - No tool description contains `ainpi.dev/trial` or "14-day".
  - `next.config.js` `redirects()` includes `{ source: '/trial', destination: '/access', permanent: true }`.
  - The `/access` page text contains "lapses after 90 days" and contains neither "14-day" nor "—".
- [ ] **Step 2: Run the tests and confirm they fail.**
- [ ] **Step 3: Implement.** The page sections are "Developer key", holding the form, and "Partner with AINPI", holding one paragraph saying applications open soon and giving the contact email; PR 2 fills it in. The form posts to `/api/v1/trial`. Keep the route path, so no API change ships in PR 1.
- [ ] **Step 4: Run the tests. Then run `grep -rn "ainpi.dev/trial\|14-day" src docs ../docs public/api/v1/openapi.json`.** Expected: only history lines remain, in the changelog and digest news.
- [ ] **Step 5: Run `slop_lint.py` on the new page copy and the emails** (paste them into a scratch file). Fix anything it flags that is not a false positive.
- [ ] **Step 6: Commit.** Message: "Move the trial page to /access as a developer key".

### Task 7: Verify and open the PR

- [ ] **Step 1: Run the focused suites.** `npx vitest run tests/lib/trial.test.ts tests/lib/key-liveness.test.ts tests/lib/oauth.test.ts tests/api/trial-reminders.test.ts tests/api/mcp-tool-annotations.test.ts tests/api/mcp-tool-lists.test.ts tests/lib/trial-digest.test.ts --environment node`. All must pass.
- [ ] **Step 2: Run `npx eslint` on the changed files.** Expected: no errors.
- [ ] **Step 3: Dispatch one reviewer** on the whole branch diff, using the most capable model. Address its findings.
- [ ] **Step 4: Push and open the PR.** The PR body states:
  - `developer_keys.sql` must run before the deploy.
  - `qa-approved` is not self-applied, because this touches auth.
  - The two follow-up PRs.
