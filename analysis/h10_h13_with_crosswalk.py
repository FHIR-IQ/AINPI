"""H10/H11/H12/H13 — NPPES + NUCC + CMS Medicare Taxonomy Crosswalk.

Supersedes h10_h13_nppes.py. Earlier run reported "NDH uses two
specialty code systems with no cross-walk" — that framing is incorrect.
CMS publishes a public crosswalk:

  https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment
    /medicare-provider-and-supplier-taxonomy-crosswalk
  Oct 2025 release: 568 rows, one Medicare specialty (e.g. '50') maps
  to multiple NUCC taxonomy codes (1-to-many).

This analysis loads the crosswalk into
`thematic-fort-453901-t7.cms_npd.medicare_taxonomy_crosswalk` and uses
it to:

  H10 — unchanged (NPI match against NPPES)
  H11 — unchanged (exact-match name agreement)
  H12 — validate NDH PractitionerRole._specialty_code against Medicare
        codes in the crosswalk (NOT NUCC — since role.specialty uses
        the CMS Medicare system URI). NDH also uses NUCC on
        Practitioner.qualification; we measure both.
  H13 — For each Practitioner with NPI, check whether their
        PractitionerRole specialty (CMS code) crosswalks to a NUCC
        taxonomy that matches EITHER their Practitioner.qualification
        (NUCC) OR their NPPES primary_taxonomy_code. Tests internal
        NDH consistency AND external NDH↔NPPES agreement.

NDH PractitionerRole._specialty_code values appear to have a "14-"
prefix (e.g. '14-50'). The crosswalk uses bare 2-digit codes ('50'),
so we strip the prefix before joining.

Writes frontend/public/api/v1/findings/npi-taxonomy-correctness.json.
"""
from __future__ import annotations
import csv
import json
import pathlib
from datetime import datetime, timezone
from google.cloud import bigquery

NDH_PROJECT = "thematic-fort-453901-t7"
NDH_DATASET = "cms_npd"
NPPES_DATASET = "bigquery-public-data.nppes"
NUCC_TABLE = f"{NPPES_DATASET}.healthcare_provider_taxonomy_code_set_170"
CROSSWALK_TABLE = f"{NDH_PROJECT}.{NDH_DATASET}.medicare_taxonomy_crosswalk"

# The provider-taxonomy code system URL is not stable across NDH releases, and
# when it moves, a parser matching one literal returns zero rows and does not
# error. Two have shipped:
#
#   http://nucc.org/provider-taxonomy                                  to 2026-05-08
#   http://hl7.org/fhir/us/ndh/ValueSet/HealthcareIndividualTaxonomyVS 2026-08-20 on
#
# The second is a ValueSet canonical used where FHIR requires a CodeSystem
# canonical, so it is also a conformance defect worth reporting upstream. The
# codes carried under it are ordinary NUCC codes and 99.86% of them validate
# against the NUCC set, so the only thing broken is the label.
#
# Matching on the literal cost this finding a whole release: the first Aug run
# reported 0 practitioners with a taxonomy code and 0% specialty validity, both
# of which are artifacts of the match, not measurements. Any new code reading
# these codings must use this predicate.
TAXONOMY_SYSTEMS = (
    "http://nucc.org/provider-taxonomy",
    "http://hl7.org/fhir/us/ndh/ValueSet/HealthcareIndividualTaxonomyVS",
)


def tax_sys(col: str) -> str:
    """SQL predicate: `col` holds a recognized provider-taxonomy system URL."""
    joined = ", ".join(f"'{u}'" for u in TAXONOMY_SYSTEMS)
    return f"{col} IN ({joined})"
CROSSWALK_CSV = "/tmp/crosswalk.csv"
CROSSWALK_RELEASE = "2025-10"
from claims_sources._cohorts import bq_job_config  # noqa: E402
from release import CURRENT_RELEASE as RELEASE_DATE  # noqa: E402


def load_crosswalk(client: bigquery.Client) -> int:
    """(Re)load the CMS Medicare/NUCC crosswalk CSV into BigQuery.

    CMS publishes the CSV with embedded newlines inside quoted fields
    for a handful of rows. BigQuery's CSV loader rejects those. Parse
    with Python's csv module (which handles RFC-4180 quoting correctly),
    strip whitespace, and stream as newline-delimited JSON — which
    BigQuery's NDJSON loader tolerates without issue.
    """
    import io
    print(f"Loading {CROSSWALK_CSV} → {CROSSWALK_TABLE}")
    schema = [
        bigquery.SchemaField("medicare_specialty_code", "STRING"),
        bigquery.SchemaField("medicare_type_description", "STRING"),
        bigquery.SchemaField("nucc_taxonomy_code", "STRING"),
        bigquery.SchemaField("nucc_taxonomy_description", "STRING"),
    ]

    ndjson = io.BytesIO()
    with open(CROSSWALK_CSV, newline="", encoding="utf-8") as fh:
        reader = csv.reader(fh)
        next(reader)  # header
        rows = 0
        for row in reader:
            if len(row) < 4:
                continue
            record = {
                "medicare_specialty_code": row[0].strip(),
                "medicare_type_description": row[1].strip(),
                # trailing/leading whitespace on taxonomy codes is real in the CSV
                "nucc_taxonomy_code": row[2].strip(),
                "nucc_taxonomy_description": row[3].strip(),
            }
            ndjson.write((json.dumps(record) + "\n").encode("utf-8"))
            rows += 1
    ndjson.seek(0)
    print(f"  parsed {rows} rows with RFC-4180 csv reader")

    cfg = bigquery.LoadJobConfig(
        schema=schema,
        source_format=bigquery.SourceFormat.NEWLINE_DELIMITED_JSON,
        write_disposition="WRITE_TRUNCATE",
    )
    job = client.load_table_from_file(ndjson, CROSSWALK_TABLE, job_config=cfg)
    job.result()
    n = client.get_table(CROSSWALK_TABLE).num_rows
    print(f"  loaded {n} rows")
    return n


