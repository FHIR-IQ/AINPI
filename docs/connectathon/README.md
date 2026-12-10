---
title: NPD connectathon, Endpoint Feedback track
last_updated: 2026-12-10
---

# Test the NPD Endpoint Feedback API with an AI agent

The CMS Health Tech Ecosystem connectathon on 9 and 10 December 2026 has a
Thursday track for the proposed NPD Endpoint Feedback API. A tester reports how
a FHIR exchange with another organization in the National Provider Directory
went: whether it worked, and where it failed if it did not.

The track's own walkthrough sends the requests by hand. This page covers another
option: an agent skill that lets Claude Code, or another agent that reads
`SKILL.md` files and runs local commands, look up the organizations, write the report, check it and send it from a plain-language
description.

**Watch the one-minute walkthrough:**
[ainpi.dev/connectathon](https://ainpi.dev/connectathon) (video file:
[npd-endpoint-feedback-walkthrough.mp4](https://ainpi.dev/connectathon/npd-endpoint-feedback-walkthrough.mp4)).

## Is this an accepted way to take part?

Ron Urwongse of H1 announced the track on LinkedIn as a way for anybody to give
feedback on which endpoints work or do not work. His post links a
[walk-through of two test cases](https://www.youtube.com/watch?v=5HdKg_cqq2w)
and the [connectathon registration](https://scgcorp.zoom.us/meeting/register/GykYKfWlSS-Ex55gu2xdBg#/registration).
Fred Trotter of the CMS NPD team and Ron Urwongse have both said that using an
agent skill is an optional way to take part in the track.

That is a statement about the track, not about AINPI. This skill is
independent work from AINPI. CMS, the NPD team, H1 and HTE did not produce,
review or endorse it.

## What you need

- **Claude Code**, or another agent that reads `SKILL.md` files and can run
  commands on your computer. You do not write the requests yourself, but the agent runs
  a small Python script, so the agent has to be one that can run local
  commands. Chat-only assistants in a browser cannot use it.
- **Python 3.9 or later and curl.** curl comes with macOS and most Linux
  systems. On macOS, Python 3 comes with Apple's Command Line Tools
  (`xcode-select --install`).
- **A beta reporter key, only for sending.** Looking up organizations and
  writing and checking reports work without one. The proposal's
  [client guide](https://github.com/ftrotter-gov/NPD_EndpointFeedbackAPI/blob/main/ClientImplementation.md)
  explains who can get a key and how to ask for one.

## Install

In Claude Code:

```text
/plugin marketplace add FHIR-IQ/AINPI
/plugin install provider-data-skills@ainpi
```

For another agent, copy the skill folder into that agent's skills directory:

```bash
D=~/.claude/skills/npd-endpoint-feedback   # change to your agent's skills directory
R=https://raw.githubusercontent.com/FHIR-IQ/AINPI/main/databricks/skills/npd-endpoint-feedback
mkdir -p "$D/scripts"
curl -fsSL "$R/SKILL.md" -o "$D/SKILL.md"
curl -fsSL "$R/scripts/npd_feedback.py" -o "$D/scripts/npd_feedback.py"
```

## Use it

Describe what happened, in your own words. For example:

> Use the npd-endpoint-feedback skill. Find my organization, Example Health
> Partners in Ohio, in the NPD so I have the reference for my beta key request.

> I called the FHIR endpoint of Example Health Plan at 15:04 UTC today. A
> Practitioner search returned HTTP 401. Build a report, validate it and show
> me the dry run.

> The organization I needed has no FHIR endpoint listed in the NPD. Report that
> as a failure at the directory discovery stage.

The agent finds the Organization and Endpoint references in the public NPD
FHIR API, writes the report using the proposal's issue codes, and checks it
against the proposal's version 0.2 rules. It then shows you the JSON and a dry run. The
skill tells the agent to send only after you say yes, and the script does not
send without `--confirm`.

## Before you send

- **Report only what happened.** A stored report is filed under your
  organization and can name another organization. The proposal defines no way
  to delete or amend it.
- **Keep the key out of the chat.** Set it in your own terminal with
  `export NPD_FEEDBACK_API_KEY='...'`. The script passes it to curl and never
  prints it.
- **No patient data, tokens or raw responses** in a report's descriptions.
  Describe what you observed.
- If something in the skill disagrees with the proposal, the proposal is
  right. Open an issue on [FHIR-IQ/AINPI](https://github.com/FHIR-IQ/AINPI/issues).

## How far it has been tested

On 10 December 2026 the skill's contract check ran against the live Feedback
API at `directory.cms.gov` with a beta key. All seven checks returned what the
proposal says they should: 201 with a `Location` header for a new report, 200
with the same `receivedAt` for an identical retry, 200 for reading the report
back, 409 for a reused `reportId` with different content, 401 without a key,
400 without `schemaVersion`, and 404 for an unknown `reportId`. The proposal
does not say how the server treats an unknown property; the live API answered
400. The run stored one test report, marked as a conformance test and naming
no counterparty.

The script also has 35 automated tests against a local mock built from the
proposal, including the proposal's own examples, and its lookups were run
against the live NPD FHIR API at `directory.cms.gov/fhir`. The walkthrough
video shows a real Claude Code session using the installed skill. Its report
is sample input and was not sent.

## Async test run results, 10 December 2026

AINPI has audited and evaluated the National Provider Directory since its
first public release in April 2026. We were glad to take part in this
connectathon, and to send what we found back to the NPD team through the
directory's own feedback channel.

### What the track asked for, and what we did

The track repository describes the loop: entity A finds entity B and its
endpoint in the NPD, tries a FHIR exchange with B, and reports to the NPD
how it went. Ron Urwongse's walkthrough video runs it as six steps (search the
NPD for FHIR endpoints, read an organization, find its FHIR endpoints, check
the endpoint's CapabilityStatement, submit feedback, read the receipt back)
and two test cases:

1. **An organization with a working endpoint.** Ron finds Johns Hopkins,
   checks its CapabilityStatement and reports a success.
2. **An organization with no usable endpoint.** Ron searches for Inova Fairfax
   Hospital, finds 12 Organization records and none with a linked FHIR
   endpoint, and reports a failure with `directory-discovery /
   endpoint-missing`.

After the live sessions we ran both cases at scale with the skill and our
beta key, reporting as the requester. All 52 reports were stored (HTTP 201),
and we read all 52 receipts back (HTTP 200). The reports went only to the
NPD, as the proposal specifies. We did not test the responder side, because
FHIR IQ does not operate an endpoint listed in the NPD.

### Test case 1 at scale: 40 endpoints the directory lists

We drew 40 FHIR REST endpoints at random from those an NPD Organization lists
in the 2026-12-09 release, at most two per host, and confirmed each endpoint
and organization id on the live NPD FHIR API. For each one we sent a single
unauthenticated `GET <address>/metadata`.

- **28 succeeded**: the server returned a FHIR 4.0.1 CapabilityStatement. One
  of the 28 answered only on a retry after its first request timed out at 20
  seconds, and its report says so as a warning.
- **12 failed, and all 12 for the same reason.** The NPD types the endpoint
  as `hl7-fhir-rest`, but the address is a Medicare Advantage provider
  directory index file (a JSON file that lists per-resource files), not a FHIR
  base URL. All 12 are listed by Medicare Advantage plan organizations. A
  client that trusts the connection type and asks the server for its
  capabilities gets a file back. We reported these as `directory-discovery /
  directory-data-mismatch`. One host also refuses
  `Accept: application/fhir+json` with 406 and serves the same file to
  `application/json`.
- **How common this is:** in the whole 2026-12-09 file, 481 of the 122,621
  FHIR REST endpoints have an address ending in `.json`, `.ndjson`, `.zip` or
  `.gz`, across 115 hosts. That is a floor: some index files sit at a path
  with no extension. The sample capped each host at two endpoints, so its 12 of
  40 is not a rate.

### Test case 2 at scale: 12 hospitals, searched by name

We drew 12 acute care hospitals at random from the CMS Hospital General
Information file and searched the live NPD for each by name, with a city or
state filter, the way Ron searched for Inova Fairfax. NPD name search matches
from the start of the name, and CMS facility names often differ from NPD
names, so we refined one query per hospital by hand and recorded it. We
checked every Organization record returned for a linked FHIR endpoint in both
directions.

- **1 hospital reached a working endpoint**: Crystal Clinic Orthopaedic
  Center, whose record links a Cerner endpoint that returned a FHIR 4.0.1
  CapabilityStatement.
- **10 hospitals had records but no linked FHIR endpoint**
  (`endpoint-missing`), between 1 and 47 records each. In two of them the
  search did turn up an endpoint, but on another record: a sister hospital's
  in one case and the hospital's pharmacy, a DSTU2 base, in the other.
- **1 hospital was not found** (`organization-not-found`): no NPD
  Organization record matched Saint Camillus Medical Center in Texas.

Twelve hospitals is a small sample, so this does not estimate a rate. It
matches what the bulk files show: on the 2026-12-09 release only 37,194 of
122,621 FHIR REST endpoints are listed by any Organization or role record (see
the [endpoint linkage update](https://ainpi.dev/findings/endpoint-org-linkage)).

### What we would suggest

- Give Medicare Advantage directory index files a connection type of their
  own, or one of the types in the NPD endpoint type file, so a client can tell
  a file download from a FHIR server before calling it.
- Link hospital Organization records to the FHIR endpoints their EHR vendors
  already publish. Most hospitals in our sample have one or more records and
  no endpoint on any of them.

Per-endpoint and per-hospital results, with the queries used:
[async-run-2026-12-10.json](https://ainpi.dev/connectathon/async-run-2026-12-10.json).

## Links

- Skill: [databricks/skills/npd-endpoint-feedback](https://github.com/FHIR-IQ/AINPI/tree/main/databricks/skills/npd-endpoint-feedback)
- Proposal (version 0.2): [ftrotter-gov/NPD_EndpointFeedbackAPI](https://github.com/ftrotter-gov/NPD_EndpointFeedbackAPI)
- NPD FHIR API: [directory.cms.gov/fhir](https://directory.cms.gov/fhir/metadata)
- Connectathon repository: [ftrotter-gov/cms_hte_connectathon_npd_repo_dec_2026](https://github.com/ftrotter-gov/cms_hte_connectathon_npd_repo_dec_2026)
