"""Per-NPI provider digest: one row per NPI per CMS release.

Reads the parquet that `export_parquet.py` writes for a release
(`practitioner`, `practitioner_role`, `organization`, `location`) and, when
given, the national Doctors and Clinicians file (dataset mj5m-pzi6), and
writes `frontend/data/provider-digest/<release>.parquet`.

A later task loads the digest into BigQuery. Provider profile pages read
release history and Medicare group data from it, and the search index is
derived from it. Name and address choice is NOT reimplemented here:
`picked_name()` and `physical_address()` come from `fast_ingest_ndh.py`, so
the digest agrees with the flattened `_*` columns by construction.

Usage:
    python3 analysis/provider_digest.py --release 2026-11-03
    python3 analysis/provider_digest.py --release 2026-11-03 --dac path/to/dac.csv \
        --parquet-dir <dir> --out <file>

No BigQuery, no Databricks; local duckdb only. frontend/data/ is gitignored.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import re
import sys
import time

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

from fast_ingest_ndh import extract_npi, picked_name, physical_address

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
PARQUET_ROOT = REPO_ROOT / "frontend" / "data" / "parquet-export"
DEFAULT_OUT_DIR = REPO_ROOT / "frontend" / "data" / "provider-digest"
DAC_CACHE = REPO_ROOT / "analysis" / "data" / "pecos" / "dac_national.csv"

EXT_IDENTITY = "base-ext-cms-identity-verified"
EXT_MEDICARE = "base-ext-cms_medicare_enrollment"
EXT_NEWPATIENTS = "base-ext-newpatients"

# NUCC taxonomy codes are ten characters ending in X, e.g. 207R00000X.
NUCC_RE = re.compile(r"^[0-9]{3}[A-Z0-9]{6}X$")

BATCH = 50_000
PARTS = 8  # practitioner hash partitions; the role aggregation is the memory peak

SCHEMA = pa.schema([
    ("npi", pa.string()),
    ("release_date", pa.date32()),
    ("kind", pa.string()),
    ("active", pa.bool_()),
    ("names_json", pa.string()),
    ("addresses_json", pa.string()),
    ("taxonomy_codes", pa.list_(pa.string())),
    ("role_orgs_json", pa.string()),
    ("new_patients", pa.bool_()),
    ("identity_verified", pa.bool_()),
    ("medicare_enrolled", pa.bool_()),
    ("medicare_groups_json", pa.string()),
    ("medicare_accepts_assignment", pa.string()),
    ("telehealth", pa.bool_()),
    ("gender", pa.string()),
    ("credentials", pa.list_(pa.string())),
    ("family_norm", pa.string()),
    ("given_norm", pa.string()),
    ("state", pa.string()),
    ("city", pa.string()),
    ("zip5", pa.string()),
    ("lat", pa.float64()),
    ("lng", pa.float64()),
])


def _dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def norm_letters(value) -> str | None:
    """Upper case, letters only. None when nothing is left."""
    if not isinstance(value, str):
        return None
    out = re.sub(r"[^A-Z]", "", value.upper())
    return out or None


def _str_list(value) -> list[str]:
    if isinstance(value, str):
        return [value] if value else []
    if isinstance(value, list):
        return [v for v in value if isinstance(v, str) and v]
    return []


# ###-##-####, with or without its dashes, not part of a longer run of digits.
# The same rule as frontend/src/lib/ssn.ts; change both together.
SSN_RE = re.compile(r"(?<!\d)\d{3}-?\d{2}-?\d{4}(?!\d)", re.ASCII)


def without_ssn(name):
    """A name without the words that hold a social security number somebody
    typed into it. Never print or log a value found here."""
    if not isinstance(name, str) or not SSN_RE.search(name):
        return name
    return " ".join(w for w in name.split() if not SSN_RE.search(w))


def without_ssn_names(raw):
    """A FHIR name list with every family and given name cleaned, so that the
    name picked for the search index is clean too."""
    out = []
    for n in [raw] if isinstance(raw, dict) else raw if isinstance(raw, list) else []:
        if isinstance(n, dict) and SSN_RE.search(_dumps([n.get("family"), n.get("given")])):
            n = {**n, "family": without_ssn(n.get("family")) or None,
                 "given": [g for g in map(without_ssn, _str_list(n.get("given"))) if g]}
            if not n["family"] and not n["given"]:
                continue
        out.append(n)
    return out


def named_rows(rows) -> list[dict]:
    """Copies with a clean org_name."""
    return [{**r, "org_name": without_ssn(r["org_name"]) or None} if r.get("org_name") else r for r in rows]


def names_of(raw) -> list[dict]:
    if isinstance(raw, dict):
        raw = [raw]
    out = []
    for n in raw if isinstance(raw, list) else []:
        if not isinstance(n, dict):
            continue
        period = n.get("period") if isinstance(n.get("period"), dict) else {}
        out.append({
            "use": n.get("use"),
            "family": n.get("family") if isinstance(n.get("family"), str) else None,
            "given": _str_list(n.get("given")),
            "period_end": period.get("end"),
        })
    return out


def addresses_of(raw) -> list[dict]:
    if isinstance(raw, dict):
        raw = [raw]
    out = []
    for a in raw if isinstance(raw, list) else []:
        if not isinstance(a, dict):
            continue
        out.append({
            "use": a.get("use"), "type": a.get("type"),
            "line": _str_list(a.get("line")), "city": a.get("city"),
            "state": a.get("state"), "postal_code": a.get("postalCode"),
        })
    return out


def _find_ext(extensions, suffix):
    for e in extensions if isinstance(extensions, list) else []:
        if isinstance(e, dict) and isinstance(e.get("url"), str) and e["url"].endswith(suffix):
            return e
    return None


def _bool_ext(resource, suffix):
    """valueBoolean of the named top-level extension; None when the extension
    is absent or carries no boolean. Real NDH records carry an explicit
    false (identity-verified is false on every sampled record, and
    base-ext-cms_medicare_enrollment is false on 60%), so absence and false
    stay different values."""
    ext = _find_ext(resource.get("extension"), suffix)
    if ext is None:
        return None
    v = ext.get("valueBoolean")
    return v if isinstance(v, bool) else None


def identity_verified_of(resource):
    return _bool_ext(resource, EXT_IDENTITY)


def medicare_enrolled_of(resource):
    return _bool_ext(resource, EXT_MEDICARE)


def taxonomy_of_practitioner(resource) -> list[str]:
    codes = []
    for q in resource.get("qualification") if isinstance(resource.get("qualification"), list) else []:
        code = q.get("code") if isinstance(q, dict) else None
        for c in (code.get("coding") if isinstance(code, dict) else None) or []:
            v = c.get("code") if isinstance(c, dict) else None
            if isinstance(v, str) and NUCC_RE.match(v):
                codes.append(v)
    return codes


def credentials_of(resource) -> list[str]:
    """Degree codes (MD, DO, NP, ...): the FaCeT credential code system."""
    out = []
    for q in resource.get("qualification") if isinstance(resource.get("qualification"), list) else []:
        code = q.get("code") if isinstance(q, dict) else None
        for c in (code.get("coding") if isinstance(code, dict) else None) or []:
            if not isinstance(c, dict):
                continue
            v = c.get("code")
            if "credential" in (c.get("system") or "").lower() and isinstance(v, str) \
                    and v and v not in out:
                out.append(v)
    return out


def taxonomy_of_organization(resource) -> list[str]:
    codes = []
    for t in resource.get("type") if isinstance(resource.get("type"), list) else []:
        for c in (t.get("coding") if isinstance(t, dict) else None) or []:
            v = c.get("code") if isinstance(c, dict) else None
            if isinstance(v, str) and NUCC_RE.match(v) and v not in codes:
                codes.append(v)
    return codes


def _dedupe(seq):
    seen, out = set(), []
    for s in seq:
        if s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _place(resource):
    addr = physical_address(resource.get("address"))
    city = addr.get("city")
    state = addr.get("state")
    postal = addr.get("postalCode")
    zip5 = re.sub(r"\D", "", postal)[:5] if isinstance(postal, str) else ""
    return (
        state.upper() if isinstance(state, str) and state else None,
        city.upper() if isinstance(city, str) and city else None,
        zip5 if len(zip5) == 5 else None,
    )


def _new_patients_flag(code):
    if code is None:
        return None
    return code == "newpt"


def digest_practitioner(resource, release_date, roles, role_codes, lat, lng, dac):
    npi = extract_npi(resource.get("identifier"))
    if not npi:
        return None
    clean = without_ssn_names(resource.get("name"))
    names = names_of(clean)
    picked = picked_name(clean)
    given = picked.get("given")
    first_given = given[0] if isinstance(given, list) and given and isinstance(given[0], str) else None
    state, city, zip5 = _place(resource)
    # Sorted by role id so a rebuild is byte-stable whatever order duckdb
    # aggregated in.
    role_orgs = [{k: v for k, v in r.items() if k != "id"}
                 for r in sorted(roles or [], key=lambda r: r.get("id") or "")]
    # Active roles only: an inactive role must not make a provider accepting.
    flags = [r.get("new_patients") for r in role_orgs
             if r.get("active") is True and r.get("new_patients") is not None]
    new_patients = True if any(flags) else (False if flags else None)
    taxonomy = _dedupe(taxonomy_of_practitioner(resource)
                       + [c for c in (role_codes or "").split("|") if c])
    groups, accepts, telehealth = dac.lookup(npi)
    return {
        "npi": npi, "release_date": release_date, "kind": "individual",
        "active": resource.get("active") is True,
        "names_json": _dumps(names),
        "addresses_json": _dumps(addresses_of(resource.get("address"))),
        "taxonomy_codes": taxonomy,
        "role_orgs_json": _dumps(named_rows(role_orgs)),
        "new_patients": new_patients,
        "identity_verified": identity_verified_of(resource),
        "medicare_enrolled": medicare_enrolled_of(resource),
        "medicare_groups_json": _dumps(named_rows(groups)),
        "medicare_accepts_assignment": accepts,
        "telehealth": telehealth,
        "gender": resource.get("gender") if isinstance(resource.get("gender"), str) else None,
        "credentials": credentials_of(resource),
        "family_norm": norm_letters(picked.get("family")),
        "given_norm": norm_letters(first_given),
        "state": state, "city": city, "zip5": zip5,
        "lat": lat, "lng": lng,
    }


def digest_organization(resource, release_date, lat, lng):
    npi = extract_npi(resource.get("identifier"))
    if not npi:
        return None
    state, city, zip5 = _place(resource)
    name = without_ssn(resource.get("name"))
    return {
        "npi": npi, "release_date": release_date, "kind": "organization",
        "active": resource.get("active") is True,
        "names_json": _dumps([{"use": None, "family": name, "given": [], "period_end": None}]
                             if isinstance(name, str) and name else []),
        "addresses_json": _dumps(addresses_of(resource.get("address"))),
        "taxonomy_codes": taxonomy_of_organization(resource),
        "role_orgs_json": "[]", "new_patients": None, "identity_verified": None,
        "medicare_enrolled": None, "medicare_groups_json": "[]",
        "medicare_accepts_assignment": None, "telehealth": None, "gender": None,
        "credentials": [], "family_norm": norm_letters(name), "given_norm": None,
        "state": state, "city": city, "zip5": zip5, "lat": lat, "lng": lng,
    }


class Dac:
    """Medicare group edges from the Doctors and Clinicians national file."""

    def __init__(self, path):
        self.groups: dict[str, list] = {}
        self.accepts: dict[str, str] = {}
        self.telehealth: set[str] = set()
        self.seen: set[str] = set()
        if path is None:
            self.enabled = False
            return
        from ingest_pecos_affiliations import load_dac
        edges, _solo, seen, accepts, telehealth = load_dac(path, None)
        self.enabled = True
        for e in sorted(edges.values(), key=lambda e: (-e["members"], e["org_pac_id"], e["org_name"])):
            self.groups.setdefault(e["npi"], []).append({
                "org_pac_id": e["org_pac_id"], "org_name": e["org_name"],
                "city": e["city"], "state": e["state"], "zip": e["zip"],
                "specialty": e["specialty"],
            })
        self.accepts, self.telehealth, self.seen = accepts, telehealth, seen

    def lookup(self, npi):
        if not self.enabled:
            return [], None, None
        accepts = self.accepts.get(npi)
        telehealth = (npi in self.telehealth) if npi in self.seen else None
        return self.groups.get(npi, []), accepts, telehealth


_NP_EXPR = (
    "json_extract_string(list_filter(json_transform(json_extract(r.resource,'$.extension'),'[\"JSON\"]'),"
    " lambda e: json_extract_string(e,'$.url') LIKE '%" + EXT_NEWPATIENTS + "')[1],"
    " '$.extension[0].valueCodeableConcept.coding[0].code')"
)

PRACTITIONER_SQL = f"""
WITH roles AS (
  SELECT r._practitioner_id AS pref,
         list({{'id': r._id, 'org_npi': o._npi, 'org_name': o._name, 'active': r._active,
               'new_patients': CASE WHEN r.npcode IS NULL THEN NULL ELSE r.npcode = 'newpt' END}}) AS roles,
         string_agg(r._specialty_codes, '|') AS codes,
         arg_min(l.lat, r._id) FILTER (WHERE l.lat IS NOT NULL AND l.lng IS NOT NULL) AS lat,
         arg_min(l.lng, r._id) FILTER (WHERE l.lat IS NOT NULL AND l.lng IS NOT NULL) AS lng
  FROM (SELECT r.*, {_NP_EXPR} AS npcode, split_part(r._location_ids, '|', 1) AS loc1
        FROM practitioner_role r WHERE r._practitioner_id IS NOT NULL
          AND hash(r._practitioner_id) % __PARTS__ = __PART__) r
  LEFT JOIN organization o ON r._org_id = 'Organization/' || o._id
  LEFT JOIN (SELECT _id, TRY_CAST(_position_lat AS DOUBLE) AS lat,
                    TRY_CAST(_position_lng AS DOUBLE) AS lng FROM location) l
         ON r.loc1 = 'Location/' || l._id
  GROUP BY r._practitioner_id)
