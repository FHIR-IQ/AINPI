#!/usr/bin/env python3
"""FHIR REST Endpoint linkage in both directions, from the NDH bulk files.

H50 counted one direction: Endpoint.managingOrganization. NDH also lets
Organization, Location, PractitionerRole, HealthcareService and
OrganizationAffiliation list an Endpoint in their own `endpoint` element
(the point John Moehrke raised on 2026-12-10). This counts both, and for the
forward direction asks whether the referencing resource itself leads to an
Organization that exists in the same release:

  Organization.endpoint                 the organization itself
  Location.endpoint                     Location.managingOrganization
  PractitionerRole.endpoint             PractitionerRole.organization
  HealthcareService.endpoint            HealthcareService.providedBy
  OrganizationAffiliation.endpoint      .organization or .participatingOrganization

Streams the .ndjson.zst files with zstd; no paid service. Only lines that
contain the substring '"endpoint"' are parsed for the forward pass.

    python3 analysis/endpoint_linkage_both_directions.py --dir frontend/data/cms-npd-2026-12-09
"""
from __future__ import annotations

import argparse
import json
import pathlib
import subprocess
import sys
from collections import Counter

SOURCES = {
    "Organization": ("01-Organization", None),
    "Location": ("02-Location", ("managingOrganization",)),
    "HealthcareService": ("04-HealthcareService", ("providedBy",)),
    "PractitionerRole": ("07-PractitionerRole", ("organization",)),
    "OrganizationAffiliation": ("08-OrganizationAffiliation",
                                ("organization", "participatingOrganization")),
}


def lines(path: pathlib.Path):
    proc = subprocess.Popen(["zstd", "-dc", str(path)], stdout=subprocess.PIPE)
    assert proc.stdout
    for raw in proc.stdout:
        yield raw
    if proc.wait() != 0:
        raise RuntimeError(f"zstd failed on {path}")


def ref_id(ref: object, rtype: str) -> str | None:
    """'Organization/abc' or 'Organization/Organization-abc' -> 'abc'."""
    if not isinstance(ref, dict):
        return None
    s = ref.get("reference")
    if not isinstance(s, str) or "/" not in s:
        return None
    t, _, rid = s.rpartition("/")
    if t.rsplit("/", 1)[-1] != rtype:
        return None
    return norm(rid, rtype)


def norm(rid: str, rtype: str) -> str:
    p = f"{rtype}-"
    return rid[len(p):] if rid.startswith(p) else rid


def find(d: pathlib.Path, stem: str) -> pathlib.Path:
    for cand in (d / f"{stem}.ndjson.zst",):
        if cand.exists():
            return cand
    hits = sorted(d.glob(f"*{stem.split('-', 1)[1]}*.ndjson.zst"))
    hits = [h for h in hits if "Affiliation" not in h.name or "Affiliation" in stem]
    if not hits:
        raise SystemExit(f"no file for {stem} in {d}")
    return hits[0]


def compute(d: pathlib.Path) -> dict:

    # Organizations that exist in this release.
    orgs: set[str] = set()
    for raw in lines(find(d, "01-Organization")):
        r = json.loads(raw)
        orgs.add(norm(str(r.get("id")), "Organization"))
    print(f"organizations: {len(orgs):,}", file=sys.stderr)

    # FHIR REST endpoints and their managingOrganization.
    rest: dict[str, str] = {}  # id -> 'resolves' | 'dangling' | 'absent'
    all_eps: set[str] = set()
    for raw in lines(find(d, "03-Endpoint")):
        r = json.loads(raw)
        eid = norm(str(r.get("id")), "Endpoint")
        all_eps.add(eid)
        ct = r.get("connectionType") or {}
        codes = [ct.get("code")] if isinstance(ct, dict) else [c.get("code") for c in ct if isinstance(c, dict)]
        if "hl7-fhir-rest" not in codes:
            continue
        mo = r.get("managingOrganization")
        if mo is None:
            rest[eid] = "absent"
        else:
            oid = ref_id(mo, "Organization")
            rest[eid] = "resolves" if oid in orgs else "dangling"
    print(f"FHIR REST endpoints: {len(rest):,}", file=sys.stderr)

    referenced: dict[str, set[str]] = {s: set() for s in SOURCES}
    to_org: dict[str, set[str]] = {s: set() for s in SOURCES}
    dangling_fwd = Counter()
    for src, (stem, org_fields) in SOURCES.items():
        n = 0
        for raw in lines(find(d, stem)):
            if b'"endpoint"' not in raw:
                continue
            r = json.loads(raw)
            eps = r.get("endpoint")
            if not isinstance(eps, list):
                continue
            if org_fields is None:
                leads = norm(str(r.get("id")), "Organization") in orgs
            else:
                leads = any(ref_id(r.get(f), "Organization") in orgs for f in org_fields)
            for e in eps:
                eid = ref_id(e, "Endpoint")
                if eid is None:
                    continue
                if eid not in all_eps:
                    dangling_fwd[src] += 1
                    continue
                if eid in rest:
                    referenced[src].add(eid)
                    if leads:
                        to_org[src].add(eid)
            n += 1
        print(f"{src}: {n:,} records list an endpoint", file=sys.stderr)

    back = {e for e, s in rest.items() if s == "resolves"}
    back_present = {e for e, s in rest.items() if s != "absent"}
    fwd_any = set().union(*referenced.values())
    fwd_org = set().union(*to_org.values())
    out = {
        "dir": str(d),
        "fhir_rest_endpoints": len(rest),
        "managing_org_present": len(back_present),
        "managing_org_resolves": len(back),
        "referenced_by": {s: len(v) for s, v in referenced.items()},
        "referenced_by_resource_leading_to_existing_org": {s: len(v) for s, v in to_org.items()},
        "referenced_by_any": len(fwd_any),
        "linked_to_existing_org_either_direction": len(back | fwd_org),
        "linked_any_way": len(back_present | fwd_any),
        "forward_refs_to_missing_endpoints": dict(dangling_fwd),
    }
    n = out["fhir_rest_endpoints"] or 1
    out["pct_managing_org_resolves"] = round(100 * out["managing_org_resolves"] / n, 1)
    out["pct_linked_to_existing_org_either_direction"] = round(
        100 * out["linked_to_existing_org_either_direction"] / n, 1)
    out["pct_linked_any_way"] = round(100 * out["linked_any_way"] / n, 1)
    pr_org = to_org["PractitionerRole"]
    out["practitioner_role_to_org_not_on_an_organization"] = len(pr_org - to_org["Organization"])
    out["release_date"] = release_of(d)
    return out


