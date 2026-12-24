"""Compare a health plan's public provider directory files with one CMS release.

Input is the bulk FHIR files plans publish for Medicare Plan Finder: an
index.json listing `provider_urls`, each a Bundle. Files are read one at a time
and deleted after extraction. The CMS side is read from the R2 release archive
with DuckDB, so no warehouse runs and R2 charges no egress.

Rules (docs/superpowers/specs/2026-12-24-plan-directory-audit-design.md):

- The unit is a distinct NPI, pooled over the company's contracts.
- Each field has three outcomes: in common, none in common, not comparable.
  "Not comparable" means a side lists no value. It is never a difference.
- Every phone on both sides counts: on the clinician's own record, on their
  roles and on those roles' locations, never the first only.
- ZIP codes come from role locations only. The archive's ZIP on a clinician's own
  CMS record is the first address, which can be a billing address.
- Counts only leave this script. Facts stay under analysis/data/ (gitignored).
  Aggregates still count a provider who asked for removal, as every published
  AINPI total does; no row about anyone is written.

Usage (from the repo root, with the R2_* read-only variables exported):
    python3 analysis/plan_directory_compare.py cms --release 2026-12-10
    python3 analysis/plan_directory_compare.py plan <slug>
    python3 analysis/plan_directory_compare.py compare --release 2026-12-10 [--write]
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import duckdb
import pyarrow as pa

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fhir_identifiers import extract_npi, is_luhn_valid  # noqa: E402
from xsource_norm import phone10, zip5  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
# PLAN_AUDIT_DIR keeps the working files off a synced folder that may evict them.
DATA = Path(os.environ.get("PLAN_AUDIT_DIR") or ROOT / "analysis" / "data" / "plan-audit")
OUT = ROOT / "frontend" / "public" / "api" / "v1" / "exploratory" / "plan-directory-comparison.json"

MIN_RESOLVED = 0.90
MIN_CMS_PRACTITIONERS = 7_000_000
WANTED = ("Practitioner", "PractitionerRole", "Location")
# File names that say they hold only other resource types are not downloaded.
SKIP_NAMES = ("insuranceplan", "organizationaffiliation", "organization_", "organizations",
              "endpoint", "healthcareservice", "network")

# name: the plan company as its own pages give it. contracts: CMS contract IDs
# read, from ftrotter-gov/CMSPayerEndpointSeed (CC0) at the commit named.
SEED_COMMIT = "6382733"
# Only plans whose files are published under the federal Medicare Advantage
# directory rules, added after their terms are read (docs/sources/payer-terms/).
PLANS: dict[str, dict] = {}


class ControlFailed(RuntimeError):
    """The read cannot support a number, so none is reported."""


def _ref_keys(ref) -> list[str]:
    """Keys a reference may resolve by: as written, and its bare id."""
    value = (ref or {}).get("reference") if isinstance(ref, dict) else None
    if not isinstance(value, str) or not value:
        return []
    value = value.split("/_history/")[0]
    return [value, value.rsplit("/", 1)[-1]]


def _phones(resource) -> set[str]:
    out = set()
    for t in resource.get("telecom") or []:
        if isinstance(t, dict) and t.get("system") == "phone":
            p = phone10(t.get("value"))
            if p:
                out.add(p)
    return out


class PlanStore:
    """Rows from a plan's files. References resolve only inside one contract."""

    def __init__(self, con):
        self.con = con
        self.file_dates: list[str] = []
        con.execute("CREATE OR REPLACE TABLE prac(scope VARCHAR, k VARCHAR, npi VARCHAR)")
        con.execute("CREATE OR REPLACE TABLE loc(scope VARCHAR, k VARCHAR, zip VARCHAR, phone VARCHAR)")
        con.execute("CREATE OR REPLACE TABLE role(scope VARCHAR, rid VARCHAR, k VARCHAR, npi VARCHAR)")
        con.execute("CREATE OR REPLACE TABLE role_loc(scope VARCHAR, rid VARCHAR, k VARCHAR)")
        con.execute("CREATE OR REPLACE TABLE role_phone(scope VARCHAR, rid VARCHAR, phone VARCHAR)")
        con.execute("CREATE OR REPLACE TABLE prac_phone(npi VARCHAR, phone VARCHAR)")
        self.n = 0

    def _put(self, table: str, columns: list[str], rows: list[tuple]) -> None:
        if not rows:
            return
        arrow = pa.table({c: pa.array(v, pa.string()) for c, v in zip(columns, zip(*rows))})
        self.con.register("incoming", arrow)
        self.con.execute(f"INSERT INTO {table} SELECT DISTINCT {', '.join(columns)} FROM incoming")
        self.con.unregister("incoming")

    def add(self, scope: str, doc) -> None:
        if isinstance(doc, dict) and doc.get("resourceType") == "Bundle":
            entries = doc.get("entry") or []
            updated = (doc.get("meta") or {}).get("lastUpdated") or doc.get("timestamp")
            if isinstance(updated, str):
                self.file_dates.append(updated[:10])
        elif isinstance(doc, list):
            entries = [{"resource": r} for r in doc]
        else:
            entries = [{"resource": doc}]
        prac, loc, role, role_loc, role_phone, prac_phone = [], [], [], [], [], []
        for e in entries:
            if not isinstance(e, dict):
                continue
            r = e.get("resource") if isinstance(e.get("resource"), dict) else e
            kind = r.get("resourceType")
            if kind not in WANTED:
                continue
            keys = {str(k) for k in (r.get("id"), e.get("fullUrl")) if k}
            if kind == "Practitioner":
                npi = extract_npi(r)
                if npi and is_luhn_valid(npi):
                    prac += [(scope, k, npi) for k in keys]
                    prac_phone += [(npi, p) for p in _phones(r)]
            elif kind == "Location":
                z = zip5((r.get("address") or {}).get("postalCode"))
                for p in _phones(r) or {None}:
                    loc += [(scope, k, z, p) for k in keys]
            else:
                if r.get("active") is False:
                    continue
                self.n += 1
                rid = str(self.n)
                target = r.get("practitioner") or {}
                logical = extract_npi([target["identifier"]]) if isinstance(target.get("identifier"), dict) else None
                role += [(scope, rid, k, logical) for k in (_ref_keys(target) or [""])]
                for l in r.get("location") or []:
                    role_loc += [(scope, rid, k) for k in _ref_keys(l)]
                role_phone += [(scope, rid, p) for p in _phones(r)]
        self._put("prac", ["scope", "k", "npi"], prac)
        self._put("prac_phone", ["npi", "phone"], prac_phone)
        self._put("loc", ["scope", "k", "zip", "phone"], loc)
        self._put("role", ["scope", "rid", "k", "npi"], role)
        self._put("role_loc", ["scope", "rid", "k"], role_loc)
        self._put("role_phone", ["scope", "rid", "phone"], role_phone)

    def resolve(self) -> dict:
        """Build plan_npi, plan_zip and plan_phone. Returns the read counts."""
        q = self.con.execute
        q("""CREATE OR REPLACE TABLE role_npi AS
             SELECT r.scope, r.rid, max(coalesce(p.npi, r.npi)) npi
             FROM role r LEFT JOIN prac p ON p.scope = r.scope AND p.k = r.k
             GROUP BY ALL""")
        total, resolved = q("SELECT count(*), count(npi) FROM role_npi").fetchone()
        q("""CREATE OR REPLACE TABLE plan_npi AS
             SELECT npi FROM prac UNION SELECT npi FROM role_npi WHERE npi IS NOT NULL""")
        q("""CREATE OR REPLACE TABLE plan_loc AS
             SELECT DISTINCT n.npi, l.zip, l.phone FROM role_npi n
             JOIN role_loc x ON x.scope = n.scope AND x.rid = n.rid
             JOIN loc l ON l.scope = x.scope AND l.k = x.k WHERE n.npi IS NOT NULL""")
        q("CREATE OR REPLACE TABLE plan_zip AS SELECT DISTINCT npi, zip FROM plan_loc WHERE zip IS NOT NULL")
        q("""CREATE OR REPLACE TABLE plan_phone AS
             SELECT npi, phone FROM plan_loc WHERE phone IS NOT NULL
             UNION SELECT npi, phone FROM prac_phone
             UNION SELECT n.npi, p.phone FROM role_npi n
             JOIN role_phone p ON p.scope = n.scope AND p.rid = n.rid WHERE n.npi IS NOT NULL""")
        return {"roles": total, "roles_resolved": resolved}


