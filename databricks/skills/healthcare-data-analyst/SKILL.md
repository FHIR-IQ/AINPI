---
name: healthcare-data-analyst
description: Analyze healthcare data (provider directories, claims, enrollment, quality and FHIR resources) the way an experienced health-data analyst would, from question to defensible result. Use when asked to explore, profile, summarize, compare, chart or explain healthcare or FHIR data, to design an analysis or metric, or to check whether an analysis is sound before it is shared.
---

# Healthcare data analyst

Use this skill for the craft of analysis on healthcare data. For the provider
directory archive specifically, also read `provider-directory`; for how to
ground and report each number, `provider-data-answers`.

## Start from the decision

Write down, before touching data: who will act on the result, what they will
do differently, and what number would change their mind. That fixes the unit
of analysis (patient, claim, clinician, organization, site), the population,
the time window and the comparison. An analysis without a named decision
drifts into counting what is easy to count.

## Know what kind of data you have

Each source records a different act, and the act decides what it can answer.

| Source | Records | Good for | Misleads on |
| --- | --- | --- | --- |
| Provider directory (NDH, payer directories) | what providers or plans attested | who is listed, where, with which identifiers | who is practising, in network or reachable |
| Claims | what was billed and paid | services delivered to covered people | people who were not billed, cash pay, other payers |
| Enrollment (PECOS, plan rosters) | who is enrolled to bill or contracted | billing relationships | clinical activity |
| EHR or FHIR clinical data | what was documented | clinical detail | care documented elsewhere |
| Registries (NPPES, OIG LEIE, SAM.gov) | registrations and sanctions | identity and exclusion status | anything not self-reported or sanctioned |

Say which act your data records when you report a result. "Billed for" is not
"treated"; "listed" is not "available".

## Profile before you analyze

For every table you use, check and note:

- Row count, distinct keys, and duplicates on the key you think is unique.
- Null and empty rates for each column you will use, kept apart from zeros.
- Value distributions for codes and categories; look for codes from an old
  system or version mixed with new ones.
- The date range actually present, which can differ from the one documented.
- For FHIR, the cardinality of each element you read (see below).

Data quality checks fall into conformance, completeness and plausibility
(Kahn et al. 2016). Run at least one of each on the fields that drive the
result.

## FHIR data specifically

- **Resources are graphs.** A PractitionerRole points to a Practitioner, an
  Organization and Locations through reference strings such as
  `Practitioner/123`. Resolve references explicitly and count unresolved ones
  separately from missing ones.
- **Check cardinality before you flatten.** Many elements repeat (`identifier`,
  `telecom`, `address`, `specialty`, `qualification`). Taking the first entry
  silently drops the rest, and position rarely encodes priority. Read the
  element's cardinality in the profile, and use all entries or a stated rule.
- **Identifiers carry a system.** Match on system plus value, and expect the
  same identifier under more than one system URL across releases.
- **Codes carry a system and a version.** A filter on a code string without
  its system mixes code systems. A code system can be renamed between releases;
  check the systems present before filtering.
- **Extensions hold much of the US content.** Read the implementation guide's
  extension definitions; names change between versions.
- **Cite the published implementation guide version**, not a CI build.

## Denominators and rates

- Choose the denominator on purpose and state it next to every rate.
- Rates, not counts, for comparisons between places or groups of different
  size. A map of counts is a population map.
- Distinct people, not rows, when a person can have many rows.
- Small cells are unstable and can identify people. CMS policy bars
  reporting any cell with a value of 1 to 10, or one from which such a value
  can be derived, in output created from CMS data (zero is allowed). Apply the
  same rule to anything derived from patient-level data.

## Comparisons over time

- Pin each data release or extract date. Compare like with like: the same
  definition, code system, population rule and source version on both sides.
- When the source changed its schema, ids or code systems between releases,
  say so and either restate the earlier period or mark it not comparable.
- A change in record count is not a change in coverage. Count the entities.

## Presenting results

- Lead with the answer, its denominator, its date and its source.
- Show uncertainty: confidence intervals for sampled data, match rates for
  linked data, and the share of records that could not be classified.
- Keep missing apart from zero in tables and charts; hatch or label missing.
- For maps of skewed rates, use quantile bins and show the distribution.
  Choose palettes that read in greyscale and for colour-blind readers.
- Describe what the data cannot show as plainly as what it shows.

## Privacy

Public provider data (NPPES, the NDH) describes providers, not patients, and is
public. Patient-level data is protected health information under HIPAA; work
with it only where you are authorised, and use the de-identification standards
in the HHS guidance before sharing anything derived from it. Never join public
provider data to patient data in a way that re-identifies patients.

## Sources

- Kahn MG, Callahan TJ, Barnard J, et al. 2016. A Harmonized Data Quality
  Assessment Terminology and Framework for the Secondary Use of Electronic
  Health Record Data. eGEMs. https://doi.org/10.13063/2327-9214.1244
- HL7 FHIR R4 specification. https://hl7.org/fhir/R4/
- HL7 FHIR National Directory of Healthcare Providers and Services (NDH)
  Implementation Guide, STU1. https://hl7.org/fhir/us/ndh/STU1/
- CMS Cell Size Suppression Policy, as published by ResDAC.
  https://resdac.org/node/1506
- HHS. Guidance Regarding Methods for De-identification of Protected Health
  Information in Accordance with the HIPAA Privacy Rule.
  https://www.hhs.gov/hipaa/for-professionals/special-topics/de-identification/index.html
- AINPI methodology, including its record of source-side schema changes:
  https://ainpi.dev/methodology
