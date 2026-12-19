"""Social Security Numbers exposed in Practitioner resources (H27). CC0 1.0.

Ports AINPI's analysis/h27_pii_exposure.py. A resource is flagged when its
JSON contains the dashed SSN pattern; a flagged resource is a confirmed
exposure when the pattern sits in name.given, in name.family, or in an
identifier value with no international-phone shape (dd-ddd-dd-dddd) anywhere
in the resource. The location regexes assume compact JSON, so flagged
resources are minified with json() first.

Positive control: Practitioner resources that still carry a qualification
array, the element most exposures were found in. A zero is only reported
while that element is being read.

Counts only. No NPI and no matched value is ever selected.
"""
from ndh_quality.base import NdhRule, source

SSN = r"\b\d{3}-\d{2}-\d{4}\b"


class SsnExposures(NdhRule):
    rule_id = "ssn-exposures"
    rule_version = 1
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
     f as (select cast(json(resource) as varchar) j from p
           where regexp_matches(resource, '{SSN}')),
     c as (select regexp_matches(j, '"value":"[^"]*\d{{3}}-\d{{2}}-\d{{4}}"') idv,
                  regexp_matches(j, '"given":\[[^\]]*\d{{3}}-\d{{2}}-\d{{4}}') giv,
                  regexp_matches(j, '"family":"[^"]*\d{{3}}-\d{{2}}-\d{{4}}"') fam,
                  regexp_matches(j, '\d{{2}}-\d{{3}}-\d{{2}}-\d{{4}}') ph
           from f),
     t as (select count(*) total,
                  count(*) filter (where json_type(resource, '$.qualification') = 'ARRAY') qual
           from p),
     k as (select count(*) flagged,
                  count(*) filter (where giv) in_given,
                  count(*) filter (where not giv and fam) in_family,
                  count(*) filter (where not giv and not fam and idv and not ph) in_qualification,
                  count(*) filter (where not giv and not fam and not (idv and not ph) and ph) phone_fp
           from c)
select in_given + in_family + in_qualification as numerator,
       total as denominator,
       qual as control_count,
       'flagged=' || flagged || ' in_qualification=' || in_qualification
       || ' in_given_name=' || in_given || ' in_family_name=' || in_family
       || ' intl_phone_false_positives=' || phone_fp
       || ' qualification_present=' || qual as detail
from t, k
"""
