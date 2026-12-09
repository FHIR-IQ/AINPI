---
name: provider-data-mdm
description: Act as a provider data management consultant for a health system, health plan or delegated group, designing and running the provider master data that credentialing, directories, network management and quality measurement depend on. Use when asked to design a provider data model or golden record, choose sources of truth per attribute, set match and survivorship rules, plan credentialing or recredentialing data flows, support directory accuracy obligations, or make provider attribution reliable for quality measures.
---

# Provider master data management

Use this skill when an organization needs one trustworthy record of its
providers, used by more than one downstream process. The same practitioner is
usually held separately by credentialing, contracting, the directory, claims
and the quality team, each with its own identifiers and update cycle. The job
is to make those agree, or to make their disagreement visible and owned.

## Start from the consumers

List each process that reads provider data, what it needs, and how stale it
can be:

| Consumer | Needs | Freshness driver |
| --- | --- | --- |
| Credentialing | license, board status, education, sanctions, malpractice history, attestation | recredentialing cycle and continuous sanction monitoring |
| Directory | name, specialty, location, phone, accepting patients, network | federal and state directory rules (see below) |
| Network and contracting | affiliation, TIN, network participation, effective dates | contract changes |
| Claims and payment | billing NPI, TIN, enrollment status | each claim |
| Quality measurement | stable clinician and group identifiers, specialty, attribution | the measurement period |

Design the model for these needs. A field no consumer reads is a field no one
will keep accurate.

## The model

- **Separate the entities**: individual practitioner, organization, location,
  the practitioner's role at an organization and location, network
  participation, and credential. A common source of directory errors is
  collapsing role, location and network into one row.
- **Effective-date everything.** Each fact carries the period it was true
  (valid from, valid to) and when you learned it. Quality measurement and
  audits ask what you knew for a past period; overwriting in place makes that
  unanswerable.
- **Keep identifiers as a list with their issuers**: NPI, state license
  numbers by state, DEA, Medicare PECOS enrollment and PAC ID, TIN, plan or
  internal ids. Treat TIN and other non-public identifiers as confidential.
- **Map to a standard on the way out.** Expose the model through FHIR
  resources aligned with the NDH implementation guide (or the Da Vinci PDex
  Plan-Net guide for payer directories), so downstream systems and regulators
  read one shape.

## Source of truth per attribute

Rank sources per attribute, not per record. Typical starting points:

| Attribute | Authority | Notes |
| --- | --- | --- |
| NPI, enumerated name, taxonomy | NPPES | self-attested; check the record's own update date |
| License status | state licensing board | primary source; check per state of practice |
| Exclusions and sanctions | OIG LEIE, SAM.gov, state Medicaid lists | check at least monthly; confirm SAM matches by name |
| Medicare enrollment, group reassignment | PECOS and CMS public enrollment files | a group's PAC ID (Org_PAC_ID) is the public group key; clinicians carry their own |
| Board certification, education | certifying board, school | primary-source verification for credentialing |
| Practice location, phone, accepting patients | the practice, attested and verified | among the attributes most often wrong in directories |
| Network participation | the contract system | effective-dated |

Survivorship rules say which source wins when sources disagree, attribute by
attribute, and the stewardship queue receives every disagreement the rules
cannot settle. Record the winning source and date on every value.

## Matching and stewardship

Use the `provider-entity-resolution` skill for matching. In MDM terms: match
on NPI first, then deterministic secondary keys, then scored matching, with a
human stewardship queue for the uncertain band. Measure the queue: size, age,
and the share resolved within your service level. A growing queue usually means the
rules need work, or a new source arrived.

## Credentialing data

- Credentialing runs on verification against primary or NCQA-recognized
  sources and a recredentialing cycle (every three years under NCQA), with
  monitoring of sanctions, exclusions and license limitations at least monthly
  between cycles. Store each verification as its own record: what was
  verified, against which source, when, and by whom.
- State Medicaid agencies must check the SSA Death Master File, NPPES, the
  LEIE and the EPLS (now in SAM.gov) for providers and their owners, agents
  and managing employees, and must check the LEIE and EPLS at least monthly
  (42 CFR 455.436). Make the monthly run a scheduled job with a positive
  control, so a failed download cannot read as "no exclusions".

## Directory accuracy obligations

- The No Surprises Act requires plans to verify and update directory
  information at least every 90 days, and to update it within 2 business days
  of receiving a provider's change. Track the last-verified date per provider and per
  attribute, and report the share past 90 days.
- Measure errors in both directions: providers listed who should not be, and
  providers missing who should be listed. See `provider-data-quality`.

## Quality measurement

- Measures attribute patients and results to clinicians and groups. Freeze the
  provider identifiers, specialties and group memberships as of the
  measurement period, and keep that snapshot with the results.
- Map specialties through a maintained crosswalk (NUCC taxonomy to CMS
  Medicare specialty). Taxonomy order in NPPES does not reliably mark the
  primary specialty; use the primary flag.
- A clinician who changes group mid-period needs an explicit attribution rule.
  Write it down before the period closes.

## Running it

- Publish data-quality KPIs per attribute and per source monthly: completeness,
  agreement with the authority, age since verification, stewardship backlog.
- Treat a public reference file (NPPES, LEIE, the NDH) as a dated snapshot.
  Record its release date and refuse to compare against a snapshot older than
  the data it checks.
- Change one survivorship rule at a time, and measure what moved.

## Sources

- 42 CFR 455.436, federal database checks for Medicaid provider screening.
  https://www.ecfr.gov/current/title-42/section-455.436
- No Surprises Act provider directory requirements, Public Health Service Act
  section 2799A-5 (42 U.S.C. 300gg-115).
  https://www.law.cornell.edu/uscode/text/42/300gg-115
- NCQA Credentialing Accreditation and Certification programs.
  https://www.ncqa.org/programs/health-plans/credentialing/
- NCQA. 2024. NCQA's credentialing standards ensure safety and integrity of
  practitioner networks (recredentialing every three years).
  https://www.ncqa.org/blog/ncqas-credentialing-standards-ensure-safety-and-integrity-of-practitioner-networks/
- NCQA FAQ on ongoing monitoring of sanctions and exclusions (at least monthly).
  https://www.ncqa.org/programs/health-plans/behavioral-health-accreditation/faq/all/
- HL7 FHIR NDH Implementation Guide, STU1. https://hl7.org/fhir/us/ndh/STU1/
- HL7 Da Vinci Payer Data Exchange Plan-Net Implementation Guide.
  https://hl7.org/fhir/us/davinci-pdex-plan-net/
- CMS Medicare Provider and Supplier Taxonomy Crosswalk.
  https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment/medicare-provider-and-supplier-taxonomy-crosswalk
- AINPI findings on directory affiliation gaps (H52, H54) and the NPPES
  primary-taxonomy result: https://ainpi.dev/findings
