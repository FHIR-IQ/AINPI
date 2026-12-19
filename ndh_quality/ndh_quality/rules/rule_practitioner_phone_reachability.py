"""Active practitioners reachable by phone through FHIR (H43). CC0 1.0.

Ports AINPI's analysis/h43_practitioner_phone.py. A phone can live in three
places: Practitioner.telecom, PractitionerRole.telecom, or the telecom of a
Location the role points at. A telecom entry counts when its system is
`phone`. The denominator is active Practitioner resources; role-side paths
count only active roles with a practitioner reference, and are intersected
with the active practitioner set.

Control: active practitioners carrying any telecom entry, which proves the
telecom element is being read.
"""
from ndh_quality.base import NdhRule, source

HAS_PHONE = "list_contains(json_extract_string(resource, '$.telecom[*].system'), 'phone')"


class PractitionerPhoneReachability(NdhRule):
    rule_id = "practitioner-phone-reachability"
    rule_version = 1
    hypotheses = ["H43"]
    relation = "implements"
    measure_name = "practitioner-phone-reachability"
    severity = "monitor"
    threshold = None
    resources = ["practitioner", "practitioner_role", "location"]

    @classmethod
    def measure_sql(cls, settings) -> str:
        pr = source(settings, "practitioner")
        role = source(settings, "practitioner_role")
        loc = source(settings, "location")
        return f"""
with pract as (
  select _id pid,
         coalesce({HAS_PHONE}, false) in_p,
         coalesce(json_array_length(resource, '$.telecom'), 0) > 0 any_telecom
  from {pr} where _active
),
role_phone as (
  select distinct replace(_practitioner_id, 'Practitioner/', '') pid
  from {role}
  where _active and _practitioner_id is not null and coalesce({HAS_PHONE}, false)
),
loc_phone as (select _id loc_id from {loc} where coalesce({HAS_PHONE}, false)),
role_loc as (
  select distinct replace(_practitioner_id, 'Practitioner/', '') pid,
         replace(loc_ref, 'Location/', '') loc_id
  from (select _practitioner_id, unnest(string_split(_location_ids, '|')) loc_ref
        from {role}
        where _active and _practitioner_id is not null and _location_ids is not null)
  where loc_ref != ''
),
location_path as (
  select distinct rl.pid from role_loc rl join loc_phone lp on lp.loc_id = rl.loc_id
),
m as (
  select p.pid, p.in_p, p.any_telecom, r.pid is not null in_r, l.pid is not null in_l
  from pract p left join role_phone r using (pid) left join location_path l using (pid)
)
select count(*) filter (where in_p or in_r or in_l) as numerator,
       count(*) as denominator,
       count(*) filter (where any_telecom) as control_count,
       'direct_phone=' || count(*) filter (where in_p)
       || ' via_role=' || count(*) filter (where in_r)
       || ' via_location=' || count(*) filter (where in_l)
       || ' role_or_location_only=' || count(*) filter (where not in_p and (in_r or in_l))
       || ' no_phone=' || count(*) filter (where not (in_p or in_r or in_l))
       || ' any_telecom=' || count(*) filter (where any_telecom) as detail
from m
"""