SELECT p.resource, ro.roles, ro.codes, ro.lat, ro.lng
FROM practitioner p LEFT JOIN roles ro ON ro.pref = 'Practitioner/' || p._id
WHERE (p._npi IS NULL OR p._id IN (
        SELECT _id FROM (SELECT _id, row_number() OVER (PARTITION BY _npi ORDER BY _active DESC, _id) AS rn
                         FROM practitioner WHERE _npi IS NOT NULL) WHERE rn = 1))
  AND hash('Practitioner/' || p._id) % __PARTS__ = __PART__
"""

ORGANIZATION_SQL = """
WITH orgloc AS (
  SELECT _managing_org_id AS oref,
         arg_min(TRY_CAST(_position_lat AS DOUBLE), _id)
           FILTER (WHERE TRY_CAST(_position_lat AS DOUBLE) IS NOT NULL
                   AND TRY_CAST(_position_lng AS DOUBLE) IS NOT NULL) AS lat,
         arg_min(TRY_CAST(_position_lng AS DOUBLE), _id)
           FILTER (WHERE TRY_CAST(_position_lat AS DOUBLE) IS NOT NULL
                   AND TRY_CAST(_position_lng AS DOUBLE) IS NOT NULL) AS lng
  FROM location WHERE _managing_org_id IS NOT NULL GROUP BY 1)
