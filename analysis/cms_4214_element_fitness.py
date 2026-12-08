"""What the NDH bulk export can and cannot verify, element by element.

Exploratory, not pre-registered. The question comes from CMS-4214-P (91 FR
66422), which asks which CMS-maintained sources could verify which provider
directory elements for the Medicare Advantage accuracy score. This measures
what one NDH release carries for each element the proposed score weighs:
network participation, contact information, address, specialty, accepting
new patients, accessibility and telehealth, plus the record dates and
verification status a 90-day verification would lean on.

Everything is read from the release's own NDJSON files, streamed, with no
BigQuery and no other paid service. Every count that can come out zero has a
positive control: the container the count looks inside is counted first, so
"none carry X" is distinguishable from "the parser found nothing".

Usage:
    python3 analysis/cms_4214_element_fitness.py \\
        --dir frontend/data/cms-npd-2026-12-02 \\
        [--prev frontend/data/cms-npd-2026-11-03] [--write]

Without --write it prints the payload. With --write it writes
frontend/public/api/v1/exploratory/cms-4214-element-fitness.json.
--prev adds Endpoint and Location id carry-over from the earlier release.
"""
from __future__ import annotations

import argparse
import collections
import io
import json
import pathlib
import re
import subprocess
import sys
from datetime import datetime, timezone

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from ndh_manifest import parse_release_date  # noqa: E402
from nucc_taxonomy import load_taxonomy  # noqa: E402
from payer_directory import (  # noqa: E402
    check_controls,
    classify,
    contract_hosts,
    plan_contracts,
    summarize,
)

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = REPO_ROOT / "frontend" / "public" / "api" / "v1" / "exploratory" / "cms-4214-element-fitness.json"
METHODOLOGY_VERSION = "0.7.3-draft"

TAXONOMY_SYSTEMS = (
    "http://nucc.org/provider-taxonomy",
    "http://hl7.org/fhir/us/ndh/ValueSet/HealthcareIndividualTaxonomyVS",
)
NETWORK_EXT = "base-ext-network-reference"
NEWPATIENTS_EXT = "newpatients"
VERIFICATION_EXT = "base-ext-verification-status"
# A NUCC taxonomy code is ten characters: three digits, six of digit or
# upper-case letter, then X. Matched as a whole JSON string value.
NUCC_FORMAT = re.compile(r'"\d{3}[0-9A-Z]{6}X"')


# ---------------------------------------------------------------- helpers

def stream(path: pathlib.Path):
    """Yield (raw_line, resource) from a .ndjson.zst without holding it."""
    proc = subprocess.Popen(["zstd", "-dc", str(path)], stdout=subprocess.PIPE)
    assert proc.stdout is not None
    for line in io.TextIOWrapper(proc.stdout, encoding="utf-8"):
        line = line.strip()
        if line:
            yield line, json.loads(line)
    if proc.wait() != 0:
        raise RuntimeError(f"zstd failed on {path}")


def ref_id(ref) -> str:
    """'Organization/Organization-1' -> 'Organization-1'; '' when absent."""
    if not isinstance(ref, dict):
        return ""
    return (ref.get("reference") or "").split("/")[-1]


def has_phone(telecom) -> bool:
    """True when any telecom entry has system 'phone' and a value (H43 rule)."""
    return any(
        isinstance(t, dict) and t.get("system") == "phone" and t.get("value")
        for t in (telecom or [])
    )


def extensions(resource: dict, fragment: str) -> list[dict]:
    """Top-level extensions whose url contains `fragment`."""
    return [
        e for e in (resource.get("extension") or [])
        if isinstance(e, dict) and fragment in (e.get("url") or "")
    ]


def codes_within(obj) -> list[str]:
    """Every coding.code at any depth below obj."""
    out: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k == "coding" and isinstance(v, list):
                out.extend(c["code"] for c in v if isinstance(c, dict) and c.get("code"))
            else:
                out.extend(codes_within(v))
    elif isinstance(obj, list):
        for x in obj:
            out.extend(codes_within(x))
    return out


def references_within(obj) -> list[str]:
    """Every reference id at any depth below obj."""
    out: list[str] = []
    if isinstance(obj, dict):
        if isinstance(obj.get("reference"), str):
            out.append(obj["reference"].split("/")[-1])
        for v in obj.values():
            out.extend(references_within(v))
    elif isinstance(obj, list):
        for x in obj:
            out.extend(references_within(x))
    return out


