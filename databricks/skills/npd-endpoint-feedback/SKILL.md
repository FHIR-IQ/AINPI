---
name: npd-endpoint-feedback
description: Build, check and send interaction reports to the proposed NPD Endpoint Feedback API (proposal v0.2, beta), and look up the Organization and Endpoint references a report needs in the public CMS NPD FHIR API. Use when someone wants to report how a FHIR exchange with a directory-listed organization went, test the Feedback API without Postman, or run a contract check against it. Independent AINPI tooling, not produced or endorsed by CMS.
---

# NPD endpoint feedback

This skill helps an agent file reports to the proposed NPD Endpoint Feedback API. A
report records how one FHIR exchange with another organization went: whether it
worked, and where it failed if it did not. The API is a proposal (version 0.2,
with beta reporter keys), not an existing NPD API
contract. The contract is in
https://github.com/ftrotter-gov/NPD_EndpointFeedbackAPI (`README.md` and
`ClientImplementation.md`). If this skill and that repository disagree, the
repository is right.

All the work goes through `scripts/npd_feedback.py`, which needs Python 3.9 or
later and `curl`, and nothing else. Run it from this skill's folder. The agent
needs to be able to run local commands and reach the network.

## Two halves

**No key needed:** finding Organizations and Endpoints in the public NPD FHIR
API (`https://directory.cms.gov/fhir`), and building and checking reports. A
tester can do all of this before a key arrives.

**Key needed:** sending a report, reading one back, and the contract check.

## Getting a key

Follow "How to get an API KEY" in the proposal's
`ClientImplementation.md`. Your organization must have taken the HTE pledge or
joined as a Friend of the Ecosystem. You ask for the key on the HTE Slack and
give your organization's name and its NPD Organization reference. Step 1 below
finds that reference.

Keep the key out of the conversation. The user sets it in their own shell:

```bash
export NPD_FEEDBACK_API_KEY='...'                         # never paste it into the chat
export NPD_FEEDBACK_BASE_URL='https://directory.cms.gov'  # default; use the host you were given
```

The script hands the key to curl on stdin. It never prints the key or writes it
to disk. If the key is missing, the script stops and says so. Do not ask the
user to paste the key, and do not echo the variable.

## Steps

### 1. Find your own Organization reference

```bash
python3 scripts/npd_feedback.py find-org --name "Your Org Name" --state PA
python3 scripts/npd_feedback.py find-org --npi 1234567893
```

Each line of output is one Organization: `reference`, name, city, state, type,
identifiers, the payer `fpi` when the record carries one, and listed endpoints.
NPI search can return near matches. Check that the NPI appears in
`identifiers` before you use a row.

### 2. Find the counterparty and its endpoint

Look up the other side of the exchange the same way. Then list its endpoints:

```bash
python3 scripts/npd_feedback.py find-endpoints Organization/<id>
```

Rules for references:

- Copy references from the output exactly. NPD ids differ by record type: some
  are NPIs and many are UUIDs. Never build an id from an NPI by hand.
- `counterpartyFpi`: send it only when the payer's NPD record carries one (the
  `fpi` field) or the payer has published it. Never derive or invent one.
- `endpointReference`: send it only if you found the Endpoint you actually
  contacted. Many organizations list none. If that blocked the exchange, the
  report itself is the finding (`directory-discovery` / `endpoint-missing`).
- Leave out any optional field you do not know. Never fill it with a guess.

### 3. Build the report

Ask the user what happened, then build. Report only an exchange that actually
took place, with its real times, as the user describes it.

```bash
python3 scripts/npd_feedback.py vocab     # allowed stages and codes
python3 scripts/npd_feedback.py new \
  --role requester --outcome failure \
  --started 2026-12-10T15:04:05Z --ended 2026-12-10T15:04:07Z \
  --counterparty Organization/<id> --endpoint Endpoint/<id> \
  --operation search-type --resource-type Practitioner \
  --http-method GET --http-status 401 --rating 2 \
  --issue "authentication:credentials-rejected:error:The endpoint rejected the presented credentials."
```

- `--role` refers to the exchange being reported, not to this POST. The side
  that made the request is `requester`, and the side that received it is
  `responder`.
