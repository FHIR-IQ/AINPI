---
title: NPD connectathon, Endpoint Feedback track
last_updated: 2026-12-10
---

# Test the NPD Endpoint Feedback API with an AI agent

The CMS Health Tech Ecosystem connectathon on 9 and 10 December 2026 has a
Thursday track for the proposed NPD Endpoint Feedback API. A tester reports how
a FHIR exchange with another organization in the National Provider Directory
went: whether it worked, and where it failed if it did not.

Most testers send these reports from Postman. This page covers another option:
an agent skill that lets Claude Code, or a similar AI agent, look up the
organizations, write the report, check it and send it from a plain-language
description.

**Watch the one-minute walkthrough:**
[ainpi.dev/connectathon](https://ainpi.dev/connectathon) (video file:
[npd-endpoint-feedback-walkthrough.mp4](https://ainpi.dev/connectathon/npd-endpoint-feedback-walkthrough.mp4)).

## Is this an accepted way to take part?

Ron Urwongse of H1 announced the track on LinkedIn as a way for anybody to give
feedback on which endpoints work. His post links a
[walk-through of two test cases](https://www.youtube.com/watch?v=5HdKg_cqq2w)
and the [connectathon registration](https://scgcorp.zoom.us/meeting/register/GykYKfWlSS-Ex55gu2xdBg#/registration).
Fred Trotter of the CMS NPD team and Ron Urwongse have both said that an agent
skill like this one is an optional way to take part in the track, aimed at
people who would rather not use Postman or write requests by hand.

That is a statement about the track, not about AINPI. This skill is
independent work from AINPI. CMS, the NPD team, H1 and HTE did not produce,
review or endorse it.

## What you need

- **Claude Code**, or another agent that reads `SKILL.md` files and can run
  commands on your computer. You do not write code yourself, but the agent runs
  a small Python script, so the agent has to be one that can run local
  commands. Chat-only assistants in a browser cannot use it.
- **Python 3.9 or later and curl.** Both come with macOS and most Linux
  systems.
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
against the published rules. It then shows you the JSON and a dry run. It
sends the report only after you say yes.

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

The script was tested against a local mock built from the published proposal
(35 automated tests, including the proposal's own examples), and its lookups
against the live NPD FHIR API at `directory.cms.gov/fhir`. The walkthrough
video shows a real Claude Code session using the installed skill. Its report
is sample input and was not sent.

## Links

- Skill: [databricks/skills/npd-endpoint-feedback](https://github.com/FHIR-IQ/AINPI/tree/main/databricks/skills/npd-endpoint-feedback)
- Proposal (version 0.2): [ftrotter-gov/NPD_EndpointFeedbackAPI](https://github.com/ftrotter-gov/NPD_EndpointFeedbackAPI)
- NPD FHIR API: [directory.cms.gov/fhir](https://directory.cms.gov/fhir/metadata)
- Connectathon repository: [ftrotter-gov/cms_hte_connectathon_npd_repo_dec_2026](https://github.com/ftrotter-gov/cms_hte_connectathon_npd_repo_dec_2026)