def taxonomy_codes(concepts) -> list[str]:
    """Codes from codings whose system is a recognised provider-taxonomy URL."""
    out = []
    for cc in concepts or []:
        for c in (cc or {}).get("coding") or []:
            if isinstance(c, dict) and c.get("system") in TAXONOMY_SYSTEMS and c.get("code"):
                out.append(c["code"])
    return out


def pct(n: int, d: int, places: int = 2):
    return round(100.0 * n / d, places) if d else None


def require(cond: bool, msg: str) -> None:
    """Positive control. Raises rather than publishing a silent zero."""
    if not cond:
        raise SystemExit(f"positive control failed: {msg}")


# ---------------------------------------------------------------- passes

def last_updated(counter: collections.Counter) -> dict:
    total = sum(counter.values())
    top, top_n = counter.most_common(1)[0] if counter else (None, 0)
    return {"records": total, "distinct_values": len(counter),
            "most_common_value": top, "most_common_count": top_n}


def measure(d: pathlib.Path, taxonomy: dict) -> dict:
    f = lambda name: d / name  # noqa: E731
    out: dict = {}
    lu: dict[str, collections.Counter] = {}

    # ---- InsurancePlan
    plans = []
    for _, r in stream(f("05-InsurancePlan.ndjson.zst")):
        plans.append(r)
    lu["InsurancePlan"] = collections.Counter((p.get("meta") or {}).get("lastUpdated") for p in plans)
    plan_networks = {p["id"]: {ref_id(n) for n in (p.get("network") or []) if ref_id(n)} for p in plans}
    plan_endpoint_refs = {ref_id(e) for p in plans for e in (p.get("endpoint") or []) if ref_id(e)}
    contracts = plan_contracts([{"ownedBy": p.get("ownedBy"), "alias": p.get("alias")} for p in plans])
    require(len(plans) > 0, "no InsurancePlan records read")
    check_controls(contracts, plans_present=True)

    # ---- Endpoint
    endpoint_ids: set[str] = set()
    rest_rows = []
    ep_by_id = {}
    for _, r in stream(f("03-Endpoint.ndjson.zst")):
        endpoint_ids.add(r["id"])
        ct = ((r.get("connectionType") or {}).get("code") or "").lower()
        ep_by_id[r["id"]] = ct
        if ct == "hl7-fhir-rest":
            rest_rows.append({"id": r["id"], "address": r.get("address") or "",
                              "managing_org": ref_id(r.get("managingOrganization"))})
        lu.setdefault("Endpoint", collections.Counter())[(r.get("meta") or {}).get("lastUpdated")] += 1
    hosts = contract_hosts((x["address"] for x in rest_rows), contracts)
    classified = []
    for x in rest_rows:
        c = classify(x["address"], contracts, hosts)
        if c["directory"]:
            classified.append({**x, **c})
    breakdown = summarize(classified)
    dir_ids = {x["id"] for x in classified}

    plan_ep_resolved = plan_endpoint_refs & endpoint_ids
    plans_with_endpoint = sum(1 for p in plans if p.get("endpoint"))
    plans_with_directory_endpoint = sum(
        1 for p in plans if any(ref_id(e) in dir_ids for e in (p.get("endpoint") or [])))
    out["insurance_plan"] = {
        "plans": len(plans),
        "plans_naming_a_network": sum(1 for v in plan_networks.values() if v),
        "distinct_plan_network_orgs": len(set().union(*plan_networks.values())),
        "plans_with_endpoint": plans_with_endpoint,
        "distinct_plan_endpoint_refs": len(plan_endpoint_refs),
        "plan_endpoint_refs_resolving": len(plan_ep_resolved),
        "plan_endpoint_refs_fhir_rest": sum(1 for e in plan_ep_resolved if ep_by_id.get(e) == "hl7-fhir-rest"),
        "plans_with_payer_directory_endpoint": plans_with_directory_endpoint,
        "distinct_contract_ids": len(contracts),
    }

    # ---- Organization
    payer_orgs: set[str] = set()
    payer_with_endpoint = 0
    orgs = active_orgs = 0
    verification_present = 0
    verification_values = collections.Counter()
    nucc_format_orgs = 0
    org_type_codes: dict[str, list[str]] = {}
    endpoint_owner_orgs = {x["managing_org"] for x in rest_rows if x["managing_org"]}
    network_ids_wanted = set().union(*plan_networks.values())
    org_types_present = 0
    for line, r in stream(f("01-Organization.ndjson.zst")):
        orgs += 1
        active_orgs += r.get("active") is True
        codes = codes_within(r.get("type"))
        org_types_present += bool(codes)
        if "pay" in codes:
            payer_orgs.add(r["id"])
            payer_with_endpoint += bool(r.get("endpoint"))
        org_type_codes[r["id"]] = codes  # kept for network-org typing below
        ver = extensions(r, VERIFICATION_EXT)
        if ver:
            verification_present += 1
            verification_values.update(codes_within(ver) or ["(no code)"])
        if NUCC_FORMAT.search(line):
            nucc_format_orgs += 1
        lu.setdefault("Organization", collections.Counter())[(r.get("meta") or {}).get("lastUpdated")] += 1
    require(orgs > 0 and org_types_present > 0, "Organization.type never read")

    # ---- Location
    loc_ids: set[str] = set()
    loc_phone: set[str] = set()
    loc_any_extension = loc_accessib = loc_virtual = loc_telehealth = loc_address = 0
    loc_telecom = 0
    for line, r in stream(f("02-Location.ndjson.zst")):
        loc_ids.add(r["id"])
        low = line.lower()
        loc_any_extension += '"extension"' in line
        loc_accessib += "accessib" in low
        loc_virtual += "virtual" in low
        loc_telehealth += "telehealth" in low
        loc_address += bool(r.get("address"))
        loc_telecom += bool(r.get("telecom"))
        if has_phone(r.get("telecom")):
            loc_phone.add(r["id"])
        lu.setdefault("Location", collections.Counter())[(r.get("meta") or {}).get("lastUpdated")] += 1
    require(len(loc_ids) > 0 and loc_address > 0, "no Location addresses read")
    out["location"] = {
        "locations": len(loc_ids), "with_address": loc_address, "with_telecom": loc_telecom,
        "with_phone": len(loc_phone), "with_any_extension": loc_any_extension,
        "mentioning_accessibility": loc_accessib, "containing_virtual": loc_virtual,
        "containing_telehealth": loc_telehealth,
    }

    # ---- HealthcareService
    hs = collections.Counter()
    for _, r in stream(f("04-HealthcareService.ndjson.zst")):
        hs["services"] += 1
        hs["with_name"] += bool(r.get("name"))
        hs["with_type"] += bool(r.get("type"))
        hs["with_category"] += bool(r.get("category"))
        hs["with_specialty"] += bool(r.get("specialty"))
        hs["with_location"] += bool(r.get("location"))
        hs["with_network_reference"] += bool(extensions(r, NETWORK_EXT))
        lu.setdefault("HealthcareService", collections.Counter())[(r.get("meta") or {}).get("lastUpdated")] += 1
    out["healthcare_service"] = dict(hs)

    # ---- PractitionerRole
    roles = active_roles = 0
    role_network_records = 0
    role_networks: set[str] = set()
    np_records = 0
    np_values = collections.Counter()
    role_phone_pract: set[str] = set()
    loc_path_pract: set[str] = set()
    role_specialty_codes = role_specialty_valid = 0
    roles_with_extension = 0
    np_all = 0
    np_all_values = collections.Counter()
    for _, r in stream(f("07-PractitionerRole.ndjson.zst")):
        roles += 1
        lu.setdefault("PractitionerRole", collections.Counter())[(r.get("meta") or {}).get("lastUpdated")] += 1
        roles_with_extension += bool(r.get("extension"))
        npe_all = extensions(r, NEWPATIENTS_EXT)
        if npe_all:
            np_all += 1
            np_all_values.update(set(codes_within(npe_all)) or {"(no code)"})
        for c in taxonomy_codes(r.get("specialty")):
            role_specialty_codes += 1
            role_specialty_valid += c in taxonomy
        if r.get("active") is not True:
            continue
        active_roles += 1
        nets = {x for e in extensions(r, NETWORK_EXT) for x in references_within(e)}
        if nets:
            role_network_records += 1
            role_networks |= nets
        npe = extensions(r, NEWPATIENTS_EXT)
        if npe:
            np_records += 1
            np_values.update(set(codes_within(npe)) or {"(no code)"})
        pid = ref_id(r.get("practitioner"))
        if not pid:
            continue
        if has_phone(r.get("telecom")):
            role_phone_pract.add(pid)
        if any(ref_id(l) in loc_phone for l in (r.get("location") or [])):
            loc_path_pract.add(pid)
    require(roles > 0 and roles_with_extension > 0, "PractitionerRole extensions never read")
    require(role_specialty_codes > 0, "no PractitionerRole.specialty taxonomy codes read")

    plan_net_union = set().union(*plan_networks.values())
    both = plan_net_union & role_networks
    plans_covered = sum(1 for v in plan_networks.values() if v & role_networks)
    network_orgs = plan_net_union | role_networks
    typed = [o for o in network_orgs if org_type_codes.get(o)]
    out["network_participation"] = {
        "active_roles": active_roles,
        "active_roles_naming_a_network": role_network_records,
        "distinct_role_network_orgs": len(role_networks),
        "role_network_orgs_also_plan_networks": len(both),
        "plans_whose_network_is_named_by_roles": plans_covered,
        "network_orgs_total": len(network_orgs),
        "network_orgs_resolving_to_an_organization": sum(1 for o in network_orgs if o in org_type_codes),
        "network_orgs_with_a_type_code": len(typed),
        "network_org_type_codes": dict(collections.Counter(
            c for o in typed for c in org_type_codes[o]).most_common()),
    }
    out["accepting_new_patients"] = {
        "active_roles": active_roles,
        "active_roles_with_extension": np_records,
        "distinct_codes": len(np_values),
        "codes": dict(np_values.most_common()),
        "all_roles": roles,
        "all_roles_with_extension": np_all,
        "all_roles_codes": dict(np_all_values.most_common()),
    }
    del org_type_codes

    # ---- Practitioner
    practs = active = direct = union = 0
    qual_codes = qual_valid = nucc_format_practs = 0
    for line, r in stream(f("06-Practitioner.ndjson.zst")):
        practs += 1
        lu.setdefault("Practitioner", collections.Counter())[(r.get("meta") or {}).get("lastUpdated")] += 1
        for c in taxonomy_codes([q.get("code") for q in (r.get("qualification") or []) if isinstance(q, dict)]):
            qual_codes += 1
            qual_valid += c in taxonomy
        if practs <= 100_000 and NUCC_FORMAT.search(line):
            nucc_format_practs += 1
        if r.get("active") is not True:
            continue
        active += 1
        d_ = has_phone(r.get("telecom"))
        direct += d_
        pid = r["id"]
        union += d_ or pid in role_phone_pract or pid in loc_path_pract
    require(active > 0 and qual_codes > 0, "no active practitioners or qualifications read")
    # The NUCC-format pattern must find codes where they are known to exist,
    # or a zero on Organization means nothing.
    require(nucc_format_practs > 50_000, "NUCC-format pattern does not match Practitioner records")

    out["contact"] = {
        "active_practitioners": active,
        "phone_on_practitioner": direct,
        "phone_any_path": union,
        "phone_any_path_pct": pct(union, active),
        "no_phone_any_path": active - union,
    }
    out["specialty"] = {
        "practitioner_qualification_taxonomy_codes": qual_codes,
        "practitioner_qualification_valid_nucc": qual_valid,
        "practitioner_qualification_valid_pct": pct(qual_valid, qual_codes),
        "role_specialty_taxonomy_codes": role_specialty_codes,
        "role_specialty_valid_nucc": role_specialty_valid,
        "role_specialty_valid_pct": pct(role_specialty_valid, role_specialty_codes),
        "nucc_version": next(iter(taxonomy.values()))["version"] if taxonomy else None,
        "organizations": orgs,
        "organizations_with_nucc_format_code": nucc_format_orgs,
        "control_practitioners_sampled": min(practs, 100_000),
        "control_practitioners_with_nucc_format_code": nucc_format_practs,
    }
    out["verification_status"] = {
        "organizations": orgs,
        "with_extension": verification_present,
        "codes": dict(verification_values.most_common()),
    }
    out["payer"] = {
        "payer_typed_organizations": len(payer_orgs),
        "payer_organizations_with_endpoint": payer_with_endpoint,
        "fhir_rest_endpoints": len(rest_rows),
        "payer_directory_endpoints_floor": breakdown["total"],
        "by_signal": breakdown["by_signal"],
        "directory_endpoints_with_managing_org": sum(1 for x in classified if x["managing_org"]),
        "endpoints_with_managing_org_total": len(endpoint_owner_orgs),
    }
    out["meta_last_updated"] = {k: last_updated(v) for k, v in lu.items()}
    out["_ids"] = {"endpoint": endpoint_ids, "location": loc_ids,
                   "endpoint_address": {x["address"] for x in rest_rows}}
    return out