def create_cms_tables(con) -> None:
    con.execute("CREATE OR REPLACE TABLE cms_npi(npi VARCHAR, has_org_role BOOLEAN)")
    con.execute("CREATE OR REPLACE TABLE cms_zip(npi VARCHAR, zip VARCHAR)")
    con.execute("CREATE OR REPLACE TABLE cms_phone(npi VARCHAR, phone VARCHAR)")


def _three_way(con, field: str) -> dict:
    row = con.execute(f"""
        WITH p AS (SELECT DISTINCT npi FROM plan_{field}), c AS (SELECT DISTINCT npi FROM cms_{field}),
             s AS (SELECT DISTINCT a.npi FROM plan_{field} a JOIN cms_{field} b USING (npi, {field}))
        SELECT count(s.npi),
               count(*) FILTER (p.npi IS NOT NULL AND c.npi IS NOT NULL AND s.npi IS NULL),
               count(*) FILTER (p.npi IS NULL OR c.npi IS NULL)
        FROM plan_npi n LEFT JOIN p USING (npi) LEFT JOIN c USING (npi) LEFT JOIN s USING (npi)""").fetchone()
    return dict(zip(("in_common", "none_in_common", "not_comparable"), row))


def compare(store: PlanStore, min_cms: int = MIN_CMS_PRACTITIONERS) -> dict:
    con = store.con
    read = store.resolve()
    clinicians = con.execute("SELECT count(*) FROM plan_npi").fetchone()[0]
    if not clinicians:
        raise ControlFailed("the plan files hold no NPI this parser can read")
    if read["roles"] and read["roles_resolved"] / read["roles"] < MIN_RESOLVED:
        raise ControlFailed(f"only {read['roles_resolved']} of {read['roles']} roles resolve to a practitioner")
    cms = con.execute("SELECT count(DISTINCT npi) FROM cms_npi").fetchone()[0]
    if cms < min_cms:
        raise ControlFailed(f"the CMS side holds {cms} practitioners, under the floor of {min_cms}")
    found, with_role = con.execute("""SELECT count(*), count(*) FILTER (has_org_role)
        FROM plan_npi JOIN cms_npi USING (npi)""").fetchone()
    return {"clinicians": clinicians, "in_cms": found, "not_in_cms": clinicians - found,
            "with_cms_org_role": with_role, "zip": _three_way(con, "zip"),
            "phone": _three_way(con, "phone"), "read": read}


