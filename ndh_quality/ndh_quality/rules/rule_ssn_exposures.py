"""Social Security Numbers exposed in Practitioner resources (H27). CC0 1.0.

Ports AINPI's analysis/h27_pii_exposure.py. A resource is flagged when its
JSON contains the dashed SSN pattern anywhere. A flagged resource is a
confirmed exposure when the pattern stands on its own (no digit, letter or
dash on either side, so it is not part of a longer number or code) inside
one of the fields a person's own data is typed into: an identifier value
(the top-level identifier or qualification.identifier), name.given or
name.family. Telecom values are never read, so international phone and fax
numbers that contain the shape do not count.

Version 2 (2026-12-19). Version 1 tested the whole resource JSON: it counted
any value ending in the shape, telecom included, unless an international
phone shape (dd-ddd-dd-dddd) appeared anywhere in the resource. On the
2026-05-08 release that counted 5 resources whose only match was an
international fax number such as 011-12-3456-78-9012, so it read 41 where
the release carried 36.

The AINPI release archive replaced the 36 exposures of 2026-05-08 with the
marker "[removed by AINPI]" (docs/archive.md). An identifier value equal to
the marker counts as an exposure in CMS's file, under removed_by_ainpi, so
the archive and CMS's original read the same count. removed_by_ainpi is
part of in_identifier, not added to it.

Positive control: Practitioner resources that still carry a qualification
array, the element most exposures were found in. A zero is only reported
while that element is being read.

Counts only. No NPI and no matched value is ever selected.
"""
from ndh_quality.base import NdhRule, source

SSN = r"\b\d{3}-\d{2}-\d{4}\b"
# The shape standing alone in a value: no digit, letter or dash on either side.
ALONE = r"(^|[^0-9A-Za-z-])\d{3}-\d{2}-\d{4}([^0-9A-Za-z-]|$)"
# What the release archive wrote in place of each value (databricks_publish.SSN_MARKER).
MARKER = "[removed by AINPI]"


class SsnExposures(NdhRule):
    rule_id = "ssn-exposures"
    rule_version = 2
    hypotheses = ["H27"]
    relation = "implements"
    measure_name = "ssn-exposures"
    severity = "monitor"
    threshold = None
    resources = ["practitioner"]

    @classmethod
    def measure_sql(cls, settings) -> str:
        src = source(settings, "practitioner")
        return rf"""
with p as (select resource from {src}),
     f as (select resource from p
           where regexp_matches(resource, '{SSN}') or contains(resource, '{MARKER}')),
     c as (select resource,
                  len(list_filter(
                    list_concat(coalesce(json_extract_string(resource, '$.identifier[*].value'), []),
                                coalesce(json_extract_string(resource, '$.qualification[*].identifier[*].value'), [])),
                    lambda v: v is not null and (regexp_matches(v, '{ALONE}') or v = '{MARKER}'))) > 0 idv,
                  len(list_filter(
                    list_concat(coalesce(json_extract_string(resource, '$.identifier[*].value'), []),
                                coalesce(json_extract_string(resource, '$.qualification[*].identifier[*].value'), [])),
                    lambda v: v = '{MARKER}')) > 0 removed,
                  len(list_filter(coalesce(json_extract_string(resource, '$.name[*].given[*]'), []),
                    lambda v: v is not null and regexp_matches(v, '{ALONE}'))) > 0 giv,
                  len(list_filter(coalesce(json_extract_string(resource, '$.name[*].family'), []),
                    lambda v: v is not null and regexp_matches(v, '{ALONE}'))) > 0 fam
           from f),
     t as (select count(*) total,
                  count(*) filter (where json_type(resource, '$.qualification') = 'ARRAY') qual
           from p),
     k as (select count(*) filter (where regexp_matches(resource, '{SSN}')) flagged,
                  count(*) filter (where giv) in_given,
                  count(*) filter (where not giv and fam) in_family,
                  count(*) filter (where not giv and not fam and idv) in_identifier,
                  count(*) filter (where not giv and not fam and removed) removed_by_ainpi,
                  count(*) filter (where not giv and not fam and not idv) elsewhere
           from c)
select in_given + in_family + in_identifier as numerator,
       total as denominator,
       qual as control_count,
       'flagged=' || flagged || ' in_identifier=' || in_identifier
       || ' in_given_name=' || in_given || ' in_family_name=' || in_family
       || ' removed_by_ainpi=' || removed_by_ainpi || ' not_counted=' || elsewhere
       || ' qualification_present=' || qual as detail
from t, k
"""