def strip_type_prefix(rid: str, rtype: str) -> str:
    """'Endpoint-<uuid>' -> '<uuid>'. 2026-12-02 dropped the prefix from every id."""
    pre = rtype + "-"
    return rid[len(pre):] if rid.startswith(pre) else rid


def carry(prev: set, cur: set) -> dict:
    n = len(prev & cur)
    return {"previous": len(prev), "carried_over": n, "pct": pct(n, len(prev), 1)}


def id_overlap(prev: pathlib.Path, cur_ids: dict) -> dict:
    prev_ep, prev_loc, prev_addr = set(), set(), set()
    for _, r in stream(prev / "03-Endpoint.ndjson.zst"):
        prev_ep.add(r["id"])
        if ((r.get("connectionType") or {}).get("code") or "").lower() == "hl7-fhir-rest":
            prev_addr.add(r.get("address") or "")
    for _, r in stream(prev / "02-Location.ndjson.zst"):
        prev_loc.add(r["id"])
    norm = lambda ids, t: {strip_type_prefix(i, t) for i in ids}  # noqa: E731
    return {
        "previous_release": parse_release_date(json.loads((prev / "manifest.json").read_text())),
        "endpoint_ids_as_published": carry(prev_ep, cur_ids["endpoint"]),
        "endpoint_ids_type_prefix_removed": carry(norm(prev_ep, "Endpoint"), norm(cur_ids["endpoint"], "Endpoint")),
        "location_ids_as_published": carry(prev_loc, cur_ids["location"]),
        "location_ids_type_prefix_removed": carry(norm(prev_loc, "Location"), norm(cur_ids["location"], "Location")),
        "fhir_rest_endpoint_addresses": carry(prev_addr, cur_ids["endpoint_address"]),
    }


