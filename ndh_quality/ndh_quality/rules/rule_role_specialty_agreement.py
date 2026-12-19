"""Practitioner.qualification and PractitionerRole.specialty agree (H13, definition 2). CC0 1.0.

Ports the H13 internal-consistency query in AINPI's
analysis/h10_h13_with_crosswalk.py. For each Practitioner with an NPI, its
taxonomy codes are every qualification whose first coding's system is a
provider-taxonomy system. Each entry of each role's pipe-joined
`_specialty_codes` is one pair; a pair agrees when its code is one of the
practitioner's taxonomy codes. No active filter, as in the original.

Definition 2 compares NUCC with NUCC, so the denominator holds only pairs
whose role code is NUCC-shaped (nine characters ending in X). Pairs with any
other code (CMS Medicare specialty codes such as 14-50, which 2026-05-08 still
mixes in) are left out and counted in the detail as excluded_non_nucc. The
control is the number of NUCC-shaped pairs: it is zero for a release coded
only in Medicare codes, which then reports control_failed.

Version 2 (2026-12-19): version 1 divided by every pair, Medicare-coded ones
included, so a mixed release read as a low agreement share.
"""
from ndh_quality.base import NdhRule, source

# Kept equal to TAXONOMY_SYSTEMS in analysis/h10_h13_with_crosswalk.py.
TAXONOMY_SYSTEMS = (
    "http://nucc.org/provider-taxonomy",
    "http://hl7.org/fhir/us/ndh/ValueSet/HealthcareIndividualTaxonomyVS",
)


class RoleSpecialtyAgreement(NdhRule):
    rule_id = "role-specialty-agreement"
    rule_version = 2
    hypotheses = ["H13"]
    relation = "implements"
    measure_name = "role-specialty-agreement"
    severity = "monitor"
    threshold = None
    resources = ["practitioner", "practitioner_role"]

    @classmethod
    def measure_sql(cls, settings) -> str:
        pr = source(settings, "practitioner")
        role = source(settings, "practitioner_role")
        systems = ", ".join(f"'{u}'" for u in TAXONOMY_SYSTEMS)
        return f"""
with q as (
  select _id, unnest(json_extract(resource, '$.qualification[*]')) qq
  from {pr} where _npi is not null
),
quals as (
  select _id,
         list(distinct json_extract_string(qq, '$.code.coding[0].code'))
           filter (where json_extract_string(qq, '$.code.coding[0].code') is not null) codes
  from q
  where json_extract_string(qq, '$.code.coding[0].system') in ({systems})
  group by _id
),
roles as (
  select _practitioner_id, unnest(string_split(_specialty_codes, '|')) role_code
  from {role} where _specialty_codes is not null
),
j as (
  select q._id, r.role_code, coalesce(list_contains(q.codes, r.role_code), false) direct_match,
         regexp_full_match(r.role_code, '[0-9A-Z]{{9}}X') nucc
  from quals q join roles r on r._practitioner_id = 'Practitioner/' || q._id
)
select count(*) filter (where nucc and direct_match) as numerator,
       count(*) filter (where nucc) as denominator,
       count(*) filter (where nucc) as control_count,
       'distinct_practitioners=' || count(distinct _id) filter (where nucc)
       || ' nucc_shaped_role_codes=' || count(*) filter (where nucc)
       || ' excluded_non_nucc=' || count(*) filter (where not nucc) as detail
from j
"""