def build_payload(plans: list[dict], release: str, sha: str) -> dict:
    for p in plans:
        for f in ("zip", "phone"):
            if sum(p[f].values()) != p["clinicians"]:
                raise ValueError(f"{p['slug']}: {f} outcomes do not add up to the clinicians read")
        if p["in_cms"] + p["not_in_cms"] != p["clinicians"]:
            raise ValueError(f"{p['slug']}: NPI outcomes do not add up")
    return {
        "slug": "plan-directory-comparison",
        "title": "Published health plan directories beside the CMS National Provider Directory",
        "status": "exploratory",
        "not_preregistered": "A trial on one contract was read before this comparison was designed, so it is "
                             "published as exploratory rather than as a finding.",
        "release_date": release,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "commit_sha": sha,
        "unit": "Distinct NPIs in the plan company's public Medicare Advantage directory files, pooled over the "
                "contracts listed.",
        "source": {"plan_files": "Each plan's own public bulk directory files, found through "
                                 f"ftrotter-gov/CMSPayerEndpointSeed at commit {SEED_COMMIT}",
                   "cms": f"CMS National Provider Directory, release {release}, from AINPI's archive",
                   "compute": "analysis/plan_directory_compare.py"},
        "notes": "A difference does not show which side is wrong. Not comparable means no usable value was "
                 "found on one side. Phone numbers are read from the clinician's own record, their roles and those "
                 "roles' locations. ZIP codes are read from role locations only, so an address on the clinician's "
                 "own record is not compared. The CMS side reads active roles that name an organization. Whether a plan's value and CMS's "
                 "share an upstream source is not known, so a match does not prove a value is right.",
        "plans": sorted(plans, key=lambda p: p["name"].lower()),
    }


