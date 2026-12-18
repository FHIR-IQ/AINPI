"""Provider enrichment build: pure parsing and sharding (offline).

Turns the public CMS, HRSA, USDA and Census files into private gzip JSON files
that a later step uploads to the private R2 bucket. Nothing here touches the
network, BigQuery or R2; downloads and upload live in later tasks.

Layout written by `write_build` under `<out_dir>/enrichment/<build>/`:
  npi/<bucket>.json.gz   every bucket 0..NPI_BUCKETS-1, `{}` when empty
  hospitals.json.gz, zip-area.json.gz
  manifest.json          written last

No payment dollars from the Medicare file are read. Individuals in the
hospital ownership files are counted, never named.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import pathlib
import collections
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
RAW_DIR = REPO_ROOT / "analysis" / "data" / "enrichment" / "raw"
CROSSWALK = REPO_ROOT / "frontend" / "public" / "api" / "v1" / "findings" / "hospital-ownership-crosswalk.csv"

CMS_UA = "ainpi-research/1.0 (+https://ainpi.dev)"
METASTORE = "https://data.cms.gov/provider-data/api/1/metastore/schemas/dataset/items/"
CATALOG = "https://data.cms.gov/data.json"
HRSA_URLS = {
    "primary_care": "https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_PC.csv",
    "mental_health": "https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_MH.csv",
    "dental": "https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_DH.csv",
}
RUCC_URL = "https://www.ers.usda.gov/media/5768/2023-rural-urban-continuum-codes.csv"
MEDICARE_BASE = "Medicare Physician & Other Practitioners - by Provider"
KEEP_BUILDS = 3
BUILD_PREFIX = re.compile(r"^enrichment/\d{8}T\d{4}Z/$")

# Pinned equal to analysis/publish_provider_digest.py by a test.
NPI_BUCKETS = 3900

# Row floors: 90% of the first real load.
FLOORS: dict[str, int] = {
    "facility_affiliation": 2072974,  # measured 2026-12-18 (2303305)
    "hospital_general_information": 4891,  # measured 2026-12-18 (5435)
    "medicare_by_provider": 1167065,  # measured 2026-12-18 (1296739)
    "hpsa_primary_care": 73160,  # measured 2026-12-18 (81289)
    "hpsa_mental_health": 38414,  # measured 2026-12-18 (42683)
    "hpsa_dental": 43180,  # measured 2026-12-18 (47978)
    "rucc": 8732,  # measured 2026-12-18 (9703)
    "hospital_enrollments": 8208,  # measured 2026-12-18 (9120)
    "hospital_all_owners": 132326,  # measured 2026-12-18 (147029)
    "zip_county": 29808,  # measured 2026-12-18 (33120)
}

HPSA_TYPES = {"HPSA Geographic", "HPSA Geographic High Needs"}
HPSA_STATUSES = {"Designated", "Proposed For Withdrawal"}
HPSA_DISCIPLINES = ("primary_care", "mental_health", "dental")


def read_csv_rows(path: pathlib.Path) -> list[dict]:
    """utf-8-sig, falling back to latin-1 for the whole file.

    The encoding is decided on a full read before any row is returned, so a
    decode error late in the file never leaves rows from a partial pass.
    """
    path = pathlib.Path(path)
    for enc in ("utf-8-sig", "latin-1"):
        try:
            text = path.read_text(encoding=enc, newline="")
        except UnicodeDecodeError:
            continue
        return list(csv.DictReader(text.splitlines(keepends=True)))
    raise RuntimeError(f"cannot decode {path}")  # latin-1 never fails


def _s(value) -> str:
    return (value or "").strip()


def _num(value):
    try:
        return float(_s(value))
    except ValueError:
        return None


def parse_affiliations(rows) -> dict[str, list[str]]:
    out: dict[str, set[str]] = collections.defaultdict(set)
    for r in rows:
        if _s(r.get("facility_type")) != "Hospital":
            continue
        npi = _s(r.get("NPI"))
        ccn = _s(r.get("Facility Affiliations Certification Number"))
        if npi and ccn:
            out[npi].add(ccn)
    return {k: sorted(v) for k, v in out.items()}


def parse_hospitals(rows) -> dict[str, dict]:
    out = {}
    for r in rows:
        ccn = _s(r.get("Facility ID"))
        if not ccn:
            continue
        rating = _s(r.get("Hospital overall rating"))
        out[ccn] = {
            "name": _s(r.get("Facility Name")),
            "city": _s(r.get("City/Town")),
            "state": _s(r.get("State")),
            "type": _s(r.get("Hospital Type")),
            "ownership": _s(r.get("Hospital Ownership")),
            "rating": int(rating) if rating.isdigit() else None,
        }
    return out


def parse_medicare(rows) -> dict[str, dict]:
    """Patient counts and mix only. No dollar column is read."""
    out = {}
    for r in rows:
        npi = _s(r.get("Rndrng_NPI"))
        if not npi:
            continue
        benes = _num(r.get("Tot_Benes"))
        services = _num(r.get("Tot_Srvcs"))
        age = _num(r.get("Bene_Avg_Age"))
        dual = _num(r.get("Bene_Dual_Cnt"))
        ndual = _num(r.get("Bene_Ndual_Cnt"))
        risk = _num(r.get("Bene_Avg_Risk_Scre"))
        pct = None
        if dual is not None and ndual is not None and dual + ndual > 0:
            pct = round(dual / (dual + ndual) * 100, 1)
        out[npi] = {
            "benes": int(benes) if benes is not None else None,
            "services": int(services) if services is not None else None,
            "avg_age": int(age) if age is not None else None,
            "dual_pct": pct,
            "risk": risk,
        }
    return out


def parse_hpsa(rows) -> tuple[dict[str, str], str]:
    out: dict[str, str] = {}
    newest = None
    for r in rows:
        if _s(r.get("Designation Type")) not in HPSA_TYPES:
            continue
        if _s(r.get("HPSA Status")) not in HPSA_STATUSES:
            continue
        fips = _s(r.get("Common State County FIPS Code")).zfill(5)
        if not _s(r.get("Common State County FIPS Code")):
            continue
        kind = "whole" if _s(r.get("HPSA Component Type Description")) == "Single County" else "part"
        if out.get(fips) != "whole":
            out[fips] = kind
        raw = _s(r.get("Data Warehouse Record Create Date"))
        if raw:
            d = datetime.strptime(raw, "%m/%d/%Y").date()
            newest = d if newest is None or d > newest else newest
    return out, newest.isoformat() if newest else ""


def parse_rucc(rows) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for r in rows:
        fips = _s(r.get("FIPS")).zfill(5)
        attr = _s(r.get("Attribute"))
        if attr not in ("RUCC_2023", "Description"):
            continue
        e = out.setdefault(fips, {"county": _s(r.get("County_Name")),
                                  "state": _s(r.get("State")), "rucc": None, "text": ""})
        if attr == "RUCC_2023":
            e["rucc"] = int(_s(r.get("Value")))
        else:
            e["text"] = _s(r.get("Value"))
    return {k: v for k, v in out.items() if v["rucc"] is not None}


def parse_ownership(crosswalk_rows, owner_rows, enrollment_rows):
    by_npi: dict[str, set[str]] = collections.defaultdict(set)
    owners: dict[str, list[dict]] = collections.defaultdict(list)
    for r in crosswalk_rows:
        npi, ccn = _s(r.get("npi")), _s(r.get("ccn"))
        if not npi or not ccn:
            continue
        by_npi[npi].add(ccn)
        entry = {"name": _s(r.get("owner")), "role": _s(r.get("owner_role")),
                 "pct": _s(r.get("percentage"))}
        if entry not in owners[ccn]:  # a CCN can have several org NPIs
            owners[ccn].append(entry)
    enroll_ccn = {_s(r.get("ENROLLMENT ID")): _s(r.get("CCN")) for r in enrollment_rows}
    people: dict[str, set[str]] = collections.defaultdict(set)
    for r in owner_rows:
        if _s(r.get("TYPE - OWNER")) != "I":
            continue  # only the id is read; name columns are never touched
        ccn = enroll_ccn.get(_s(r.get("ENROLLMENT ID")))
        assoc = _s(r.get("ASSOCIATE ID - OWNER"))
        if ccn and assoc:
            people[ccn].add(assoc)
    by_ccn = {ccn: {"owners": owners.get(ccn, []), "individual_owners": len(people.get(ccn, ()))}
              for ccn in set(owners) | set(people)}
    return {k: sorted(v) for k, v in by_npi.items()}, by_ccn


def zip_areas(zc, rucc: dict, hpsa: dict) -> dict[str, dict]:
    out = {}
    for zipcode, (fips, share) in zc._by_zip.items():
        r = rucc.get(fips)
        out[zipcode] = {
            "fips": fips,
            "county": r["county"] if r else None,
            "state": r["state"] if r else None,
            "share": share,
            "rucc": r["rucc"] if r else None,
            "rucc_text": r["text"] if r else None,
            "hpsa": {d: hpsa.get(d, {}).get(fips, "none") for d in HPSA_DISCIPLINES},
        }
    return out


def shard_rows(aff: dict, medicare: dict, own: dict) -> dict[int, dict[str, dict]]:
    shards: dict[int, dict[str, dict]] = {b: {} for b in range(NPI_BUCKETS)}
    for key, source in (("aff", aff), ("mc", medicare), ("own", own)):
        for npi, value in source.items():
            if not value:
                continue
            shards[int(npi) % NPI_BUCKETS].setdefault(npi, {})[key] = value
    return shards


def check_floors(counts: dict[str, int], floors: dict[str, int]) -> None:
    short = [f"{name}: {counts.get(name, 0)} rows, floor {floor}"
             for name, floor in floors.items() if counts.get(name, 0) < floor]
    if short:
        raise RuntimeError("source below its row floor: " + "; ".join(short))


def _gz_json(path: pathlib.Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(obj, separators=(",", ":"), sort_keys=True).encode("utf-8")
    path.write_bytes(gzip.compress(data, mtime=0))


def write_build(out_dir: pathlib.Path, build: str, shards, hospitals, areas, manifest) -> None:
    base = pathlib.Path(out_dir) / "enrichment" / build
    for bucket in range(NPI_BUCKETS):
        _gz_json(base / "npi" / f"{bucket}.json.gz", shards.get(bucket, {}))
    _gz_json(base / "hospitals.json.gz", hospitals)
    _gz_json(base / "zip-area.json.gz", areas)
    (base / "manifest.json").write_text(
        json.dumps(manifest, separators=(",", ":"), sort_keys=True), encoding="utf-8")


# ---------------------------------------------------------------------------
# Downloads, source resolution, CLI, upload
# ---------------------------------------------------------------------------

def _curl(url: str, dest: pathlib.Path, ua: str | None) -> pathlib.Path:
    """Download with curl (never urllib). `ua=None` sends curl's own agent."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    cmd = ["curl", "-sSL", "-f", "-m", "1800", "--retry", "2", "-o", str(dest)]
    if ua:
        cmd += ["-H", f"User-Agent: {ua}"]
    proc = subprocess.run(cmd + [url], capture_output=True, text=True)
    if proc.returncode != 0 or not dest.exists() or dest.stat().st_size == 0:
        raise RuntimeError(f"download failed ({proc.returncode}): {url}: {proc.stderr.strip()[:200]}")
    return dest


