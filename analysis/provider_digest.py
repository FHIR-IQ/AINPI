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
    """Copies with a clean org_name, and a clean parent_name where the row has one."""
    out = []
    for r in rows:
        r = {**r, "org_name": without_ssn(r["org_name"]) or None} if r.get("org_name") else r
        if "org_name_from" in r and not r.get("org_name"):
            r = {k: v for k, v in r.items() if k != "org_name_from"}
        if r.get("parent_name"):
            r = {**r, "parent_name": without_ssn(r["parent_name"]) or None}
        out.append(r)
    return out


# A FHIR date or the date part of a dateTime: YYYY, YYYY-MM or YYYY-MM-DD.
ISO_DATE_RE = re.compile(r"^[0-9]{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?)?(?=$|T)")


def iso_date_of(value) -> str | None:
    """The ISO date at the start of `value`, else None. Never raises: a number,
    an object, an impossible date such as 2026-02-30 or free text is None."""
    if not isinstance(value, str):
        return None
    m = ISO_DATE_RE.match(value)
    if not m:
        return None
    out = m.group(0)
    if len(out) == 10:
        try:
            dt.date.fromisoformat(out)
        except ValueError:
            return None
    return out


# Keys of one role_orgs entry, in output order. Releases built before
# 2026-12-19 carry only the first four; a reader treats a missing key as
# unknown, never as "none".
ROLE_KEYS = ("org_npi", "org_name", "active", "new_patients", "period_start", "parent_npi", "parent_name")


def role_entry(r: dict) -> dict:
    """One role_orgs entry from a role row of PRACTITIONER_SQL. The three
    newer keys are always written, null when the record has no value, so a
    rebuilt release never reads as unknown. A parent name that is nothing
    but a social security number is cleaned to null by `named_rows`, which
    reads as no parent; that is deliberate, as for org_name.

    Two keys are written only where they apply, so absent is their true value:
    `org_name_from: "reference"` when the role names its organization by the
    reference's `display` alone (no reference, so no NPI to check it against),
    and `unnamed_org` (set by `digest_practitioner`) on an entry whose
    organization reference gives neither a name nor an NPI in the release."""
    out = {k: r.get(k) for k in ROLE_KEYS}
    out["period_start"] = iso_date_of(r.get("period_start"))
    for k in ("parent_npi", "parent_name"):
        if not isinstance(out[k], str) or not out[k]:
            out[k] = None
    display = r.get("ref_display")
    if out["org_npi"] is None and out["org_name"] is None and isinstance(display, str):
        display = without_ssn(display.strip()) or None
        if display:
            out["org_name"] = display
            out["org_name_from"] = "reference"
    return out


def with_unnamed_orgs(entries: list[tuple[str, dict, str | None]]) -> list[dict]:
    """Number the distinct organization references that gave neither a name
    nor an NPI, 1..n in reference order, so a reader counts organizations, not
    roles. The reference itself is never written: it can hold an NPI under a
    key the removal pass does not check. Input is (role id, entry, reference)."""
    refs = sorted({ref for _, _, ref in entries if isinstance(ref, str) and ref})
    number = {ref: i + 1 for i, ref in enumerate(refs)}
    out = []
    for _, e, ref in sorted(entries, key=lambda p: (p[0], _dumps(p[1]), p[2] or "")):
        if ref in number:
            e = {**e, "unnamed_org": number[ref]}
        out.append(e)
    return out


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


def digest_practitioner(resource, release_date, roles, role_codes, lat, lng, dac, network_flags=None):
    """`roles` are the roles that name an organization. A role with no
    organization (an insurance-network membership in 2026-12-10, 13.9M of
    23.7M roles) is not an affiliation and is never a role_orgs entry; its
    new-patient flag still counts, through `network_flags` (the flags of the
    active ones), so the column means what it meant before."""
    npi = extract_npi(resource.get("identifier"))
    if not npi:
        return None
    clean = without_ssn_names(resource.get("name"))
    names = names_of(clean)
    picked = picked_name(clean)
    given = picked.get("given")
    first_given = given[0] if isinstance(given, list) and given and isinstance(given[0], str) else None
    state, city, zip5 = _place(resource)
    # Sorted by role id, then by content for a repeated id, so a rebuild is
    # byte-stable whatever order duckdb aggregated in.
    role_orgs = with_unnamed_orgs([(r.get("id") or "", role_entry(r), r.get("unnamed_ref")) for r in roles or []])
    # Active roles only: an inactive role must not make a provider accepting.
    flags = [r.get("new_patients") for r in role_orgs
             if r.get("active") is True and r.get("new_patients") is not None]
    flags += [f for f in network_flags or [] if isinstance(f, bool)]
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