# --- I/O --------------------------------------------------------------------

def _curl(url: str, out: str | None = None, seconds: int = 900) -> bytes:
    cmd = ["curl", "-sSfL", "--compressed", "--retry", "3", "-m", str(seconds),
           "-A", "AINPI-research/1.0 (+https://ainpi.dev)", url]
    if out:
        cmd += ["-o", out]
    return subprocess.run(cmd, check=True, capture_output=True).stdout


def wanted_file(url: str) -> bool:
    name = urlsplit(url).path.rsplit("/", 1)[-1].lower()
    return "practitioner" in name or not any(s in name for s in SKIP_NAMES)


def cmd_cms(release: str) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(DATA / f"cms-{release}.duckdb"))
    con.execute("INSTALL httpfs; LOAD httpfs; INSTALL delta; LOAD delta; SET memory_limit='4GB'")
    e = os.environ
    con.execute(f"""CREATE SECRET r2 (TYPE s3, KEY_ID '{e['R2_RO_ACCESS_KEY_ID']}',
        SECRET '{e['R2_RO_SECRET_ACCESS_KEY']}', URL_STYLE 'path', REGION 'auto',
        ENDPOINT '{e['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com')""")
    logs = con.execute(f"SELECT file FROM glob('s3://{e['R2_BUCKET']}/**/_delta_log/00000000000000000000.json')")
    tables = {}
    for (f,) in logs.fetchall():
        root = f.split("/_delta_log")[0]
        cols = {c[0] for c in con.execute(f"DESCRIBE SELECT * FROM delta_scan('{root}')").fetchall()}
        for name, mark in (("prac", "_family_name"), ("role", "_practitioner_id"), ("loc", "_position_lat")):
            if mark in cols:
                tables[name] = root
    for name, cols, where in (("prac", "_id, _npi, _telecom", ""), ("loc", "_id, _postal_code, _telecom", ""),
                              ("role", "_practitioner_id, _location_ids, _telecom",
                               "AND _active AND _org_id IS NOT NULL")):
        con.execute(f"CREATE OR REPLACE TABLE raw_{name} AS SELECT {cols} FROM delta_scan('{tables[name]}') "
                    f"WHERE release_date = '{release}' {where}")
        print(name, con.execute(f"SELECT count(*) FROM raw_{name}").fetchone()[0], flush=True)
    build_cms_facts(con)


def build_cms_facts(con) -> None:
    """cms_npi, cms_zip and cms_phone from raw_prac, raw_role and raw_loc.

    Ids lost their type prefix in the 2026-12-02 export, so both sides strip it.
    """
    create_cms_tables(con)
    con.execute(r"""
        CREATE OR REPLACE TEMP TABLE m AS
        SELECT p._npi npi, r._location_ids l, r._telecom t FROM raw_role r JOIN raw_prac p
          ON regexp_replace(r._practitioner_id, '^Practitioner/(Practitioner-)?', '')
           = regexp_replace(p._id, '^Practitioner-', '');
        INSERT INTO cms_npi SELECT DISTINCT _npi, _npi IN (SELECT npi FROM m) FROM raw_prac WHERE _npi IS NOT NULL;
        CREATE OR REPLACE TEMP TABLE ml AS
        SELECT DISTINCT x.npi, l._postal_code pc, l._telecom t
        FROM (SELECT npi, unnest(string_split(l, '|')) k FROM m WHERE l IS NOT NULL) x JOIN raw_loc l
          ON regexp_replace(x.k, '^Location/', '') = regexp_replace(l._id, '^Location/', '');
        INSERT INTO cms_zip SELECT DISTINCT npi, left(regexp_replace(pc, '\D', '', 'g'), 5) z FROM ml
          WHERE length(regexp_replace(pc, '\D', '', 'g')) IN (5, 9) AND NOT starts_with(pc, '00000');
        INSERT INTO cms_phone SELECT DISTINCT npi, right(d, 10) FROM (
            SELECT npi, regexp_replace(substr(v, 7), '\D', '', 'g') d FROM (
              SELECT npi, unnest(string_split(t, '|')) v FROM (SELECT npi, t FROM m UNION SELECT npi, t FROM ml
                                                                     UNION SELECT _npi, _telecom FROM raw_prac WHERE _npi IS NOT NULL)
              WHERE t IS NOT NULL) WHERE starts_with(v, 'phone:'))
          WHERE length(d) = 10 OR (length(d) = 11 AND starts_with(d, '1'));
    """)
    print({t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in ("cms_npi", "cms_zip", "cms_phone")})