def _curl_json(url: str) -> dict:
    proc = subprocess.run(
        ["curl", "-sSL", "-f", "-m", "300", "-H", f"User-Agent: {CMS_UA}", url],
        capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"catalog read failed ({proc.returncode}): {url}")
    return json.loads(proc.stdout)


_DATED = re.compile(r"^(?P<base>.+?) : (?P<date>\d{4}-\d{2}-\d{2})$")


def pick_dated_title(titles: list[str], base: str) -> str:
    """Newest `<base> : <YYYY-MM-DD>` title. The base must match exactly."""
    best = None
    for t in titles:
        m = _DATED.match(t)
        if m and m["base"] == base and (best is None or m["date"] > _DATED.match(best)["date"]):
            best = t
    if best is None:
        raise RuntimeError(f"no dated title for {base!r}")
    return best


def pick_medicare_title(titles: list[str]) -> str:
    """Newest by-provider title. 'by Provider and Service' never matches."""
    return pick_dated_title(titles, MEDICARE_BASE)


def _csv_url(dataset: dict) -> str:
    for d in dataset.get("distribution", []):
        if d.get("downloadURL") and str(d.get("mediaType", "")).lower() == "text/csv":
            return d["downloadURL"]
    raise RuntimeError(f"no CSV distribution for {dataset.get('title')!r}")