def release_of(d: pathlib.Path) -> str:
    m = d / "manifest.json"
    if m.exists():
        gen = json.loads(m.read_text()).get("generated_at")
        if gen:
            return str(gen)[:10]
    return d.name.replace("cms-npd-", "")


# ------------------------------------------------------------------ publish

REPO = pathlib.Path(__file__).resolve().parent.parent
API = REPO / "frontend/public/api/v1"
EXPLORATORY = API / "exploratory/endpoint-linkage-both-directions.json"
H50_JSON = API / "findings/endpoint-org-linkage.json"
MARKER = "Both directions ("


def build_payload(results: list[dict], sha: str, now: str) -> dict:
    results = sorted(results, key=lambda r: r["release_date"])
    cur = results[-1]
    headline = (
        f"Counting Endpoint references in both directions on the {cur['release_date']} NDH "
        f"release, {cur['linked_any_way']:,} of {cur['fhir_rest_endpoints']:,} FHIR REST "
        f"endpoints ({cur['pct_linked_any_way']}%) are linked to some record, but only "
        f"{cur['linked_to_existing_org_either_direction']:,} "
        f"({cur['pct_linked_to_existing_org_either_direction']}%) lead to an organization that "
        f"exists in the release, against {cur['managing_org_resolves']:,} "
        f"({cur['pct_managing_org_resolves']}%) through Endpoint.managingOrganization alone."
    )
    return {
        "slug": "endpoint-linkage-both-directions",
        "title": "Endpoint linkage counted in both directions",
        "status": "exploratory",
        "not_preregistered": (
            "H50 registered Endpoint.managingOrganization as the link. A reader pointed out that "
            "NDH also lets other resources list an Endpoint, so this counts both directions. It "
            "answers a question about an existing finding and was not registered beforehand."),
        "release_date": cur["release_date"],
        "generated_at": now,
        "commit_sha": sha,
        "headline": headline,
        "numerator": cur["linked_to_existing_org_either_direction"],
        "denominator": cur["fhir_rest_endpoints"],
        "method": (
            "Streams the NDH bulk files. An endpoint is linked backward when its "
            "managingOrganization resolves to an Organization in the release. It is linked "
            "forward when an Organization lists it, or when a Location (managingOrganization), "
            "PractitionerRole (organization), HealthcareService (providedBy) or "
            "OrganizationAffiliation (organization or participatingOrganization) lists it and "
            "that record points at an Organization in the release. FHIR REST endpoints only."),
        "by_release": results,
        "source": "analysis/endpoint_linkage_both_directions.py",
    }


