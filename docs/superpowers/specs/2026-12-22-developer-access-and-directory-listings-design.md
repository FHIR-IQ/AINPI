# Developer access and MCP directory listings: design

Date: 2026-12-22. Owner decisions recorded 2026-12-22 (see "Decided").

## Intent

Two linked goals:

1. A formal, public way for anyone to get developer access to AINPI's API and MCP server, and for organizations to apply to partner with AINPI.
2. Listing the MCP server in Anthropic's Claude directory (Health and life sciences category, where HealthEx and Flexpa are listed) and in other MCP directories.

They are linked because the Claude directory requires that every user can get a working key. Today the only self-serve key is the 14-day trial. When it ends, a Claude user's connector stops. A key that lasts takes an email to Gene.

## Goals

- Anyone can get a free key that keeps working, from a form, with no human step.
- An organization can apply to partner through a published process with defined steps and outcomes. Gene reviews each application.
- The MCP server is listed in the official MCP Registry and the Claude directory, then in the other directories, in the order below.
- Spend stays bounded. Every self-serve key shares one daily pool, as trial keys do now.

## Non-goals

- No prices, no payment flow and no billing.
- No user accounts or dashboards. The key arrives by email, as today.
- No new paid service. No BigQuery or Databricks change.

## Anti-goals

- A self-serve key must never survive the global breaker or escape the shared pool. Open sign-up must not become uncapped spend.
- No page may imply that a partner, a listing or a directory "verified" label is an endorsement by CMS, Anthropic or any payer.
- No outward step may happen without Gene's explicit yes. That covers a directory publish or submission, a PR to another organization's repo, and email to existing trial holders.

## Decided (Gene, 2026-12-22)

- **Developer key:** free and lasting. The email address is verified by the key arriving only by email. Limits are today's free tier (600 units a minute, 20,000 a day). The key stays valid while it is used and expires after 90 days unused. All self-serve keys share one daily pool. The 14-day trial is folded into it.
- **Partner access:** a reviewed application, with no prices shown. The form asks for the organization, contact, use case, expected volume and which data is wanted. Gene reviews each one. Approval issues a partner key (100,000 units a day) and names a contact. The organization is listed on /partners only if it opts in. The page says paid terms are agreed case by case.

## Approaches considered for the developer key

1. **New `developer` tier on the existing trial table and flow (chosen).** It reuses the `trial_signups` table, the email-only key delivery, the one-per-email rule, the daily sign-up ceiling, the shared pool and the reminder cron. It changes the tier and the expiry rule. The smallest change, and the one with the fewest new places for abuse.
2. Keep the trial and add renewal by an emailed link. Every user's connector would still break at expiry, so the directory blocker remains. Rejected.
3. A separate developer-key system with its own table and routes. This duplicates guards that already work. Rejected.

## Design

### A. Developer key (replaces the 14-day trial)