def resolve_sources() -> dict[str, dict]:
    """CMS file URLs come from the catalogs at run time, never hardcoded."""
    out: dict[str, dict] = {}
    for key, item in (("facility_affiliation", "27ea-46a8"), ("hospital_general", "xubh-q36u")):
        meta = _curl_json(METASTORE + item)
        urls = [d["downloadURL"] for d in meta.get("distribution", []) if d.get("downloadURL")]
        if not urls:
            raise RuntimeError(f"no download URL for provider-data item {item}")
        as_of = (meta.get("modified") or meta.get("issued") or "")[:10]
        out[key] = {"url": urls[0], "as_of": as_of}
    catalog = _curl_json(CATALOG)["dataset"]
    by_title = {d["title"]: d for d in catalog}
    titles = list(by_title)
    picks = {
        "medicare_by_provider": pick_medicare_title(titles),
        "hospital_owners": pick_dated_title(titles, "Hospital All Owners"),
        "hospital_enrollments": pick_dated_title(titles, "Hospital Enrollments"),
    }
    for key, title in picks.items():
        out[key] = {"url": _csv_url(by_title[title]), "as_of": _DATED.match(title)["date"]}
    # The year is the data year. The file name carries it (`_D24_` = 2024) and
    # agrees with the year of the title date; the name wins if they differ.
    m = re.search(r"_D(\d{2})_", out["medicare_by_provider"]["url"])
    out["medicare_by_provider"]["year"] = (
        2000 + int(m[1]) if m else int(out["medicare_by_provider"]["as_of"][:4]))
    return out


