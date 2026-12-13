"""Build the Databricks endpoint map (org_endpoint) on the latest NDH release.

WHY THIS EXISTS

org_endpoint_table.py merges two published CSVs, the H50 crosswalk and the H51
vendor attribution. Both are generated from the BigQuery warehouse, which is
pinned to CURRENT_RELEASE and lags the CMS export (CMS now publishes about
weekly and keeps only the latest). Rerunning H50/H51 would also overwrite the
public findings, whose denominators validate_contract.py pins to the warehouse
release. So this script rebuilds the same two inputs offline, from the bulk
NDJSON files of any release, into a scratch directory, and hands them to
org_endpoint_table.write(). The public findings are not touched.

  NDH side     The H50 crosswalk query, reproduced on the files: FHIR REST
               endpoints (connectionType hl7-fhir-rest) whose managingOrganization
               resolves to an Organization in the same release, with the
               organization's id, NPI, name and physical-address state, flattened
               by the same extractors fast_ingest_ndh.py uses for BigQuery.
  Vendor side  H51's vendor files, downloaded fresh into a per-run cache, parsed
               by H51's own parse_bundle/csv_rows, with in_ndh/ndh_has_owner
               computed against this release. Every vendor must download;
               a partial set is refused rather than published as a floor.

Both CSVs pass through the NPI removal list before anything is written
(suppression.scrub_csv_text). Counts only are printed, never an NPI.

CONTROL

--control-dir runs the NDH side on a release the warehouse holds and compares
the (endpoint_id, org_npi) pairs with the published crosswalk. Run it before
trusting a new release's output.

Usage:
    python3 analysis/org_endpoint_latest.py --dir frontend/data/cms-npd-2026-12-10
    python3 analysis/org_endpoint_latest.py --control-dir frontend/data/cms-npd-2026-10-07
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import os
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "analysis"))

from endpoint_linkage_both_directions import find, lines  # noqa: E402
from fast_ingest_ndh import extract_endpoint, extract_organization  # noqa: E402

PUBLISHED_CROSSWALK = ROOT / "frontend/public/api/v1/findings/endpoint-org-crosswalk.csv"
INPUTS_DIR = ROOT / "analysis" / "data" / "org-endpoint-inputs"
CROSSWALK_HEADER = ["endpoint_id", "base_url", "host", "status",
                    "org_id", "org_npi", "org_name", "org_state"]
HOST_RE = re.compile(r"https?://([^/]+)")

# Same rule as the reader role's RLS policy in
# frontend/prisma/sql/npi_suppressions.sql: rows in force only, and an
# unverified row never touches organization data.
IN_FORCE_SQL = (
    "SELECT npi FROM npi_suppressions "
    "WHERE status IN ('pending', 'applied', 'confirmed') "
    "AND (not_before IS NULL OR not_before <= (now() AT TIME ZONE 'utc')) "
    "AND basis IS DISTINCT FROM 'unverified'"
)


def release_of(d: pathlib.Path) -> str:
    """The release date, from the manifest saved beside the files."""
    m = d / "manifest.json"
    if m.exists():
        from ndh_manifest import parse_release_date
        return parse_release_date(json.loads(m.read_text()))
    hit = re.search(r"\d{4}-\d{2}-\d{2}", d.name)
    if not hit:
        raise SystemExit(f"cannot tell the release of {d}: no manifest.json, no date in the name")
    return hit.group(0)


def crosswalk_rows(d: pathlib.Path) -> tuple[list[list[str]], list[dict]]:
    """H50's crosswalk on the bulk files, plus every FHIR REST endpoint with
    its resolved-owner flag (H51's NDH query)."""
    orgs: dict[str, dict] = {}
    for raw in lines(find(d, "01-Organization")):
        o = extract_organization(json.loads(raw))
        if o["_id"]:
            orgs[f"Organization/{o['_id']}"] = o
    print(f"  organizations: {len(orgs):,}", file=sys.stderr)

    rows: list[list[str]] = []
    rest: list[dict] = []
    for raw in lines(find(d, "03-Endpoint")):
        e = extract_endpoint(json.loads(raw))
        if e["_connection_type"] != "hl7-fhir-rest":
            continue
        o = orgs.get(e["_managing_org_id"] or "")
        rest.append({"addr": (e["_address"] or "").lower() or None,
                     "_managing_org_id": e["_managing_org_id"] if o else None})
        if not o:
            continue
        m = HOST_RE.search((e["_address"] or "").lower())
        rows.append([e["_id"] or "", e["_address"] or "", m.group(1) if m else "",
                     e["_status"] or "", o["_id"] or "", o["_npi"] or "",
                     o["_name"] or "", o["_state"] or ""])
    rows.sort(key=lambda r: (r[7], r[6], r[1]))
    print(f"  FHIR REST endpoints: {len(rest):,}; resolved owner: {len(rows):,}",
          file=sys.stderr)
    return rows, rest


def vendor_rows(rest: list[dict], cache: pathlib.Path) -> list[list[str]]:
    """H51's vendor attribution against this release's endpoints."""
    import collections

    import h51_vendor_endpoint_attribution as h51

    cache.mkdir(parents=True, exist_ok=True)
    url2name: dict = {}
    url2npi: dict = {}
    url2vendor: dict = {}
    shared: collections.Counter = collections.Counter()
    seen: dict = {}
    failed = []
    for label, url, brands in h51.SOURCES:
        dest = cache / (re.sub(r"\W+", "_", label).strip("_").lower() + ".json")
        try:
            b = h51.fetch(url, dest)
        except Exception as exc:  # noqa: BLE001 - reported, then refused below
            failed.append(f"{label}: {str(exc)[:100]}")
            continue
        n, p, n_orgs, _ = h51.parse_bundle(b, brands, shared, seen)
        for u, v in n.items():
            url2name.setdefault(u, v)
            url2vendor.setdefault(u, label)
        url2npi.update({u: v for u, v in p.items() if u not in url2npi})
        print(f"  {label}: {len(n):,} url->org pairs, {n_orgs:,} organizations",
              file=sys.stderr)
    if failed:
        raise SystemExit("vendor sources failed; refusing a partial endpoint map:\n  "
                         + "\n  ".join(failed))
    ndh_urls = {h51.norm(r["addr"]) for r in rest}
    owned = {h51.norm(r["addr"]) for r in rest if r["_managing_org_id"]}
    return h51.csv_rows(url2name, url2npi, url2vendor, ndh_urls, owned)


def load_suppressed_list() -> set[str]:
    """The removal list: SUPPRESSED_NPIS plus the table, in force only.

    The reader role's URL (SUPPRESSION_READER_URL) is used through
    suppression.load_suppressed when set. Locally, the owner connection
    (POSTGRES_URL_NON_POOLING) is accepted only through IN_FORCE_SQL, which
    mirrors the reader policy, because the owner bypasses RLS.
    """
    import suppression

    if os.environ.get(suppression.READER_URL_VAR) or os.environ.get(suppression.APPLY_URL_VAR):
        return suppression.load_suppressed()
    npis = suppression.parse_npis(os.environ.get(suppression.ENV_VAR))
    owner = os.environ.get("POSTGRES_URL_NON_POOLING")
    if owner:
        psycopg = suppression._psycopg()
        with psycopg.connect(owner, connect_timeout=20) as conn, conn.cursor() as cur:
            cur.execute(IN_FORCE_SQL)
            npis |= suppression.parse_npis(",".join(r[0] for r in cur.fetchall()))
    if not npis and suppression.committed_suppressed_rows() > 0:
        raise SystemExit("no suppression list available, but committed payloads record "
                         "suppressed rows; set SUPPRESSED_NPIS, SUPPRESSION_READER_URL "
                         "or POSTGRES_URL_NON_POOLING")
    return npis


def to_csv(header: list[str], rows: list[list[str]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(header)
    w.writerows(rows)
    return buf.getvalue()


def control(d: pathlib.Path) -> int:
    rows, _ = crosswalk_rows(d)
    mine = {(r[0], r[5]) for r in rows}
    with PUBLISHED_CROSSWALK.open() as fh:
        pub = {(r["endpoint_id"], r["org_npi"]) for r in csv.DictReader(fh)}
    print(json.dumps({"release": release_of(d), "offline_pairs": len(mine),
                      "published_pairs": len(pub), "in_both": len(mine & pub),
                      "offline_only": len(mine - pub), "published_only": len(pub - mine)},
                     indent=2))
    return 0 if mine == pub else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--dir", type=pathlib.Path, help="release directory of NDJSON .zst files")
    ap.add_argument("--control-dir", type=pathlib.Path,
                    help="compare the offline crosswalk with the published one on this release")
    a = ap.parse_args()
    if a.control_dir:
        return control(a.control_dir)
    if not a.dir:
        ap.error("--dir or --control-dir is required")

    import org_endpoint_table
    import suppression

    release = release_of(a.dir)
    out = INPUTS_DIR / release
    out.mkdir(parents=True, exist_ok=True)
    print(f"release {release}", file=sys.stderr)
    xw, rest = crosswalk_rows(a.dir)
    vend = vendor_rows(rest, out / "vendor-cache")
    import h51_vendor_endpoint_attribution as h51

    suppressed = load_suppressed_list()
    xw_text, xw_removed = suppression.scrub_csv_text(to_csv(CROSSWALK_HEADER, xw), suppressed)
    ven_text, ven_removed = suppression.scrub_csv_text(to_csv(h51.CSV_HEADER, vend), suppressed)
    (out / "endpoint-org-crosswalk.csv").write_text(xw_text)
    (out / "vendor-endpoint-attribution.csv").write_text(ven_text)
    print(f"  suppression: list of {len(suppressed)}; rows removed crosswalk "
          f"{xw_removed}, vendor {ven_removed}", file=sys.stderr)

    summary = org_endpoint_table.write(out / "endpoint-org-crosswalk.csv",
                                       out / "vendor-endpoint-attribution.csv",
                                       release=release)
    summary["suppressed_rows"] = xw_removed + ven_removed
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