def cmd_plan(slug: str) -> None:
    plan = PLANS[slug]
    DATA.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(DATA / f"plan-{slug}.duckdb"))
    con.execute("CREATE TABLE IF NOT EXISTS done(contract VARCHAR, url VARCHAR, file_date VARCHAR)")
    fresh = con.execute("SELECT count(*) FROM done").fetchone()[0] == 0
    store = PlanStore(con) if fresh else PlanStore.__new__(PlanStore)
    if not fresh:
        store.con, store.file_dates = con, []
        store.n = con.execute("SELECT coalesce(max(rid::BIGINT), 0) FROM role").fetchone()[0]
    for contract in plan["contracts"]:
        index = json.loads(_curl(plan["index"].format(contract=contract), seconds=60))
        urls = [u if isinstance(u, str) else u["url"] for u in index["provider_urls"]]
        for url in filter(wanted_file, urls):
            if con.execute("SELECT 1 FROM done WHERE url = ?", [url]).fetchone():
                continue
            with tempfile.NamedTemporaryFile(dir=DATA, suffix=".json") as tmp:
                _curl(url, tmp.name)
                doc = json.load(open(tmp.name))
            before = len(store.file_dates)
            con.execute("BEGIN")
            store.add(contract, doc)
            con.execute("INSERT INTO done VALUES (?, ?, ?)",
                        [contract, url, store.file_dates[-1] if len(store.file_dates) > before else None])
            con.execute("COMMIT")
            print(contract, url.rsplit("/", 1)[-1], flush=True)


def cmd_compare(release: str, write: bool) -> None:
    sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    plans = []
    for slug, plan in PLANS.items():
        path = DATA / f"plan-{slug}.duckdb"
        if not path.exists():
            print(f"{slug}: not read, left out")
            continue
        con = duckdb.connect(str(path))
        con.execute(f"ATTACH '{DATA / f'cms-{release}.duckdb'}' AS cms (READ_ONLY)")
        for t in ("cms_npi", "cms_zip", "cms_phone"):
            con.execute(f"CREATE OR REPLACE TEMP VIEW {t} AS SELECT * FROM cms.{t}")
        done = [r[0] for r in con.execute("SELECT DISTINCT contract FROM done ORDER BY 1").fetchall()]
        missing = sorted(set(plan["contracts"]) - set(done))
        if missing:
            raise ControlFailed(f"{slug}: contracts not read yet: {', '.join(missing)}")
        store = PlanStore.__new__(PlanStore)
        store.con = con
        first, last = con.execute("SELECT min(file_date), max(file_date) FROM done").fetchone()
        plans.append({"slug": slug, "name": plan["name"], "contracts": done, "files_dated_from": first,
                      "files_dated_to": last, "index": plan["index"], **compare(store)})
    payload = build_payload(plans, release, sha)
    print(json.dumps(payload["plans"], indent=2))
    if write:
        OUT.write_text(json.dumps(payload, indent=2) + "\n")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("cms", "compare"):
        sub.add_parser(name).add_argument("--release", required=True)
    sub.choices["compare"].add_argument("--write", action="store_true")
    sub.add_parser("plan").add_argument("slug", choices=sorted(PLANS))
    a = ap.parse_args()
    if a.cmd == "cms":
        cmd_cms(a.release)
    elif a.cmd == "plan":
        cmd_plan(a.slug)
    else:
        cmd_compare(a.release, a.write)


if __name__ == "__main__":
    main()