def _count(path: pathlib.Path) -> int:
    return len(read_csv_rows(path))


def run_build(out_dir: pathlib.Path, raw_dir: pathlib.Path = RAW_DIR) -> tuple[str, dict]:
    """Download every source, parse, shard, write the build. Returns (build id, manifest)."""
    try:  # imported as a package (tests, CI) or run as a script
        from analysis.zip_county import load_zip_county
    except ModuleNotFoundError:
        from zip_county import load_zip_county

    today = date.today().isoformat()
    src = resolve_sources()
    paths = {
        "facility_affiliation": _curl(src["facility_affiliation"]["url"], raw_dir / "facility_affiliation.csv", CMS_UA),
        "hospital_general": _curl(src["hospital_general"]["url"], raw_dir / "hospital_general.csv", CMS_UA),
        "medicare_by_provider": _curl(src["medicare_by_provider"]["url"], raw_dir / "medicare_by_provider.csv", CMS_UA),
        "hospital_owners": _curl(src["hospital_owners"]["url"], raw_dir / "hospital_owners.csv", CMS_UA),
        "hospital_enrollments": _curl(src["hospital_enrollments"]["url"], raw_dir / "hospital_enrollments.csv", CMS_UA),
        "rucc": _curl(RUCC_URL, raw_dir / "rucc2023.csv", CMS_UA),
    }
    for disc, url in HRSA_URLS.items():
        paths[f"hpsa_{disc}"] = _curl(url, raw_dir / f"hpsa_{disc}.csv", None)  # HRSA 403s a custom UA

    counts: dict[str, int] = {}
    aff_rows = read_csv_rows(paths["facility_affiliation"]); counts["facility_affiliation"] = len(aff_rows)
    aff = parse_affiliations(aff_rows); del aff_rows
    hosp_rows = read_csv_rows(paths["hospital_general"]); counts["hospital_general_information"] = len(hosp_rows)
    hospitals = parse_hospitals(hosp_rows); del hosp_rows
    mc_rows = read_csv_rows(paths["medicare_by_provider"]); counts["medicare_by_provider"] = len(mc_rows)
    medicare = parse_medicare(mc_rows); del mc_rows
    rucc_rows = read_csv_rows(paths["rucc"]); counts["rucc"] = len(rucc_rows)
    rucc = parse_rucc(rucc_rows)
    hpsa, hpsa_asof = {}, ""
    for disc in HPSA_DISCIPLINES:
        rows = read_csv_rows(paths[f"hpsa_{disc}"]); counts[f"hpsa_{disc}"] = len(rows)
        hpsa[disc], asof = parse_hpsa(rows)
        hpsa_asof = max(hpsa_asof, asof)
    enroll_rows = read_csv_rows(paths["hospital_enrollments"]); counts["hospital_enrollments"] = len(enroll_rows)
    owner_rows = read_csv_rows(paths["hospital_owners"]); counts["hospital_all_owners"] = len(owner_rows)
    cross_rows = read_csv_rows(CROSSWALK)
    own_by_npi, own_by_ccn = parse_ownership(cross_rows, owner_rows, enroll_rows)
    del owner_rows
    zc = load_zip_county(); counts["zip_county"] = len(zc)
    check_floors(counts, FLOORS)

    for ccn, facts in own_by_ccn.items():
        if ccn in hospitals:
            hospitals[ccn]["owners"] = facts["owners"]
            hospitals[ccn]["individual_owners"] = facts["individual_owners"]
    areas = zip_areas(zc, rucc, hpsa)
    shards = shard_rows(aff, medicare, own_by_npi)

    build = datetime.now(timezone.utc).strftime("%Y%m%dT%H%MZ")
    sources = {
        "facility_affiliation": {**_src(src["facility_affiliation"]), "rows": counts["facility_affiliation"]},
        "hospital_general": {**_src(src["hospital_general"]), "rows": counts["hospital_general_information"]},
        "medicare_by_provider": {**_src(src["medicare_by_provider"]), "rows": counts["medicare_by_provider"],
                                 "year": src["medicare_by_provider"]["year"]},
        "rucc": {"as_of": today, "rows": counts["rucc"], "url": RUCC_URL, "year": 2023},
        "hpsa": {"as_of": hpsa_asof or today, "url": "https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_*.csv",
                 "rows": sum(counts[f"hpsa_{d}"] for d in HPSA_DISCIPLINES)},
        "zip_county": {"as_of": today, "rows": counts["zip_county"],
                       "url": "https://www2.census.gov/geo/docs/maps-data/data/rel/zcta_county_rel_10.txt"},
        "hospital_ownership": {**_src(src["hospital_owners"]), "rows": counts["hospital_all_owners"]},
    }
    manifest = {"build": build, "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "sources": sources, "counts": counts,
                "npis": len({n for s in shards.values() for n in s}),
                "hospitals": len(hospitals), "zips": len(areas)}
    write_build(out_dir, build, shards, hospitals, areas, manifest)
    return build, manifest


