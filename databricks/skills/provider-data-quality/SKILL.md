---
name: provider-data-quality
description: Audit a provider directory or provider dataset for accuracy, completeness and currency, and report the result so a reader can act on it. Use when asked how accurate, complete, current or trustworthy provider data is, when a check returns zero or a suspiciously round number, or when comparing directory quality across releases, states, payers or specialties.
---

# Provider data quality

Use this skill to measure what is wrong with provider data and to report it
without overstating or understating it. It applies to the CMS National Provider
Directory (NDH) archive in `workspace.ainpi`, to payer directories and to
rosters. For query mechanics on the archive, use the `provider-directory` skill.

## Name the error, not "accuracy"

A single accuracy score hides which defect a reader has to fix. Classify every
check before you run it:

- **Kind of check** (Kahn 2016): conformance (does the value follow the format
  or code system), completeness (is it present), or plausibility (is it
  believable against another source). Say also whether it is verification
  (checked against the dataset's own rules) or validation (checked against an
  outside source).
- **Direction of error** (HHS-OIG 2026): a false listing (the directory names a
  provider who is not there or not in network) and an omission (a provider who
  is there is missing) are different failures with different fixes. Measure
  each on its own.
- **Field**: network status, address, phone, specialty, affiliation and
  endpoint fail at different rates. Report per field.

In a survey of privately insured mental-health patients, those who met
directory inaccuracies were more likely to be treated out of network (40% vs
20%) and to receive a surprise bill (16% vs 4%) (Busch and Kyanko 2020). A
field-level error has a cost a reader can name.

## Listed is not available

A directory row says a provider is listed. It does not say the provider is
taking patients, reachable at that address, or still practising there. Write
"listed", never "available" or "in network", unless a source you checked says
so. In a Senate Finance Committee secret-shopper study, 120 calls to
mental-health providers listed by 12 Medicare Advantage plans produced an
appointment only 18% of the time (Senate Finance Committee 2023). Inaccurate
listings also persist: in Pennsylvania's ACA marketplace, 40.3% of 1,802
inaccurate listings were still inaccurate about 540 days after they were first
identified (Haeder and Zhu 2024). So the presence of a row is not evidence that it is current: give the
release date or last-verified date with every claim.

## Positive controls for every zero

Most silent failures in provider data produce an empty result that reads as a
clean finding. A source renames a code system URL, a download fails, a
reference file goes stale, and the query returns zero instead of an error.

Before you report zero, or an unusually low number:

1. Prove the field you searched is still populated. Count the records that
   carry the container element at all.
2. Prove the match works. Run the same check on a case you know is positive.
3. Check the reference data's own date. A registry snapshot older than the
   release makes every newer provider look absent. For NPPES, compare the
   newest enumeration date in the snapshot with the release date.
4. Check the identifier and code system. The NDH changed its NPI identifier
   system URL in 2026-05 and its taxonomy system URL in 2026-08; matching the
   old literal returns zero without an error.

If the control fails, report "not measured", never zero.

## Denominators

State the denominator in the same sentence as the number. Choose it on purpose:

- Endpoints: FHIR REST endpoints (`_connection_type = 'hl7-fhir-rest'`), not all
  Endpoint resources, most of which are Direct messaging addresses.
- Practitioners: distinct active NPIs, not role rows.
- Coverage numbers in the NDH track Medicare billing (AINPI H54): professions
  that bill Medicare carry far more roles than those that do not. A
  directory-wide percentage is mostly a statement about physicians and advanced
  practice clinicians. Report by profession when the question allows.

## Compare releases carefully

- Join endpoints across releases on the URL, not the resource id. CMS
  regenerated Endpoint and Location ids at 2026-05-08 and 2026-08-20.
- A fall in row count can be de-duplication rather than removal. Count distinct
  keys before calling it a loss.
- A rise in record count is not a rise in coverage. Count the people or
  organizations covered, not the records.
- Keep restated points apart from as-published points, and say which you used.

## A fixed battery, versioned

Run the same named checks every release, each with a stated threshold, and
publish the results per release (Blacketer et al. 2021). Map checks to a
shared data-quality terminology rather than inventing new names, so results
compare across sources (Callahan et al. 2017 mapped 11,026 checks from six
networks to one). When a check's method
changes, version it and say that earlier results are not comparable.

## Reporting

For each finding give: the number, the denominator, the release date, the kind
and direction of error, whether a positive control passed, and a few
primary-source verification links a reader can open. A data-quality flag says
sources disagree. It does not say anyone did anything wrong.

## Sources

- Kahn MG, Callahan TJ, Barnard J, et al. 2016. A Harmonized Data Quality
  Assessment Terminology and Framework for the Secondary Use of Electronic
  Health Record Data. eGEMs. https://doi.org/10.13063/2327-9214.1244
- Callahan TJ, Bauck AE, Bertoch D, et al. 2017. A Comparison of Data Quality
  Assessment Checks in Six Data Sharing Networks. eGEMs.
  https://doi.org/10.5334/egems.223
- Blacketer C, Defalco FJ, Ryan PB, Rijnbeek PR. 2021. Increasing trust in
  real-world evidence through evaluation of observational data quality. JAMIA.
  https://doi.org/10.1093/jamia/ocab132
- Busch SH, Kyanko KA. 2020. Incorrect Provider Directories Associated With
  Out-Of-Network Mental Health Care And Outpatient Surprise Bills. Health
  Affairs. https://doi.org/10.1377/hlthaff.2019.01501
- Haeder SF, Zhu JM. 2024. Persistence of Provider Directory Inaccuracies After
  the No Surprises Act. American Journal of Managed Care 30(11).
  https://www.ajmc.com/view/persistence-of-provider-directory-inaccuracies-after-the-no-surprises-act
- U.S. Senate Committee on Finance. 2023. Wyden Calls for Action to Get Rid of
  Ghost Networks, Releases Secret Shopper Study.
  https://www.finance.senate.gov/ranking-members-news/wyden-calls-for-action-to-get-rid-of-ghost-networks-releases-secret-shopper-study/
- HHS Office of Inspector General. 2026. Inaccurate Medicaid Managed Care
  Provider Directories May Limit Enrollees' Access to Maternal Health Care
  (OEI-05-24-00090).
  https://oig.hhs.gov/reports/all/2026/inaccurate-medicaid-managed-care-provider-directories-may-limit-enrollees-access-to-maternal-health-care/
- AINPI methodology: https://ainpi.dev/methodology
- AINPI findings H28 (endpoint URL validity) and H54 (role-gap composition):
  https://ainpi.dev/findings
