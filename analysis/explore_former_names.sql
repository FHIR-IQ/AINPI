-- NPPES comparison for the 2026-12-14 article on former names (BigQuery).
-- Run against AINPI's warehouse copy of the 2026-10-07 release AFTER the
-- 2026-12-14 name backfill, so _family_name / _given_name hold the first
-- `official` name (else the first not marked old or maiden, else the first).
-- bigquery-public-data.nppes.npi_raw is a snapshot whose newest enumeration
-- is 2026-02-07 and carries one "other name" per NPI.
-- Result on 2026-12-14: joined 7,121,759; family_matches_current 6,645,620;
-- family_differs 475,566; shows_nppes_other_name 117,275;
-- shows_former_name (other-name type 1) 105,470.
WITH ndh AS (
  SELECT _npi AS npi, UPPER(REGEXP_REPLACE(_family_name, r'[^A-Za-z]', '')) AS fam,
         UPPER(REGEXP_REPLACE(_given_name, r'[^A-Za-z]', '')) AS giv
  FROM `thematic-fort-453901-t7.cms_npd.practitioner` WHERE _active
),
np AS (
  SELECT npi,
    UPPER(REGEXP_REPLACE(provider_last_name_legal_name, r'[^A-Za-z]', '')) AS cur_fam,
    UPPER(REGEXP_REPLACE(provider_other_last_name, r'[^A-Za-z]', '')) AS oth_fam,
    provider_other_last_name_type_code AS oth_type
  FROM `bigquery-public-data.nppes.npi_raw` WHERE entity_type_code = 1
)
SELECT
  COUNT(*) AS joined,
  COUNTIF(ndh.fam = np.cur_fam) AS family_matches_current,
  COUNTIF(ndh.fam != np.cur_fam) AS family_differs,
  COUNTIF(ndh.fam != np.cur_fam AND ndh.fam = np.oth_fam) AS shows_nppes_other_name,
  COUNTIF(ndh.fam != np.cur_fam AND ndh.fam = np.oth_fam AND np.oth_type = 1) AS shows_former_name
FROM ndh JOIN np ON ndh.npi = CAST(np.npi AS STRING)