def _src(s: dict) -> dict:
    return {"as_of": s["as_of"], "url": s["url"]}


def make_r2_client():
    import os
    import boto3  # imported here so the offline build and its tests need no boto3

    return boto3.client(
        "s3",
        endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
        aws_access_key_id=os.environ["R2_ENRICH_RW_KEY_ID"],
        aws_secret_access_key=os.environ["R2_ENRICH_RW_SECRET"],
        region_name="auto",
    )


def _list_keys(client, bucket: str, prefix: str) -> list[str]:
    keys, token = [], None
    while True:
        kw = {"Bucket": bucket, "Prefix": prefix}
        if token:
            kw["ContinuationToken"] = token
        resp = client.list_objects_v2(**kw)
        keys += [o["Key"] for o in resp.get("Contents", [])]
        if not resp.get("IsTruncated"):
            return keys
        token = resp["NextContinuationToken"]


def _build_prefixes(client, bucket: str) -> list[str]:
    out, token = [], None
    while True:
        kw = {"Bucket": bucket, "Prefix": "enrichment/", "Delimiter": "/"}
        if token:
            kw["ContinuationToken"] = token
        resp = client.list_objects_v2(**kw)
        out += [p["Prefix"] for p in resp.get("CommonPrefixes", [])]
        if not resp.get("IsTruncated"):
            return sorted(out)
        token = resp["NextContinuationToken"]


