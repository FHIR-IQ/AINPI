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
an endpoint by reference (an endpoint entry with no reference does not count).

Controls. role.organization present; and, because the location and endpoint
fields are read from the stored JSON, two JSON reads: the PractitionerRole and
OrganizationAffiliation records whose JSON organization.reference equals the
flattened _org_id. If either is zero the JSON was not read, and the row is
control_failed rather than a clean zero. control_count is the role
organization count, set to 0 when either JSON read is 0; the drift check
against the previous release uses the role count only, because an affiliation
file can halve between releases (2026-05-08 to 2026-08-20).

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

        def tagged(field, lst):
            return f"list_transform({lst}, lambda x: {{'f': '{field}', 'ref': x}})"

        # Each table is scanned once: every row yields one list of (field,
        # reference) items, always including its organization item (null when
        # absent), so the per-row control flags can ride on that item.
        role_eps = "coalesce(json_extract_string(resource, '$.endpoint[*].reference'), [])"
        role_nets = (f"coalesce(list_transform(list_filter(json_extract(resource, '$.extension[*]'), "
                     f"lambda e: ends_with(coalesce(json_extract_string(e, '$.url'), ''), '{NETWORK_EXT}')), "
                     f"lambda e: json_extract_string(e, '$.valueReference.reference')), [])")
        no_org = "(_org_id is null or trim(_org_id) = '')"
        return f"""
with targets as (
  select distinct 'Organization/' || _id ref from {org}
  union select distinct 'Location/' || _id from {loc}
  union select distinct 'Endpoint/' || _id from {ep}
),
role_rows as (
  select row_number() over () rid,
         _org_id is not null and json_extract_string(resource, '$.organization.reference') = _org_id j_ok,
         {no_org} no_org,
         len(list_filter({role_eps}, lambda x: x is not null and trim(x) <> '')) > 0 has_ep,
         [{{'f': 'role.organization', 'ref': _org_id}}]
         || {tagged('role.location', "case when _location_ids is null then [] else string_split(_location_ids, '|') end")}
         || {tagged('role.endpoint', role_eps)}
         || {tagged('role.network', role_nets)} items
  from {role}
),
oa_rows as (
  select row_number() over () rid,
         _org_id is not null and json_extract_string(resource, '$.organization.reference') = _org_id j_ok,
         [{{'f': 'affiliation.organization', 'ref': _org_id}},
          {{'f': 'affiliation.participatingOrganization', 'ref': _participating_org_id}}]
         || {tagged('affiliation.location', "coalesce(json_extract_string(resource, '$.location[*].reference'), [])")}
         || {tagged('affiliation.endpoint', "coalesce(json_extract_string(resource, '$.endpoint[*].reference'), [])")}
         || {tagged('affiliation.network', "coalesce(json_extract_string(resource, '$.network[*].reference'), [])")} items
  from {oa}
),
refs as (
  select it.f f, rid, it.ref ref,
         it.f = 'role.organization' and j_ok j_ok,
         it.f = 'role.organization' and no_org no_org,
         it.f = 'role.organization' and no_org and has_ep no_org_ep
  from (select rid, j_ok, no_org, has_ep, unnest(items) it from role_rows)
  union all
  select it.f, rid, it.ref, it.f = 'affiliation.organization' and j_ok, false, false
  from (select rid, j_ok, unnest(items) it from oa_rows)
  union all
  select 'endpoint.managingOrganization', null, _managing_org_id, false, false, false from {ep}
),
j as (
  select r.*, r.ref is not null and trim(r.ref) <> '' is_present,
         t.ref is null or not starts_with(r.ref, case when r.f like '%location' then 'Location/'
                                                     when r.f like '%endpoint' then 'Endpoint/'
                                                     else 'Organization/' end) unresolved
  from refs r left join targets t on r.ref = t.ref
),
agg as (
  select f, split_part(f, '.', 1) t, f not like '%.network' scored,
         count(*) filter (where is_present) present,
         count(*) filter (where is_present and unresolved) unresolved,
         case when f = 'endpoint.managingOrganization' then count(*) filter (where is_present)
              else count(distinct rid) filter (where is_present) end records,
         case when f like '%.network' then count(distinct ref) filter (where is_present) else 0 end targets,
         count(*) filter (where j_ok) j_ok, count(*) filter (where no_org) no_org,
         count(*) filter (where no_org_ep) no_org_ep
  from j group by f
)
select {per_type},
       coalesce(sum(present) filter (where f = 'role.organization'), 0) as role_org_present,
       coalesce(sum(j_ok) filter (where f = 'role.organization'), 0) as role_json,
       coalesce(sum(j_ok) filter (where f = 'affiliation.organization'), 0) as oa_json,
       'present/unresolved/records: ' || {_per_field(FIELDS)}
       || ' | not scored: ' || {_per_field(NETWORK_FIELDS)}
       || ' role.network.targets=' || coalesce(sum(targets) filter (where f = 'role.network'), 0)
       || ' affiliation.network.targets=' || coalesce(sum(targets) filter (where f = 'affiliation.network'), 0)
       || ' role.no_organization=' || coalesce(sum(no_org), 0)
       || ' role.no_organization_with_endpoint=' || coalesce(sum(no_org_ep), 0)
       || ' | controls: role_json_organization=' || coalesce(sum(j_ok) filter (where f = 'role.organization'), 0)
       || ' affiliation_json_organization=' || coalesce(sum(j_ok) filter (where f = 'affiliation.organization'), 0) as detail
from agg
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
            # The drift floor compares role organization references with the
            # previous release; the JSON reads only gate it, because an
            # affiliation file can legitimately halve between releases.
            control_count=(int(r["role_org_present"] or 0)
                           if int(r["role_json"] or 0) and int(r["oa_json"] or 0) else 0),
            detail=f"worst={worst} resolved/present by type: {per_type} | {r['detail']}",
        )
        return r
