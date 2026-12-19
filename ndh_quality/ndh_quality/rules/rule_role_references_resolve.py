"""PractitionerRole references resolve inside the export (H6-H8, role side). CC0 1.0.

An empty or blank reference counts as absent, not as dangling, as in
unresolved-references. Version 2 (2026-12-19) added that rule; version 1
counted an empty string as a dangling reference. No archived release carries
one, so the values did not change.
"""
from ndh_quality.base import NdhRule, source


class RoleReferencesResolve(NdhRule):
    rule_id = "role-references-resolve"
    rule_version = 2
    hypotheses = ["H6", "H7", "H8"]
    relation = "partial"  # role references only
    measure_name = None
    severity = "expect"
    threshold = {"op": ">=", "value": 0.99,
                 "source_text": "Cross-resource references resolve at ≥99% inside the bulk export."}
    resources = ["practitioner_role", "practitioner", "organization"]

    @classmethod
    def measure_sql(cls, settings) -> str:
        return f"""
with r as (select nullif(trim(cast(_practitioner_id as varchar)), '') pid,
                  nullif(trim(cast(_org_id as varchar)), '') oid
           from {source(settings, 'practitioner_role')}),
     p as (select distinct 'Practitioner/' || _id ref from {source(settings, 'practitioner')}),
     o as (select distinct 'Organization/' || _id ref from {source(settings, 'organization')}),
     j as (select r.pid, r.oid, p.ref pref, o.ref oref
           from r left join p on r.pid = p.ref left join o on r.oid = o.ref),
     c as (select count(pid) prefs,
                  count(oid) orefs,
                  count(*) filter (where pid is not null and pref is null) dp,
                  count(*) filter (where oid is not null and oref is null) do_
           from j)
select (prefs - dp) + (orefs - do_) as numerator,
       prefs + orefs as denominator,
       prefs as control_count,
       'dangling_practitioner=' || dp || ' dangling_org=' || do_ as detail
from c
"""