def build_payload(release: str, m: dict, overlap: dict | None) -> dict:
    ip, net, anp = m["insurance_plan"], m["network_participation"], m["accepting_new_patients"]
    loc, c = m["location"], m["contact"]
    headline = (
        f"In the {release} release, {net['plans_whose_network_is_named_by_roles']:,} of "
        f"{ip['plans']:,} health plans can be traced from plan to network to practitioner role. "
        f"The accepting-new-patients extension is on {anp['active_roles_with_extension']:,} active role "
        f"records with {anp['distinct_codes']} distinct code(s), and {loc['with_any_extension']:,} of "
        f"{loc['locations']:,} locations carry any extension."
    )
    payload = {
        "slug": "cms-4214-element-fitness",
        "title": "What one NDH release can verify, element by element",
        "status": "exploratory",
        "not_preregistered": (
            "The question comes from CMS-4214-P, which asks which CMS-maintained sources could "
            "verify which provider directory elements. AINPI findings register a hypothesis before "
            "the numbers exist; this did not, so it is published as exploratory rather than as a finding."
        ),
        "release_date": release,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "methodology_version": METHODOLOGY_VERSION,
        "commit_sha": subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True,
                                     text=True, cwd=REPO_ROOT).stdout.strip(),
        "headline": headline,
        "source": {
            "files": "NDH bulk export NDJSON (directory.cms.gov/downloads), read in full",
            "script": "analysis/cms_4214_element_fitness.py",
            "run_doc": "docs/methodology/runs/2026-12-08-cms-4214-element-fitness.md",
        },
        **{k: v for k, v in m.items() if not k.startswith("_")},
        "notes": (
            "Presence is measured, not correctness: a value being present says nothing about whether "
            "it is right. Phone on any path follows H43: Practitioner.telecom, PractitionerRole.telecom "
            "on active roles, and Location.telecom reached through an active role's location reference, "
            "intersected with active practitioners. Taxonomy validity counts codings under either "
            "recognised taxonomy system URL whose code is in the NUCC release named in nucc_version, "
            "which can differ from the release used by npi-taxonomy-correctness. The payer directory "
            "count is a floor from analysis/payer_directory.py, the same rules as H49. Accessibility, "
            "virtual and telehealth are raw text searches of each Location record, so they over-count "
            "rather than miss."
        ),
    }
    if overlap:
        payload["id_carry_over"] = overlap
    return payload


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--prev")
    ap.add_argument("--release", help="release date when --dir has no manifest.json")
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args()
    d = pathlib.Path(a.dir)
    release = a.release or parse_release_date(json.loads((d / "manifest.json").read_text()))
    taxonomy = load_taxonomy()
    m = measure(d, taxonomy)
    overlap = id_overlap(pathlib.Path(a.prev), m["_ids"]) if a.prev else None
    payload = build_payload(release, m, overlap)
    text = json.dumps(payload, indent=2)
    if a.write:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(text + "\n")
        print(f"wrote {OUT}")
    print(text)


if __name__ == "__main__":
    main()
