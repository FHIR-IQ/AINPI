"""Unity Catalog metric views over the AINPI release archive (workspace.ainpi).

WHAT THIS IS FOR

The measure series and the release archive answer the same few questions over
and over (role coverage, FHIR REST share, endpoint linkage). A metric view
writes each definition down once, next to the data, with a comment naming the
finding that defines it, so Genie, a dashboard and a Marketplace consumer all
compute the same number the same way. The YAML lives in databricks/metric_views/.

    python analysis/databricks_metric_views.py              # print the SQL (default)
    python analysis/databricks_metric_views.py --create -p ainpi
    python analysis/databricks_metric_views.py --create -p ainpi --only measure_series

--print makes no network call. --create runs one CREATE OR REPLACE VIEW ... WITH
METRICS LANGUAGE YAML statement per file through the SQL Statement API, then
reads each view back with DESCRIBE TABLE EXTENDED ... AS JSON and compares the
stored YAML with what was sent, because Databricks APIs have accepted a field
and dropped it before (the Marketplace category enum in CLAUDE.md).

SPEC

YAML version 1.1 (docs.databricks.com, uc-semantics/metric-views/yaml-reference,
read 2026-12-08). `dimensions` is accepted as a synonym of `fields`.
Querying needs MEASURE(): SELECT `Release`, MEASURE(`Role Coverage`) FROM
workspace.ainpi.practitioner_role_coverage GROUP BY ALL. SELECT * is refused.

COST

Creating a view runs no scan. Each --create run wakes the serverless Small
warehouse (WAREHOUSE_ID in databricks_publish.py, 5-minute auto-stop), roughly
the same as one daily install poll. Queries against practitioner_role_coverage
scan the practitioner and practitioner_role tables for the releases asked
about; filter on Release.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys

import yaml

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
VIEW_DIR = REPO_ROOT / "databricks" / "metric_views"
CATALOG = "workspace"
SCHEMA = "ainpi"


def view_files() -> list[pathlib.Path]:
    return sorted(VIEW_DIR.glob("*.yaml"))


def view_name(path: pathlib.Path) -> str:
    return f"{CATALOG}.{SCHEMA}.{path.stem}"


def load(path: pathlib.Path) -> dict:
    return yaml.safe_load(path.read_text())


def body(path: pathlib.Path) -> str:
    """The YAML as sent: the file without its leading comment block."""
    lines = path.read_text().splitlines()
    while lines and (lines[0].startswith("#") or not lines[0].strip()):
        lines.pop(0)
    return "\n".join(lines) + "\n"


def create_sql(path: pathlib.Path) -> str:
    text = body(path)
    if "$$" in text:
        raise ValueError(f"{path.name}: YAML must not contain $$")
    return (
        f"CREATE OR REPLACE VIEW {view_name(path)}\n"
        f"WITH METRICS\nLANGUAGE YAML\nAS $$\n{text}$$"
    )


def stored_yaml(describe: dict) -> dict | None:
    """Pull the view definition out of DESCRIBE TABLE EXTENDED ... AS JSON."""
    for key in ("view_text", "view_definition"):
        if describe.get(key):
            return yaml.safe_load(describe[key])
    return None


def compare(sent: dict, stored: dict | None) -> list[str]:
    if stored is None:
        return ["the view definition was not found in the DESCRIBE output"]
    problems = []
    for section in ("dimensions", "measures"):
        sent_names = [e.get("name") for e in sent.get(section, [])]
        got = stored.get(section) or stored.get("fields" if section == "dimensions" else section) or []
        got_names = [e.get("name") for e in got]
        missing = [n for n in sent_names if n not in got_names]
        if missing:
            problems.append(f"{section} dropped: {missing}")
    if str(stored.get("version")) != str(sent.get("version")):
        problems.append(f"version {stored.get('version')} != {sent.get('version')}")
    return problems


def run_create(only: str | None) -> int:
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    from databricks_publish import sql  # noqa: E402  (network helper, polls to completion)

    failed = 0
    for path in view_files():
        if only and path.stem != only:
            continue
        r = sql(create_sql(path))
        state = r.get("status", {}).get("state")
        if state != "SUCCEEDED":
            print(f"FAIL {view_name(path)}: {state} {r.get('status', {}).get('error', {}).get('message', '')[:300]}")
            failed += 1
            continue
        d = sql(f"DESCRIBE TABLE EXTENDED {view_name(path)} AS JSON")
        rows = d.get("result", {}).get("data_array") or [[None]]
        describe = json.loads(rows[0][0]) if rows[0][0] else {}
        problems = compare(load(path), stored_yaml(describe))
        if problems:
            print(f"READ-BACK MISMATCH {view_name(path)}: {'; '.join(problems)}")
            failed += 1
        else:
            print(f"ok {view_name(path)}")
    return 1 if failed else 0


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--create", action="store_true", help="create or replace the views (network)")
    ap.add_argument("--only", help="one view, by file stem")
    ap.add_argument("-p", "--profile", help="Databricks CLI profile (sets DATABRICKS_CONFIG_PROFILE)")
    a = ap.parse_args()
    if a.create:
        if a.profile:
            import os
            os.environ["DATABRICKS_CONFIG_PROFILE"] = a.profile
        raise SystemExit(run_create(a.only))
    for path in view_files():
        if a.only and path.stem != a.only:
            continue
        print(create_sql(path))
        print(";\n")


if __name__ == "__main__":
    main()