# The role JSON is parsed once per role: one json_extract with three paths
# gives the extension list, period.start and the organization element.
_NP_EXPR = (
    "json_extract_string(list_filter(json_transform(r.jx[1],'[\"JSON\"]'),"
    " lambda e: json_extract_string(e,'$.url') LIKE '%" + EXT_NEWPATIENTS + "')[1],"
    " '$.extension[0].valueCodeableConcept.coding[0].code')"
)

# One row per organization reference, built once before the partition loop so
# the organization table (and its resource JSON, read here for partOf only) is
# scanned once, not once per partition. The inner SELECT projects only the
# columns the window and the join need, so no resource JSON is carried into
# the sort. The parent is the organization that partOf names in the same
# release, matched as 'Organization/' || _id, which holds for both id formats
# ('Organization/Organization-<NPI>' before 2026-12-10, 'Organization/<NPI>'
# or a UUID since). parent_npi is only ever the parent's extracted _npi: the
# 2026-12-10 parents are tax-level `ein` records whose other identifiers are
# never read. One row per ref, picked deterministically (parent_ref breaks a
# tie), so the role join cannot fan out. has_part_of_key and json_ok are the
# positive control for the partOf read (see build_batches).
ORG_LOOKUP_SQL = """
CREATE OR REPLACE TEMP TABLE org_lookup AS
WITH src AS (
  SELECT _id, _npi, _name, _active, json_valid(resource) AS json_ok,
         CASE WHEN json_valid(resource) THEN json_extract(resource, '$.partOf') END AS part_of
  FROM organization WHERE _id IS NOT NULL),
o AS MATERIALIZED (
  SELECT _id, _npi, _name, _active, json_ok,
         part_of IS NOT NULL AND json_type(part_of) <> 'NULL' AS has_part_of_key,
         NULLIF(regexp_extract(json_extract_string(part_of, '$.reference'),
                               '(Organization/[^/?#]+)$', 1), '') AS parent_ref
  FROM src
  QUALIFY row_number() OVER (PARTITION BY _id
                             ORDER BY _active DESC NULLS LAST, _npi, _name, parent_ref) = 1)
SELECT 'Organization/' || o._id AS ref, o._npi AS org_npi, o._name AS org_name,
       p._npi AS parent_npi, p._name AS parent_name, o.json_ok, o.has_part_of_key,
       o.parent_ref IS NOT NULL AS has_part_of, p._id IS NOT NULL AS part_of_resolved
FROM o LEFT JOIN o p ON o.parent_ref = 'Organization/' || p._id
"""

