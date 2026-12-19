"""Organization resources whose type carries a coding. CC0 1.0.

Ports the organization-coded-type measure in AINPI's analysis/measures.py,
which reads the release snapshot's `organization_types`: each Organization is
classed by `type[0].coding[0].code`, else `text:` + `type[0].text`, else
nothing. Only the first class counts as coded. Tax-entity (ein) and network
(ntwk) records carry the type as text and count against the measure.

Control: the coded count itself. It is the field the measure reads; a path
change that stops reading it gives zero, which fails. Total rows are not used
as the control because the Organization file legitimately halved between
2026-08-20 and 2026-10-07.
"""
from ndh_quality.base import NdhRule, source


class OrganizationCodedType(NdhRule):
    rule_id = "organization-coded-type"
    rule_version = 1
    hypotheses = []
    relation = "implements"
    measure_name = "organization-coded-type"
    severity = "monitor"
    threshold = None
    resources = ["organization"]

    @classmethod
    def measure_sql(cls, settings) -> str:
        src = source(settings, "organization")
        return f"""
with o as (select json_extract_string(resource, '$.type[0].coding[0].code') code,
                  json_extract_string(resource, '$.type[0].text') txt
           from {src})
select count(code) as numerator,
       count(*) as denominator,
       count(code) as control_count,
       'text_only=' || count(*) filter (where code is null and txt is not null)
       || ' no_type=' || count(*) filter (where code is null and txt is null)
       || ' prov=' || count(*) filter (where code = 'prov')
       || ' pay=' || count(*) filter (where code = 'pay') as detail
from o
"""
