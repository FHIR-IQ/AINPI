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

import csv
import gzip
import json
import pathlib
import collections
from datetime import datetime

# Pinned equal to analysis/publish_provider_digest.py by a test.
NPI_BUCKETS = 3900

# Placeholder zeros until Task 2 measures the real loads (90% of first load).
FLOORS: dict[str, int] = {
    "facility_affiliation": 0,
    "hospital_general_information": 0,
    "medicare_by_provider": 0,
    "hpsa_primary_care": 0,
    "hpsa_mental_health": 0,
    "hpsa_dental": 0,
    "rucc": 0,
    "hospital_enrollments": 0,
    "hospital_all_owners": 0,
    "zip_county": 0,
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
