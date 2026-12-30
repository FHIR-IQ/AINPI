"""Re-run H49's questions against a local NDH release, without BigQuery.

H49 was measured against 2026-05-08 and concluded the NDH carried no payer
organizations and no payer directory endpoints. CMS shipped 2026-08-20 with
two new resource types, InsurancePlan among them, so that conclusion needs
re-testing before anyone quotes it about the current file.

Re-testing it should not require ingesting 45 GB into BigQuery first. This
answers the same questions by streaming the release's own NDJSON, so a new
release can be checked the day it lands and the ingest decision can be made
on evidence.

**The classification rules are imported, never copied.** Payer directory
classification lives in analysis/payer_directory.py (FHI-71) and the payer
host list and control directories in h49_ndh_payer_endpoints.py. A second
copy would drift, and then two AINPI surfaces would disagree about the same
release while both looking authoritative.

Usage:
    python analysis/h49_recheck_release.py --dir /tmp/ndh1007 --release 2026-10-07

Reads 01-Organization, 03-Endpoint and 05-InsurancePlan if present.
Prints a comparison against the published finding. Writes nothing unless
--write is passed: promoting a number into the published finding is a
separate, deliberate step. --write sets the headline, numerator, denominator,
chart, notes, corrections and all of `detail`, plus the -detail.csv, all from
the release files. `h49_ndh_payer_endpoints.py --refresh-detail` (weekly) can
re-measure `detail` from BigQuery, but only while the warehouse holds the same
release as the finding; it leaves a finding for a newer release alone.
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

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from h49_ndh_payer_endpoints import (  # noqa: E402
    CONTROL_DIRECTORIES,
    METHODOLOGY_VERSION,
    PAYER_HOST_RE,
    git_sha,
    merge_payer_pin_watch,
    probe,
    write_detail_csv,
)
from payer_directory import (  # noqa: E402
    answered,
    check_controls,
    probe_target,
    classify,
    contract_hosts,
    host_of,
    plan_contracts,
    signal_label,
    summarize,
)
from payer_linkage import (  # noqa: E402
    is_website_home,
    link_sentences,
    linkage_counts,
    local_detail,
    redact_address,
)
from release_watch import is_payer_typed, payer_pin_summary  # noqa: E402

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
PUBLISHED = (REPO_ROOT / "frontend" / "public" / "api" / "v1" / "findings"
             / "ndh-payer-endpoint-coverage.json")

# Dated corrections to figures this finding published. Written by the
# generator so a correction cannot live only on a deliverable. Each entry
# names the release it corrects; `corrected_count` is re-checked against the
# measurement whenever that release is re-run, and the run refuses if they
# disagree.
CORRECTIONS = [
    {
        "date": "2026-10-16",
        "issue": "FHI-71",
        "release": "2026-10-07",
        "as_published_on": "2026-10-14",
        "as_published_count": 50,
        "corrected_count": 194,
        "corrected_by_signal": {"path_only": 25, "host_only": 144, "both": 25},
        "corrected_bulk_mpf_index": 138,
        "corrected_fhir_api_base": 50,
        "corrected_placeholder_template": 6,
        "unclassified_same_batch": 86,
        "what": (
            "The 2026-10-14 finding counted 50 of 111,259 FHIR REST endpoints as "
            "provider-directory addresses. That counted only addresses whose URL "
            "names a directory, so it was a floor. Classified by the host as well "
            "(CMS contract IDs from the release's own InsurancePlan resources, and "
            "payer directory hosts checked by hand), the 2026-10-07 release "
            "carries at least 194: 25 by path only, 144 by host only, 25 by both. "
            "By URL shape, 138 are CMS Medicare Advantage bulk directory files, 50 "
            "are FHIR API base addresses and 6 are templates with the placeholder "
            "unfilled. Probed on 2026-10-16 with curl and no credentials, 38 of the "
            "50 FHIR API base addresses returned a FHIR Bundle to a Practitioner "
            "search and 117 of the 138 bulk files returned their index; 9 "
            "addresses, 8 of which answered, sit on QA or UAT hosts. None of the "
            "194 is linked to a payer "
            "organization or health plan from either side. The count is still a "
            "floor: 86 more addresses in the same CMS batch match neither signal, "
            "and many of them look like payer directories."
        ),
        "since": "2026-10-14 (86c2349), when the 2026-10-07 figure was published",
    },
]


def probe_directories(rows, workers: int = 8, timeout: int = 15, skip: str | None = None) -> dict:
    """Fetch every classified non-placeholder address once, unauthenticated,
    with curl (not urllib: payer WAFs block Python's TLS fingerprint). Returns
    a dated summary plus per-address results. A failed fetch is recorded as
    status 0, never dropped. Addresses matching `skip` are not contacted and are
    counted as not probed."""
    import concurrent.futures as cf
    import datetime as dt
    import tempfile

    def one(r):
        url = probe_target(r["address"], r["shape"])
        with tempfile.NamedTemporaryFile() as fh:
            try:
                p = subprocess.run(
                    ["curl", "-sS", "-o", fh.name, "-w", "%{http_code}", "-L",
                     "--max-time", str(timeout), "-H",
                     # A static bulk file can answer 406 to a FHIR media type.
                     "Accept: " + ("application/fhir+json" if r["shape"] == "api"
                                   else "application/json, */*"),
                     # Molina's WAF serves an HTML page to a user agent carrying a
                     # URL; "(ainpi.dev)" still identifies the prober.
                     "-A", "AINPI-research/1.0 (ainpi.dev)",
                     url], capture_output=True, text=True, timeout=timeout + 15)
                code = int((p.stdout or "0").strip() or 0)
            except Exception:
                code = 0
            body = pathlib.Path(fh.name).read_bytes()[:2_000_000]
        return {"address": redact_address(r["address"]),
                "probe_url": redact_address(url), "shape": r["shape"],
                "test_host": r.get("test_host", False),
                "http_status": code, "answered": answered(code, body, r["shape"])}

    targets = [r for r in rows if r["shape"] != "placeholder"
               and not (skip and re.search(skip, r["address"], re.IGNORECASE))]
    not_probed = sum(r["shape"] != "placeholder" for r in rows) - len(targets)
    with cf.ThreadPoolExecutor(max_workers=workers) as ex:
        results = sorted(ex.map(one, targets), key=lambda x: x["address"].lower())
    by_shape = {}
    for shape in ("api", "bulk"):
        sub = [x for x in results if x["shape"] == shape]
        by_shape[shape] = {"probed": len(sub),
                           "answered": sum(x["answered"] for x in sub)}
    return {
        "probed_on": dt.date.today().isoformat(),
        "method": ("curl, no credentials; API: Practitioner?_count=1 must return "
                   "200 with a FHIR Bundle; bulk index: 200 with JSON naming files "
                   "or a FHIR resource"),
        "by_shape": by_shape,
        "not_probed": not_probed,
        "probed_on_qa_or_uat_host": sum(1 for x in results if x["test_host"]),
        "answered_on_qa_or_uat_host": sum(1 for x in results
                                          if x["answered"] and x["test_host"]),
        "results": results,
    }


def probe_sentence(probes: dict) -> str:
    api = probes["by_shape"].get("api", {})
    bulk = probes["by_shape"].get("bulk", {})
    return (f"Probed on {probes['probed_on']} with curl and no credentials: "
            f"{api.get('answered', 0):,} of {api.get('probed', 0):,} non-bulk "
            f"addresses returned a FHIR Bundle to a Practitioner search, and "
            f"{bulk.get('answered', 0):,} of {bulk.get('probed', 0):,} bulk files "
            f"returned their index. {probes['answered_on_qa_or_uat_host']:,} of the "
            f"addresses that answered sit on QA or UAT hosts "
            f"({probes['probed_on_qa_or_uat_host']:,} probed). "
            + (f"{probes['not_probed']:,} addresses were left out of the check on purpose. "
               if probes.get("not_probed") else "") + "Per-address results "
            f"are in detail.payer_directory_classification.probe.")


def check_correction(release: str, breakdown: dict, residual: int, linked: int) -> None:
    """Refuse when a re-run of a corrected release disagrees with the
    correction's stated numbers, so the prose cannot drift from the generator."""
    for c in CORRECTIONS:
        if c["release"] != release:
            continue
        measured = {
            "corrected_count": breakdown["total"],
            "corrected_by_signal": breakdown["by_signal"],
            "corrected_bulk_mpf_index": breakdown["bulk_mpf_index"],
            "corrected_fhir_api_base": breakdown["fhir_api_base"],
            "corrected_placeholder_template": breakdown["placeholder_template"],
            "unclassified_same_batch": residual,
        }
        bad = {k: (c[k], v) for k, v in measured.items() if c[k] != v}
        if linked:
            bad["linked_to_payer"] = (0, linked)
        if bad:
            raise SystemExit(
                f"refusing: correction {c['issue']} for {release} disagrees with "
                f"this run (stated, measured): {bad}. Fix the classifier or the "
                f"correction, not both silently.")


def stream(path: pathlib.Path):
    """Yield parsed resources from a .ndjson.zst without holding it in memory.

    zstd -dc rather than a Python decompressor: the Organization file is
    ~2 GB decompressed and there is no reason to materialise it.
    """
    proc = subprocess.Popen(["zstd", "-dc", str(path)], stdout=subprocess.PIPE)
    assert proc.stdout is not None
    for line in io.TextIOWrapper(proc.stdout, encoding="utf-8"):
        line = line.strip()
        if line:
            yield json.loads(line)
    proc.wait()


def _ref_id(ref_obj) -> str:
    return (((ref_obj or {}).get("reference")) or "").split("/")[-1]


def _norm_name(name: str) -> str:
    n = re.sub(r"\b(inc|llc|co|corp|corporation|company)\b\.?", "", (name or "").lower())
    return re.sub(r"[^a-z0-9]", "", n)


def control_presence(controls, classified_rows) -> list[dict]:
    """Per control directory: is its own base URL in the index, and is any
    directory address of the same payer in the index under another host?

    The two are different statements. On 2026-10-07 the Capital BlueCross
    control URL was absent while the same payer's Medicare Advantage directory
    was present at api.capitalbluecrossfhir.com; reporting only the first
    read as "the payer's directory is not indexed", which was false.
    """
    out = []
    for c in controls:
        base_host = host_of(c["base"])
        same_payer = sorted({redact_address(r["address"]) for r in classified_rows
                             if r["payer"] == c["payer"] and r["hostname"] != base_host})
        out.append({
            "payer": c["payer"],
            "base": c["base"],
            "base_present_in_ndh": any(r["hostname"] == base_host for r in classified_rows),
            "same_payer_directories_in_ndh": same_payer,
        })
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--release", default=None,
                    help="release date of the files, e.g. 2026-10-07")
    ap.add_argument("--no-probe", action="store_true",
                    help="with --write, skip the live probe of classified addresses "
                         "(the published probe block is then left as it was)")
    ap.add_argument("--probe-skip", default=None, metavar="REGEX",
                    help="do not contact addresses matching this pattern; they stay in "
                         "the count and are reported as not probed")
    ap.add_argument("--write", action="store_true",
                    help="update the published H49 finding JSON with these numbers")
    args = ap.parse_args()
    d = pathlib.Path(args.dir)
    payer_host = re.compile(PAYER_HOST_RE)

    # ---- InsurancePlan: the new resource, and the payer organizations ----
    plan_resources = []
    payer_org_ids: set[str] = set()
    plan_endpoint_refs: dict[str, list[str]] = collections.defaultdict(list)
    ip = d / "05-InsurancePlan.ndjson.zst"
    if ip.exists():
        for r in stream(ip):
            plan_resources.append({"ownedBy": r.get("ownedBy"), "alias": r.get("alias"),
                                   "endpoint": r.get("endpoint")})
            for key in ("ownedBy", "administeredBy"):
                oid = _ref_id(r.get(key))
                if oid:
                    payer_org_ids.add(oid)
            for e in r.get("endpoint") or []:
                plan_endpoint_refs[_ref_id(e)].append(r.get("id"))
    plans = len(plan_resources)
    contracts = plan_contracts(plan_resources)
    print(f"InsurancePlan            {plans:,} plans, "
          f"{len(payer_org_ids):,} distinct owning/administering organizations, "
          f"{len(contracts):,} contract IDs")
    # Positive control: the curated directories classify, the known
    # non-directories do not, and plans present means contracts were read.
    check_controls(contracts, plans_present=plans > 0)

    # ---- Endpoint: classify FHIR REST URLs ----
    rest_rows = []
    total = 0
    ep = d / "03-Endpoint.ndjson.zst"
    if ep.exists():
        for r in stream(ep):
            total += 1
            ct = ((r.get("connectionType") or {}).get("code") or "").lower()
            if ct != "hl7-fhir-rest":
                continue
            rest_rows.append({"id": r.get("id"), "address": r.get("address") or "",
                              "name": r.get("name"), "status": r.get("status"),
                              "managing_ref": (r.get("managingOrganization") or {}).get("reference"),
                              "managing_org": _ref_id(r.get("managingOrganization"))})
    rest = len(rest_rows)
    hosts_with_contracts = contract_hosts((r["address"] for r in rest_rows), contracts)
    kinds = collections.Counter()
    payer_hosts: set[str] = set()
    classified = []
    for r in rest_rows:
        c = classify(r["address"], contracts, hosts_with_contracts)
        kinds[c["url_kind"]] += 1
        if payer_host.search(r["address"].lower()):
            payer_hosts.add(host_of(r["address"]))
        if c["directory"]:
            owner = contracts.get(c["contracts"][0]) if c["contracts"] else None
            classified.append({**r, **c, "hostname": host_of(r["address"]),
                               "signal": signal_label(c), "owner_org": owner})
    breakdown = summarize(classified)
    directories = breakdown["total"]
    print(f"Endpoint                 {total:,} total, {rest:,} FHIR REST")
    for k in ("provider-directory", "patient-access", "unlabelled"):
        print(f"   {k:22s} {kinds[k]:>9,}")
    print(f"   directory by signal    {breakdown['by_signal']}")
    print(f"   host signal by basis   {breakdown['host_signal_by_basis']}")
    print(f"   bulk / api / placeholder  {breakdown['bulk_mpf_index']} / {breakdown['fhir_api_base']} / {breakdown['placeholder_template']}; inherited-only {breakdown['inherited_only']}, QA/UAT {breakdown['on_qa_or_uat_host']}")
    print(f"   payer-operated hosts   {len(payer_hosts):>9,}")
    # Residual: the CMS-collected batch arrives named "FHIR API" with no
    # managingOrganization. It is not used to classify (a load artifact, not a
    # meaning), but what it leaves unclassified shows how far this is a floor.
    fhir_api = [r for r in rest_rows if r["name"] == "FHIR API"]
    classified_ids = {r["id"] for r in classified}
    residual = sorted(redact_address(r["address"]) for r in fhir_api if r["id"] not in classified_ids)
    print(f"   'FHIR API'-named rows  {len(fhir_api)}, unclassified {len(residual)}")

    # ---- Organization: type codings, payer orgs, and linkage ----
    org = d / "01-Organization.ndjson.zst"
    type_codes = collections.Counter()
    type_displays = collections.Counter()
    payer_typed = []
    payer_names: dict[str, str] = {}
    referencing: dict[str, list[str]] = collections.defaultdict(list)
    endpoint_holders = []
    rest_ids = {r["id"] for r in rest_rows}
    owner_ids = {r["owner_org"] for r in classified if r["owner_org"]}
    owner_names: dict[str, str] = {}
    orgs = 0
    if org.exists():
        for r in stream(org):
            orgs += 1
            if r.get("id") in owner_ids:
                owner_names[r["id"]] = r.get("name")
            if is_payer_typed(r):
                payer_typed.append(r)
                payer_names[_norm_name(r.get("name"))] = r.get("name")
            for t in r.get("type") or []:
                for c in t.get("coding") or []:
                    type_codes[c.get("code")] += 1
                    type_displays[(c.get("code"), c.get("display"))] += 1
            eps = [_ref_id(e) for e in r.get("endpoint") or []]
            for eid in eps:
                if eid in classified_ids:
                    referencing[eid].append(r["id"])
            rest_eps = [e for e in eps if e in rest_ids]
            if rest_eps:
                endpoint_holders.append((r["id"], r.get("name"), rest_eps))
    print(f"\nOrganization             {orgs:,} records")
    print("   type codings:")
    for c, n in type_codes.most_common(8):
        print(f"     {str(c):24s} {n:>10,}")

    for r in classified:
        r["owner_name"] = owner_names.get(r["owner_org"]) if r["owner_org"] else None
    payer_ids = {r.get("id") for r in payer_typed}
    payer_typed_n = len(payer_typed)
    payer_typed_with_ep = sum(1 for r in payer_typed if r.get("endpoint"))
    payer_typed_with_telecom = sum(1 for r in payer_typed if r.get("telecom"))
    # Linkage, both sides, for every classified address.
    via_managing = sorted(r["address"] for r in classified
                          if r["managing_org"] and r["managing_org"] in payer_ids)
    via_payer_org = sorted(r["address"] for r in classified
                           if any(o in payer_ids for o in referencing.get(r["id"], [])))
    via_plan = sorted(r["address"] for r in classified if plan_endpoint_refs.get(r["id"]))
    linked_any_org = sorted(r["address"] for r in classified
                            if r["managing_org"] or referencing.get(r["id"]))
    counts = linkage_counts(payer_typed, plan_resources, classified, rest_ids, contracts)
    dirs_to_payer = len(set(via_managing) | set(via_payer_org) | set(via_plan))
    # Provider-typed records carrying a payer's name and an endpoint (the UPMC
    # Health Plan case). Reported, never used to classify.
    by_id = {r["id"]: r for r in rest_rows}
    twins = []
    for oid, name, eps in endpoint_holders:
        if oid in payer_ids or _norm_name(name) not in payer_names:
            continue
        for eid in eps:
            twins.append({"organization": oid, "name": name,
                          "address": redact_address(by_id[eid]["address"]),
                          "classified_directory": eid in classified_ids})
    twins.sort(key=lambda t: (t["name"] or "", t["address"]))
    linkage = {
        "payer_typed_orgs": payer_typed_n,
        "payer_typed_orgs_with_endpoint": payer_typed_with_ep,
        "payer_typed_orgs_with_telecom": payer_typed_with_telecom,
        "directories_managed_by_payer_org": len(via_managing),
        "directories_referenced_by_payer_org": len(via_payer_org),
        "directories_referenced_by_insurance_plan": len(via_plan),
        "directories_linked_to_any_org": len(linked_any_org),
        "directories_linked_to_any_org_addresses": [redact_address(a) for a in linked_any_org],
        "directories_not_linked": len(classified) - len(
            set(linked_any_org) | set(via_plan)),
        **counts,
        "provider_typed_records_with_payer_name_and_endpoint": twins,
    }
    print(f"\nPayer-typed orgs {payer_typed_n:,}; with endpoint {payer_typed_with_ep}, "
          f"with telecom {payer_typed_with_telecom}")
    print(f"Directories linked to a payer: managingOrganization {len(via_managing)}, "
          f"payer Organization.endpoint {len(via_payer_org)}, "
          f"InsurancePlan.endpoint {len(via_plan)}; linked to any org {len(linked_any_org)}")
    print(f"   {counts}")
    for t in twins:
        print(f"   twin {(t['name'] or '')[:40]:42s} {t['address']} "
              f"directory={t['classified_directory']}")

    pin = payer_pin_summary(payer_typed) if org.exists() else None
    if pin is not None:
        print(f"\nPayer PIN watch: {pin['payer_orgs']} payer-typed orgs, "
              f"{pin['payer_orgs_with_any_identifier']} with any identifier, "
              f"{pin['payer_orgs_with_payerid']} with PAYERID "
              f"(control_passed={pin['control_passed']})")

    # ---- Control: is a live, mandated payer directory in the index? ----
    print("\nControl probe:")
    presence = control_presence(CONTROL_DIRECTORIES, classified)
    control_results, detail_controls = [], []
    for c, pr in zip(CONTROL_DIRECTORIES, presence):
        code, size = probe(c["base"] + c["probe"])
        control_results.append({**pr, "http_status": code, "bytes": size})
        detail_controls.append({**c, "http_status": code, "bytes": size,
                                "live_public": code == 200 and size > 0,
                                "present_in_ndh": pr["base_present_in_ndh"],
                                "same_payer_directories_in_ndh": pr["same_payer_directories_in_ndh"]})
        print(f"   {c['payer']:22s} live={code} bytes={size} "
              f"base_present={pr['base_present_in_ndh']} "
              f"same_payer_elsewhere={len(pr['same_payer_directories_in_ndh'])}")

    if PUBLISHED.exists():
        pub = json.loads(PUBLISHED.read_text())
        print(f"\nPublished H49 ({pub.get('release_date')}): numerator {pub.get('numerator')}")
        print(f"   {(pub.get('headline') or '')[:300]}")

    if args.release:
        check_correction(args.release, breakdown, len(residual), dirs_to_payer)

    if args.write:
        if not args.release:
            raise SystemExit("--write needs --release, so the finding states "
                             "which file it measured")
        import datetime as dt
        pub = json.loads(PUBLISHED.read_text()) if PUBLISHED.exists() else {}
        bs = breakdown["by_signal"]
        old_class = (pub.get("detail") or {}).get("payer_directory_classification") or {}
        if args.no_probe:
            probes = old_class.get("probe") if old_class.get("release_date") == args.release else None
        else:
            print("\nProbing classified addresses ...")
            probes = probe_directories(classified, skip=args.probe_skip)
            print(f"   {probes['by_shape']}, answered on QA/UAT hosts "
                  f"{probes['answered_on_qa_or_uat_host']}")
        listed_ids = {_ref_id(e) for o in payer_typed for e in o.get("endpoint") or []}
        same_batch = (f"All {len(fhir_api):,} are the endpoints that payer organizations list. "
                      if listed_ids and listed_ids == {r["id"] for r in fhir_api} else "")
        homes = sum(1 for r in classified
                    if r["inherited_from"] and is_website_home(r["address"]))
        split = (f"{bs['path_only'] + bs['both']:,} by URL path and "
                 f"{bs['host_only']:,} only by host")
        if dirs_to_payer == 0:
            link_clause = "none of them attached to a payer organization"
        else:
            link_clause = f"{dirs_to_payer:,} of them linked to a payer organization or health plan"
        control_clauses = []
        for cr in control_results:
            if cr["base_present_in_ndh"]:
                control_clauses.append(f"the {cr['payer']} control directory is in the index")
            elif cr["same_payer_directories_in_ndh"]:
                control_clauses.append(
                    f"the {cr['payer']} control directory URL is not in the index, "
                    f"though another {cr['payer']} directory address is")
            else:
                control_clauses.append(
                    f"the live {cr['payer']} CMS-9115-F directory is absent from the index")
        # No history in the template: it is reused every release, so it states
        # what this file holds, never what changed since an earlier one.
        headline = (
            f"The {args.release} release names {payer_typed_n:,} payer "
            f"organizations and {plans:,} health plans, and "
            f"{payer_typed_with_ep:,} of those organizations list an endpoint. "
            f"At least {directories:,} of {rest:,} FHIR REST endpoints are payer "
            f"provider-directory addresses ({split}), {link_clause}; "
            + "; ".join(control_clauses) + "."
        )
        type_sentence = (
            f"{payer_typed_n:,} organizations carry the payer type (pay), and "
            f"{payer_typed_with_telecom:,} of them carry a telecom entry. "
            + link_sentences(counts, payer_orgs=payer_typed_n, plans=plans,
                             directories=directories, managed=len(via_managing))
            if payer_typed_n else
            "No organization carries the payer type (pay).")
        notes_parts = [
            f"Re-measured against the {args.release} release by streaming the "
            "published NDJSON directly, not through BigQuery. Classification rules "
            "are imported from analysis/payer_directory.py rather than copied, so "
            "this cannot drift from the finding it updates. " + type_sentence,
            f"A FHIR REST address counts as a payer provider directory on either of "
            f"two signals. Path: the URL names a directory (providerdirectory, "
            f"provider-directory, plan-net, pdex). Host: the address sits on a host "
            f"that serves a payer's directory, shown either by a CMS contract ID "
            f"that the release's own InsurancePlan resources carry "
            f"({len(contracts):,} contract IDs, found on {len(hosts_with_contracts):,} "
            f"hosts), or by a hand-checked list of payer directory hosts. Of the "
            f"{directories:,}: {bs['path_only']:,} path only, {bs['host_only']:,} host "
            f"only, {bs['both']:,} both. By URL shape, {breakdown['bulk_mpf_index']:,} "
            f"are CMS Medicare Advantage bulk directory files (MPF index.json and "
            f"similar), {breakdown['fhir_api_base']:,} are other addresses, mostly FHIR APIs, "
            f"and {breakdown['placeholder_template']:,} are template addresses "
            f"submitted with the placeholder unfilled (such as ppp-cccc-nnn), "
            f"counted but in neither group. {breakdown['on_qa_or_uat_host']:,} sit on "
            f"hosts named as QA or UAT. A host signal never overrides a path that "
            f"marks a patient-access, authorization, member or other non-directory "
            f"API, and shared or multi-tenant hosts never lend it to a neighbouring "
            f"address; {breakdown['inherited_only']:,} addresses carry the contract "
            f"signal only through their host and are listed with the source "
            f"contract IDs."
            + (f" {homes:,} of those is a payer's web home page rather than a directory, "
               f"counted because its host also serves directory files." if homes == 1 else
               f" {homes:,} of those are web home pages rather than directories, counted "
               f"because their hosts also serve directory files." if homes else ""),
            (probe_sentence(probes) if probes else
             "The classified addresses were not probed in this run."),
            f"The count is a floor. {len(fhir_api):,} FHIR REST endpoints in this "
            f"release share the name 'FHIR API', which marks one CMS collection "
            f"batch; {len(residual):,} of them match neither signal, and many of those "
            f"look like payer directories. {same_batch}Payer "
            f"name matching is not used to classify: it matches provider EHR "
            f"servers whose names resemble payers'.",
            ("Linkage, both sides: "
             f"{len(via_managing):,} directory addresses name a payer organization "
             f"as managingOrganization, {len(via_payer_org):,} are listed in a payer "
             f"organization's endpoint list, and {len(via_plan):,} in an "
             f"InsurancePlan's. {len(linked_any_org):,} are linked to any "
             "organization at all. "
             + (f"{len(twins):,} endpoint links run from provider-typed records "
                "that carry the same name as a payer (ignoring case, punctuation and "
                "suffixes such as Inc); they are listed in "
                "detail.payer_directory_classification.linkage and are mostly "
                "authenticated member APIs or EHR servers, not directories."
                if twins else "")),
            " ".join(
                (f"The control directory {cr['payer']} ({cr['base']}) answered "
                 f"{cr['http_status']} to an unauthenticated request and "
                 + ("is in the index." if cr["base_present_in_ndh"] else
                    "is not in the index at that address"
                    + (f"; the same payer's directory is, at "
                       f"{', '.join(cr['same_payer_directories_in_ndh'])}."
                       if cr["same_payer_directories_in_ndh"] else
                       ", which separates 'nothing to index' from 'not indexed yet'.")))
                for cr in control_results),
        ]
        # A correction is notes text only for the release it corrects; later
        # releases keep it in `corrections` without cluttering their notes.
        for c in CORRECTIONS:
            if c["release"] == args.release:
                notes_parts.append(f"Correction ({c['date']}, {c['issue']}): {c['what']}")
        notes_parts.append("Reproduce with analysis/h49_recheck_release.py --dir "
                           "<release dir> --release <date>.")
        classification = {
            "release_date": args.release,
            "rule": "path OR host; see analysis/payer_directory.py",
            **breakdown,
            "contract_ids_in_addresses": {
                cid: contracts[cid] for cid in sorted(
                    {i for r in classified for i in r["contracts"]}
                    | {i for ids in hosts_with_contracts.values() for i in ids})},
            "contract_hosts": hosts_with_contracts,
            "fhir_api_named_rows": len(fhir_api),
            "fhir_api_named_unclassified": residual,
            "addresses": [
                {"address": redact_address(r["address"]),
                 **{k: r[k] for k in ("hostname", "signal", "basis", "payer",
                                   "owner_org", "owner_name", "contracts", "shape",
                                   "bulk", "placeholder", "test_host", "managing_org")}}
                for r in sorted(classified, key=lambda r: r["address"].lower())],
            # Recheck each release: a host lends the contract signal to these,
            # and a provider base added to the same host later would join them.
            "inherited_only_addresses": [
                {"address": redact_address(r["address"]), "signal": r["signal"],
                 "source_contract_ids": r["inherited_from"]}
                for r in sorted(classified, key=lambda r: r["address"].lower())
                if r["inherited_from"]],
            "probe": probes,
            "linkage": linkage,
            "controls": control_results,
        }
        pub.update({
            "release_date": args.release,
            "methodology_version": METHODOLOGY_VERSION,
            "commit_sha": git_sha(),
            "generated_at": dt.datetime.now(dt.timezone.utc)
                              .replace(microsecond=0).isoformat(),
            "headline": headline,
            "numerator": directories,
            "denominator": rest,
            "chart": {
                "type": "bar",
                "unit": "count",
                "data": [
                    {"label": "Payer organizations (type pay)", "value": payer_typed_n},
                    {"label": "Health plans (InsurancePlan)", "value": plans},
                    {"label": "Payer orgs carrying an endpoint", "value": payer_typed_with_ep},
                    {"label": "Provider-directory endpoints", "value": directories},
                    {"label": "Directory endpoints linked to a payer or plan", "value": dirs_to_payer},
                ],
            },
            "notes": "\n\n".join(p.strip() for p in notes_parts if p.strip()),
            "corrections": CORRECTIONS,
        })
        detail = pub.get("detail") if isinstance(pub.get("detail"), dict) else {}
        measured, payer_rows = local_detail(
            rest_rows, type_displays, payer_orgs=payer_typed_n, payer_host_re=PAYER_HOST_RE,
            kinds=kinds, breakdown=breakdown, controls=detail_controls, release=args.release)
        detail.update(measured)
        detail["payer_directory_classification"] = classification
        pub["detail"] = detail
        if pin is not None:
            pin["release_date"] = args.release
            pub = merge_payer_pin_watch(pub, pin)
        PUBLISHED.write_text(json.dumps(pub, indent=2) + "\n")
        write_detail_csv([{"host": r["host"], "_address": r["address"], "_status": r["status"],
                           "_managing_org_id": r["managing_org_id"]} for r in payer_rows])
        print(f"\nWrote {PUBLISHED}")
        print(f"   {headline}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