SELECT o.resource, ol.lat, ol.lng
FROM organization o LEFT JOIN orgloc ol ON ol.oref = 'Organization/' || o._id
WHERE o._npi IS NULL OR o._id IN (
        SELECT _id FROM (SELECT _id, row_number() OVER (PARTITION BY _npi ORDER BY _active DESC, _id) AS rn
                         FROM organization WHERE _npi IS NOT NULL) WHERE rn = 1)
ORDER BY o._id
"""


def _connect(parquet_dir: pathlib.Path, temp_dir: pathlib.Path | None):
    con = duckdb.connect()
    con.execute("SET memory_limit='6GB'")
    con.execute("SET threads=4")
    con.execute("SET preserve_insertion_order=false")
    if temp_dir is not None:
        temp_dir.mkdir(parents=True, exist_ok=True)
        con.execute(f"SET temp_directory='{temp_dir}'")
    for name in ("practitioner", "practitioner_role", "organization", "location"):
        f = parquet_dir / f"{name}.parquet"
        if not f.exists():
            raise SystemExit(f"missing {f}")
        con.execute(f"CREATE VIEW {name} AS SELECT * FROM read_parquet('{f}')")
    return con


def _to_table(rows: list[dict]) -> pa.Table:
    return pa.Table.from_pylist(rows, schema=SCHEMA)


def build_batches(parquet_dir: pathlib.Path, release: str, dac_path: pathlib.Path | None,
                  temp_dir: pathlib.Path | None = None, stats: dict | None = None):
    """Yield pyarrow tables of digest rows. One row per NPI (first seen wins)."""
    stats = stats if stats is not None else {}
    release_date = dt.date.fromisoformat(release)
    con = _connect(parquet_dir, temp_dir)
    n_prac = con.execute("SELECT count(*) FROM practitioner").fetchone()[0]
    if n_prac == 0:
        raise SystemExit(f"{parquet_dir}/practitioner.parquet has 0 rows; refusing to build "
                         "an empty digest (an empty export reads as a plausible release)")
    dac = Dac(dac_path)
    seen: set[str] = set()
    stats.update(practitioner_rows=n_prac, duplicate_npis=0, no_npi=0)

    def emit(rows):
        return _to_table(rows) if rows else None

    rows: list[dict] = []
    for part in range(PARTS):
        # Hash partitions keep the role aggregation inside the memory limit.
        sql = PRACTITIONER_SQL.replace("__PARTS__", str(PARTS)).replace("__PART__", str(part))
        for batch in con.execute(sql).to_arrow_reader(BATCH):
            cols = (batch.column(i).to_pylist() for i in range(5))
            for resource, roles, codes, lat, lng in zip(*cols):
                try:
                    res = json.loads(resource)
                except (TypeError, ValueError):
                    stats["no_npi"] += 1
                    continue
                row = digest_practitioner(res, release_date, roles, codes, lat, lng, dac)
                if row is None:
                    stats["no_npi"] += 1
                elif row["npi"] in seen:
                    stats["duplicate_npis"] += 1
                else:
                    seen.add(row["npi"])
                    rows.append(row)
            if len(rows) >= BATCH:
                yield emit(rows)
                rows = []
    if rows:
        yield emit(rows)
        rows = []
    reader = con.execute(ORGANIZATION_SQL).to_arrow_reader(BATCH)
    for batch in reader:
        for resource, lat, lng in zip(*(batch.column(i).to_pylist() for i in range(3))):
            try:
                res = json.loads(resource)
            except (TypeError, ValueError):
                stats["no_npi"] += 1
                continue
            row = digest_organization(res, release_date, lat, lng)
            if row is None:
                stats["no_npi"] += 1
            elif row["npi"] in seen:
                stats["duplicate_npis"] += 1
            else:
                seen.add(row["npi"])
                rows.append(row)
        if len(rows) >= BATCH:
            yield emit(rows)
            rows = []
    if rows:
        yield emit(rows)


def build(parquet_dir: pathlib.Path, release: str, dac_path: pathlib.Path | None) -> pa.Table:
    """The whole digest in memory. Fine for tests; `main` streams instead."""
    tables = [t for t in build_batches(pathlib.Path(parquet_dir), release, dac_path)]
    return pa.concat_tables(tables) if tables else SCHEMA.empty_table()


def fetch_dac(dest: pathlib.Path) -> pathlib.Path:
    from ingest_pecos_affiliations import DAC_ID, _curl, resolve_url
    if dest.exists() and dest.stat().st_size > 0:
        print(f"Using cached DAC {dest}")
        return dest
    url, modified = resolve_url("provider-data", DAC_ID)
    print(f"Downloading DAC (modified {modified})")
    return _curl(url, dest)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--release", required=True)
    ap.add_argument("--parquet-dir", type=pathlib.Path)
    ap.add_argument("--dac", type=pathlib.Path,
                    help="national DAC csv; downloaded through resolve_url when omitted")
    ap.add_argument("--out", type=pathlib.Path,
                    help=f"output file (default {DEFAULT_OUT_DIR}/<release>.parquet)")
    ap.add_argument("--temp-dir", type=pathlib.Path)
    args = ap.parse_args(argv)

    parquet_dir = args.parquet_dir or PARQUET_ROOT / args.release
    out = args.out or DEFAULT_OUT_DIR / f"{args.release}.parquet"
    dac_path = args.dac or fetch_dac(DAC_CACHE)
    out.parent.mkdir(parents=True, exist_ok=True)

    t0 = time.time()
    stats: dict = {}
    active = duckdb.connect().execute(
        f"SELECT count(DISTINCT _npi) FROM read_parquet('{parquet_dir}/practitioner.parquet')").fetchone()[0]
    total, individuals, with_groups = write_digest(
        build_batches(parquet_dir, args.release, dac_path, args.temp_dir, stats), out, active)
    print(f"rows={total:,} individuals={individuals:,} practitioners={active:,} "
          f"with_medicare_groups={with_groups:,} stats={stats} seconds={time.time() - t0:.0f}")
    print(f"wrote {out}")


def write_digest(batches, out: pathlib.Path, active_count: int):
    """Write batches to `<out>.tmp`, run the guards, then replace `out`.

    The final path only ever holds a complete, guarded file: a crash or a failed
    guard removes the temp file, so a loader never sees a truncated parquet.
    """
    tmp = out.with_name(out.name + ".tmp")
    total = individuals = with_groups = with_roles = 0
    try:
        writer = pq.ParquetWriter(tmp, SCHEMA, compression="zstd")
        try:
            for table in batches:
                writer.write_table(table)
                total += table.num_rows
                kinds = table.column("kind").to_pylist()
                groups = table.column("medicare_groups_json").to_pylist()
                roles = table.column("role_orgs_json").to_pylist()
                individuals += sum(k == "individual" for k in kinds)
                with_groups += sum(g != "[]" for g in groups)
                with_roles += sum(k == "individual" and r != "[]" for k, r in zip(kinds, roles))
        finally:
            writer.close()
        if active_count <= 0 or abs(individuals - active_count) > 0.01 * active_count:
            raise SystemExit(
                f"guard failed: {individuals:,} individual rows vs {active_count:,} distinct "
                "practitioner NPIs (more than 1% apart); refusing to publish the digest")
        if with_roles == 0:
            raise SystemExit("guard failed: no individual row has a role organization "
                             "(a silent-zero role join); refusing to publish the digest")
        os.replace(tmp, out)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return total, individuals, with_groups


if __name__ == "__main__":
    sys.exit(main())
