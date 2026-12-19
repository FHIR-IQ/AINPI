"""Provider enrichment build: pure parsing and sharding (offline).

Turns the public CMS, NPPES, HRSA, USDA and Census files into private gzip
JSON files that a later step uploads to the private R2 bucket. The parsers are
pure; downloads, catalog resolution and the upload sit at the end of the file.

Layout written by `write_build` under `<out_dir>/enrichment/<build>/`:
  npi/<bucket>.json.gz   every bucket 0..NPI_BUCKETS-1, `{}` when empty
  hospitals.json.gz, zip-area.json.gz
  taxonomy-medicare.json.gz  CMS's taxonomy crosswalk: NUCC code to Medicare specialty codes
  manifest.json          written last

No payment dollars from the Medicare file are read. Individuals in the
hospital ownership files are counted, never named. The Medicare enrollment
files (order and referring, attending and rendering, opt-out, revalidation,
the NPPES deactivation report, the missing digital contact report and the
public provider enrollment file, PPEF) are read by NPI only: no name column and no opt-out street address is ever kept.
"""
from __future__ import annotations

import argparse
import codecs
import csv
import gzip
import io
import json
import pathlib
import collections
import re
import subprocess
import sys
import zipfile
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
# Medicare enrollment files on data.cms.gov, by catalog title (`<title> : <date>`).
ENROLLMENT_TITLES = {
    "order_referring": "Order and Referring",
    "fiss_attending": "Fiscal Intermediary Shared System Attending and Rendering",
    "opt_out": "Opt Out Affidavits",
    "revalidation": "Revalidation Due Date List",
    "no_digital_contact": "Public Reporting of Missing Digital Contact Information",
    # PPEF: each enrollment's Medicare provider type code and description. Quarterly.
    "ppef": "Medicare Fee-For-Service Public Provider Enrollment",
}
# NUCC taxonomy code to Medicare specialty code. A reference file, written whole
# beside the shards; CMS revises it about once a year.
TAXONOMY_CROSSWALK_TITLE = "Medicare Provider and Supplier Taxonomy Crosswalk"
# The NPPES deactivation report is not in data.json; its page names the newest file.
NPPES_FILES_PAGE = "https://download.cms.gov/nppes/NPI_Files.html"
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
    "order_referring": 1873250,  # measured 2026-12-18 (2081389)
    "fiss_attending": 1865869,  # measured 2026-12-18 (2073188)
    "opt_out": 53609,  # measured 2026-12-18 (59566)
    "revalidation": 2704235,  # measured 2026-12-18 (3004706)
    "deactivated": 327806,  # measured 2026-12-18 (364229)
    "no_digital_contact": 3630651,  # measured 2026-12-18 (4034057)
    "ppef": 2727019,  # measured 2026-12-19 (3030022)
    "taxonomy_crosswalk": 509,  # measured 2026-12-19 (566)
}

# The ZIP file (Census 2010) uses 2010 county codes; RUCC 2023 and HRSA use
# current ones. Each 2010 code here is absent from RUCC 2023 and maps to one
# current code that is present. Valdez-Cordova (02261) and the Connecticut
# 2010 counties (09xxx; RUCC 2023 lists planning regions) have no single
# current code and stay unmatched.
FIPS_RENAMED = {"46113": "46102", "02270": "02158", "51515": "51019"}

# Parsed-size floors: 90% of the first real build, checked before anything is
# written. A renamed column yields an empty parse that row floors cannot see.
PARSED_FLOORS: dict[str, int] = {
    "npis_with_aff": 851163,  # measured 2026-12-18 (945737)
    "npis_with_mc": 1167065,  # measured 2026-12-18 (1296739)
    "hpsa_primary_care_fips": 1080,  # measured 2026-12-18 (1200)
    "hpsa_mental_health_fips": 1831,  # measured 2026-12-18 (2035)
    "hpsa_dental_fips": 603,  # measured 2026-12-18 (671)
    "rucc_fips": 2909,  # measured 2026-12-18 (3233)
    "hospitals_with_owners": 4667,  # measured 2026-12-18 (5186)
    "npis_with_or": 1873246,  # measured 2026-12-18 (2081385)
    "npis_with_ar": 1865868,  # measured 2026-12-18 (2073187)
    "npis_with_oo": 52889,  # measured 2026-12-18 (58766)
    "npis_with_rv": 2240300,  # measured 2026-12-18 (2489223)
    "npis_with_dx": 327806,  # measured 2026-12-18 (364229)
    "npis_with_ndc": 3630651,  # measured 2026-12-18 (4034057)
    "npis_with_pt": 2319079,  # measured 2026-12-19 (2576755)
    "crosswalk_taxonomies": 413,  # measured 2026-12-19 (459)
}
# Share of distinct crosswalk CCNs, normalised to 6 characters, that Hospital
# General Information lists: 4,280 of 7,521 (the denominator is distinct
# normalised CCNs). The rest are not in that file, so the share is low by
# nature; the floor catches a normalisation that breaks, as the unpadded CCNs
# did (3,592 of 7,521 before padding).
CCN_IN_HGI_FLOOR = 0.512  # measured 2026-12-18 (0.5691)