- **Tier:** `developer` in `TIERS` (`rate-limit.ts`), with the free tier's limits. Like `trial`, it does not survive the breaker. `TRIAL_POOL_UNITS` becomes the self-serve pool for `trial` and `developer` together. The env name is kept so no Vercel change is needed.
- **Expiry by inactivity:** a `developer` key with `expires_at` null is live while its `last_used_at` (else its `created_at`) is within 90 days. This rule lives in `identify()` beside the existing `expires_at` check, as one pure function with tests. `api_keys` needs no new column. The reminder cron needs two on `trial_signups` (see settled question 1).
- **Sign-up:** the same form, route, guards and one-per-email rule. The page moves to `/access`, and `/trial` redirects to `/access` (outreach links keep working). The route issues tier `developer` with no `expires_at`. The email says the key stays valid while used and lapses after 90 days without use.
- **Reminder cron:** for developer keys, one notice about 10 days before the 90-day lapse, and one after it lapses. The notices are claimed the same way the current ones are. Trial keys already issued keep their 14-day behaviour until they expire. Converting them, or emailing their holders, is Gene's decision and is not automatic.
- **Tool and page text:** replace "a 14-day trial is free at https://ainpi.dev/trial" in the tool descriptions with "a free developer key is at https://ainpi.dev/access". Do the same on /developer, /trial copy, the OpenAPI document and the docs. Also add a top-level `title` to every tool (the earlier audit's C3).
- **Lapsed key:** a key that lapsed for inactivity cannot be renewed by a second sign-up, because of the one-per-email rule. The lapse email says to reply, or to ask on the access page, and Gene can restore it with `scripts/trial.ts extend`. Self-serve renewal is left for later, if lapses turn out to be common.

### B. Partner application

- **Page:** `/access` has two sections. "Developer key" holds the form above. "Partner with AINPI" holds the process and the application form. The process, as published:
  1. Apply.
  2. Gene reviews within 5 business days and may ask for a call.
  3. On approval, the applicant gets a partner key (or their developer key moves to partner, keeping the same key) and a named contact.
  4. The organization is listed on /partners if it opts in.

  The page also lists what partners agree to: AINPI's terms, verifying at the primary source before acting on a named provider, and not presenting AINPI results as CMS's. It says paid terms are agreed case by case.
- **Form fields:** organization, organization type, contact name, email, role, use case, expected volume (a range), data wanted (API, MCP, Databricks archive, bulk files), consent to be listed, and a `website` honeypot.
- **Route:** `POST /api/v1/partners/apply`. It copies the npd-mcp participate route: a 16 KB cap, the honeypot, a per-IP limit (5 a minute, 20 a day), one stored row per submission, 503 on a database error, and an admin alert. The alert carries the approve and decline commands. The applicant gets one automatic acknowledgement email, under the one-email-per-address-per-day cap.
- **Table:** `partner_applications`, created by `frontend/prisma/sql/partner_applications.sql`, run by Gene in the Supabase SQL editor. RLS is on and the API roles get no grants. Never use `db:push` for it. Columns: id, organization, org_type, contact_name, email, email_norm, role, use_case, volume, data_wanted (text[]), list_publicly, status (pending | approved | declined), reviewed_at, api_key_id, ip_address, user_agent, created_at.
- **Review script:** `npx tsx scripts/partner.ts list | approve <id> --confirm | decline <id> --confirm [--notify]`.
  - **Approve:** if the email holds a developer key, move it to `partner` and clear any expiry, keeping the same key. Otherwise issue a partner key. Then email it, and revoke it if the email fails, as the trial does.
  - **Decline:** marks the application declined. It emails only with `--notify`.

### C. Directory listings (prepared here, published only on Gene's yes)

The order follows `.private/2026-12-22-research/mcp-directories.md`:

1. **Official MCP Registry,** as `dev.ainpi/npd`.
   - Add `server.json` to the repo, with both remotes: the public `/api/mcp` and the sign-in endpoint `/api/account/mcp`.
   - Add the HTTP namespace proof at `frontend/public/.well-known/mcp-registry-auth`. It holds only a public key. The private key is generated on Gene's machine and is never committed.
   - Gene runs `mcp-publisher publish` after the merge. Glama and others read the registry.
2. **Claude directory:** submit `https://ainpi.dev/api/account/mcp` (sign-in always required) once A has shipped. The listing copy leads with what Anthropic's own free NPI Registry connector does not do: the CMS directory, exclusions, Medicare files, FHIR endpoints and roster checks. The drafts are in `.private/2026-12-20-research/claude-connector-submission.md`, to be refreshed. Gene submits from his paid account and requests the organization "Verified" label under Help and appeals.
3. **ChatGPT app directory:** needs identity and domain verification. Gene's step, after 2.
4. **Docker MCP catalog** (one PR), **Glama**, and the **awesome-remote-mcp-servers** list. Each needs Gene's yes, and each PR goes to another organization's repo.
5. **AWS Marketplace** only if a buyer asks. **Microsoft** is blocked: its certification does not support PKCE.

## Builder questions settled (my calls, 2026-12-22)

1. **Lapse tracking needs SQL after all.**
   - `trial_signups.expires_at` is NOT NULL, and the reminder cron filters on it. PR 1 ships `frontend/prisma/sql/developer_keys.sql`, which Gene runs before the deploy. It drops NOT NULL on `trial_signups.expires_at` and adds two nullable columns, `lapse_reminder_sent_at` and `lapsed_sent_at`. It is additive and safe to re-run.
   - The cron finds developer keys close to lapsing by joining `api_keys.last_used_at`, falling back to `created_at`.
2. **What counts as use.** Any authenticated request, or a refresh at the OAuth token endpoint, for a token bound to the key.
   - A connected Claude connector refreshes about every hour, so it never lapses. An idle connection costs nothing, and the directory needs connections that last.
   - `last_used_at` is still written fire-and-forget. One missed write moves the lapse date by at most a day or so of activity, which is acceptable.
3. **Pool.** Keep the bucket id `pool:trial:d:<day>`, so the counter does not reset mid-day. Membership becomes the tier set {trial, developer}.
4. **Limits.** `developer` uses the free tier's limits: 600 units a minute and 20,000 a day, as Gene chose. That is lower per minute than the trial's 1,000. `verify_roster` takes 25 NPIs a batch, the same as trial and free. `BATCH_LIMITS` gets a `developer` entry, and a test pins every tier in `TIERS` to an entry there.
5. **Partner approval match.** It matches the application's `email_norm` to a `trial_signups` row, prints the key prefix and tier it would change, and acts only with `--confirm`. `--key <api_key_id>` overrides the match. `partner.ts` reuses the conversion logic of `scripts/trial.ts convert`; the logic moves to a shared function and both scripts call it.
6. **Existing trial holders.**
   - The rule becomes one live key per email address, not one per address ever.
   - A request from an address whose trial key is still live converts that key to `developer` in place: same key, expiry cleared. The person then gets an email saying the key now lasts.
   - A request from an address whose key has expired or lapsed issues a new developer key.
   - The daily sign-up ceiling and the per-IP limits apply in every case.
   - No email goes to existing trial holders unless they ask. The table keeps the name `trial_signups`.
7. **Restore.** `scripts/trial.ts extend` on a developer key sets `last_used_at` to now, so the key does not become one with an expiry date.
8. **Before the partner SQL runs.** `/access` stays `force-static`. Until the table exists, a submitted application gets a 503 with a sentence saying applications open shortly, and a contact address.
9. **Partner route limits.** It gets its own `partner:` rate-limit namespace and is not in `ROUTE_COST`, because it touches no paid service.

## Constraints

- Public repo. The private registry key, partner applications and personal data never go in git.
- `partner_applications.sql` must run before the deploy that reads it. Until it exists, the application route answers 503 and the page says applications are paused.
- Copy goes through `slop_lint.py` and copy-reviewer. No em dashes. Never say a key, a listing or a partnership is endorsed by CMS or Anthropic.
- Tests: the inactivity rule, the tier and pool membership, the route guards, the parser, the email text and the redirect.

## Left to the builder

The exact component split on /access. The email wording, within the facts above. The volume ranges. The test structure.

## Rollout

- **PR 1:** A, the developer key. Plus the tool `title` fields and the description text.
- **PR 2:** B, the partner application. Gene runs the SQL before it deploys.
- **PR 3:** C1, `server.json` and the registry auth file.

Then come the publish and submission steps, each on Gene's yes.