def h50_update(exp: dict, finding_release: str | None = None) -> tuple[str, str, dict]:
    """Headline sentence, note paragraph and detail block for the H50 finding."""
    cur = max(exp["by_release"], key=lambda r: r["release_date"])
    prior = [r for r in exp["by_release"] if r is not cur]
    rb = cur["referenced_by"]
    sentence = (
        f" Counting references in both directions on the {cur['release_date']} release, "
        f"{cur['linked_to_existing_org_either_direction']:,} of {cur['fhir_rest_endpoints']:,} "
        f"({cur['pct_linked_to_existing_org_either_direction']}%) lead to an organization that exists.")
    none = [k for k, v in rb.items() if v == 0]
    note = (
        f"{MARKER}added {exp['generated_at'][:10]}, release {cur['release_date']}). The count above "
        f"reads only Endpoint.managingOrganization. NDH also lets Organization, Location, "
        f"PractitionerRole, HealthcareService and OrganizationAffiliation list an endpoint in their "
        f"own endpoint element. Counting those as well on the {cur['release_date']} release, "
        f"{cur['linked_any_way']:,} of {cur['fhir_rest_endpoints']:,} FHIR REST endpoints "
        f"({cur['pct_linked_any_way']}%) are linked to some record, but only "
        f"{cur['linked_to_existing_org_either_direction']:,} "
        f"({cur['pct_linked_to_existing_org_either_direction']}%) lead to an organization that "
        f"exists in the release, against {cur['managing_org_resolves']:,} "
        f"({cur['pct_managing_org_resolves']}%) through managingOrganization alone. "
        f"PractitionerRole lists {rb['PractitionerRole']:,} endpoints; "
        f"{cur['referenced_by_resource_leading_to_existing_org']['PractitionerRole']:,} of them come "
        f"from roles whose organization exists, and "
        + ("every one of those is also listed by an Organization record. "
           if cur["practitioner_role_to_org_not_on_an_organization"] == 0 else
           f"{cur['practitioner_role_to_org_not_on_an_organization']:,} of those are not listed by "
           f"any Organization record. ")
        + (f"{', '.join(none)} list none. " if none else "")
        + "".join(
            f"The same count on {p['release_date']} gives "
            f"{p['linked_to_existing_org_either_direction']:,} of {p['fhir_rest_endpoints']:,} "
            f"({p['pct_linked_to_existing_org_either_direction']}%). " for p in prior)
        + (f"The first sentence of the headline, the crosswalk and the measure series stay on "
           f"{finding_release} until the warehouse is reloaded. "
           if finding_release and finding_release != cur["release_date"] else "")
        + "Detail: /api/v1/exploratory/endpoint-linkage-both-directions.json."
    )
    detail = {"release_date": cur["release_date"],
              "fhir_rest_endpoints": cur["fhir_rest_endpoints"],
              "managing_org_resolves": cur["managing_org_resolves"],
              "linked_any_way": cur["linked_any_way"],
              "linked_to_existing_org_either_direction": cur["linked_to_existing_org_either_direction"],
              "referenced_by": rb,
              "url": "/api/v1/exploratory/endpoint-linkage-both-directions.json"}
    return sentence, note, detail


def apply_h50_update(doc: dict, exp: dict) -> dict:
    """Add (or replace) the both-directions update on an H50 payload. Idempotent."""
    sentence, note, detail = h50_update(exp, doc.get("release_date"))
    head = doc.get("headline") or ""
    cut = head.find(" Counting references in both directions")
    doc["headline"] = (head[:cut] if cut >= 0 else head) + sentence
    notes = doc.get("notes") or ""
    cut = notes.find(MARKER)
    notes = notes[:cut].rstrip() if cut >= 0 else notes.rstrip()
    doc["notes"] = notes + "\n\n" + note
    doc.setdefault("detail", {})["both_directions"] = detail
    return doc


def load_update() -> dict | None:
    return json.loads(EXPLORATORY.read_text()) if EXPLORATORY.exists() else None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", action="append", default=[], help="release directory; repeatable")
    ap.add_argument("--results", action="append", default=[],
                    help="JSON written by an earlier run, instead of re-streaming")
    ap.add_argument("--write", action="store_true",
                    help="write the exploratory payload and update the H50 finding")
    a = ap.parse_args()
    results = [compute(pathlib.Path(d)) for d in a.dir]
    for f in a.results:
        r = json.loads(pathlib.Path(f).read_text())
        r.setdefault("release_date", release_of(pathlib.Path(r["dir"])))
        results.append(r)
    if not results:
        ap.error("give --dir or --results")
    for r in results:
        print(json.dumps(r, indent=2))
    if a.write:
        from datetime import datetime, timezone
        sha = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True,
                             text=True, cwd=REPO).stdout.strip()
        exp = build_payload(results, sha, datetime.now(timezone.utc).isoformat(timespec="seconds"))
        EXPLORATORY.write_text(json.dumps(exp, indent=2) + "\n")
        doc = json.loads(H50_JSON.read_text())
        H50_JSON.write_text(json.dumps(apply_h50_update(doc, exp), indent=2) + "\n")
        print(f"wrote {EXPLORATORY.relative_to(REPO)} and updated {H50_JSON.relative_to(REPO)}",
              file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
