# Changelog

## 0.3.0

- `unresolved-references` version 2: the expectation is tested per referring resource type, as H59 registers it, and the row's value is the worst type's (version 1 pooled the eight fields). Two controls added that read the stored JSON of PractitionerRole and OrganizationAffiliation. Network references and roles with no organization are reported in the detail, not scored.
- `role-specialty-agreement` version 2: the denominator holds only pairs whose role code is NUCC-shaped; the others are counted as `excluded_non_nucc` (version 1 divided by every pair).
- `role-references-resolve` version 2: an empty or blank reference is absent, not dangling. No archived release carries one.
- Error text is redacted before it is cut to 200 characters, so a secret that straddles the cut is still masked.
- `run_release` takes the previous release's settings separately (`previous_extra`); the CLI adds `--previous-insurance-plan` and `--previous-no-insurance-plan`. One release's InsurancePlan contracts were applied to both.
- The README lists all six resources and the columns the rules read.

## 0.2.0

Seven rules added: `ssn-exposures` (H27), `practitioner-phone-reachability` (H43), `organization-coded-type`, `role-specialty-agreement` (H13), `payer-directory-endpoints` and `payer-directory-path-signal` (H49), and `unresolved-references` (H59). Each of the first six was checked against the value AINPI published for the same release before release; see `docs/methodology/runs/2026-12-18-release-measures.md` in the AINPI repository. A second input, `ndh_quality.r2.R2Archive`, reads the Delta archive by release partition. `ndh_quality.payer_directory` is a copy of AINPI's payer address classifier, released here under CC0. The CLI takes `--insurance-plan FILE` or `--no-insurance-plan` for the payer rule.

## 0.1.0

First release. `npi-check-digit` implements H9 as the methodology defines it: ten digits, first digit 1 or 2, and a valid Luhn check digit. The first-digit rule was found missing during the 2026-08-20 backfill, before anything was published, so it is part of 0.1.0 and rule version 1. Before the fix the rule counted 0 invalid NPIs in that release against the 4 H9 published; with it the two agree.
