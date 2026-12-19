"""Organization, location and endpoint references that point at nothing (H59). CC0 1.0.

Covers every organization, location and endpoint reference in
PractitionerRole (organization, location, endpoint), OrganizationAffiliation
(organization, participatingOrganization, location, endpoint) and Endpoint
(managingOrganization). A list counts once per entry. Presence and resolution
are counted separately, as H50 does: a record with no reference in a field, or
an empty one, is absent, not unresolved; a reference is resolved when
`<Type>/<id>` names a record of the expected type in the same release.

The test is per referring resource type, as registered: the share of present
references that resolve must be at least 0.99 for PractitionerRole, for
OrganizationAffiliation and for Endpoint separately. The row's numerator and
denominator are those of the worst type (the lowest share), so the stored
value is the one the verdict rests on. The detail carries every type, and per
field the references present, the references unresolved and the records
carrying at least one.

role.organization is also counted by role-references-resolve, which covers
the practitioner and organization references on roles. This rule repeats it so
that the PractitionerRole verdict covers every organization reference a role
carries.

Network references (the PractitionerRole extension base-ext-network-reference
and OrganizationAffiliation.network) are reported in the detail, with their
distinct targets, and are not scored: the registration does not list them.
The detail also counts roles with no organization, and those of them that list
an endpoint.

Controls. role.organization present; and, because the location and endpoint
fields are read from the stored JSON, two JSON reads: the PractitionerRole and
OrganizationAffiliation records whose JSON organization.reference equals the
flattened _org_id. If either is zero the JSON was not read, and the row is
control_failed rather than a clean zero. control_count is the smallest of the
three.

Version 2 (2026-12-19): version 1 pooled the eight fields into one value and
had only the role.organization control.
"""
from ndh_quality.base import NdhRule, source

FIELDS = (
    "role.organization", "role.location", "role.endpoint",
    "affiliation.organization", "affiliation.participatingOrganization",
    "affiliation.location", "affiliation.endpoint",
    "endpoint.managingOrganization",
)
NETWORK_FIELDS = ("role.network", "affiliation.network")
TYPES = ("role", "affiliation", "endpoint")
NETWORK_EXT = "base-ext-network-reference"


def _per_field(fields) -> str:
    return " || ' ' || ".join(
        f"'{f}=' || coalesce(sum(present) filter (where f = '{f}'), 0) || '/' "
        f"|| coalesce(sum(unresolved) filter (where f = '{f}'), 0) || '/' "
        f"|| coalesce(sum(records) filter (where f = '{f}'), 0)"
        for f in fields)