def scalar(client, sql):
    return dict(next(iter(client.query(sql, job_config=bq_job_config()).result())).items())


def q(client, sql):
    return list(client.query(sql, job_config=bq_job_config()).result())


def n(x): return int(x) if x is not None else 0


def pct(num, den):
    num, den = n(num), n(den)
    return (100 * num / den) if den else 0


def main() -> None:
    c = bigquery.Client(project=NDH_PROJECT)

    cw_rows = load_crosswalk(c)

    # ---------------- H10 unchanged ----------------
    print("\nH10 — NPI match vs NPPES")
    h10 = scalar(c, f"""
    WITH npd AS (
      SELECT _id, 1 AS expected_entity, _npi FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner` WHERE _npi IS NOT NULL
      UNION ALL
      SELECT _id, 2, _npi FROM `{NDH_PROJECT}.{NDH_DATASET}.organization` WHERE _npi IS NOT NULL
    ),
    enriched AS (
      SELECT npd.*, n.npi AS nppes_npi, n.entity_type_code AS nppes_entity, n.npi_deactivation_date
      FROM npd LEFT JOIN `{NPPES_DATASET}.npi_raw` n ON n.npi = npd._npi
    )
    SELECT
      COUNT(*) AS total,
      COUNTIF(nppes_npi IS NULL) AS not_enumerated,
      COUNTIF(nppes_npi IS NOT NULL AND npi_deactivation_date IS NOT NULL) AS deactivated,
      COUNTIF(nppes_npi IS NOT NULL AND npi_deactivation_date IS NULL
              AND nppes_entity IS NOT NULL AND nppes_entity != expected_entity) AS type_mismatch,
      COUNTIF(nppes_npi IS NOT NULL AND npi_deactivation_date IS NULL
              AND nppes_entity = expected_entity) AS ok
    FROM enriched
    """)
    print(f"  {h10}")

    # ---------------- H11 unchanged ----------------
    print("\nH11 — exact name agreement NDH↔NPPES")
    h11_prac = scalar(c, f"""
    SELECT
      COUNT(*) AS total,
      COUNTIF(UPPER(TRIM(p._family_name)) = UPPER(TRIM(n.provider_last_name_legal_name))) AS family_match,
      COUNTIF(UPPER(TRIM(p._family_name)) = UPPER(TRIM(n.provider_last_name_legal_name))
              AND UPPER(TRIM(p._given_name)) = UPPER(TRIM(n.provider_first_name))) AS full_match
    FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner` p
    JOIN `{NPPES_DATASET}.npi_raw` n ON n.npi = p._npi AND n.entity_type_code = 1
    WHERE p._npi IS NOT NULL AND p._family_name IS NOT NULL
    """)
    h11_org = scalar(c, f"""
    SELECT
      COUNT(*) AS total,
      COUNTIF(UPPER(TRIM(o._name)) = UPPER(TRIM(n.provider_organization_name_legal_business_name))) AS exact_match
    FROM `{NDH_PROJECT}.{NDH_DATASET}.organization` o
    JOIN `{NPPES_DATASET}.npi_raw` n ON n.npi = o._npi AND n.entity_type_code = 2
    WHERE o._npi IS NOT NULL AND o._name IS NOT NULL
    """)
    print(f"  Prac: {h11_prac}")
    print(f"  Org:  {h11_org}")

    # ---------------- H12 — validate both code systems against their authoritative sets ----------------
    print("\nH12 — NUCC codes on Practitioner.qualification")
    h12_nucc = scalar(c, f"""
    WITH quals AS (
      SELECT
        JSON_EXTRACT_SCALAR(resource, '$.qualification[0].code.coding[0].system') AS sys,
        JSON_EXTRACT_SCALAR(resource, '$.qualification[0].code.coding[0].code') AS code
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner`
    )
    SELECT
      COUNT(*) AS total_practitioners,
      COUNTIF({tax_sys('sys')} AND code IS NOT NULL) AS with_nucc_code,
      COUNTIF({tax_sys('sys')}
              AND code IN (SELECT code FROM `{NUCC_TABLE}`)) AS valid_in_nucc_v17,
      COUNTIF({tax_sys('sys')}
              AND code IN (SELECT nucc_taxonomy_code FROM `{CROSSWALK_TABLE}`)) AS valid_in_crosswalk,
      COUNTIF(sys = 'http://nucc.org/provider-taxonomy') AS sys_nucc_codesystem,
      COUNTIF(sys = 'http://hl7.org/fhir/us/ndh/ValueSet/HealthcareIndividualTaxonomyVS')
        AS sys_ndh_valueset
    FROM quals
    """)
    print(f"  {h12_nucc}")

    # NDH PractitionerRole._specialty_code: strip '14-' prefix if present, then match crosswalk
    print("\nH12b — Medicare Specialty codes on PractitionerRole.specialty")
    # At 2026-05-08 PractitionerRole.specialty was mostly NUCC taxonomy codes
    # ('207R00000X') with some CMS Medicare specialty codes ('14-50'); from
    # 2026-08-20 it is NUCC only. Both code sets are checked so the switch is visible as a
    # number rather than as a silent collapse to zero.
    h12_cms = scalar(c, f"""
    -- Every specialty entry, not the first of each role. _specialty_code
    -- holds the first only, which understated the denominator by the extra
    -- entries on 421,613 records.
    WITH roles AS (
      SELECT
        spec AS raw_code,
        -- Strip any leading 'NN-' prefix to isolate the Medicare 2-char code
        REGEXP_REPLACE(spec, r'^\\d+-', '') AS stripped,
        off = 0 AS first_only
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner_role`,
           UNNEST(SPLIT(_specialty_codes, '|')) spec WITH OFFSET off
      WHERE _specialty_codes IS NOT NULL
    )
    SELECT
      COUNT(*) AS total_role_specialties,
      COUNTIF(raw_code IN (SELECT code FROM `{NUCC_TABLE}`)) AS valid_in_nucc,
      COUNTIF(stripped IN (SELECT medicare_specialty_code FROM `{CROSSWALK_TABLE}`)) AS valid_in_crosswalk,
      COUNT(DISTINCT raw_code) AS distinct_raw_codes,
      COUNT(DISTINCT stripped) AS distinct_stripped_codes,
      COUNTIF(first_only) AS total_role_specialties_first_only,
      COUNTIF(first_only AND raw_code IN (SELECT code FROM `{NUCC_TABLE}`))
        AS valid_in_nucc_first_only
    FROM roles
    """)
    print(f"  {h12_cms}")

    # Top invalid raw specialty codes for debugging
    invalid_top = q(c, f"""
    WITH roles AS (
      SELECT _specialty_code AS raw_code,
             REGEXP_REPLACE(_specialty_code, r'^\\d+-', '') AS stripped
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner_role`
      WHERE _specialty_code IS NOT NULL
    )
    SELECT raw_code, COUNT(*) AS n
    FROM roles
    WHERE raw_code NOT IN (SELECT code FROM `{NUCC_TABLE}`)
      AND stripped NOT IN (SELECT medicare_specialty_code FROM `{CROSSWALK_TABLE}`)
    GROUP BY raw_code ORDER BY n DESC LIMIT 10
    """)
    if invalid_top:
        print(f"  Top invalid raw codes: {[(r.raw_code, r.n) for r in invalid_top]}")

    # ---------------- H13 — internal + external NDH consistency via crosswalk ----------------
    # H13 internal consistency.
    #
    # Through 2026-05-08 the two sides spoke different code systems, so the
    # only way to compare them was through the CMS crosswalk: role carried a
    # Medicare specialty code, qualification carried NUCC. From 2026-08-20
    # both carry NUCC, so they can be compared directly, and the crosswalk
    # path now returns zero by construction rather than by disagreement.
    # Both are computed: `direct_match` is the live number, and
    # `crosswalk_consistent` is kept so a re-run against an archived release
    # still produces the figure this finding published before.
    print("\nH13 — internal NDH consistency: PractitionerRole.specialty vs Practitioner.qualification")
    h13_internal = scalar(c, f"""
    WITH quals AS (
      SELECT
        p._id,
        ARRAY_AGG(DISTINCT JSON_EXTRACT_SCALAR(qq, '$.code.coding[0].code')
                  IGNORE NULLS) AS qual_codes
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner` p,
           UNNEST(JSON_EXTRACT_ARRAY(p.resource, '$.qualification')) qq
      WHERE p._npi IS NOT NULL
        AND {tax_sys("JSON_EXTRACT_SCALAR(qq, '$.code.coding[0].system')")}
      GROUP BY p._id
    ),
    -- PractitionerRole.specialty is 0..*, and this read the first entry only
    -- until 2026-08-28, which dropped the additional specialties on 421,613
    -- role records. It now reads the pipe-joined _specialty_codes column,
    -- populated from the same resource JSON. `first_only` marks the rows the
    -- previous method saw, so the figure this finding published before stays
    -- computable from the same query rather than being overwritten.
    roles AS (
      SELECT pr._practitioner_id,
             spec AS role_code,
             REGEXP_REPLACE(spec, r'^\\d+-', '') AS medicare_code,
             off = 0 AS first_only
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner_role` pr,
           UNNEST(SPLIT(pr._specialty_codes, '|')) spec WITH OFFSET off
      WHERE pr._specialty_codes IS NOT NULL
    ),
    joined AS (
      SELECT
        q._id,
        r.first_only,
        r.role_code IN UNNEST(q.qual_codes) AS direct_match,
        EXISTS (
          SELECT 1 FROM `{CROSSWALK_TABLE}` cw
          WHERE cw.medicare_specialty_code = r.medicare_code
            AND cw.nucc_taxonomy_code IN UNNEST(q.qual_codes)
        ) AS internal_crosswalk_match
      FROM quals q
      JOIN roles r ON r._practitioner_id = CONCAT('Practitioner/', q._id)
    )
    SELECT
      COUNT(*) AS total_pairs,
      COUNTIF(direct_match) AS direct_match,
      COUNTIF(internal_crosswalk_match) AS crosswalk_consistent,
      COUNT(DISTINCT _id) AS distinct_practitioners,
      COUNTIF(first_only) AS total_pairs_first_only,
      COUNTIF(first_only AND direct_match) AS direct_match_first_only
    FROM joined
    """)
    print(f"  {h13_internal}")

    print("\nH13b — external NDH↔NPPES agreement (switch-aware across 15 taxonomy slots)")
    # NPPES stores 15 (taxonomy_code, primary_switch) pairs per NPI.
    # Only one should have switch='Y' (true primary). Pairing the code
    # and switch arrays into a STRUCT array lets us ask:
    #   1. Does NDH match any slot?
    #   2. Does NDH match the switch='Y' (TRUE primary) slot?
    #   3. Does NDH match only a switch='N' slot (genuine secondary)?
    #   4. Does slot_1 hold the TRUE primary (slot ordering sanity check)?
    h13_external = scalar(c, f"""
    -- Practitioner.qualification is 0..*, and this compared NPPES against
    -- qualification[0] alone until 2026-08-28. It now collects every entry
    -- whose coding system is a taxonomy system. The per-entry tax_sys filter
    -- is load-bearing: qualification also carries degrees and licences, and
    -- dropping the filter would match those against NPPES taxonomy slots.
    -- ndh_code stays the first entry so the previously published figures are
    -- still computable; ndh_codes is every entry.
    WITH ndh AS (
      SELECT p._npi,
        JSON_EXTRACT_SCALAR(p.resource, '$.qualification[0].code.coding[0].code') AS ndh_code,
        ARRAY(
          SELECT JSON_EXTRACT_SCALAR(qq, '$.code.coding[0].code')
          FROM UNNEST(JSON_EXTRACT_ARRAY(p.resource, '$.qualification')) qq
          WHERE {tax_sys("JSON_EXTRACT_SCALAR(qq, '$.code.coding[0].system')")}
            AND JSON_EXTRACT_SCALAR(qq, '$.code.coding[0].code') IS NOT NULL
        ) AS ndh_codes
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner` p
      WHERE p._npi IS NOT NULL
        AND {tax_sys("JSON_EXTRACT_SCALAR(p.resource, '$.qualification[0].code.coding[0].system')")}
        AND JSON_EXTRACT_SCALAR(p.resource, '$.qualification[0].code.coding[0].code') IS NOT NULL
    ),
    joined AS (
      SELECT
        ndh.ndh_code,
        ndh.ndh_codes,
        n.healthcare_provider_taxonomy_code_1 AS slot_1,
        n.healthcare_provider_primary_taxonomy_switch_1 AS slot_1_switch,
        [
          STRUCT(n.healthcare_provider_taxonomy_code_1 AS c, n.healthcare_provider_primary_taxonomy_switch_1 AS s),
          STRUCT(n.healthcare_provider_taxonomy_code_2, n.healthcare_provider_primary_taxonomy_switch_2),
          STRUCT(n.healthcare_provider_taxonomy_code_3, n.healthcare_provider_primary_taxonomy_switch_3),
          STRUCT(n.healthcare_provider_taxonomy_code_4, n.healthcare_provider_primary_taxonomy_switch_4),
          STRUCT(n.healthcare_provider_taxonomy_code_5, n.healthcare_provider_primary_taxonomy_switch_5),
          STRUCT(n.healthcare_provider_taxonomy_code_6, n.healthcare_provider_primary_taxonomy_switch_6),
          STRUCT(n.healthcare_provider_taxonomy_code_7, n.healthcare_provider_primary_taxonomy_switch_7),
          STRUCT(n.healthcare_provider_taxonomy_code_8, n.healthcare_provider_primary_taxonomy_switch_8),
          STRUCT(n.healthcare_provider_taxonomy_code_9, n.healthcare_provider_primary_taxonomy_switch_9),
          STRUCT(n.healthcare_provider_taxonomy_code_10, n.healthcare_provider_primary_taxonomy_switch_10),
          STRUCT(n.healthcare_provider_taxonomy_code_11, n.healthcare_provider_primary_taxonomy_switch_11),
          STRUCT(n.healthcare_provider_taxonomy_code_12, n.healthcare_provider_primary_taxonomy_switch_12),
          STRUCT(n.healthcare_provider_taxonomy_code_13, n.healthcare_provider_primary_taxonomy_switch_13),
          STRUCT(n.healthcare_provider_taxonomy_code_14, n.healthcare_provider_primary_taxonomy_switch_14),
          STRUCT(n.healthcare_provider_taxonomy_code_15, n.healthcare_provider_primary_taxonomy_switch_15)
        ] AS slots
      FROM ndh
      JOIN `{NPPES_DATASET}.npi_raw` n ON n.npi = ndh._npi AND n.entity_type_code = 1
    )
    SELECT
      COUNT(*) AS total,
      COUNTIF(ndh_code = slot_1) AS agree_slot_1,
      COUNTIF(EXISTS(SELECT 1 FROM UNNEST(slots) x WHERE x.c = ndh_code)) AS agree_any_slot,
      COUNTIF(EXISTS(SELECT 1 FROM UNNEST(slots) x WHERE x.c = ndh_code AND x.s = 'Y')) AS agree_true_primary,
      COUNTIF(EXISTS(SELECT 1 FROM UNNEST(slots) x WHERE x.c = ndh_code)
              AND NOT EXISTS(SELECT 1 FROM UNNEST(slots) x WHERE x.c = ndh_code AND x.s = 'Y')) AS agree_secondary_only,
      COUNTIF(NOT EXISTS(SELECT 1 FROM UNNEST(slots) x WHERE x.c = ndh_code)) AS disagree_entirely,
      COUNTIF(slot_1_switch != 'Y' AND EXISTS(SELECT 1 FROM UNNEST(slots) x WHERE x.s = 'Y')) AS slot_1_not_true_primary,
      COUNTIF(NOT EXISTS(SELECT 1 FROM UNNEST(slots) x WHERE x.s = 'Y')) AS nppes_no_primary_flag,
      -- Same questions asked of every taxonomy qualification the NDH carries,
      -- not only the first. These can only rise relative to the figures above.
      COUNTIF(EXISTS(SELECT 1 FROM UNNEST(slots) x
                     WHERE x.c IN UNNEST(ndh_codes))) AS agree_any_slot_all_quals,
      COUNTIF(EXISTS(SELECT 1 FROM UNNEST(slots) x
                     WHERE x.c IN UNNEST(ndh_codes) AND x.s = 'Y'))
        AS agree_true_primary_all_quals,
      COUNTIF(EXISTS(SELECT 1 FROM UNNEST(slots) x WHERE x.c IN UNNEST(ndh_codes))
              AND NOT EXISTS(SELECT 1 FROM UNNEST(slots) x
                             WHERE x.c IN UNNEST(ndh_codes) AND x.s = 'Y'))
        AS agree_secondary_only_all_quals,
      COUNTIF(ARRAY_LENGTH(ndh_codes) > 1) AS ndh_multi_qualification
    FROM joined
    """)
    print(f"  {h13_external}")

    # ---------------- Refinements: Jaro-Winkler + name tolerance + confusion matrix ----------------
    # BigQuery JS UDF for Jaro-Winkler similarity. Runs server-side so we
    # don't have to stream millions of rows over the network.
    # (Python triple-single for the outer string so BQ's triple-double
    # JS-body literal doesn't need escaping.)
    JW_UDFS = r'''
    CREATE TEMP FUNCTION jw(s1 STRING, s2 STRING) RETURNS FLOAT64
    LANGUAGE js AS r"""
      if (!s1 || !s2) return 0.0;
      if (s1 === s2) return 1.0;
      const m = Math.max(Math.floor(Math.max(s1.length, s2.length) / 2) - 1, 0);
      const s1m = new Array(s1.length).fill(false);
      const s2m = new Array(s2.length).fill(false);
      let matches = 0;
      for (let i = 0; i < s1.length; i++) {
        const lo = Math.max(0, i - m), hi = Math.min(i + m + 1, s2.length);
        for (let j = lo; j < hi; j++) {
          if (s2m[j] || s1[i] !== s2[j]) continue;
          s1m[i] = true; s2m[j] = true; matches++; break;
        }
      }
      if (matches === 0) return 0.0;
      let t = 0, k = 0;
      for (let i = 0; i < s1.length; i++) {
        if (!s1m[i]) continue;
        while (!s2m[k]) k++;
        if (s1[i] !== s2[k]) t++;
        k++;
      }
      t = t / 2;
      const jaro = (matches / s1.length + matches / s2.length + (matches - t) / matches) / 3;
      let p = 0;
      for (let i = 0; i < Math.min(s1.length, s2.length, 4); i++) {
        if (s1[i] === s2[i]) p++;
        else break;
      }
      return jaro + p * 0.1 * (1 - jaro);
    """;

    CREATE TEMP FUNCTION norm_org(s STRING) AS (
      TRIM(REGEXP_REPLACE(
        REGEXP_REPLACE(
          REGEXP_REPLACE(UPPER(IFNULL(s, '')),
            r'\b(LLC|INC|CORP|PC|PA|PLLC|LLP|LTD|CO|COMPANY|THE)\b\.?', ''),
          r'[^A-Z0-9 ]+', ' '),
        r'\s+', ' '))
    );

    CREATE TEMP FUNCTION norm_person(s STRING) AS (
      TRIM(REGEXP_REPLACE(
        REGEXP_REPLACE(
          REGEXP_REPLACE(UPPER(IFNULL(s, '')),
            r'\b(JR|SR|II|III|IV|V|MD|DO|PHD|RN|NP|PA-C|FNP|FNP-BC|DMD|DDS|DVM|PHARMD)\b\.?', ''),
          r"[^A-Z ']+", ' '),
        r'\s+', ' '))
    );
    '''

    print("\nH11 refinement — Organization name, with normalization + Jaro-Winkler")
    h11_org_refined = scalar(c, JW_UDFS + f"""
    WITH pairs AS (
      SELECT
        UPPER(TRIM(o._name)) AS raw_ndh,
        UPPER(TRIM(n.provider_organization_name_legal_business_name)) AS raw_nppes,
        norm_org(o._name) AS norm_ndh,
        norm_org(n.provider_organization_name_legal_business_name) AS norm_nppes,
        COALESCE(NULLIF(JSON_VALUE(o.resource, '$.type[0].text'), ''), '(none)') AS ty
      FROM `{NDH_PROJECT}.{NDH_DATASET}.organization` o
      JOIN `{NPPES_DATASET}.npi_raw` n ON n.npi = o._npi AND n.entity_type_code = 2
      WHERE o._npi IS NOT NULL AND o._name IS NOT NULL
    )
    SELECT
      COUNT(*) AS total,
      COUNTIF(raw_ndh = raw_nppes) AS exact,
      COUNTIF(norm_ndh = norm_nppes) AS normalized_match,
      COUNTIF(jw(norm_ndh, norm_nppes) >= 0.95) AS jw_95,
      COUNTIF(jw(norm_ndh, norm_nppes) >= 0.85) AS jw_85,
      COUNTIF(jw(norm_ndh, norm_nppes) >= 0.80) AS jw_80,
      -- Half the Organization file is `ein` tax records. Splitting the match
      -- rate by record type answers whether a drop is real or compositional,
      -- rather than leaving it to be guessed at.
      COUNTIF(ty = 'ein') AS ein_total,
      COUNTIF(ty = 'ein' AND raw_ndh = raw_nppes) AS ein_exact,
      COUNTIF(ty != 'ein') AS prov_total,
      COUNTIF(ty != 'ein' AND raw_ndh = raw_nppes) AS prov_exact
    FROM pairs
    """)
    print(f"  {h11_org_refined}")

    print("\nH11 refinement — Practitioner name, with normalization + Jaro-Winkler")
    h11_prac_refined = scalar(c, JW_UDFS + f"""
    WITH pairs AS (
      SELECT
        norm_person(CONCAT(IFNULL(p._given_name, ''), ' ', IFNULL(p._family_name, ''))) AS norm_ndh,
        norm_person(CONCAT(IFNULL(n.provider_first_name, ''), ' ', IFNULL(n.provider_last_name_legal_name, ''))) AS norm_nppes,
        UPPER(TRIM(p._family_name)) AS raw_ndh_family,
        UPPER(TRIM(n.provider_last_name_legal_name)) AS raw_nppes_family
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner` p
      JOIN `{NPPES_DATASET}.npi_raw` n ON n.npi = p._npi AND n.entity_type_code = 1
      WHERE p._npi IS NOT NULL AND p._family_name IS NOT NULL
    )
    SELECT
      COUNT(*) AS total,
      COUNTIF(raw_ndh_family = raw_nppes_family) AS family_exact,
      COUNTIF(norm_ndh = norm_nppes) AS normalized_full_match,
      COUNTIF(jw(norm_ndh, norm_nppes) >= 0.95) AS jw_95,
      COUNTIF(jw(norm_ndh, norm_nppes) >= 0.85) AS jw_85
    FROM pairs
    """)
    print(f"  {h11_prac_refined}")

    print("\nH13 confusion matrix — top inconsistent (CMS specialty, NUCC) pairs")
    h13_confusion = q(c, f"""
    WITH prac_with_npi AS (
      SELECT _id,
        JSON_EXTRACT_SCALAR(resource, '$.qualification[0].code.coding[0].code') AS ndh_qual_code,
        JSON_EXTRACT_SCALAR(resource, '$.qualification[0].code.coding[0].system') AS ndh_qual_sys
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner`
      WHERE _npi IS NOT NULL
    ),
    roles AS (
      SELECT pr._practitioner_id,
             REGEXP_REPLACE(pr._specialty_code, r'^\\d+-', '') AS medicare_code,
             pr._specialty_display AS role_desc
      FROM `{NDH_PROJECT}.{NDH_DATASET}.practitioner_role` pr
      WHERE pr._specialty_code IS NOT NULL
    ),
    joined AS (
      SELECT r.medicare_code, p.ndh_qual_code, ANY_VALUE(r.role_desc) AS role_desc, COUNT(*) AS n
      FROM prac_with_npi p
      JOIN roles r ON r._practitioner_id = CONCAT('Practitioner/', p._id)
      WHERE p.ndh_qual_sys = 'http://nucc.org/provider-taxonomy'
        AND p.ndh_qual_code IS NOT NULL
      GROUP BY r.medicare_code, p.ndh_qual_code
    ),
    inconsistent AS (
      SELECT j.*
      FROM joined j
      WHERE NOT EXISTS (
        SELECT 1 FROM `{CROSSWALK_TABLE}` cw
        WHERE cw.medicare_specialty_code = j.medicare_code
          AND cw.nucc_taxonomy_code = j.ndh_qual_code
      )
    )
    SELECT
      i.medicare_code,
      i.ndh_qual_code,
      i.role_desc,
      i.n,
      (SELECT ANY_VALUE(CONCAT(IFNULL(classification, ''), IF(specialization IS NOT NULL, ' / ' || specialization, '')))
       FROM `{NUCC_TABLE}` WHERE code = i.ndh_qual_code) AS nucc_desc
    FROM inconsistent i
    ORDER BY i.n DESC
    LIMIT 15
    """)
    print(f"  top 5 confusion pairs:")
    for r in h13_confusion[:5]:
        print(f"    {r.medicare_code} ({(r.role_desc or '?')[:40]:40}) → {r.ndh_qual_code} ({(r.nucc_desc or '?')[:40]:40}) n={r.n:,}")

    # ---------------- Compose finding ----------------
    h10_pct_ok     = pct(h10["ok"], h10["total"])
    h10_deact_pct  = pct(h10["deactivated"], h10["total"])
    h10_ghost_pct  = pct(h10["not_enumerated"], h10["total"])
    h11p_pct           = pct(h11_prac["full_match"], h11_prac["total"])
    h11o_pct           = pct(h11_org["exact_match"], h11_org["total"])
    h11p_norm_pct      = pct(h11_prac_refined["normalized_full_match"], h11_prac_refined["total"])
    h11p_jw85_pct      = pct(h11_prac_refined["jw_85"], h11_prac_refined["total"])
    h11o_norm_pct      = pct(h11_org_refined["normalized_match"], h11_org_refined["total"])
    h11o_jw85_pct      = pct(h11_org_refined["jw_85"], h11_org_refined["total"])
    h12_nucc_valid     = pct(h12_nucc["valid_in_nucc_v17"], h12_nucc["with_nucc_code"])
    h12_cms_valid      = pct(h12_cms["valid_in_crosswalk"], h12_cms["total_role_specialties"])
    h13_int_pct            = pct(h13_internal["direct_match"], h13_internal["total_pairs"])
    h13_ext_slot1_pct      = pct(h13_external["agree_slot_1"], h13_external["total"])
    h13_ext_any_pct        = pct(h13_external["agree_any_slot"], h13_external["total"])
    h13_ext_true_prim_pct  = pct(h13_external["agree_true_primary"], h13_external["total"])
    h13_ext_sec_only_pct   = pct(h13_external["agree_secondary_only"], h13_external["total"])
    h13_ext_disagree_pct   = pct(h13_external["disagree_entirely"], h13_external["total"])
    slot1_not_primary_pct  = pct(h13_external["slot_1_not_true_primary"], h13_external["total"])
    no_primary_flag_pct    = pct(h13_external["nppes_no_primary_flag"], h13_external["total"])
    # Corrected method: every taxonomy qualification, not qualification[0].
    h13_ext_any_all_pct    = pct(h13_external["agree_any_slot_all_quals"], h13_external["total"])
    h13_ext_prim_all_pct   = pct(h13_external["agree_true_primary_all_quals"], h13_external["total"])
    h13_ext_sec_all_pct    = pct(h13_external["agree_secondary_only_all_quals"], h13_external["total"])
    h13_int_first_pct      = pct(h13_internal["direct_match_first_only"],
                                 h13_internal["total_pairs_first_only"])

    h12_role_nucc_valid = pct(h12_cms["valid_in_nucc"], h12_cms["total_role_specialties"])
    headline = (
        f"{h10_pct_ok:.2f}% of {n(h10['total'])/1_000_000:.1f}M NDH NPIs clear NPPES "
        f"({h10_ghost_pct:.2f}% not enumerated, {h10_deact_pct:.2f}% deactivated). "
        f"Practitioner name agreement: {h11p_pct:.1f}% exact → {h11p_norm_pct:.1f}% normalized → "
        f"{h11p_jw85_pct:.1f}% Jaro-Winkler ≥0.85. "
        f"Organization name: {h11o_pct:.1f}% exact → {h11o_norm_pct:.1f}% normalized → "
        f"{h11o_jw85_pct:.1f}% Jaro-Winkler ≥0.85. "
        f"Both taxonomy fields now speak NUCC: Practitioner.qualification is "
        f"{h12_nucc_valid:.2f}% valid against NUCC v17.0, and PractitionerRole.specialty, "
        f"which was mostly NUCC with some CMS Medicare specialty codes at 2026-05-08, is "
        f"{h12_role_nucc_valid:.2f}% valid NUCC and {h12_cms_valid:.2f}% valid Medicare. "
        f"They agree with each other on {h13_int_pct:.1f}% of "
        f"{n(h13_internal['total_pairs'])/1_000_000:.1f}M Practitioner↔Role pairs. "
        f"The NDH carries the NPPES taxonomy set, not a choice from it: "
        f"{h13_ext_prim_all_pct:.1f}% of practitioners hold a qualification matching "
        f"NPPES's switch='Y' TRUE primary somewhere in the array. Position does not "
        f"encode primacy, though. Reading qualification[0] alone, the earlier method "
        f"here, matches the true primary for only {h13_ext_true_prim_pct:.1f}% and any "
        f"slot for {h13_ext_any_pct:.1f}%. On the NPPES side the same trap: slot_1 is "
        f"not the true primary in {slot1_not_primary_pct:.2f}% of rows. Neither file "
        f"says which taxonomy is primary by where it sits."
    )

    chart_data = [
        {"label": "H10 NPPES match OK",            "value": round(h10_pct_ok, 2)},
        {"label": "H10 not in NPPES",              "value": round(h10_ghost_pct, 3)},
        {"label": "H10 deactivated in NPPES",      "value": round(h10_deact_pct, 2)},
        {"label": "H11 Prac exact",                "value": round(h11p_pct, 1)},
        {"label": "H11 Prac normalized",           "value": round(h11p_norm_pct, 1)},
        {"label": "H11 Prac JW ≥0.85",             "value": round(h11p_jw85_pct, 1)},
        {"label": "H11 Org exact",                 "value": round(h11o_pct, 1)},
        {"label": "H11 Org normalized",            "value": round(h11o_norm_pct, 1)},
        {"label": "H11 Org JW ≥0.85",              "value": round(h11o_jw85_pct, 1)},
        {"label": "H12 NUCC valid",                "value": round(h12_nucc_valid, 2)},
        {"label": "H12 CMS code valid",            "value": round(h12_cms_valid, 2)},
        {"label": "H13 internal crosswalk",        "value": round(h13_int_pct, 1)},
        {"label": "H13 NDH↔NPPES slot 1",          "value": round(h13_ext_slot1_pct, 1)},
        {"label": "H13 NDH↔NPPES true primary",    "value": round(h13_ext_true_prim_pct, 1)},
        {"label": "H13 NDH↔NPPES any of 15",       "value": round(h13_ext_any_pct, 1)},
    ]

    # Format confusion matrix rows as compact strings for the notes
    confusion_lines = []
    for row in h13_confusion[:10]:
        role_desc = (row.role_desc or "?").strip()[:40]
        nucc_desc = (row.nucc_desc or "?").strip()[:50]
        confusion_lines.append(
            f"{row.medicare_code} ({role_desc}) ↔ {row.ndh_qual_code} ({nucc_desc}): {row.n:,}"
        )
    confusion_block = "; ".join(confusion_lines) if confusion_lines else "n/a"

    notes = (
        "METHOD CHANGE 2026-08-28. Three figures here read only the first entry "
        "of a repeating FHIR element and now read every entry. "
        "PractitionerRole.specialty is 0..* and 421,613 role records carry more "
        "than one, up to 17; Practitioner.qualification is 0..* as well. H12 "
        f"role-specialty validity now covers {n(h12_cms['total_role_specialties'])} "
        f"entries against {n(h12_cms['total_role_specialties_first_only'])} under "
        f"the old method. H13 internal agreement is {h13_int_pct:.1f}% of "
        f"{n(h13_internal['total_pairs'])} pairs, against {h13_int_first_pct:.1f}% "
        f"of {n(h13_internal['total_pairs_first_only'])} pairs first-entry-only. "
        "H13b external agreement is reported across every taxonomy "
        f"qualification; the qualification[0]-only figures were "
        f"{h13_ext_true_prim_pct:.1f}% true primary, {h13_ext_any_pct:.1f}% any "
        f"slot and {h13_ext_sec_only_pct:.1f}% secondary only, and "
        f"{n(h13_external['ndh_multi_qualification'])} practitioners carry more "
        "than one taxonomy qualification. Both forms are computed so the "
        "previously published numbers stay reproducible. "
        f"Source: bigquery-public-data.nppes.npi_raw (updated 2026-02-09, "
        f"9.37M NPIs) + .healthcare_provider_taxonomy_code_set_170 + CMS "
        f"Medicare Provider and Supplier Taxonomy Crosswalk ({CROSSWALK_RELEASE}, "
        f"{cw_rows} rows, 1-to-many). "
        f"H11 v2 methodology — three tiers: (1) exact match on UPPER(TRIM), "
        f"(2) normalized match that strips business suffixes (LLC/INC/CORP/PC/"
        f"PA/PLLC/LLP/LTD/CO/COMPANY/THE for Orgs; JR/SR/II–V/MD/DO/PHD/RN/NP/"
        f"PA-C/FNP-BC/DMD/DDS/DVM/PHARMD for persons), drops non-alphanumeric, "
        f"collapses whitespace, (3) Jaro-Winkler ≥0.85 via a BQ JS UDF. "
        f"Practitioner name: "
        f"{n(h11_prac_refined['family_exact']):,}/"
        f"{n(h11_prac_refined['total']):,} family exact, "
        f"{n(h11_prac_refined['normalized_full_match']):,} normalized full match, "
        f"{n(h11_prac_refined['jw_85']):,} at JW≥0.85, "
        f"{n(h11_prac_refined['jw_95']):,} at JW≥0.95. "
        f"Organization name: "
        f"{n(h11_org_refined['exact']):,}/"
        f"{n(h11_org_refined['total']):,} exact, "
        f"{n(h11_org_refined['normalized_match']):,} normalized, "
        f"{n(h11_org_refined['jw_85']):,} at JW≥0.85, "
        f"{n(h11_org_refined['jw_95']):,} at JW≥0.95. "
        f"H12: NUCC codes on Practitioner.qualification ({n(h12_nucc['valid_in_nucc_v17']):,}/"
        f"{n(h12_nucc['with_nucc_code']):,} valid in NUCC v17.0); "
        f"Medicare codes on PractitionerRole.specialty ({n(h12_cms['valid_in_crosswalk']):,}/"
        f"{n(h12_cms['total_role_specialties']):,} valid in the crosswalk). "
        f"NDH PractitionerRole._specialty_code carries a leading 'NN-' prefix "
        f"(e.g. '14-50'); stripping recovers the canonical Medicare code. "
        f"H10's not-enumerated count is bounded by the reference data, not by "
        f"the directory. bigquery-public-data.nppes.npi_raw is a static "
        f"snapshot whose newest enumeration is 2026-02-07, so every provider "
        f"the NDH lists who was enumerated after that date is counted as "
        f"missing from NPPES. Eight sampled at random resolved to real, active "
        f"providers in the live NPPES registry with enumeration dates between "
        f"February and June 2026. Read the figure as an upper bound on ghost "
        f"NPIs, and see the high-risk-cohort finding, which scores this signal "
        f"at zero for the same reason. "
        f"Organization name agreement is reported over the whole Organization "
        f"file, half of which is now `ein` tax records rather than provider "
        f"organizations. Split by record type, exact match is "
        f"{pct(h11_org_refined['prov_exact'], h11_org_refined['prov_total']):.1f}% on "
        f"provider records and "
        f"{pct(h11_org_refined['ein_exact'], h11_org_refined['ein_total']):.1f}% on ein "
        f"records, so the fall from the 2026-05-08 figure is not explained by the "
        f"ein rows being dragged in. "
        f"Source-side schema change at 2026-08-20: the provider-taxonomy coding "
        f"system moved from 'http://nucc.org/provider-taxonomy' to "
        f"'http://hl7.org/fhir/us/ndh/ValueSet/HealthcareIndividualTaxonomyVS' "
        f"({n(h12_nucc['sys_ndh_valueset']):,} qualification codings under the new URL, "
        f"{n(h12_nucc['sys_nucc_codesystem']):,} under the old one), and "
        f"the last CMS Medicare specialty codes left PractitionerRole.specialty (most role "
        f"codes were already NUCC taxonomy codes at 2026-05-08). The new URL is a ValueSet canonical in a field FHIR defines "
        f"as a CodeSystem canonical. A parser matching the old literal returns zero "
        f"rows and does not error, which is how the first run of this script against "
        f"the August release reported 0% specialty validity. "
        f"H13 internal: {n(h13_internal['total_pairs']):,} Practitioner↔Role pairs, "
        f"{n(h13_internal['direct_match']):,} where the role specialty code is also one "
        f"of the practitioner's qualification codes. "
        f"H13 confusion matrix — top 10 inconsistent (Medicare → qualification-NUCC) pairs: "
        f"{confusion_block}. "
        f"H13 external (v3 — switch-aware): NPPES stores 15 (taxonomy_code, "
        f"primary_switch) pairs per NPI; exactly one should have switch='Y' "
        f"(the TRUE primary). Four buckets:\n"
        f"  • Match NPPES true primary (switch='Y' slot): "
        f"{n(h13_external['agree_true_primary']):,} ({h13_ext_true_prim_pct:.2f}%)\n"
        f"  • Match any slot:           "
        f"{n(h13_external['agree_any_slot']):,} ({h13_ext_any_pct:.2f}%)\n"
        f"  • Match slot_1 specifically:"
        f"{n(h13_external['agree_slot_1']):,} ({h13_ext_slot1_pct:.2f}%)\n"
        f"  • Match only a secondary (switch='N'): "
        f"{n(h13_external['agree_secondary_only']):,} ({h13_ext_sec_only_pct:.2f}%)\n"
        f"  • Disagree entirely (not in any slot): "
        f"{n(h13_external['disagree_entirely']):,} ({h13_ext_disagree_pct:.2f}%)\n"
        f"Slot-ordering observation: {n(h13_external['slot_1_not_true_primary']):,} "
        f"rows ({slot1_not_primary_pct:.2f}%) have the NPPES TRUE primary in a slot "
        f"other than slot_1 — so the prior 'slot_1' proxy for 'primary' was slightly "
        f"wrong. {n(h13_external['nppes_no_primary_flag']):,} rows "
        f"({no_primary_flag_pct:.2f}%) have no switch='Y' at all (NPPES data-quality edge). "
        f"Known caveats: NPPES vintage 2026-02-09 vs NDH {RELEASE_DATE} — 8-week "
        f"gap means taxonomy changes in that window show as disagreement; "
        f"Jaro-Winkler ≥0.85 is a permissive threshold that recovers common "
        f"variations (whitespace, DBA suffixes, casing) but also accepts some "
        f"false positives (e.g. 'Smith Medical' vs 'Smith Medicare'); the 0.95 "
        f"column is the strict signal. "
        f"v2 upgrade candidates: pinned quarterly NUCC; NPPES secondary-taxonomy "
        f"match; phonetic fallback (Soundex / Metaphone) for names where JW "
        f"misses transpositions."
    )

    payload = {
        "slug": "npi-taxonomy-correctness",
        "title": "NPI and taxonomy correctness",
        "hypotheses": ["H9", "H10", "H11", "H12", "H13"],
        "status": "published",
        "release_date": RELEASE_DATE,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "methodology_version": "0.6.0-draft",
        "commit_sha": "pending",
        "headline": headline,
        "numerator": n(h13_internal["direct_match"]),
        "denominator": n(h13_internal["total_pairs"]),
        "chart": {"type": "bar", "unit": "percent", "data": chart_data},
        "notes": notes,
    }

    out = pathlib.Path(__file__).resolve().parent.parent / "frontend" / "public" / "api" / "v1" / "findings" / "npi-taxonomy-correctness.json"
    out.write_text(json.dumps(payload, indent=2) + "\n")
    print(f"\nWrote {out}")


if __name__ == "__main__":
    main()
