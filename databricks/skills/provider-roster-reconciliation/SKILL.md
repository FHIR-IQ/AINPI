---
name: provider-roster-reconciliation
description: Reconcile a payer, health-plan or delegated-group provider roster against the CMS National Provider Directory, live NPPES, and the OIG and SAM.gov exclusion lists, and sort each row into act now, review, or confirmed. Use when given a list of NPIs or roster rows to check, when asked which providers on a roster are excluded, deactivated, unaffiliated or unreachable, or when preparing a roster for a directory attestation.
---

# Provider roster reconciliation

Use this skill to check a roster row by row and report what each source says,
with its date, so a reviewer can act on the exceptions. Single lookups and
batch checks run through the AINPI MCP tools (`lookup_npi`, `verify_roster`);
counts over the archive run through SQL on `workspace.ainpi` (see the
`provider-directory` skill).

## Per row, check each source separately

| Question | Source | Note |
| --- | --- | --- |
| Is the NPI well formed | check digit | A failed check digit is a data-entry error, not a provider status. Fix the row first. |
| Is it active in NPPES | live NPPES registry | Use the live registry, not a snapshot. A snapshot older than the roster reads newer providers as absent. |
| Is the provider excluded | OIG LEIE, SAM.gov | A SAM match whose name does not match NPPES is "needs review", not "excluded". |
| What does the NDH say | NDH record and active roles | Name, specialty, organization affiliations, practice locations. |
| Is there a FHIR endpoint | NDH plus vendor files | Report the source of each endpoint. A vendor URL listing more than 10 NPIs is not evidence for one clinician. |
| Does the roster agree with the NDH | field comparison | Compare organization, address and specialty; flag a different organization as a possible swap. |

## Sort each row: worst signal wins

Fix a failed check digit before anything else: the NPI was mistyped, and every
other check on it is meaningless.

- **Red, act now:** the NPI is not a practitioner in the release
  (`not_in_release`) or is marked inactive there (`inactive_in_release`); the
  practitioner has active roles and none points to the roster organization
  (`contradicted_by_roles`); an OIG LEIE exclusion matches (`leie_excluded`); a
  SAM.gov exclusion matches and the SAM name agrees with NPPES
  (`sam_excluded`); NPPES reports a status other than active (`nppes_inactive`)
  or the NPPES check ran and found no such NPI (`not_in_nppes`), and, beside
  it, a current NPPES Deactivated NPI Report lists the NPI as deactivated
  (`nppes_deactivated`).
- **Yellow, review:** active in the release but with no role linking it to an
  identifiable organization (`unconfirmed_no_role`; role lists are incomplete,
  so this is not a contradiction); the roster organization is not in the
  release (`org_not_in_directory`); a SAM.gov match whose name does not agree
  with NPPES (`sam_needs_review`); a federal check that did not run
  (`federal_not_checked`); not all six CMS files under `medicare_enrollment`
  could be relied on for the NPI (`medicare_enrollment_not_checked`); the endpoint is reached only through a vendor list
  of more than 10 NPIs (`endpoint_vendor_list`) or by alias, name or brand
  inference (`endpoint_inferred`).
- **Green, confirmed:** the NPI is active in the release, has an active role,
  and one of its roles points to the roster organization (`matched_directory`),
  with no red or yellow rule firing.

A row where no rule fires is yellow (`no_evidence`), never green. Report every
rule that fired on a row, not only the worst one. The rule ids match the AINPI
provider-directory ontology, so a reviewer can trace each reason to its
definition and source.

## "Not checked" is not "not found"

If the NPPES call failed or timed out, the row reads `nppes_not_checked`.
Report it as unknown and retry; never fold it into "not in NPPES". The same
holds for any source: a failed lookup is missing evidence, not negative
evidence. Medicare enrollment comes from six CMS public files that
`verify_roster` reports per NPI, each with its date; a file marked
`not_checked` is unknown, never "not listed". `summary.medicare_enrollment_complete`
covers these files and `summary.complete` does not, so check both.

## Report for the reviewer

- Lead with the count to act on and the count to review, then the confirmed
  count.
- For every red and yellow row give the reason code, the source, the source's
  date, and a primary-source link the reviewer can open (NPPES registry, OIG
  LEIE search, SAM.gov entity search).
- A flag means public sources disagree about a provider. It is not a finding of
  wrongdoing; the reviewer confirms against the primary source before acting.
- An HHS-OIG review (2026) of maternal-health listings in Medicaid
  managed-care plans in five states found directories listing providers who
  said they were not in network, omitting in-network providers, and carrying
  wrong phone numbers or addresses. Check both directions: rows on the roster that the sources do
  not support, and providers the sources tie to the organization who are
  missing from the roster.

## Privacy

Do not echo a whole roster back into a chat or a log. Return counts and the
exception rows only. Some individuals have asked AINPI to remove them; their
NPI reads as not found in AINPI tools. Do not try to re-identify them from
other sources.

## Sources

- HHS Office of Inspector General. 2026. Inaccurate Medicaid Managed Care
  Provider Directories May Limit Enrollees' Access to Maternal Health Care
  (OEI-05-24-00090).
  https://oig.hhs.gov/reports/all/2026/inaccurate-medicaid-managed-care-provider-directories-may-limit-enrollees-access-to-maternal-health-care/
- 42 CFR 455.436, federal database checks for Medicaid provider screening.
  https://www.ecfr.gov/current/title-42/section-455.436
- AINPI's SAM.gov false-positive worked example (H40) and the high-risk
  cohort definition (H23, pre-registered): https://ainpi.dev/findings