# Header columns each source must carry; checked before it is parsed.
REQUIRED_COLUMNS: dict[str, tuple[str, ...]] = {
    "facility_affiliation": ("NPI", "facility_type", "Facility Affiliations Certification Number"),
    "hospital_general": ("Facility ID", "Facility Name", "City/Town", "State", "Hospital Type",
                         "Hospital Ownership", "Hospital overall rating"),
    "medicare_by_provider": ("Rndrng_NPI", "Tot_Benes", "Tot_Srvcs", "Bene_Avg_Age", "Bene_Dual_Cnt",
                             "Bene_Ndual_Cnt", "Bene_Avg_Risk_Scre"),
    "rucc": ("FIPS", "State", "County_Name", "Attribute", "Value"),
    "hpsa": ("Designation Type", "HPSA Status", "HPSA Component Type Description",
             "Common State County FIPS Code", "Data Warehouse Record Create Date"),
    "hospital_enrollments": ("ENROLLMENT ID", "CCN"),
    "hospital_owners": ("ENROLLMENT ID", "TYPE - OWNER", "ASSOCIATE ID - OWNER"),
    "ownership_crosswalk": ("npi", "ccn", "owner", "owner_role", "percentage"),
    "order_referring": ("NPI", "PARTB", "DME", "HHA", "PMD", "HOSPICE"),
    "fiss_attending": ("NPI",),
    "opt_out": ("NPI", "Optout Effective Date", "Optout End Date", "Eligible to Order and Refer", "Last Updated"),
    "revalidation": ("National Provider Identifier", "Enrollment State Code", "Provider Type Text",
                     "Revalidation Due Date"),
    "deactivated": ("NPI", "NPPES Deactivation Date"),
    "no_digital_contact": ("NPI",),
    "ppef": ("NPI", "PROVIDER_TYPE_CD", "PROVIDER_TYPE_DESC"),
    "taxonomy_crosswalk": ("MEDICARE SPECIALTY CODE", "MEDICARE PROVIDER/SUPPLIER TYPE DESCRIPTION",
                           "PROVIDER TAXONOMY CODE"),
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
            # open() rather than read_text(): read_text() takes newline only
            # from Python 3.13, and CI and the refresh workflow run 3.12.
            with open(path, encoding=enc, newline="") as fh:
                text = fh.read()
        except UnicodeDecodeError:
            continue
        return list(csv.DictReader(text.splitlines(keepends=True)))
    raise RuntimeError(f"cannot decode {path}")  # latin-1 never fails


def _s(value) -> str:
    return (value or "").strip()


def ccn6(value) -> str:
    """A CCN as 6 characters. Some files drop the leading zero (`10001` for
    `010001`); only an all-digit value is padded, never one with a letter."""
    v = _s(value)
    return v.zfill(6) if v.isdigit() else v


def check_columns(name: str, rows: list[dict], required) -> None:
    """Raise naming the source when it is empty or a required column is missing."""
    if not rows:
        raise RuntimeError(f"{name}: no rows read")
    have = set(rows[0].keys())
    missing = [c for c in required if c not in have]
    if missing:
        raise RuntimeError(f"{name}: missing column {', '.join(repr(c) for c in missing)}")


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
        ccn = ccn6(r.get("Facility Affiliations Certification Number"))
        if npi and ccn:
            out[npi].add(ccn)
    return {k: sorted(v) for k, v in out.items()}


def parse_hospitals(rows) -> dict[str, dict]:
    out = {}
    for r in rows:
        ccn = ccn6(r.get("Facility ID"))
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


def parse_hpsa(rows) -> tuple[dict[str, str], str | None]:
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
    return out, newest.isoformat() if newest else None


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
        npi, ccn = _s(r.get("npi")), ccn6(r.get("ccn"))
        if not npi or not ccn:
            continue
        by_npi[npi].add(ccn)
        entry = {"name": _s(r.get("owner")), "role": _s(r.get("owner_role")),
                 "pct": _s(r.get("percentage")) or None}
        if entry not in owners[ccn]:  # a CCN can have several org NPIs
            owners[ccn].append(entry)
    enroll_ccn = {_s(r.get("ENROLLMENT ID")): ccn6(r.get("CCN")) for r in enrollment_rows}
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
    """One area per ZIP. The 2010 county code is mapped to the current one
    (`FIPS_RENAMED`) before both lookups. A county still absent from RUCC 2023
    is unmatched: rucc and hpsa are None, never "none", because HRSA keys on
    the same current codes and an unmatched county says nothing about it."""
    out = {}
    for zipcode, (fips2010, share) in zc._by_zip.items():
        fips = FIPS_RENAMED.get(fips2010, fips2010)
        r = rucc.get(fips)
        out[zipcode] = {
            "fips": fips,
            "county": r["county"] if r else None,
            "state": r["state"] if r else None,
            "share": share,
            "rucc": r["rucc"] if r else None,
            "rucc_text": r["text"] if r else None,
            "hpsa": {d: hpsa.get(d, {}).get(fips, "none") for d in HPSA_DISCIPLINES} if r else None,
        }
    return out


# ---------------------------------------------------------------------------
# Medicare enrollment files: streamed, read by NPI only
# ---------------------------------------------------------------------------

_NPI = re.compile(r"^\d{10}$")


def detect_encoding(path: pathlib.Path) -> str:
    """utf-8-sig when the whole file decodes as UTF-8, else latin-1.

    Decided over the whole file before a row is read, like `read_csv_rows`,
    but without holding the text: these files run to 345 MB.
    """
    dec = codecs.getincrementaldecoder("utf-8")()
    with open(path, "rb") as fh:
        try:
            while True:
                chunk = fh.read(1 << 20)
                if not chunk:
                    dec.decode(b"", final=True)
                    return "utf-8-sig"
                dec.decode(chunk)
        except UnicodeDecodeError:
            return "latin-1"


def stream_csv(name: str, path: pathlib.Path, required):
    """Check the header now, then yield one dict per row.

    Header names are stripped (the digital contact file writes `NPI, Provider
    Name`). A missing column or an empty file raises naming the source before
    any row is parsed.
    """
    fh = open(path, encoding=detect_encoding(path), newline="")
    reader = csv.reader(fh)
    try:
        header = [h.strip() for h in next(reader)]
    except StopIteration:
        fh.close()
        raise RuntimeError(f"{name}: no rows read") from None
    missing = [c for c in required if c not in header]
    if missing:
        fh.close()
        raise RuntimeError(f"{name}: missing column {', '.join(repr(c) for c in missing)}")

    def rows():
        with fh:
            for rec in reader:
                if rec:
                    yield dict(zip(header, rec))
    return rows()


class Counted:
    """Wraps an iterable of rows and counts them as they pass."""

    def __init__(self, rows):
        self._rows = rows
        self.n = 0

    def __iter__(self):
        for r in self._rows:
            self.n += 1
            yield r


def iso_date(value) -> str | None:
    """`YYYY-MM-DD`, `MM/DD/YYYY` or a datetime to an ISO date; anything else None."""
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    v = _s(value if isinstance(value, str) else (str(value) if value is not None else ""))
    for fmt in ("%Y-%m-%d", "%m/%d/%Y"):
        try:
            return datetime.strptime(v, fmt).date().isoformat()
        except ValueError:
            continue
    return None


# Order and Referring columns, in the order of the bits and the shard keys.
OR_FLAGS = (("PARTB", "b"), ("DME", "d"), ("HHA", "h"), ("PMD", "p"), ("HOSPICE", "s"))
# One shared object per combination: 2 million NPIs, 32 possible values.
_OR_VALUES = [{key: bool(mask >> i & 1) for i, (_, key) in enumerate(OR_FLAGS)} for mask in range(32)]


def parse_order_referring(rows) -> dict[str, int]:
    """NPI to a 5-bit mask of what it may order or refer. A row of all N is
    kept (mask 0): the NPI is on the file and eligible for none of the five."""
    out: dict[str, int] = {}
    for r in rows:
        npi = _s(r.get("NPI"))
        if not _NPI.match(npi):
            continue
        mask = 0
        for i, (col, _) in enumerate(OR_FLAGS):
            if _s(r.get(col)).upper() == "Y":
                mask |= 1 << i
        out[npi] = out.get(npi, 0) | mask  # a repeated NPI keeps every Y
    return out


def or_value(mask: int) -> dict:
    return _OR_VALUES[mask]


def parse_npi_set(rows, column: str = "NPI") -> set[str]:
    """Listed NPIs only (attending and rendering, missing digital contact)."""
    out: set[str] = set()
    for r in rows:
        npi = _s(r.get(column))
        if _NPI.match(npi):
            out.add(npi)
    return out


def parse_ppef(rows) -> tuple[dict[str, list[int]], list[list[str]]]:
    """NPI to its Medicare provider types as PPEF lists them, and the table of
    those types. One row per enrollment, so an NPI enrolled more than once can
    carry several. Each NPI holds indexes into `types` (`[[code, description],
    ...]`, in the order first read), deduplicated and sorted by code, so the
    shards carry a small number per type rather than the text: there are about
    321 types across 2.6 million NPIs. Name columns are never read."""
    index: dict[tuple[str, str], int] = {}
    types: list[list[str]] = []
    out: dict[str, list[int]] = {}
    for r in rows:
        npi = _s(r.get("NPI"))
        code = _s(r.get("PROVIDER_TYPE_CD"))
        if not _NPI.match(npi) or not code:
            continue
        desc = " ".join(_s(r.get("PROVIDER_TYPE_DESC")).split())
        i = index.get((code, desc))
        if i is None:
            i = index[(code, desc)] = len(types)
            types.append([code, desc])
        have = out.setdefault(npi, [])
        if i not in have:
            have.append(i)
            if len(have) > 1:
                have.sort(key=lambda k: types[k])
    return out, types


_FOOTNOTE = re.compile(r"\[\d+\]")


def _clean(value) -> str:
    """A crosswalk cell without its footnote markers (`87[3]`, `...Biller[2]`)
    and with its whitespace collapsed (codes carry trailing spaces)."""
    return " ".join(_FOOTNOTE.sub("", _s(value)).split())


def parse_taxonomy_crosswalk(rows) -> dict[str, list[list[str]]]:
    """NUCC taxonomy code to the Medicare specialty codes CMS's crosswalk
    lists for it, `[[code, description], ...]` sorted by code. A taxonomy can
    map to more than one (207RC0000X: 06 and 11). Rows with no taxonomy code
    (73, 88, 95, C9 in the August 2026 file) map nothing and are skipped."""
    out: dict[str, list[list[str]]] = {}
    for r in rows:
        tax = _clean(r.get("PROVIDER TAXONOMY CODE")).upper()
        code = _clean(r.get("MEDICARE SPECIALTY CODE"))
        if not tax or not code:
            continue
        pair = [code, _clean(r.get("MEDICARE PROVIDER/SUPPLIER TYPE DESCRIPTION"))]
        have = out.setdefault(tax, [])
        if pair not in have:
            have.append(pair)
            have.sort()
    return out


def parse_opt_out(rows, today: str | None = None) -> tuple[dict[str, dict], str | None]:
    """NPI to `{start, end, order_refer}`, and the newest `Last Updated` date
    on or before `today` (a mistyped future date must not date the file).

    Only these four columns are read; the street address never is. An NPI with
    more than one affidavit keeps the one in force on the list's date (the
    newest `Last Updated`), else the one with the latest start, then the
    latest end: on 2026-12-18, 11 of 738 such NPIs had a renewal starting
    after the affidavit in force. `order_refer` is None when the column is
    neither Y nor N.
    """
    every: dict[str, list[dict]] = {}
    newest: str | None = None
    today = today or date.today().isoformat()
    for r in rows:
        npi = _s(r.get("NPI"))
        if not _NPI.match(npi):
            continue
        updated = iso_date(r.get("Last Updated"))
        if updated and updated <= today and (newest is None or updated > newest):
            newest = updated
        flag = _s(r.get("Eligible to Order and Refer")).upper()
        every.setdefault(npi, []).append(
            {"start": iso_date(r.get("Optout Effective Date")),
             "end": iso_date(r.get("Optout End Date")),
             "order_refer": True if flag == "Y" else False if flag == "N" else None})

    def latest(e: dict) -> tuple[str, str]:
        return (e["start"] or "", e["end"] or "")

    def in_force(e: dict) -> bool:
        return (newest is not None and e["start"] is not None and e["start"] <= newest
                and (e["end"] is None or e["end"] >= newest))

    out: dict[str, dict] = {}
    for npi, entries in every.items():
        current = [e for e in entries if in_force(e)]
        out[npi] = max(current or entries, key=latest)
    return out, newest


def parse_revalidation(rows) -> tuple[dict[str, list[dict]], int]:
    """NPI to its enrollments `{due, state, type}`, and the count of rows whose
    due date could not be read (skipped, never turned into TBD).

    A blank due date is "TBD": CMS lists a due date only when it falls within
    the next six months. `type` is CMS's provider type text (Part A, DME,
    Non-DME Part B). Identical entries are kept once; values are shared objects.
    """
    shared: dict[tuple, dict] = {}
    out: dict[str, list[dict]] = {}
    bad = 0
    for r in rows:
        npi = _s(r.get("National Provider Identifier"))
        if not _NPI.match(npi):
            continue
        raw = _s(r.get("Revalidation Due Date"))
        due = "TBD" if not raw else iso_date(raw)
        if due is None:
            bad += 1
            continue
        key = (due, _s(r.get("Enrollment State Code")), _s(r.get("Provider Type Text")))
        entry = shared.get(key)
        if entry is None:
            entry = shared[key] = {"due": key[0], "state": key[1], "type": key[2]}
        lst = out.setdefault(npi, [])
        if entry not in lst:
            lst.append(entry)
    for lst in out.values():
        lst.sort(key=lambda e: (e["state"], e["type"], e["due"]))
    return out, bad


_AS_OF = re.compile(r"as of\s+([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})", re.I)


def _month_day_year(month: str, day: str, year: str) -> str | None:
    for fmt in ("%b %d %Y", "%B %d %Y"):
        try:
            return datetime.strptime(f"{month} {day} {year}", fmt).date().isoformat()
        except ValueError:
            continue
    return None


def parse_deactivated(rows) -> tuple[dict[str, str], str | None, int]:
    """NPI to its deactivation date (ISO) from the sheet's row tuples.

    Returns (by NPI, the report's own date from its title row, data rows).
    The title row reads `NPPES Deactivated Records as of Dec 14 2026` and the
    header follows it; a sheet with no header row raises naming the column.
    """
    out: dict[str, str] = {}
    shared: dict[str, str] = {}
    as_of: str | None = None
    cols: tuple[int, int] | None = None
    n = 0
    for row in rows:
        cells = [_s(c) if isinstance(c, str) else c for c in (row or ())]
        if cols is None:
            names = [c if isinstance(c, str) else "" for c in cells]
            if all(h in names for h in REQUIRED_COLUMNS["deactivated"]):
                cols = (names.index("NPI"), names.index("NPPES Deactivation Date"))
                continue
            m = _AS_OF.search(" ".join(c for c in names if c))
            if m and as_of is None:
                as_of = _month_day_year(m[1], m[2], m[3])
            continue
        n += 1
        npi = cells[cols[0]] if len(cells) > cols[0] else None
        # A numeric cell can come back as 1234567893.0; str() of that is not an NPI.
        if isinstance(npi, float) and npi.is_integer():
            npi = int(npi)
        npi = _s(str(npi)) if npi is not None else ""
        when = iso_date(cells[cols[1]]) if len(cells) > cols[1] else None
        if _NPI.match(npi) and when:
            out[npi] = shared.setdefault(when, when)
    if cols is None:
        raise RuntimeError("deactivated: missing column 'NPI', 'NPPES Deactivation Date'")
    return out, as_of, n


def iter_xlsx_rows(path: pathlib.Path):
    """Row tuples of the first sheet of the one .xlsx inside a zip file."""
    import openpyxl  # only the build needs it; the parser tests feed tuples

    with zipfile.ZipFile(path) as zf:
        members = [m for m in zf.namelist() if m.lower().endswith(".xlsx")]
        if len(members) != 1:
            raise RuntimeError(f"deactivated: expected one .xlsx in the zip, found {len(members)}")
        data = zf.read(members[0])
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    try:
        yield from wb[wb.sheetnames[0]].iter_rows(values_only=True)
    finally:
        wb.close()


def add_to_shards(shards: dict[int, dict[str, dict]], key: str, source) -> None:
    """Add one source under `key`: a dict, an iterable of (npi, value) pairs,
    or a set, which means "listed" and is stored as 1."""
    if isinstance(source, (set, frozenset)):
        for npi in source:
            shards[int(npi) % NPI_BUCKETS].setdefault(npi, {})[key] = 1
        return
    for npi, value in (source.items() if hasattr(source, "items") else source):
        if value is None:
            continue
        shards[int(npi) % NPI_BUCKETS].setdefault(npi, {})[key] = value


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


def ccn_in_hgi_share(crosswalk_rows, hospitals: dict) -> float:
    """Share of distinct crosswalk CCNs, normalised to 6 characters, that
    Hospital General Information lists. Falls when CCN normalisation breaks."""
    ccns = {ccn6(r.get("ccn")) for r in crosswalk_rows if _s(r.get("ccn"))}
    if not ccns:
        return 0.0
    return sum(1 for c in ccns if c in hospitals) / len(ccns)


def parsed_sizes(aff: dict, medicare: dict, rucc: dict, hpsa: dict, hospitals: dict,
                 own_by_ccn: dict) -> dict[str, int]:
    """Sizes of what was parsed, not of what was read."""
    sizes = {
        "npis_with_aff": sum(1 for v in aff.values() if v),
        "npis_with_mc": len(medicare),
        "rucc_fips": len(rucc),
        "hospitals_with_owners": len(set(own_by_ccn) & set(hospitals)),
    }
    for d in HPSA_DISCIPLINES:
        sizes[f"hpsa_{d}_fips"] = sum(1 for v in hpsa.get(d, {}).values() if v != "none")
    return sizes


def check_parsed(sizes: dict[str, int], floors: dict[str, int], share: float, share_floor: float) -> None:
    short = [f"{name}: {sizes.get(name, 0)}, floor {floor}"
             for name, floor in floors.items() if sizes.get(name, 0) < floor]
    if share < share_floor:
        short.append(f"ccn_in_hgi_share: {share:.4f}, floor {share_floor}")
    if short:
        raise RuntimeError("parsed result below its floor: " + "; ".join(short))


def _gz_json(path: pathlib.Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(obj, separators=(",", ":"), sort_keys=True).encode("utf-8")
    path.write_bytes(gzip.compress(data, mtime=0))


def write_build(out_dir: pathlib.Path, build: str, shards, hospitals, areas, manifest,
                taxonomy_medicare: dict | None = None) -> None:
    base = pathlib.Path(out_dir) / "enrichment" / build
    for bucket in range(NPI_BUCKETS):
        _gz_json(base / "npi" / f"{bucket}.json.gz", shards.get(bucket, {}))
    _gz_json(base / "hospitals.json.gz", hospitals)
    _gz_json(base / "zip-area.json.gz", areas)
    if taxonomy_medicare is not None:
        _gz_json(base / "taxonomy-medicare.json.gz", taxonomy_medicare)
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


def _curl_text(url: str) -> str:
    proc = subprocess.run(
        ["curl", "-sSL", "-f", "-m", "120", "-H", f"User-Agent: {CMS_UA}", url],
        capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"page read failed ({proc.returncode}): {url}")
    return proc.stdout


_NAME_YMD = re.compile(r"_(\d{8})\.csv$", re.I)
_NAME_Y_M_D = re.compile(r"_(\d{4})\.(\d{2})\.(\d{2})\.csv$", re.I)
_NAME_DMY = re.compile(r"(\d{1,2})([A-Za-z]{3})(\d{4})")


def date_in_file_name(url: str) -> str | None:
    """The data date a CMS file name carries: `OrderReferring_20261210.csv`,
    `PPEF_Enrollment_Extract_2026.09.29.csv` or `... -30Sep2026 03-01-16.csv`.
    None when it carries none."""
    from urllib.parse import unquote

    name = unquote(url.rsplit("/", 1)[-1])
    for rx, fmt in ((_NAME_YMD, "%Y%m%d"), (_NAME_Y_M_D, "%Y%m%d"), (_NAME_DMY, "%d%b%Y")):
        m = rx.search(name)
        if m:
            try:
                return datetime.strptime("".join(m.groups()), fmt).date().isoformat()
            except ValueError:
                continue
    return None


def _temporal_end(dataset: dict) -> str | None:
    for t in dataset.get("temporal") or []:
        end = t.get("endDate") if isinstance(t, dict) else None
        if end and re.match(r"^\d{4}-\d{2}-\d{2}$", end):
            return end
    return None


def resolve_enrollment(datasets: list[dict]) -> dict[str, dict]:
    """The newest file of each enrollment title, with its own date.

    `as_of` is the data date: the file name's date where it carries one
    (order and referring, attending and rendering, PPEF, missing digital
    contact, which falls back to the end of the catalog's period), else the catalog
    title date (revalidation, whose file carries no date). A PPEF file with no
    date in its name is refused. Opt-out's is
    replaced by the newest `Last Updated` in the file once it is read.
    """
    by_title = {d["title"]: d for d in datasets}
    out: dict[str, dict] = {}
    for key, base in ENROLLMENT_TITLES.items():
        title = pick_dated_title(list(by_title), base)
        ds = by_title[title]
        url = _csv_url(ds)
        title_date = _DATED.match(title)["date"]
        if key == "ppef":
            # The title's date is the start of a period, not the data date (the 2026-01-02 title held
            # the 2026-04-01 extract), so an undated PPEF file is refused, as an undated opt-out list is.
            as_of = date_in_file_name(url)
            if not as_of:
                raise RuntimeError(f"ppef: no date in the file name of {url}")
        elif key in ("order_referring", "fiss_attending"):
            as_of = date_in_file_name(url) or title_date
        elif key == "no_digital_contact":
            as_of = date_in_file_name(url) or _temporal_end(ds) or title_date
        else:
            as_of = title_date
        out[key] = {"url": url, "as_of": as_of}
    return out


_DEACT_HREF = re.compile(r"""href=['"](\.?/?NPPES_Deactivated_NPI_Report_(\d{6})(_V2)?\.zip)['"]""", re.I)


def pick_deactivated(html: str) -> dict:
    """The newest deactivation report named on the NPPES files page, by the
    MMDDYY date in its name (parsed, so January sorts after December), V2 first."""
    from urllib.parse import urljoin

    best = None
    for m in _DEACT_HREF.finditer(html):
        try:
            when = datetime.strptime(m[2], "%m%d%y").date()
        except ValueError:
            continue
        key = (when, bool(m[3]))
        if best is None or key > best[0]:
            best = (key, m[1])
    if best is None:
        raise RuntimeError("deactivated: no report named on the NPPES files page")
    return {"url": urljoin(NPPES_FILES_PAGE, best[1]), "as_of": best[0][0].isoformat()}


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
    out.update(resolve_enrollment(catalog))
    # The crosswalk's file names a month, not a day: the catalog title date is its date.
    title = pick_dated_title(titles, TAXONOMY_CROSSWALK_TITLE)
    out["taxonomy_crosswalk"] = {"url": _csv_url(by_title[title]), "as_of": _DATED.match(title)["date"]}
    out["deactivated"] = pick_deactivated(_curl_text(NPPES_FILES_PAGE))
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
    for key in ENROLLMENT_TITLES:
        paths[key] = _curl(src[key]["url"], raw_dir / f"{key}.csv", CMS_UA)
    paths["deactivated"] = _curl(src["deactivated"]["url"], raw_dir / "deactivated.zip", CMS_UA)
    paths["taxonomy_crosswalk"] = _curl(src["taxonomy_crosswalk"]["url"], raw_dir / "taxonomy_crosswalk.csv", CMS_UA)

    counts: dict[str, int] = {}

    def load(name: str, path, required, count_key: str | None = None) -> list[dict]:
        rows = read_csv_rows(path)
        check_columns(name, rows, required)
        if count_key:
            counts[count_key] = len(rows)
        return rows

    aff_rows = load("facility_affiliation", paths["facility_affiliation"],
                    REQUIRED_COLUMNS["facility_affiliation"], "facility_affiliation")
    aff = parse_affiliations(aff_rows); del aff_rows
    hosp_rows = load("hospital_general", paths["hospital_general"],
                     REQUIRED_COLUMNS["hospital_general"], "hospital_general_information")
    hospitals = parse_hospitals(hosp_rows); del hosp_rows
    mc_rows = load("medicare_by_provider", paths["medicare_by_provider"],
                   REQUIRED_COLUMNS["medicare_by_provider"], "medicare_by_provider")
    medicare = parse_medicare(mc_rows); del mc_rows
    rucc_rows = load("rucc", paths["rucc"], REQUIRED_COLUMNS["rucc"], "rucc")
    rucc = parse_rucc(rucc_rows)
    hpsa: dict[str, dict[str, str]] = {}
    hpsa_dates: list[str] = []
    for disc in HPSA_DISCIPLINES:
        rows = load(f"hpsa_{disc}", paths[f"hpsa_{disc}"], REQUIRED_COLUMNS["hpsa"], f"hpsa_{disc}")
        hpsa[disc], asof = parse_hpsa(rows)
        if not asof:  # never today's date in its place
            raise RuntimeError(f"hpsa_{disc}: no record date could be read")
        hpsa_dates.append(asof)
    hpsa_asof = max(hpsa_dates)
    enroll_rows = load("hospital_enrollments", paths["hospital_enrollments"],
                       REQUIRED_COLUMNS["hospital_enrollments"], "hospital_enrollments")
    owner_rows = load("hospital_owners", paths["hospital_owners"],
                      REQUIRED_COLUMNS["hospital_owners"], "hospital_all_owners")
    cross_rows = load("ownership_crosswalk", CROSSWALK, REQUIRED_COLUMNS["ownership_crosswalk"])
    own_by_npi, own_by_ccn = parse_ownership(cross_rows, owner_rows, enroll_rows)
    del owner_rows
    zc = load_zip_county(); counts["zip_county"] = len(zc)
    share = ccn_in_hgi_share(cross_rows, hospitals)
    sizes = parsed_sizes(aff, medicare, rucc, hpsa, hospitals, own_by_ccn)
    shards = shard_rows(aff, medicare, own_by_npi)
    del aff, medicare
    # One enrollment file at a time, each freed once it is in the shards.
    enroll = load_enrollment(shards, paths, counts, sizes)
    xw_rows = Counted(stream_csv("taxonomy_crosswalk", paths["taxonomy_crosswalk"],
                                 REQUIRED_COLUMNS["taxonomy_crosswalk"]))
    taxonomy_medicare = parse_taxonomy_crosswalk(xw_rows)
    counts["taxonomy_crosswalk"], sizes["crosswalk_taxonomies"] = xw_rows.n, len(taxonomy_medicare)
    # Every floor before anything is written.
    check_floors(counts, FLOORS)
    check_parsed(sizes, PARSED_FLOORS, share, CCN_IN_HGI_FLOOR)

    for ccn, facts in own_by_ccn.items():
        if ccn in hospitals:
            hospitals[ccn]["owners"] = facts["owners"]
            hospitals[ccn]["individual_owners"] = facts["individual_owners"]
    areas = zip_areas(zc, rucc, hpsa)

    build = datetime.now(timezone.utc).strftime("%Y%m%dT%H%MZ")
    sources = {
        "facility_affiliation": {**_src(src["facility_affiliation"]), "rows": counts["facility_affiliation"]},
        "hospital_general": {**_src(src["hospital_general"]), "rows": counts["hospital_general_information"]},
        "medicare_by_provider": {**_src(src["medicare_by_provider"]), "rows": counts["medicare_by_provider"],
                                 "year": src["medicare_by_provider"]["year"]},
        "rucc": {"as_of": today, "rows": counts["rucc"], "url": RUCC_URL, "year": 2023},
        "hpsa": {"as_of": hpsa_asof, "url": "https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_*.csv",
                 "rows": sum(counts[f"hpsa_{d}"] for d in HPSA_DISCIPLINES)},
        "zip_county": {"as_of": today, "rows": counts["zip_county"],
                       "url": "https://www2.census.gov/geo/docs/maps-data/data/rel/zcta_county_rel_10.txt"},
        "hospital_ownership": {**_src(src["hospital_owners"]), "rows": counts["hospital_all_owners"]},
    }
    for key in (*ENROLLMENT_TITLES, "deactivated"):
        # The file's own data date; opt-out's and the deactivation report's come from inside the file.
        sources[key] = {"as_of": enroll["as_of"].get(key) or src[key]["as_of"], "rows": counts[key],
                        "url": src[key]["url"]}
    sources["taxonomy_crosswalk"] = {**_src(src["taxonomy_crosswalk"]), "rows": counts["taxonomy_crosswalk"]}
    manifest = {"build": build, "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "sources": sources, "counts": counts, "parsed": sizes,
                "ccn_in_hgi_share": round(share, 4),
                "revalidation_bad_due": enroll["revalidation_bad_due"],
                # The shards' `pt` entries are indexes into this table. Apart from `sources`,
                # which the reader returns with every profile.
                "ppef_types": enroll["ppef_types"],
                "npis": sum(len(s) for s in shards.values()),  # an NPI is in one shard only
                "hospitals": len(hospitals), "zips": len(areas)}
    write_build(out_dir, build, shards, hospitals, areas, manifest, taxonomy_medicare)
    return build, manifest


def load_enrollment(shards, paths: dict, counts: dict, sizes: dict) -> dict:
    """Parse the seven enrollment sources into the shards, one at a time.

    Fills `counts` (rows read) and `sizes` (NPIs parsed) and returns the dates
    read from inside the files: `{"as_of": {...}, "revalidation_bad_due": n}`.
    Raises when opt-out or the deactivation report carries no readable date.
    """
    def csv_rows(key):
        return Counted(stream_csv(key, paths[key], REQUIRED_COLUMNS[key]))

    as_of: dict[str, str] = {}
    rows = csv_rows("order_referring")
    orr = parse_order_referring(rows)
    counts["order_referring"], sizes["npis_with_or"] = rows.n, len(orr)
    add_to_shards(shards, "or", ((npi, or_value(mask)) for npi, mask in orr.items()))
    del orr

    rows = csv_rows("fiss_attending")
    ar = parse_npi_set(rows)
    counts["fiss_attending"], sizes["npis_with_ar"] = rows.n, len(ar)
    add_to_shards(shards, "ar", ar)
    del ar

    rows = csv_rows("opt_out")
    oo, newest = parse_opt_out(rows)
    if not newest:  # never the catalog or build date in its place
        raise RuntimeError("opt_out: no Last Updated date could be read")
    as_of["opt_out"] = newest
    counts["opt_out"], sizes["npis_with_oo"] = rows.n, len(oo)
    add_to_shards(shards, "oo", oo)
    del oo

    rows = csv_rows("revalidation")
    rv, bad = parse_revalidation(rows)
    counts["revalidation"], sizes["npis_with_rv"] = rows.n, len(rv)
    add_to_shards(shards, "rv", rv)
    del rv

    dx, dx_asof, n = parse_deactivated(iter_xlsx_rows(paths["deactivated"]))
    if not dx_asof:
        raise RuntimeError("deactivated: no report date could be read from the sheet's title row")
    as_of["deactivated"] = dx_asof
    counts["deactivated"], sizes["npis_with_dx"] = n, len(dx)
    add_to_shards(shards, "dx", dx)
    del dx

    rows = csv_rows("no_digital_contact")
    ndc = parse_npi_set(rows)
    counts["no_digital_contact"], sizes["npis_with_ndc"] = rows.n, len(ndc)
    add_to_shards(shards, "ndc", ndc)
    del ndc

    rows = csv_rows("ppef")
    pt, ppef_types = parse_ppef(rows)
    counts["ppef"], sizes["npis_with_pt"] = rows.n, len(pt)
    add_to_shards(shards, "pt", pt)
    del pt
    return {"as_of": as_of, "revalidation_bad_due": bad, "ppef_types": ppef_types}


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
    for name, n in sorted(manifest["parsed"].items()):
        print(f"  parsed {name}: {n}")
    print(f"  ccn_in_hgi_share: {manifest['ccn_in_hgi_share']}")
    print(f"  revalidation rows with an unreadable due date: {manifest['revalidation_bad_due']}")
    for name, s in sorted(manifest["sources"].items()):
        print(f"  source {name}: as of {s['as_of']}")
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