- `--outcome` takes `success`, `partial-success`, `failure` or `unknown`. Send
  reports for exchanges that worked as well as for ones that failed.
- `--issue` takes `stage:code:severity[:description]` and can be repeated. Pick
  the most specific code that fits what you observed, not a guess at the cause.
  A 404 alone does not prove the server was down. A DNS failure or timeout has
  no HTTP status, so leave `--http-status` out (never 0). Use the `other` code
  only with a description.
- Severity: `error` blocked the exchange, `warning` did not, and `information`
  is context only.
- Descriptions say what was observed, in 1000 characters or fewer. Never
  include patient data, tokens, keys, raw request or response bodies, or URLs
  with query strings. The validator warns on common shapes of these, but it
  cannot catch everything.

`new` writes `npd-report-<id>.json` and validates it. To check an existing
file:

```bash
python3 scripts/npd_feedback.py validate npd-report-<id>.json
```

Errors are what the server rejects with 400 or 413: enums, a UUID v4
`reportId`, issue codes that match their stage, timestamps that are not in the
future (5 minutes of skew allowed) and not older than 30 days, at most 50
issues, and a body of at most 256 KiB. Warnings cover what the proposal asks
reporters not to send, plus unknown properties, which the proposal leaves
open.

### 4. Send it, only after the user says yes

A stored report is filed under the user's organization, can name another
organization, and the proposal defines no way to delete or amend it. Show the user the full JSON and wait for
an explicit yes. Then:

```bash
python3 scripts/npd_feedback.py send npd-report-<id>.json            # dry run
python3 scripts/npd_feedback.py send npd-report-<id>.json --confirm  # sends
```

| Response | Meaning | What to do |
| --- | --- | --- |
| 201 + `Location` | stored | keep the receipt; `status: recorded` means stored, not verified |
| 200 | identical retry, original receipt | nothing; it was already stored |
| 400 | the body breaks the contract | read the problem `detail`, fix, rebuild with a new `reportId` |
| 401 | missing or invalid key | check `NPD_FEEDBACK_API_KEY` in the user's shell |
| 403 | the key may not report for that organization | ask whoever issued the key |
| 409 | `reportId` reused with different content | do not edit a sent report; `get` it, or build a new one |
| 413 | body over 256 KiB | shorten the descriptions or drop issues |
| 429 | rate limited | the script waits `Retry-After` and resends the same bytes |

Retries resend the same bytes with the same `reportId`. After a timeout or a
5xx, the script first sends a GET for the `reportId`, because the first POST
may have been stored, and resends unless the GET returns 200 with the stored receipt. Errors come back
as RFC 9457 problem+json and never echo your field values.

### 5. Read a report back

```bash
python3 scripts/npd_feedback.py get <reportId>
```

This returns the same receipt as the original POST. You can read only your own
reports. Another organization's `reportId`, or an unknown one, returns 404.
Nothing in the API shows what the counterparty reported.

### 6. Contract check (optional)

```bash
python3 scripts/npd_feedback.py conformance            # explains, sends nothing
python3 scripts/npd_feedback.py conformance --confirm
```

The check stores one test report marked as a conformance test, with no
counterparty and no endpoint. It then checks the identical retry (200, same
`receivedAt`), the GET (200), a changed body under the same `reportId` (409), a
POST without a key (401), a missing `schemaVersion` (400), and an unknown
`reportId` (404). It also sends a body with an unknown property and records
what came back. That last row is reported as observed, not as pass or fail,
because the proposal does not say what should happen; a 201 there stores a
second test report. Run the check only if the user agrees to those stored
test reports.

## What this skill does not do

- It does not judge fault. A report records one side's view. Differing reports
  from the two sides do not establish who was wrong.
- It does not read the counterparty's report or any aggregate. The API exposes
  neither.
- It does not cover AINPI's own report sandbox (`ainpi.dev/npd-mcp`), which is
  a separate test service and not the CMS API.

## Provenance

AINPI (https://ainpi.dev) is independent research. This skill implements the
published proposal as written. It is not produced, reviewed or endorsed by
CMS, the NPD team or the HTE program. The NPD FHIR API it reads is public and
needs no key.
