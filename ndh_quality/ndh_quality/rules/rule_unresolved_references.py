"""Organization, location and endpoint references that point at nothing (H59). CC0 1.0.

Covers every organization, location and endpoint reference in
PractitionerRole (organization, location, endpoint), OrganizationAffiliation
(organization, participatingOrganization, location, endpoint) and Endpoint
(managingOrganization). A list counts once per entry. Presence and resolution
are counted separately, as H50 does: a record with no reference in a field is
absent, not unresolved; a reference is resolved when `<Type>/<id>` names a
record of the expected type in the same release.

The value is resolved / present over all eight fields. The detail carries, per
field, the references present, the references unresolved and the records
carrying at least one. role-references-resolve covers the practitioner
references on roles; this rule does not repeat them.

Control: PractitionerRole organization references present.
"""
from ndh_quality.base import NdhRule, source

FIELDS = (
    "role.organization", "role.location", "role.endpoint",
    "affiliation.organization", "affiliation.participatingOrganization",
    "affiliation.location", "affiliation.endpoint",
    "endpoint.managingOrganization",
)


class UnresolvedReferences(NdhRule):
    rule_id = "unresolved-references"
    rule_version = 1
    hypotheses = ["H59"]
    relation = "implements"
    measure_name = None
    severity = "expect"
    threshold = {"op": ">=", "value": 0.99,
                 "source_text": "At least 99% of the organization, location and endpoint "
                                "references that are present resolve in the same release."}
    resources = ["practitioner_role", "organization_affiliation", "endpoint",
                 "organization", "location"]

    @classmethod
    def measure_sql(cls, settings) -> str:
        role = source(settings, "practitioner_role")
        oa = source(settings, "organization_affiliation")
        ep = source(settings, "endpoint")
        org = source(settings, "organization")
        loc = source(settings, "location")
        per_field = " || ' ' || ".join(
            f"'{f}=' || coalesce(sum(present) filter (where f = '{f}'), 0) || '/' "
            f"|| coalesce(sum(unresolved) filter (where f = '{f}'), 0) || '/' "
            f"|| coalesce(sum(records) filter (where f = '{f}'), 0)"
            for f in FIELDS)
        return f"""
with targets as (
  select distinct 'Organization/' || _id ref from {org}
  union select distinct 'Location/' || _id from {loc}
  union select distinct 'Endpoint/' || _id from {ep}
),
role as (select row_number() over () rid, _org_id,
                case when _location_ids is null then [] else string_split(_location_ids, '|') end locs,
                coalesce(json_extract_string(resource, '$.endpoint[*].reference'), []) eps
         from {role}),
oa as (select row_number() over () rid, _org_id, _participating_org_id,
              coalesce(json_extract_string(resource, '$.location[*].reference'), []) locs,
              coalesce(json_extract_string(resource, '$.endpoint[*].reference'), []) eps
       from {oa}),
refs as (
  select 'role.organization' f, rid, _org_id ref from role
  union all select 'role.location', rid, unnest(locs) from role
  union all select 'role.endpoint', rid, unnest(eps) from role
  union all select 'affiliation.organization', rid, _org_id from oa
  union all select 'affiliation.participatingOrganization', rid, _participating_org_id from oa
  union all select 'affiliation.location', rid, unnest(locs) from oa
  union all select 'affiliation.endpoint', rid, unnest(eps) from oa
  union all select 'endpoint.managingOrganization', null, _managing_org_id from {ep}
),
present as (select f, rid, ref,
                   case when f like '%location' then 'Location/'
                        when f like '%endpoint' then 'Endpoint/'
                        else 'Organization/' end expected
            from refs where ref is not null and trim(ref) <> ''),
j as (select p.f, p.rid, t.ref is null or not starts_with(p.ref, p.expected) unresolved
      from present p left join targets t on p.ref = t.ref),
agg as (
  select f, count(*) present, count(*) filter (where unresolved) unresolved,
         case when f = 'endpoint.managingOrganization' then count(*) else count(distinct rid) end records
  from j group by f
)
select sum(present) - sum(unresolved) as numerator,
       sum(present) as denominator,
       coalesce(sum(present) filter (where f = 'role.organization'), 0) as control_count,
       'present/unresolved/records: ' || {per_field} as detail
from agg
"""