def upload_build(out_dir: pathlib.Path, build: str, client, bucket: str) -> None:
    """Data files, then the manifest, then the pointer; verify; prune old builds."""
    base = pathlib.Path(out_dir) / "enrichment" / build
    files = sorted(p for p in base.rglob("*") if p.is_file() and p.name != "manifest.json")

    def put(path: pathlib.Path) -> None:
        key = f"enrichment/{build}/{path.relative_to(base).as_posix()}"
        client.put_object(Bucket=bucket, Key=key, Body=path.read_bytes(),
                          ContentType="application/gzip" if path.suffix == ".gz" else "application/json")

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(put, files))  # raises on the first failure; the manifest is not written then
    manifest_key = f"enrichment/{build}/manifest.json"
    manifest_bytes = (base / "manifest.json").read_bytes()
    client.put_object(Bucket=bucket, Key=manifest_key, Body=manifest_bytes, ContentType="application/json")
    pointer = json.dumps({"build": build}, separators=(",", ":")).encode()
    client.put_object(Bucket=bucket, Key="enrichment/current.json", Body=pointer, ContentType="application/json")

    # Read back what a reader will see.
    cur = json.loads(client.get_object(Bucket=bucket, Key="enrichment/current.json")["Body"].read())
    got = json.loads(client.get_object(Bucket=bucket, Key=f"enrichment/{cur['build']}/manifest.json")["Body"].read())
    want = json.loads(manifest_bytes)
    if cur.get("build") != build or got.get("build") != build or got.get("counts") != want.get("counts"):
        raise RuntimeError("upload verification failed: pointer, build id or row counts differ")

    own = f"enrichment/{build}/"
    builds = [p for p in _build_prefixes(client, bucket) if BUILD_PREFIX.match(p)]
    for prefix in builds[:-KEEP_BUILDS]:
        if prefix == own:
            continue
        keys = _list_keys(client, bucket, prefix)
        for i in range(0, len(keys), 1000):
            client.delete_objects(Bucket=bucket, Delete={"Objects": [{"Key": k} for k in keys[i:i + 1000]]})


def _dir_sizes(out_dir: pathlib.Path, build: str) -> tuple[int, int]:
    sizes = [p.stat().st_size for p in (pathlib.Path(out_dir) / "enrichment" / build / "npi").glob("*.json.gz")]
    return sum(sizes), max(sizes, default=0)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", required=True, type=pathlib.Path)
    ap.add_argument("--upload", action="store_true", help="write the build to R2 (needs the R2_* env vars)")
    args = ap.parse_args(argv)
    build, manifest = run_build(args.out)
    total, biggest = _dir_sizes(args.out, build)
    print(f"build {build}")
    for name, n in sorted(manifest["counts"].items()):
        print(f"  {name}: {n} rows")
    print(f"  npis with data: {manifest['npis']}, hospitals: {manifest['hospitals']}, zips: {manifest['zips']}")
    print(f"  npi/ total {total} bytes, largest shard {biggest} bytes")
    if args.upload:
        import os
        client = make_r2_client()
        upload_build(args.out, build, client, os.environ["R2_ENRICH_BUCKET"])
        print("uploaded and verified")
    return 0


if __name__ == "__main__":
    sys.exit(main())
