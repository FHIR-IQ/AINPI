---
title: Working with the CMS provider directory
last_updated: 2026-12-30
---

# Working with the CMS provider directory: a guide for people and AI agents

How to find the data, what each record means, how to test it, what is wrong with it today, and what you can build. Written for developers, analysts and anyone setting up an AI agent on provider data.

This is independent work by FHIR IQ and its open-source project AINPI. It is not produced, reviewed or endorsed by CMS. API behavior was checked with live requests on December 30, 2026. Counts are from the December 10, 2026 release unless a line says otherwise.

| You want to | Go to |
| --- | --- |
| Look up one provider now | [Find a provider](https://ainpi.dev/find) |
| Copy a query | [Queries to copy](#queries-to-copy) |
| Connect an AI agent | [Use it with an AI agent](#use-it-with-an-ai-agent) |
| See what is wrong with the data | [Current checks and known issues](#current-checks-and-known-issues) |
| Add other data sets | [Combine it with other data](#combine-it-with-other-data) |
| Get a project idea | [What you can build](#what-you-can-build) |

## Start with the CMS resources

CMS runs the API and the downloads. The GitHub repositories are kept by people who work on CMS's National Provider Directory (NPD).

| You want to | Use |
| --- | --- |
| Read the API documentation | [NPD developer page](https://directory.cms.gov/developers), [OpenAPI description](https://directory.cms.gov/fhir/api-docs) and [CapabilityStatement](https://directory.cms.gov/fhir/metadata) |
| Run example queries in a browser | [NPD tutorials](https://ftrotter-gov.github.io/npd_tutorials/) |
| Check whether a problem is already known | [Confirmed bugs and workarounds](https://github.com/ftrotter-gov/npd_tutorials/blob/main/NPD%20FHIR%20Queries/confirmed_bugs.md) |
| Find a repository or code set | [NPD resource index](https://github.com/ftrotter-gov/npd_resources) |
| Load the full directory | [Bulk downloads](https://directory.cms.gov/downloads) and their [manifest](https://directory.cms.gov/downloads/manifest.json) |
| Trace a health plan to its endpoints | [CMS Payer Endpoint Seed](https://github.com/ftrotter-gov/CMSPayerEndpointSeed) |
| Add a data test | [NPD Data Expectations](https://github.com/ftrotter-gov/npd_data_expectations) |
| Report how a connection went | [NPD Endpoint Feedback API](https://github.com/ftrotter-gov/NPD_EndpointFeedbackAPI), a proposal with a beta service |

## Choose a way in

| Way in | Best for | Key needed |
| --- | --- | --- |
| CMS FHIR API, `https://directory.cms.gov/fhir` | One provider, one organization or one plan, live | No |
| CMS bulk files | Counts, trends and joins. Eight files with one JSON record per line, compressed with zstd: 3.1 GB compressed and 42 GB uncompressed | No |
| [AINPI MCP server](https://ainpi.dev/developer#mcp), `https://ainpi.dev/api/mcp` | An AI agent that answers questions about providers | For most tools, no |
| [AINPI on Databricks](https://ainpi.dev/databricks) | SQL across releases without loading the files yourself | A Databricks account, or an open sharing credential |
| [AINPI JSON files](https://ainpi.dev/developer/api) | Published counts and findings, ready to use | No |

CMS serves only its latest release. AINPI's Databricks archive keeps five: May 8, August 20, October 7, November 3 and December 10, 2026. It holds six of the eight record types, without HealthcareService and InsurancePlan.

## What each record means

The directory uses eight FHIR resource types. FHIR is the HL7 standard for exchanging health data.

| Record | What it is | What it is not |
| --- | --- | --- |
| Practitioner | A person with an NPI | Proof that the person is seeing patients |
| PractitionerRole | A link from a person to an organization, a place or an insurance network | A job. 13,926,549 of 23,678,156 name no organization and describe network membership |
| Organization | A provider organization, a payer, or a group of records that share a tax ID | Always one legal entity. Read the type code first |
| OrganizationAffiliation | A link between two organizations | Proof of ownership. It does not say what the relationship is |
| Location | A place where care is given | A record with a stable ID. No reliable key exists across releases |
| Endpoint | An electronic address: Direct secure messaging or a FHIR server | A working connection. It is only a listing |
| HealthcareService | A service, or membership in a network | A full service catalog |
| InsurancePlan | A health plan and the organization that owns it | A list of the plan's providers |

Organization type codes: `prov` is a provider (2,003,001 records), `pay` is a payer (786), `team` is a care team (639) and `govt` is government (65). The records with no code (84,399) are mostly groups by tax ID. Do not count them as providers.

Identifiers, joins and joins to avoid are in the [primer](https://ainpi.dev/primer).

## Queries to copy

Each query sends `Prefer: handling=strict`, so a misspelled filter returns an error instead of unfiltered records.

### Look up an organization by NPI

```
curl -sS -G 'https://directory.cms.gov/fhir/Organization' \
  -H 'Accept: application/fhir+json' \
  -H 'Prefer: handling=strict' \
  --data-urlencode 'identifier=http://hl7.org/fhir/sid/us-npi|1194832477' \
  --data-urlencode '_include=Organization:endpoint'
```

This can return two organizations: the NPI's own record, and a parent record grouped by tax ID. Keep the one whose type is `prov`. `_include` asks the server to send linked records in the same response, and the response mixes the endpoints of both organizations. Keep only the endpoints whose IDs are in the `prov` record's `endpoint` list.

### Find Direct addresses, or FHIR endpoints

90% of the endpoints are Direct addresses, which work like secure email between clinical systems. Use the connection type to pick the kind you need.

| You need | Filter | Active records |
| --- | --- | --- |
| Direct secure messaging | `connection-type=direct-project` | 1,158,008 |
| A FHIR server | `connection-type=hl7-fhir-rest` | 122,621 |

```
curl -sS -G 'https://directory.cms.gov/fhir/Endpoint' \
  -H 'Accept: application/fhir+json' \
  -H 'Prefer: handling=strict' \
  --data-urlencode 'connection-type=direct-project' \
  --data-urlencode 'status=active' \
  --data-urlencode '_count=5'
```

**For one organization,** run the NPI query above. Take the IDs in the `prov` record's `endpoint` list, then keep the ones whose `connectionType.code` is `direct-project`. Do not filter the whole response by type. For this NPI on December 30 it held 8 Direct addresses, and only 3 were in the organization's own record. The others came from the parent and can belong to other organizations. `Endpoint?organization=` can miss some: it returned 2.

**For one person,** find their roles with `PractitionerRole?practitioner=<NPI>`, collect the IDs in each role's `endpoint` list, and request them with `Endpoint?_id=<id>,<id>&connection-type=direct-project`. Most Direct addresses are listed on a role: 1,145,043 of 1,158,008, by our count of the December 10 bulk files.

The API has no search by the address itself. To go from an address to its owner, use the bulk files.

### Go from a payer to its provider directory

```
curl -sS -G 'https://directory.cms.gov/fhir/Organization' \
  -H 'Accept: application/fhir+json' \
  -H 'Prefer: handling=strict' \
  --data-urlencode 'identifier=https://directory.cms.gov/payer_identification_system/cms_contract_id|H4523' \
  --data-urlencode '_include=Organization:endpoint'
```

Replace `H4523` with the plan's CMS contract number. This returns every endpoint the payer lists, not only its directory. H4523 returned 12 on December 30, all named `FHIR API` with the same connection type, so only the address tells them apart. Here the directory is the one containing `providerdirectorydata`. Other payers use other paths. Open the address and check that it returns practitioners or organizations.

491 of 786 payers list an endpoint, and 438 list at least one address we classify as a provider directory. [How we counted](https://ainpi.dev/findings/ndh-payer-endpoint-coverage).

## Behavior that can mislead your code

**In the FHIR API**

- An unknown search parameter is ignored. You get HTTP 200, unfiltered records and a warning. Strict handling turns that into HTTP 400.
- Search with `http://hl7.org/fhir/sid/us-npi`. The other NPI system address, `http://terminology.hl7.org/NamingSystem/npi`, returned nothing. The May 8 bulk file used the second form, so accept both when you read files.
- Pages stop at 100 records, even if you ask for more. Follow the `next` link until there isn't one.
- A broad search across linked records is refused as `too-costly`. Find the ID first, then search by reference.

**In the bulk files**

- Do not store record IDs as permanent keys. Every Endpoint and Location ID was replaced in both the May 8 and August 20 releases. Use the NPI for people and provider organizations, and the address for endpoints. Payer and tax-ID records have no NPI of their own.
- IDs lost their type prefix between the November 3 and December 10 releases (`Practitioner-<NPI>` became `<NPI>`). Strip the prefix before you compare releases.
- A repeating field can hold several values. Reading only the first undercounts specialties, names and addresses.
- After any query that returns zero, check that the field still exists and still uses the same code system. Several field formats changed during 2026.

**In the NPI Registry**

- It returns at most 1,200 results for a search, and repeats records past that point without an error. Narrow the search instead.

## Current checks and known issues

AINPI runs 12 open rules on every release. Each has a control, so an empty file cannot pass as "no problems found". All results are at [Directory Readings](https://ainpi.dev/readings), and the rules are [public domain code](https://github.com/FHIR-IQ/AINPI/tree/main/ndh_quality).

| Question | December 10, 2026 | What to know |
| --- | --- | --- |
| Is every NPI well formed? | Yes, all 9,650,027 | Check digit only. It does not show that the NPI is active |
| Do roles point to records that exist? | Yes, all 33,429,763 references | References to a person or an organization |
| Are Social Security numbers exposed? | None found in the names or identifiers of 7,578,182 practitioner records | Checks the form 000-00-0000. Numbers without dashes are not checked |
| Does a practitioner have a phone number? | 97.9% | 158,029 have none |
| Do a person's specialty and their role's specialty agree? | 97.7% | Compared for 3,274,078 pairs |
| Does a FHIR endpoint name its managing organization? | 15.6% | 30.4% if you count any record that links to the endpoint. 85,387 of 122,621 have no link in either direction (our count) |
| Does a payer list an endpoint? | 491 of 786 | None did on October 7 |
| Can you tell that an organization is a pharmacy? | No. None carries a pharmacy taxonomy code (our count) | A name search is approximate |
| Does a missing role mean a person has no job? | No | In Pennsylvania on October 7, role coverage tracked Medicare billing. [Read this before counting](https://ainpi.dev/findings/role-gap-composition) |

A reading describes the file. It is not a score for CMS, a payer or a provider.

## Suggested improvements

None of these needs a change to the API's structure.

| Who | Change | What it would allow |
| --- | --- | --- |
| CMS | Fill in the managing organization on FHIR endpoints | Going from an address to its owner |
| CMS | Add taxonomy codes to organizations | Finding every pharmacy, lab or clinic by type |
| CMS | Keep record IDs the same between releases, or publish a list of old and new IDs | Measuring what was added and removed |
| CMS | Keep older releases available | Checking a past result |
| Payers | List an endpoint on the payer record and on each plan | Going from a plan to its directory |
| EHR vendors | Publish the NPI beside each address in endpoint lists | Matching addresses to providers without guessing from names |
| Providers | Add a Direct address or FHIR endpoint in [NPPES](https://nppes.cms.hhs.gov/) and correct old addresses | Being found by other systems |

To report a problem, use the CMS repositories above. Include the query, the date and what you expected.

## Combine it with other data

The directory says who and where. These public sources add whether a provider is active, excluded or enrolled. Join them on NPI unless the table says otherwise.

| Source | What it adds | Watch for |
| --- | --- | --- |
| [NPPES](https://npiregistry.cms.hhs.gov/api-page) | Current status, name history, licenses | Providers report it themselves |
| [OIG exclusions](https://oig.hhs.gov/exclusions/) and [SAM.gov](https://sam.gov/) | Federal exclusions | Many entries have no NPI. A match needs a name check |
| [Order and Referring](https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment/order-and-referring) | Whether a clinician can order and refer in Medicare | Each update is a new dataset ID |
| [Opt Out Affidavits](https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment/opt-out-affidavits) | Who left Medicare, and the dates | Check the end date |
| [Provider enrollment](https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment/medicare-fee-for-service-public-provider-enrollment) | Medicare provider type | Quarterly |
| [Doctors and Clinicians file](https://data.cms.gov/provider-data/dataset/mj5m-pzi6) | Which group a clinician bills with | Medicare clinicians only |
| [EHR vendor endpoint lists](https://ainpi.dev/findings/vendor-endpoint-attribution) | An owner for many unnamed FHIR addresses | It is the vendor's claim. Long lists are weaker evidence |

Three rules keep a combined record honest:

1. Show the source and its date beside every fact.
2. Keep three answers apart: found, none found, and not checked.
3. When two sources disagree, show both. Do not pick a winner without a reason.

You can see this on any AINPI provider page. It puts the CMS record beside NPPES, exclusions, Medicare enrollment, hospital affiliations and endpoints, compares them one fact at a time, and lists where to fix each problem. Start at [Find a provider](https://ainpi.dev/find).

## Use it with an AI agent

### Connect the tools

MCP (Model Context Protocol) is a standard way to give an AI agent tools. The AINPI server has 17.

```
# Claude Code
claude mcp add --transport http ainpi https://ainpi.dev/api/mcp

# Codex
codex mcp add ainpi --url https://ainpi.dev/api/mcp
```

| Ask your agent to | Tool it uses |
| --- | --- |
| Find a provider or organization | `lookup_npi`, `search_practitioners`, `search_organizations`, `lookup_organization` |
| Find an endpoint and see what it supports | `find_clinical_endpoints`, `get_endpoint_capabilities` |
| Show what is wrong with one record | `get_record_issues` |
| Check exclusions or Medicare enrollment | `check_exclusions`, `check_medicare_enrollment` |
| Check a list of providers | `verify_roster` |
| Ask whether four payers list a provider | `check_payer_directory_listing` |
| Read published measurements | `list_findings`, `get_finding`, `get_state_audit`, `check_npi_cohort` |
| Practice reporting a connection | `report_interaction`, `get_interaction_report`. A sandbox. Reports do not reach CMS |

Roster checks and live endpoint reads need a [free developer key](https://ainpi.dev/access). The two sandbox tools need a key from the [MCP working group](https://ainpi.dev/npd-mcp). Some tools read the October 7 release, so check the date in each answer.

### Add the skills

A skill is a written set of instructions that an agent loads when a task needs it. [Nine are public](https://github.com/FHIR-IQ/AINPI/tree/main/databricks/skills) under Apache 2.0.

| Skill | Use it to |
| --- | --- |
| `provider-directory` | Query the release archive and call the MCP tools |
| `provider-data-answers` | Give numbers with a source, and say when the data cannot answer |
| `provider-data-quality` | Audit accuracy, completeness and currency |
| `provider-entity-resolution` | Match providers across sources |
| `provider-roster-reconciliation` | Check a roster and sort what needs action |
| `fhir-endpoint-assessment` | Decide whether a provider or payer can be reached |
| `healthcare-data-analyst` | Take a health data question to a defensible result |
| `provider-data-mdm` | Design provider master data |
| `npd-endpoint-feedback` | Prepare endpoint feedback reports |

In Claude Code:

```
/plugin marketplace add FHIR-IQ/AINPI
/plugin install provider-data-skills@ainpi
```

In Codex or another agent that reads the [agentskills.io](https://agentskills.io) format, copy the folders into its skills directory. On Databricks, install them from the [Marketplace listing](https://marketplace.databricks.com/details/3e22fcb4-1fde-4050-8e51-e7b0c948f85c). Agent skills are in preview there, so your workspace may need the preview turned on.

### Test the agent before you trust it

[Fifty benchmark questions](https://github.com/FHIR-IQ/AINPI/tree/main/databricks/context-engine/benchmarks) come with expected answers and sources. Ten should not get a plain number, because the data cannot support one. We have not yet scored an agent on them. Score four things separately:

1. **Value:** does the number match?
2. **Release:** does the answer name the release?
3. **Source:** can a reader open the source and find it?
4. **Refusal:** does the agent say so when the data cannot answer?

## Good practice

1. Name the release in every result.
2. Publish the numerator and denominator with each percentage.
3. Test every zero. Confirm that the query could have found something.
4. Compare releases only when the method is the same for both.
5. Match people on NPI, never on name alone.
6. Check a provider at the original source before you act on a result.
7. Ask for one page at a time, and keep a copy instead of repeating a request.
8. Never publish a login, a key or a personal identifier found in an address or a record.

## What you can build

The first four work today. The rest are ideas, and the data for them is public.

| Project | Status |
| --- | --- |
| A provider profile that compares sources and shows what to fix | [Live](https://ainpi.dev/find) |
| A roster check for a clinic or health plan | [Live, with a free key](https://ainpi.dev/access) |
| A state view of the chain from clinician to endpoint | [Live for Pennsylvania](https://ainpi.dev/states/pa/connectivity) |
| A measure of each release | [Live](https://ainpi.dev/readings) |
| An agent that scans one vendor's addresses for wrong or missing owners | Idea |
| An agent that compares a payer's directory with the CMS directory | Idea |
| A one-page summary for each payer, vendor or health system | Idea |
| A pharmacy finder that uses phone and fax when no endpoint exists | Idea |
| A referral tool that picks Direct or FHIR for each recipient | Idea |

For any project that names an organization, show the counts and their source. Let the organization see and correct its record. Do not turn a data gap into a grade.

Want to build one? Get a [developer key](https://ainpi.dev/access), join the [MCP working group](https://ainpi.dev/npd-mcp), or [open an issue](https://github.com/FHIR-IQ/AINPI/issues). This guide is on [GitHub](https://github.com/FHIR-IQ/AINPI/blob/main/docs/npd-developer-guide.md), and corrections are welcome.
