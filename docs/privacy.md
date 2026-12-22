---
title: Privacy policy
version: 0.9.3
last_updated: 2026-12-22
---

# Privacy policy

AINPI is a research project. This privacy policy covers the public website at [ainpi.dev](https://ainpi.dev), the published API at `/api/v1/*`, the search APIs under `/api/npd/*`, and the MCP server at `/api/mcp` and `/api/account/mcp`, including its OAuth sign-in.

## TL;DR

- Cookieless page-view counts through Vercel Web Analytics and Speed Insights. No cookies, no tracking pixels, no fingerprinting, no advertising tags.
- The site collects email + contact info **only** when you explicitly submit a form (Subscribe, Download report, the NPD MCP working group sign-up, a developer key request, a partner application, a watch on NPIs, an NPI removal request).
- Submitted emails are stored in Supabase Postgres (US region) and are used only for the stated purpose. No resale.
- The newsletter is sent by Substack. The subscribe forms sign you up on Substack directly; Substack's privacy policy applies to the list.
- The MCP server (for AI assistants) keeps no tool arguments, except reports sent to the working-group sandbox. It keeps short-lived rate-limit counters and, for a signed-in application, hashed tokens. Some tools send an NPI or a provider's name to public services such as NPPES and CMS's directory API. See "The MCP server" below.
- Removal on request: email [gene@fhiriq.com](mailto:gene@fhiriq.com).
- Providers can have their NPI's page and rows removed from ainpi.dev at [/privacy/remove](/privacy/remove). See [Removal requests](#removal-requests).

## What we collect

**When you browse the site:** Vercel Web Analytics counts page views and Vercel Speed Insights measures page load times. Neither sets cookies or identifies individual visitors. No Google Analytics, no Mixpanel, no Hotjar, no Meta Pixel. Vercel (our hosting provider) also logs request metadata as part of standard web-server operation; those logs are retained per [Vercel's privacy policy](https://vercel.com/legal/privacy-policy).

**When you subscribe to updates:** your email address, which form you used, and the timestamp. We use this to see which pages bring subscribers. The same form signs you up on Substack, which holds the newsletter list and sends it.

**When you download the full report:** your email address, name (optional), organization (optional), stated use case (optional), and the submission timestamp. This form exists so we can tell who's using AINPI research. The information helps us prioritize and reach back out when major findings land.

**When you join the NPD MCP working group:** your organization's name and type, your name, your email address, how you want to take part, the use case you describe (optional), whether you ticked the box to be listed, the submission timestamp, and the IP address and browser user agent the form was sent from. We keep the IP address and user agent only to spot and block abusive submissions. Only your organization's name and type are ever published, on the [/npd-mcp](/npd-mcp) page, and only if you ticked the box and we have checked the sign-up. We use the rest only to coordinate the group. Each sign-up also sends us an email notification with what you submitted.

**When you request a developer key** ([/access](/access)): your organization, your name, your work email, your role and what you want to build (both optional), the submission timestamp, and the IP address and browser user agent the form was sent from (kept only to spot and block abuse). We store the API key only as a hash; the key itself is sent once, to your email, through our email provider (Resend), which keeps a copy of sent messages. We also record when the key was last used, which decides when it lapses. We email you the key, and later at most one reminder about ten days before the key lapses for lack of use and one note when it lapses. If the same address asks again while its key works, we send one reply saying it already has one. We use the rest to follow up about partnering, and each request sends us an email notification with what you submitted. We keep the record so that each address has one key at a time; ask us to delete it at gene@fhiriq.com.

**When you apply to partner** ([/access](/access#partner)): your organization and its type, your name, your work email, your role (optional), what you want to build, the volume and kinds of access you ask for, whether you ticked the box to be listed, the submission timestamp, and the IP address and browser user agent the form was sent from (kept only to spot and block abuse). We keep our decision and which API key it applied to. We use this to review the application and work with you. Each application sends us an email notification with what you submitted, and sends you at most one acknowledgement a day. If we approve it we email you, with a new key if you need one; we store that key only as a hash. These emails go through Resend, which keeps a copy of sent messages. To limit those emails we count them per address under a one-way code derived from the address; the counters are deleted within about three days. Only your organization's name and type are ever published, on the [/partners](/partners) page, and only if we approved the application and you ticked the box. Email gene@fhiriq.com to be taken off the page or to have the application deleted.

**When you verify a roster or sign in an application** (`/api/v1/roster/verify`, the `verify_roster` tool, or OAuth sign-in for the MCP server): for each verification we record which API key made it, how many NPIs it checked, how many were flagged, and when. We do not store the NPIs you send. To answer, we look each NPI up in the live NPPES registry, a public CMS service. When you sign an application in, we store hashes of the codes and tokens issued to it, each tied to your key, and the application's registration (its name, its return addresses and the IP address it registered from). An application that identifies itself by a web address has no registration, and we store only that address with its codes and tokens. The key you paste is checked and not stored again.

**When a working-group participant submits an interaction report** (the test sandbox at `/api/v1/interaction-reports`, or the `report_interaction` tool): the report as sent, which API key sent it, and when it arrived. A report is visible only to the organization that sent it, is never published, and is deleted 90 days after it arrives. Reports are meant to describe test exchanges between organizations; do not put patient data in them.

**When you watch NPIs** (/watch): watch alerts are built but not yet available, so the /watch page does not open and none of the watch data described in this paragraph is collected today. When the service opens, we will keep your email address, the NPIs you asked to watch, when you asked, when you confirmed, and when we last emailed you. Nothing is watched until you confirm through the link we email; a request not confirmed within 7 days is deleted. For each watched NPI we keep what the public sources said at the last daily check (exclusion lists, NPPES status, Medicare's files and the CMS directory release), with no address attached, and the changes we found and have not yet emailed. Every alert has a link to a page with one button that deletes your address, the NPIs it watched and any queued changes at once; the snapshot of an NPI nobody else watches goes with them. To limit emails we count, per day, the emails sent to each address under a one-way code derived from it, never the address itself; those counters are deleted within about three days. Emails are sent by Resend, which keeps a copy of sent messages. We never publish the list of addresses or watched NPIs.

**When you ask for an NPI to be removed:** the NPI, the email address you give for the confirmation, how the request arrived (form, email or by hand), and when it was received, applied and confirmed. We keep this so the NPI stays removed from future releases. It is never published.

**When you file a GitHub issue or open a pull request:** that information is subject to [GitHub's privacy policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement), not ours.

## The MCP server

The MCP server lets an AI assistant, such as a Claude connector or Claude Code, call AINPI's tools. It answers at `/api/mcp`, where a key is optional, and at `/api/account/mcp`, where you sign in with OAuth. This section says what the server receives, what it keeps and for how long, and where it sends what you ask.

**What reaches us.** We receive each tool call the assistant sends: the tool's name and its arguments, such as an NPI, a provider or organization name, a specialty, a city, a state or a ZIP code. We receive only what the assistant puts in a tool call, not the rest of the conversation, and we cannot see what the assistant does with an answer. Each request also carries the IP address it came from. If you send an API key or an OAuth access token, we receive that too.

**What we keep, and for how long.**

- **Tool arguments:** not stored. The one exception is a report sent with the `report_interaction` sandbox tool, kept for 90 days as described above.
- **Rate-limit counters:** each request adds to counters that hold a count of units and an expiry date. We key a counter on your API key's internal ID when you send a key that works, and on the request's IP address when you send none. A key we do not recognize is refused before any counter is touched. We count OAuth registration and sign-in requests per IP address, and the client metadata documents we fetch per IP address and in total. Token requests count against the sign-in they belong to, keyed on part of a hash of its first code, or against the IP address when they match no sign-in. A counter expires 2 minutes (per-minute counters) to 2 days (per-day counters) after it starts, and a daily job deletes expired ones, so a counter is normally gone within about three days. Each server instance also holds per-minute counts in memory, which are gone when the instance stops. Separately, we keep one total per day of units used across all callers, with no caller attached.
- **API keys:** stored as a SHA-256 hash plus the key's first few characters, which identify it in support; never the whole key. We also store the time each key was last used, updated on every request that sends it.
- **OAuth sign-in:**
  - When an application registers, we keep its name, its return addresses and the IP address it registered from. A registration that never completes a sign-in is deleted after a day, the next time any application registers. A registration that completes one is kept, so that its tokens keep working; ask us to delete it.
  - An application can instead give a web address as its identity (an OAuth Client ID Metadata Document). When it does, we fetch the document at that address from our server, with no key, token or IP address of yours attached, and only if the address is https on a public host. We keep the application's name and return addresses from it in the server instance's memory, never in the database, and fetch the document again after 5 minutes to 24 hours, as its own cache header says. They are kept at most 24 hours after a fetch, and are gone sooner when the instance stops. The address itself is stored with each code and token, as a registered application's ID is. We do not store which IP address asked us to fetch it, except in the rate-limit counters above.
  - Codes and tokens are stored only as SHA-256 hashes, each tied to your API key. A sign-in code lasts 10 minutes, an access token 1 hour and a refresh token 30 days. Expired codes and tokens are deleted a day after they expire, the next time the token endpoint is called.
  - Revoking or expiring your API key ends every token issued for it.
- **Roster verification:** a count record per verification, as described above, with no NPIs. It is kept with no scheduled deletion.
- **Short-term caches:** to avoid asking the same public service twice, a server instance keeps recent answers from CMS's directory API, NPPES and the endpoint reads in memory for up to 6 hours. They hold the public record, not who asked, and are gone when the instance stops.

**Where your requests go.** Some tools answer from public services we do not operate. We send them only what the lookup needs, never your key, token or IP address, and never an NPI that was removed at a provider's request.

| Tool | Sent to | What is sent |
|---|---|---|
| `lookup_npi`, `find_clinical_endpoints`, `get_record_issues`, `check_payer_directory_listing` | The CMS National Provider Directory FHIR API (`directory.cms.gov`) and the NPPES NPI Registry API | The NPI; to CMS, also the IDs of the records its answer links to |
| `check_payer_directory_listing` | The public provider directories of Humana, UnitedHealthcare (Optum FLEX) and Molina | The NPI |
| `check_payer_directory_listing` | Cigna's public provider directory | The family and given name NPPES lists for the NPI, because Cigna does not search by NPI |
| `search_practitioners` | The CMS National Provider Directory FHIR API | When the search names a family name: that name, the given name and the state you searched for |
| `check_exclusions` | The NPPES NPI Registry API | Only the NPIs found on the SAM.gov exclusion list |
| `verify_roster` | The NPPES NPI Registry API | Each NPI in the roster |
| `get_endpoint_capabilities` | The FHIR endpoint being read, and only one already in AINPI's index | No NPI or name: two requests for the endpoint's own published capability documents |

The tools also read AINPI's own data. Lookups by NPI and searches by name, organization name or place run as queries on AINPI's copy of the directory in Google BigQuery, with the NPI or the searched text as a query parameter. The Medicare enrollment files are read from AINPI's storage on Cloudflare R2 by a shard number derived from the NPI, not the NPI itself. The other tools read AINPI's published files.

**Logs.** We do not log tool arguments. When a request fails, our server logs the error message, which for some searches can include part of what was searched. Our hosting provider, Vercel, keeps request logs under [Vercel's privacy policy](https://vercel.com/legal/privacy-policy), with request metadata such as the path, the time, the IP address and the user agent. Our code writes no request body to any log. Several tools answer through AINPI's own search route, `/api/npd/search`, and that request's address carries the NPI or the search terms, so Vercel's log of it holds them too.

## How we use submitted information

- **Subscribe:** AINPI findings go out in *FHIR IQ Playbook*, Eugene Vestel's
  free newsletter on Substack, which also carries the *Out of the FHIR* podcast
  and essays. Every issue has an unsubscribe link. If you ticked "also
  subscribe" on the download page, we send one email through Resend with the
  Substack sign-up link. To remove the address saved on ainpi.dev as well,
  email us.
- **Download report:** we record the capture so we can tell who is using the
  research. We may email you about a major update or a follow-up question.
- **NPD MCP working group:** we contact you about the group's work, such as
  drafts to review and testing sessions. Nothing else.

We do not sell, trade, or share your email address with any third party outside
Resend, which delivers our emails and our own notifications about form
submissions, and Substack, which sends the newsletter once you sign up there.

## Where data is stored

- **Supabase Postgres**, hosted in AWS `us-east-2`. Encrypted at rest and in transit.
- **GitHub** for any information you voluntarily submit as an issue, comment, or PR.

No data is stored on AINPI contributors' personal devices.

## Cookies

None. The site sets no cookies of its own.

Browser-level cookies you may see in DevTools (`__cf_bm` etc.) are set by the CDN layer (Cloudflare / Vercel Edge) for bot mitigation and can be cleared without affecting site functionality.

## Third-party services

| Service | Purpose | Data sent |
|---|---|---|
| Vercel | Hosting + CDN | Request metadata (IP, user-agent, path) |
| Supabase | Email + contact storage | Form submissions only, not browsing data |
| Resend | Delivers the download-page sign-up note, removal confirmations, and notifications to us about form submissions | Your email address and the message; for a notification to us, what you submitted in the form |
| Substack | Sends the newsletter | Your email address, from the subscribe form |
| Vercel Web Analytics and Speed Insights | Cookieless page-view counts and page load times | Page path, referrer, browser and device type, country |
| Google BigQuery | Analytics warehouse for audit findings, and the index behind search and NPI lookups | For a search or lookup, the NPI or the searched text as a query parameter; no account data |
| Cloudflare R2 | Storage for the Medicare enrollment files read by NPI lookups | A shard number derived from the NPI |
| CMS National Provider Directory API, NPPES NPI Registry API | Public CMS services read to answer NPI lookups, searches and roster checks | An NPI, or a searched name and state; see "The MCP server" above |
| Humana, UnitedHealthcare (Optum FLEX), Molina and Cigna public provider directories | Read by the `check_payer_directory_listing` tool | An NPI, or for Cigna the name NPPES lists for it |
| GitHub | Source hosting, issues, discussions | Your GitHub activity, per GitHub's privacy policy |

No other third parties. No advertising networks. No data brokers. The public services above receive no key, token, IP address or email address of yours.

## Your rights

- **Access:** email us; we'll send you the record we have.
- **Correction:** email us with what to fix.
- **Deletion:** email us; we'll remove the record within 7 days and confirm.
- **Export:** email us; we'll send you your record in JSON.

Contact: [gene@fhiriq.com](mailto:gene@fhiriq.com).

## Removal requests

If you are the provider identified by an individual NPI, or authorized to act
for them, you can ask for that NPI to be removed from ainpi.dev using the form at
[/privacy/remove](/privacy/remove). Every provider page links to it with the NPI
already filled in. Requests are processed automatically, with no manual step:
search stops showing the NPI within minutes, the page and files are updated
within 6 hours, and the whole removal is complete within 7 days at the latest.
Removals stay in effect for every later data release.

The process covers individual providers. If the NPPES registry lists the NPI
as an organization's, nothing is removed and we send an automated reply saying
so: organization records come from public CMS data.

Removal covers, on ainpi.dev:

- the individual page at `/npi/<npi>`, which then returns "not found";
- the NPI's rows in our downloadable files and in the `/api/v1/` files;
- AINPI's search results, including the AI-agent (MCP) tools.

Applying a request does not change published aggregate counts. A removed record
still counts toward every total, and a file that lost rows says how many in a
`suppressed_rows` field, without saying which. When the data is later
regenerated from files that had rows removed, a few derived counts can shift by
a handful of providers.

Removal covers ainpi.dev pages, files and search only, not the CMS source data
or other services. The site's source and data files are published as a public
project on GitHub, and earlier versions of those files remain in the project's
history.

When removal is complete, we send one automated email to the address you gave.
It comes from an unmonitored address and replies are not read. Search engines
drop the old page when they next crawl it.

## Children's data

AINPI is a technical research site. We do not knowingly collect personal information from anyone under 16.

## Changes to this policy

This document is versioned in the repository at [`docs/privacy.md`](https://github.com/FHIR-IQ/AINPI/blob/main/docs/privacy.md). Material changes bump the `version` field in the front matter and are announced via the Subscribe list (when that's live).

## Contact

**FHIR IQ**
Eugene Vestel
[gene@fhiriq.com](mailto:gene@fhiriq.com)