class UnresolvedReferences(NdhRule):
    rule_id = "unresolved-references"
    rule_version = 2
    hypotheses = ["H59"]
    relation = "implements"
    measure_name = None
    severity = "expect"
    threshold = {"op": ">=", "value": 0.99,
                 "source_text": "At least 99% of the organization, location and endpoint "
                                "references that are present resolve in the same release, "
                                "for each of the three referring resource types."}
    resources = ["practitioner_role", "organization_affiliation", "endpoint",
                 "organization", "location"]

    @classmethod
    def measure_sql(cls, settings) -> str:
        role = source(settings, "practitioner_role")
        oa = source(settings, "organization_affiliation")
        ep = source(settings, "endpoint")
        org = source(settings, "organization")
        loc = source(settings, "location")
        per_type = ", ".join(
            f"coalesce(sum(present) filter (where t = '{t}' and scored), 0) as {t}_present, "
            f"coalesce(sum(unresolved) filter (where t = '{t}' and scored), 0) as {t}_unresolved"
            for t in TYPES)
        return f"""
with targets as (
  select distinct 'Organization/' || _id ref from {org}
  union select distinct 'Location/' || _id from {loc}
  union select distinct 'Endpoint/' || _id from {ep}
),
role as (select row_number() over () rid, _org_id,
                json_extract_string(resource, '$.organization.reference') j_org,
                case when _location_ids is null then [] else string_split(_location_ids, '|') end locs,
                coalesce(json_extract_string(resource, '$.endpoint[*].reference'), []) eps,
                coalesce(list_transform(
                  list_filter(json_extract(resource, '$.extension[*]'),
                              lambda e: ends_with(coalesce(json_extract_string(e, '$.url'), ''), '{NETWORK_EXT}')),
                  lambda e: json_extract_string(e, '$.valueReference.reference')), []) nets
         from {role}),
oa as (select row_number() over () rid, _org_id, _participating_org_id,
              json_extract_string(resource, '$.organization.reference') j_org,
              coalesce(json_extract_string(resource, '$.location[*].reference'), []) locs,
              coalesce(json_extract_string(resource, '$.endpoint[*].reference'), []) eps,
              coalesce(json_extract_string(resource, '$.network[*].reference'), []) nets
       from {oa}),
refs as (
  select 'role.organization' f, rid, _org_id ref from role
  union all select 'role.location', rid, unnest(locs) from role
  union all select 'role.endpoint', rid, unnest(eps) from role
  union all select 'role.network', rid, unnest(nets) from role
  union all select 'affiliation.organization', rid, _org_id from oa
  union all select 'affiliation.participatingOrganization', rid, _participating_org_id from oa
  union all select 'affiliation.location', rid, unnest(locs) from oa
  union all select 'affiliation.endpoint', rid, unnest(eps) from oa
  union all select 'affiliation.network', rid, unnest(nets) from oa
  union all select 'endpoint.managingOrganization', null, _managing_org_id from {ep}
),
present as (select f, rid, ref,
                   case when f like '%location' then 'Location/'
                        when f like '%endpoint' then 'Endpoint/'
                        else 'Organization/' end expected
            from refs where ref is not null and trim(ref) <> ''),
j as (select p.f, p.rid, p.ref, t.ref is null or not starts_with(p.ref, p.expected) unresolved
      from present p left join targets t on p.ref = t.ref),
agg as (
  select f, split_part(f, '.', 1) t, f not like '%.network' scored,
         count(*) present, count(*) filter (where unresolved) unresolved,
         case when f = 'endpoint.managingOrganization' then count(*) else count(distinct rid) end records,
         count(distinct ref) targets
  from j group by f
),
ctl as (
  select (select count(*) from role where _org_id is not null and j_org = _org_id) role_json,
         (select count(*) from oa where _org_id is not null and j_org = _org_id) oa_json,
         (select count(*) from role where _org_id is null or trim(_org_id) = '') no_org,
         (select count(*) from role where (_org_id is null or trim(_org_id) = '') and len(eps) > 0) no_org_ep
)
select {per_type},
       coalesce(sum(present) filter (where f = 'role.organization'), 0) as role_org_present,
       any_value(ctl.role_json) as role_json, any_value(ctl.oa_json) as oa_json,
       'present/unresolved/records: ' || {_per_field(FIELDS)}
       || ' | not scored: ' || {_per_field(NETWORK_FIELDS)}
       || ' role.network.targets=' || coalesce(sum(targets) filter (where f = 'role.network'), 0)
       || ' affiliation.network.targets=' || coalesce(sum(targets) filter (where f = 'affiliation.network'), 0)
       || ' role.no_organization=' || any_value(ctl.no_org)
       || ' role.no_organization_with_endpoint=' || any_value(ctl.no_org_ep)
       || ' | controls: role_json_organization=' || any_value(ctl.role_json)
       || ' affiliation_json_organization=' || any_value(ctl.oa_json) as detail
from ctl left join agg on true
"""

    @classmethod
    def _row(cls, engine, settings) -> dict:
        r = super()._row(engine, settings)
        shares = {}
        for t in TYPES:
            p, u = int(r[f"{t}_present"] or 0), int(r[f"{t}_unresolved"] or 0)
            shares[t] = (p - u, p)
        # Worst type decides the verdict, so every type must reach the threshold.
        # A type with nothing present cannot be judged: it ranks lowest and its
        # value is None, which fails.
        worst = min(TYPES, key=lambda t: (shares[t][0] / shares[t][1]) if shares[t][1] else -1.0)
        num, den = shares[worst]
        per_type = " ".join(f"{t}={shares[t][0]}/{shares[t][1]}" for t in TYPES)
        r.update(
            numerator=num, denominator=den, worst_type=worst, shares=shares,
            control_count=min(int(r["role_org_present"] or 0), int(r["role_json"] or 0),
                              int(r["oa_json"] or 0)),
            detail=f"worst={worst} resolved/present by type: {per_type} | {r['detail']}",
        )
        return r
