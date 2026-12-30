"""How payer organizations and health plans connect to endpoints (H49).

Pure functions used by h49_recheck_release.py: counts of the links in both
directions, the sentences that describe them, the `detail` block measured from
the release's own files, and redaction of credentials that a release publishes
inside an address. No BigQuery import, so these are unit-tested offline.
"""
from __future__ import annotations

import collections
import re

if __package__:  # imported as analysis.payer_linkage (tests)
    from .finding_detail import RefreshRefused, control_probe_usable, type_codings_control
    from .payer_directory import host_of, path_of
else:
    from finding_detail import RefreshRefused, control_probe_usable, type_codings_control
    from payer_directory import host_of, path_of

# The directory repeats addresses as they were submitted, so an address can hold
# a credential. The name of the parameter is kept, its value is not.
_SECRET_PARAM = re.compile(
    r"([?&#](?:api[-_]?key|(?:ocp-apim-)?subscription-key|sig|signature|"
    r"(?:access[-_]?|sas[-_]?)?token|(?:client[-_]?)?secret|password|pwd)=)[^&#]*",
    re.IGNORECASE)
_USERINFO = re.compile(r"^(\s*[a-z][a-z0-9+.-]*://)[^/?#@]+@", re.IGNORECASE)
_HOST = re.compile(r"https?://([^/]+)")


def redact_address(address: str) -> str:
    return _SECRET_PARAM.sub(r"\1REDACTED", _USERINFO.sub(r"\1REDACTED@", address or ""))


def is_website_home(address: str) -> bool:
    """A payer's web home page, which serves no directory data."""
    return host_of(address).startswith("www.") and path_of(address) in ("", "/")


def _refs(resource) -> set:
    return {((e or {}).get("reference") or "").split("/")[-1]
            for e in resource.get("endpoint") or []} - {""}


def linkage_counts(payer_orgs, plans, classified, rest_ids, contracts) -> dict:
    """Links from payer organizations and plans to endpoints.

    `contract_addresses_listed_by_contract_owner` checks the links against a
    second field: an address that carries a CMS contract ID should be listed by
    the organization that owns that contract's plans.
    """
    directory_ids = {r["id"] for r in classified}
    org_refs = {o["id"]: _refs(o) for o in payer_orgs}
    plan_refs = [_refs(p) for p in plans]
    listed = set().union(*org_refs.values()) if org_refs else set()
    listed_by = collections.defaultdict(set)
    for oid, eids in org_refs.items():
        for eid in eids:
            listed_by[eid].add(oid)
    with_contract = [r for r in classified if r["contracts"] and listed_by.get(r["id"])]
    matched = sum(1 for r in with_contract
                  if {contracts[c] for c in r["contracts"]} & listed_by[r["id"]])
    return {
        "payer_orgs_with_endpoint": sum(map(bool, org_refs.values())),
        "payer_orgs_with_directory": sum(bool(v & directory_ids) for v in org_refs.values()),
        "plans_with_endpoint": sum(map(bool, plan_refs)),
        "plans_with_directory": sum(bool(v & directory_ids) for v in plan_refs),
        "endpoints_listed_by_payer_orgs": len(listed),
        "endpoints_listed_by_payer_orgs_resolved": len(listed & set(rest_ids)),
        "listed_endpoints_not_classified_as_directory": len((listed & set(rest_ids)) - directory_ids),
        "contract_addresses_listed": len(with_contract),
        "contract_addresses_listed_by_contract_owner": matched,
    }


def link_sentences(c: dict, *, payer_orgs: int, plans: int, directories: int,
                   managed: int) -> str:
    """What the links allow, from the counts alone. No history: this template
    is reused for every release."""
    if not c["payer_orgs_with_endpoint"] and not c["plans_with_endpoint"]:
        return ("No payer organization and no health plan lists an endpoint, so no payer "
                "directory can be found from the payer organization record itself.")
    out = [
        f"{c['payer_orgs_with_endpoint']:,} of the {payer_orgs:,} payer organizations list an "
        f"endpoint, and {c['payer_orgs_with_directory']:,} list at least one address classified "
        f"here as a provider directory. {c['plans_with_endpoint']:,} of the {plans:,} health plans "
        f"list an endpoint, and {c['plans_with_directory']:,} list a provider directory address.",
        f"Payer organizations list {c['endpoints_listed_by_payer_orgs']:,} distinct endpoints; "
        f"{c['endpoints_listed_by_payer_orgs_resolved']:,} resolve to a FHIR REST Endpoint in the "
        f"same release, and {c['listed_endpoints_not_classified_as_directory']:,} of those match "
        "neither directory signal.",
    ]
    if c["contract_addresses_listed"]:
        n = c["contract_addresses_listed_by_contract_owner"]
        matched = "all" if n == c["contract_addresses_listed"] else f"{n:,}"
        out.append(
            f"As a check on the links, {c['contract_addresses_listed']:,} listed directory addresses "
            f"carry a CMS contract ID, and {matched} of "
            "them are listed by the organization that owns that contract's plans.")
    if directories and not managed:
        out.append("None of the directory endpoints names a managing organization, so the link can "
                   "be followed from a payer or plan to its directory but not from the endpoint "
                   "record back to the payer.")
    return " ".join(out)


def local_detail(rest_rows, type_counts, *, payer_orgs: int, payer_host_re: str, kinds,
                 breakdown: dict, controls, release: str) -> tuple[dict, list[dict]]:
    """The `detail` fields h49_ndh_payer_endpoints.measure_detail() reads from
    BigQuery, measured from the release files instead, so that a finding for a
    release the warehouse does not hold is not published over older detail.
    Returns (detail, rows for the -detail.csv)."""
    codings = type_codings_control(
        [{"code": code, "display": display, "n": n} for (code, display), n
         in sorted(type_counts.items(), key=lambda kv: -kv[1])], payer_orgs=payer_orgs)
    pattern = re.compile(payer_host_re)
    hosts, payer_hosts, payer_rows = set(), set(), []
    for r in rest_rows:
        low = (r["address"] or "").lower()
        m = _HOST.search(low)
        host = m.group(1).rpartition("@")[2] if m else None
        if host:
            hosts.add(host)
        if pattern.search(low):
            if host:
                payer_hosts.add(host)
            payer_rows.append({"host": host or "", "address": redact_address(r["address"]),
                               "status": r["status"], "managing_org_id": r["managing_ref"] or ""})
    if not hosts:
        raise RefreshRefused("no FHIR REST endpoint hosts found; the Endpoint file read nothing")
    payer_rows.sort(key=lambda r: (r["host"], r["address"]))
    detail = {
        "organization_type_codings": codings,
        "distinct_endpoint_hosts": len(hosts),
        "payer_operated_hosts": len(payer_hosts),
        "payer_endpoint_rows": len(payer_rows),
        "payer_endpoint_status": dict(collections.Counter(r["status"] or "unknown"
                                                          for r in payer_rows)),
        "payer_endpoints_with_managing_org": sum(1 for r in payer_rows if r["managing_org_id"]),
        "endpoint_url_kinds": dict(sorted(kinds.items(), key=lambda kv: -kv[1])),
        "directory_signal_breakdown": breakdown,
        "detail_release_date": release,
    }
    if control_probe_usable(controls):
        detail["control_directories"] = controls
        detail["live_but_absent_from_ndh"] = sum(
            1 for c in controls if c["live_public"] and not c["present_in_ndh"])
    return detail, payer_rows