# A role is an affiliation when its JSON has an organization element, with or
# without a resolvable reference (a display-only or logical reference stays an
# unnamed entry, as before). A role with no organization element is an
# insurance-network membership in 2026-12-10 and is counted, not written.
PRACTITIONER_SQL = f"""
WITH roles AS (
  SELECT r._practitioner_id AS pref,
         list({{'id': r._id, 'org_npi': o.org_npi, 'org_name': o.org_name, 'active': r._active,
               'new_patients': CASE WHEN r.npcode IS NULL THEN NULL ELSE r.npcode = 'newpt' END,
               'period_start': CASE WHEN json_type(r.pstart) = 'VARCHAR'
                                    THEN json_extract_string(r.pstart, '$') END,
               'parent_npi': o.parent_npi, 'parent_name': o.parent_name,
               'ref_display': CASE WHEN r._org_id IS NULL AND json_type(r.jx[3], '$.display') = 'VARCHAR'
                                   THEN json_extract_string(r.jx[3], '$.display') END,
               'unnamed_ref': CASE WHEN r._org_id IS NOT NULL AND o.org_npi IS NULL AND o.org_name IS NULL
                                   THEN r._org_id END}})
           FILTER (WHERE r.has_org) AS roles,
         list(r.npcode = 'newpt')
           FILTER (WHERE NOT r.has_org AND r._active AND r.npcode IS NOT NULL) AS network_flags,
         count(*) FILTER (WHERE NOT r.has_org) AS network_only,
         count(*) FILTER (WHERE r.has_org AND r._org_id IS NULL) AS org_without_reference,
         string_agg(r._specialty_codes, '|') AS codes,
         arg_min(l.lat, r._id) FILTER (WHERE l.lat IS NOT NULL AND l.lng IS NOT NULL) AS lat,
         arg_min(l.lng, r._id) FILTER (WHERE l.lat IS NOT NULL AND l.lng IS NOT NULL) AS lng
  FROM (SELECT r.*, {_NP_EXPR} AS npcode, r.jx[2] AS pstart,
               (r._org_id IS NOT NULL OR (r.jx[3] IS NOT NULL AND json_type(r.jx[3]) <> 'NULL')) AS has_org
        FROM (SELECT r.*, split_part(r._location_ids, '|', 1) AS loc1,
                     json_extract(r.resource, ['$.extension', '$.period.start', '$.organization']) AS jx
              FROM practitioner_role r WHERE r._practitioner_id IS NOT NULL
                AND hash(r._practitioner_id) % __PARTS__ = __PART__) r) r
  LEFT JOIN org_lookup o ON r._org_id = o.ref
  LEFT JOIN (SELECT _id, TRY_CAST(_position_lat AS DOUBLE) AS lat,
                    TRY_CAST(_position_lng AS DOUBLE) AS lng FROM location) l
         ON r.loc1 = 'Location/' || l._id
  GROUP BY r._practitioner_id)
SELECT p.resource, ro.roles, ro.network_flags, ro.network_only, ro.org_without_reference,
       ro.codes, ro.lat, ro.lng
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


def check_part_of(stats: dict, allow_no_parent: bool = False) -> None:
    """Positive control for the partOf read, run before any role is read.

    Organizations whose JSON has a partOf element but from none of which a
    reference was extracted means the read broke (a path or shape change), and
    every parent would be written as "none". So does a release in which no
    organization JSON parses at all."""
    if allow_no_parent:
        return
    if stats["organizations"] and stats["org_json_invalid"] == stats["organizations"]:
        raise SystemExit(f"guard failed: none of {stats['organizations']:,} organization records "
                         "parses as JSON; refusing to build (pass --allow-no-parent to override)")
    if stats["orgs_with_part_of_key"] and not stats["orgs_with_part_of"]:
        raise SystemExit(
            f"guard failed: {stats['orgs_with_part_of_key']:,} organizations carry partOf and no "
            "reference was read from any of them (a broken read would publish 'no parent' on "
            "every row); pass --allow-no-parent only for a release measured to carry none")


def build_batches(parquet_dir: pathlib.Path, release: str, dac_path: pathlib.Path | None,
                  temp_dir: pathlib.Path | None = None, stats: dict | None = None,
                  allow_no_parent: bool = False):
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
    # network_only_roles_dropped is the positive control for the drop: roles
    # with no organization element, left out of role_orgs.
    # org_without_reference counts roles kept with an organization element that
    # has no reference. role_entries, with_period_start and with_parent count
    # what was written.
    stats.update(practitioner_rows=n_prac, duplicate_npis=0, no_npi=0, network_only_roles_dropped=0,
                 org_without_reference=0, role_entries=0, with_period_start=0, with_parent=0)

    def emit(rows):
        return _to_table(rows) if rows else None

    con.execute(ORG_LOOKUP_SQL)
    # Organization-level counts for the parent fields. A release whose partOf
    # references all fail to resolve (2026-05-08 had 148,834 to unpublished
    # parents) can rightly give with_parent = 0; a broken read cannot be told
    # apart from that without these counts (check_part_of, write_digest).
    (stats["organizations"], stats["org_json_invalid"], stats["orgs_with_part_of_key"],
     stats["orgs_with_part_of"], stats["part_of_resolved"]) = con.execute(
        "SELECT count(*), count(*) FILTER (WHERE NOT json_ok), count(*) FILTER (WHERE has_part_of_key), "
        "count(*) FILTER (WHERE has_part_of), count(*) FILTER (WHERE part_of_resolved) "
        "FROM org_lookup").fetchone()
    print(f"organizations={stats['organizations']:,} invalid_json={stats['org_json_invalid']:,} "
          f"with_part_of_key={stats['orgs_with_part_of_key']:,} "
          f"part_of_references={stats['orgs_with_part_of']:,} part_of_resolved={stats['part_of_resolved']:,}")
    check_part_of(stats, allow_no_parent)
    rows: list[dict] = []
    for part in range(PARTS):
        # Hash partitions keep the role aggregation inside the memory limit.
        sql = PRACTITIONER_SQL.replace("__PARTS__", str(PARTS)).replace("__PART__", str(part))
        for batch in con.execute(sql).to_arrow_reader(BATCH):
            cols = (batch.column(i).to_pylist() for i in range(8))
            for resource, roles, network_flags, network_only, no_ref, codes, lat, lng in zip(*cols):
                try:
                    res = json.loads(resource)
                except (TypeError, ValueError):
                    stats["no_npi"] += 1
                    continue
                row = digest_practitioner(res, release_date, roles, codes, lat, lng, dac, network_flags)
                if row is None:
                    stats["no_npi"] += 1
                elif row["npi"] in seen:
                    stats["duplicate_npis"] += 1
                else:
                    seen.add(row["npi"])
                    rows.append(row)
                    stats["network_only_roles_dropped"] += network_only or 0
                    stats["org_without_reference"] += no_ref or 0
                    for r in roles or []:
                        stats["role_entries"] += 1
                        stats["with_period_start"] += iso_date_of(r.get("period_start")) is not None
                        stats["with_parent"] += bool(r.get("parent_npi") or r.get("parent_name"))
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
    ap.add_argument("--allow-no-period-start", action="store_true",
                    help="build even when no role carries period.start (only for a release "
                         "measured to carry none)")
    ap.add_argument("--allow-no-parent", action="store_true",
                    help="build even when the partOf read finds no parent (only for a release "
                         "measured to carry none)")
    ap.add_argument("--allow-org-without-reference", action="store_true",
                    help="build even when more than 1%% of role entries name an organization with "
                         "no reference (only after measuring what those roles are)")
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
        build_batches(parquet_dir, args.release, dac_path, args.temp_dir, stats,
                      allow_no_parent=args.allow_no_parent),
        out, active, stats=stats, allow_no_period_start=args.allow_no_period_start,
        allow_no_parent=args.allow_no_parent,
        allow_org_without_reference=args.allow_org_without_reference)
    print(f"rows={total:,} individuals={individuals:,} practitioners={active:,} "
          f"with_medicare_groups={with_groups:,} stats={stats} seconds={time.time() - t0:.0f}")
    if stats.get("orgs_with_part_of") and not stats.get("part_of_resolved"):
        print(f"NOTE: {stats['orgs_with_part_of']:,} organizations name a partOf and none resolves "
              "in this release; every parent reads as none")
    print(f"wrote {out}")


# Below this share of role entries with a start date the build warns. The
# 2026-12-10 sample: 83.3% of active and 27.0% of inactive roles with an
# organization carry period.start (63.7% together).
PERIOD_START_WARN_SHARE = 0.5
# Above this share of role entries naming an organization with no reference
# the build is refused. Measured on the R2 archive (2026-12-19), 2026-12-10:
# 9,751,607 roles carry an organization element with a reference, 13,926,549
# carry no organization element at all, and none carries one without a
# reference. A share above this means the network-only drop stopped working.
ORG_WITHOUT_REFERENCE_MAX_SHARE = 0.01


def write_digest(batches, out: pathlib.Path, active_count: int, stats: dict | None = None,
                 allow_no_period_start: bool = False, allow_no_parent: bool = False,
                 allow_org_without_reference: bool = False):
    """Write batches to `<out>.tmp`, run the guards, then replace `out`.

    The final path only ever holds a complete, guarded file: a crash or a failed
    guard removes the temp file, so a loader never sees a truncated parquet.
    `stats` is the dict `build_batches` fills. Given, a build is refused when
    role entries exist and none carries a period_start, or when organizations
    resolve a parent and no role entry carries one, because on a rebuilt row
    null reads as "the record states none", or when more than 1% of entries
    name an organization with no reference. Each has its override.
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
        entries = (stats or {}).get("role_entries") or 0
        if entries:
            share = stats.get("with_period_start", 0) / entries
            print(f"role_entries={entries:,} with_period_start={stats.get('with_period_start', 0):,} "
                  f"({share:.1%}) with_parent={stats.get('with_parent', 0):,} "
                  f"network_only_roles_dropped={stats.get('network_only_roles_dropped', 0):,} "
                  f"org_without_reference={stats.get('org_without_reference', 0):,}")
            if not stats.get("with_period_start") and not allow_no_period_start:
                raise SystemExit(
                    f"guard failed: none of {entries:,} role entries has a period_start "
                    "(a path or shape change reads as 'no start date'); refusing to publish the digest. "
                    "Pass --allow-no-period-start only for a release measured to carry none")
            if share < PERIOD_START_WARN_SHARE:
                print(f"WARNING: only {share:.1%} of role entries have a period_start "
                      f"(below {PERIOD_START_WARN_SHARE:.0%}); check PractitionerRole.period")
            no_ref = stats.get("org_without_reference", 0)
            if no_ref / entries > ORG_WITHOUT_REFERENCE_MAX_SHARE and not allow_org_without_reference:
                raise SystemExit(
                    f"guard failed: {no_ref:,} of {entries:,} role entries ({no_ref / entries:.1%}) name an "
                    "organization with no reference (above "
                    f"{ORG_WITHOUT_REFERENCE_MAX_SHARE:.0%}; at 2026-12-10 there were none, and network-only "
                    "roles carry no organization element), so network memberships may be kept as practices; "
                    "refusing to publish the digest. Pass --allow-org-without-reference after measuring them")
            if stats.get("part_of_resolved") and not stats.get("with_parent") and not allow_no_parent:
                raise SystemExit(
                    f"guard failed: {stats['part_of_resolved']:,} organizations resolve a parent and no "
                    "role entry carries one (a broken role join reads as 'no parent'); refusing to "
                    "publish the digest. Pass --allow-no-parent only for a release measured to carry none")
        os.replace(tmp, out)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return total, individuals, with_groups


if __name__ == "__main__":
    sys.exit(main())
