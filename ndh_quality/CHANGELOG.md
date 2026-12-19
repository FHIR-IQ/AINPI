# Changelog

## 0.2.0

Seven rules added: `ssn-exposures` (H27), `practitioner-phone-reachability` (H43), `organization-coded-type`, `role-specialty-agreement` (H13), `payer-directory-endpoints` and `payer-directory-path-signal` (H49), and `unresolved-references` (H59). Each of the first six was checked against the value AINPI published for the same release before release; see `docs/methodology/runs/2026-12-18-release-measures.md` in the AINPI repository. A second input, `ndh_quality.r2.R2Archive`, reads the Delta archive by release partition. `ndh_quality.payer_directory` is a copy of AINPI's payer address classifier, released here under CC0. The CLI takes `--insurance-plan FILE` or `--no-insurance-plan` for the payer rule.

## 0.1.0

First release. `npi-check-digit` implements H9 as the methodology defines it: ten digits, first digit 1 or 2, and a valid Luhn check digit. The first-digit rule was found missing during the 2026-08-20 backfill, before anything was published, so it is part of 0.1.0 and rule version 1. Before the fix the rule counted 0 invalid NPIs in that release against the 4 H9 published; with it the two agree.
