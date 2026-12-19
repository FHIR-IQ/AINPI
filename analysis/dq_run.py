"""Run the ndh_quality rules on local NDH releases and merge the rows into
frontend/public/api/v1/dq-results.json.

The file is append-safe. Rows are keyed on (release_date, rule_id,
rule_version) and merged into what is already committed, never regenerated,
so a release this run did not touch keeps its rows byte for byte. When a rule
is re-run against an input that has changed (different row counts, byte size
or export sha), the old row is kept and marked superseded rather than
overwritten, the same pattern as `restated` in measures.json.

Run (owner-run, after export_parquet.py; needs duckdb via ndh_quality/.venv):
    ndh_quality/.venv/bin/python analysis/dq_run.py --release 2026-10-07

Or read the release archive on Cloudflare R2 directly (no local files, no
warehouse, $0: R2 has no egress fee). Load only the read-only R2 variables:
    eval "$(grep -E '^R2_(ACCOUNT_ID|RO_[A-Z_]+|BUCKET)=' .env.production | sed 's/^/export /')"
    ndh_quality/.venv/bin/python analysis/dq_run.py --source r2 --release 2026-12-10 \
        --insurance-plan 2026-12-10=<path>/05-InsurancePlan.ndjson.zst
With --source r2 the releases come from the archive itself, each release's
previous one is the archive's earlier release, and every requested and
previous release must read nonzero rows for every resource before anything
runs. payer-directory-endpoints needs the release's InsurancePlan file for its
contract-ID signal (--insurance-plan); without it the row is an error, never a
count missing that signal. 2026-05-08 had no InsurancePlan file.

Exit codes: 0 clean, 1 if a `pipeline` row for a requested release is not
`pass`, or an input is a macOS iCloud placeholder. Results are written before
the pipeline exit, so a failure is published, not withheld.

ndh_quality is imported only inside main(): CI runs analysis/tests without
duckdb, and everything tested there is pure.
"""
from __future__ import annotations

import argparse
import copy
import json
import os
import pathlib
import subprocess
import sys
from datetime import datetime, timezone

import pyarrow.parquet as pq

ROOT = pathlib.Path(__file__).resolve().parent.parent
PARQUET_ROOT = ROOT / "frontend" / "data" / "parquet-export"
RESULTS = ROOT / "frontend" / "public" / "api" / "v1" / "dq-results.json"
MEASURES = ROOT / "frontend" / "public" / "api" / "v1" / "measures.json"

SCHEMA_VERSION = 1
SF_DATALESS = 0x40000000

# Releases the warehouse still holds, oldest first. 2026-04-09 is retired and
# is never a "previous" release.
RUN_RELEASES = ("2026-05-08", "2026-08-20", "2026-10-07")

# Every resource any registered rule reads. Used to check for placeholders
# before ndh_quality is imported; the registry re-checks its own inputs.
RUNNER_RESOURCES = ("endpoint", "organization", "practitioner", "practitioner_role")

# Which measures.json definition_version each rule's measure implements. A
# rule is only compared with a point written under the same definition;
# otherwise the pair is `definition_mismatch`, not true or false.
PAIRED_MEASURE_DEFINITION = {
    "endpoint-org-linkage": 1,
    "npi-validation-failures": 1,
    "ssn-exposures": 1,
    "practitioner-phone-reachability": 1,
    "organization-coded-type": 1,
    "role-specialty-agreement": 2,
    "payer-directory-endpoints": 1,
}

# Releases whose export carried no InsurancePlan file at all (six files, before
# the 2026-08-20 layout added HealthcareService and InsurancePlan). For these
# the contract-ID signal is empty by construction, not unmeasured.
RELEASES_WITHOUT_INSURANCE_PLAN = frozenset({"2026-05-08"})


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def assert_local(paths) -> None:
    """Stop, naming the file, on an iCloud placeholder. Must run before any read."""
    for p in paths:
        flags = getattr(os.stat(p), "st_flags", 0)
        if flags & SF_DATALESS:
            raise RuntimeError(f"{p} is dataless (not downloaded locally); materialize it first")


def input_fingerprint(release_dir, resources: list[str]) -> dict:
    """Row count (parquet footer, no scan) and byte size per input, plus the export sha."""
    release_dir = pathlib.Path(release_dir)
    paths = {r: release_dir / f"{r}.parquet" for r in resources}
    assert_local([p for p in paths.values() if p.exists()])
    fp: dict = {}
    for res, path in paths.items():
        if not path.exists():
            fp[res] = None
            continue
        fp[res] = {"rows": pq.ParquetFile(path).metadata.num_rows,
                   "bytes": os.stat(path).st_size}
    sha = None
    meta = release_dir / "_export.json"
    if meta.exists():
        try:
            j = json.loads(meta.read_text())
            sha = j.get("export_sha") or j.get("git_sha")
        except (OSError, ValueError):
            sha = None
    fp["export_sha"] = sha
    return fp


def _key(r: dict) -> tuple:
    return (r["release_date"], r["rule_id"], r["rule_version"])


def merge_results(existing: dict, new_rows: list[dict]) -> dict:
    """Merge new rows into an existing results document. Pure; inputs untouched."""
    rows = [copy.deepcopy(r) for r in existing.get("rows", [])]
    for new in new_rows:
        new = copy.deepcopy(new)
        keep = []
        for old in rows:
            if _key(old) != _key(new) or old.get("superseded_by"):
                keep.append(old)
                continue
            if old.get("input_fingerprint") != new.get("input_fingerprint"):
                old["superseded_by"] = f"{new['rule_version']}@{new['run_at']}"
                keep.append(old)
            # same key and same fingerprint: the old row is replaced
        keep.append(new)
        rows = keep
    rows.sort(key=lambda r: (r["release_date"], r["rule_id"], r["rule_version"],
                             0 if r.get("superseded_by") else 1, r.get("run_at") or ""))
    stamps = [r["run_at"] for r in new_rows if r.get("run_at")]
    generated = max(stamps) if stamps else existing.get("generated_at") or utc_now()
    return {"schema_version": SCHEMA_VERSION, "generated_at": generated, "rows": rows}


def _point(measure: dict, release: str) -> dict | None:
    for pt in measure.get("series", []):
        if pt.get("release") == release:
            return pt
    return None


def pair_measure(row: dict, measures: dict) -> dict:
    """Compare a rule row with the published measure point for the same release."""
    slug = row.get("measure")
    out = {"measure_value": None, "measure_agrees": "not_paired"}
    if slug not in PAIRED_MEASURE_DEFINITION:
        return out
    measure = next((m for m in measures.get("measures", []) if m.get("slug") == slug), None)
    pt = _point(measure, row["release_date"]) if measure else None
    if pt is None:
        out["measure_agrees"] = "no_point"
        return out
    out["measure_value"] = pt.get("value")
    if pt.get("definition_version") != PAIRED_MEASURE_DEFINITION[slug]:
        out["measure_agrees"] = "definition_mismatch"
        return out
    num, den = row.get("numerator"), row.get("denominator")
    if num is None or den is None:
        out["measure_agrees"] = "not_paired"
        return out
    if slug == "npi-validation-failures":
        # The rule counts valid NPIs; the measure is a failure share.
        agree = (den - num) == pt.get("numerator") and den == pt.get("denominator")
    else:
        agree = num == pt.get("numerator") and den == pt.get("denominator")
    out["measure_agrees"] = "true" if agree else "false"
    return out


def r2_fingerprint(counts: dict, resources) -> dict:
    """Input fingerprint for an archive read: row counts per resource, no paths."""
    fp = {"source": "r2-delta"}
    for r in resources:
        fp[r] = {"rows": counts.get(r)}
    return fp


def payer_settings(release: str, plan_files: dict, read_contracts=None) -> dict:
    """settings for payer-directory-endpoints: contracts known, known empty, or unknown."""
    if release in plan_files:
        if read_contracts is None:
            sys.path.insert(0, str(ROOT / "ndh_quality"))
            from ndh_quality.payer_directory import contracts_from_ndjson as read_contracts
        return {"payer_contracts": read_contracts(plan_files[release]), "payer_plans_present": True}
    if release in RELEASES_WITHOUT_INSURANCE_PLAN:
        return {"payer_contracts": {}, "payer_plans_present": False}
    return {}


def parse_plan_files(values) -> dict:
    out = {}
    for v in values or []:
        rel, sep, path = v.partition("=")
        if not sep or not path:
            raise ValueError(f"--insurance-plan wants RELEASE=PATH, got {v!r}")
        out[rel] = path
    return out


def r2_plan(releases, archive_releases, no_previous: bool) -> list[tuple]:
    """(release, previous release or None) per requested release, oldest first."""
    unknown = [r for r in releases if r not in archive_releases]
    if unknown:
        raise ValueError("not in the archive: " + ", ".join(sorted(unknown)))
    plan = []
    for rel in sorted(set(releases)):
        earlier = [r for r in archive_releases if r < rel]
        plan.append((rel, None if no_previous or not earlier else earlier[-1]))
    return plan


def previous_controls_from(rows) -> dict:
    """{(release, rule_id, rule_version): control_count} from live (not superseded) rows."""
    out = {}
    for r in rows:
        if r.get("superseded_by") or r.get("status") == "error":
            continue
        out[(r["release_date"], r["rule_id"], r["rule_version"])] = r.get("control_count")
    return out


def previous_release(release: str, root=None) -> str | None:
    root = pathlib.Path(root or PARQUET_ROOT)
    earlier = [r for r in RUN_RELEASES if r < release and (root / r).is_dir()]
    return earlier[-1] if earlier else None


def plan_releases(releases, no_previous: bool, root=None) -> list[tuple]:
    """(release, release_dir, previous_dir or None) per requested release.

    no_previous skips the previous-release lookup entirely: control_previous is
    then null and the field control applies the non-zero test only.
    """
    root = pathlib.Path(root or PARQUET_ROOT)
    plan = []
    for rel in releases:
        prev = None if no_previous else previous_release(rel, root)
        plan.append((rel, root / rel, root / prev if prev else None))
    return plan


def missing_inputs(plan) -> list[str]:
    """Release directories, and their runner files, that do not exist.

    Checked before ndh_quality is imported so a typo'd or deleted release can
    never write error rows over good ones.
    """
    missing = []
    for rel, rdir, _ in plan:
        if not rdir.is_dir():
            missing.append(f"release directory {rdir}")
            continue
        missing += [str(rdir / f"{r}.parquet") for r in RUNNER_RESOURCES
                    if not (rdir / f"{r}.parquet").exists()]
    return missing


def _git_sha() -> str | None:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, check=True,
                              capture_output=True, text=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def write_results(new_rows: list[dict], label: str) -> int:
    existing = json.loads(RESULTS.read_text()) if RESULTS.exists() else {"rows": []}
    out = merge_results(existing, new_rows)
    RESULTS.write_text(json.dumps(out, indent=2, sort_keys=False) + "\n")
    print(f"dq_run: wrote {len(new_rows)} rows for {label} to {RESULTS}")
    failed = [r for r in new_rows if r["severity"] == "pipeline" and r["status"] != "pass"]
    for r in failed:
        print(f"dq_run: pipeline rule {r['rule_id']} {r['release_date']}: {r['status']}",
              file=sys.stderr)
    return 1 if failed else 0


NETWORK_RETRIES, NETWORK_WAIT_S = 5, 60


def network_failures(rows: list[dict], is_network_error) -> set[str]:
    """Rule ids whose row is an error that reads as a failed network read. Pure."""
    return {r["rule_id"] for r in rows if r.get("status") == "error"
            and is_network_error(r.get("detail"))}


def replace_rows(rows: list[dict], again: list[dict]) -> list[dict]:
    """rows with each rule's row swapped for its row in again, order kept. Pure."""
    by_id = {r["rule_id"]: r for r in again}
    return [by_id.get(r["rule_id"], r) for r in rows]


def main_r2(args, plan_files: dict) -> int:
    """Run every rule on archive releases read from R2. Nothing is written on a refusal."""
    import time

    import duckdb  # noqa: E402
    sys.path.insert(0, str(ROOT / "ndh_quality"))
    from ndh_quality import r2  # noqa: E402
    from ndh_quality.registry import all_rules, run_rules  # noqa: E402

    try:
        archive = r2.R2Archive(extra_setup=r2.spill_setup() + r2.network_setup())
        archive_releases = archive.releases()
        plan = r2_plan(args.release, archive_releases, args.no_previous)
        needed = sorted({x for rel, prev in plan for x in (rel, prev) if x})
        counts = archive.require(needed)
    except (r2.ArchiveError, ValueError) as exc:
        print(f"dq_run: refusing to run, nothing written. {exc}", file=sys.stderr)
        return 1

    rules = [r for r in all_rules() if not args.rule or r.rule_id in args.rule]
    unknown = set(args.rule or ()) - {r.rule_id for r in all_rules()}
    if unknown:
        print(f"dq_run: unknown rule(s): {', '.join(sorted(unknown))}", file=sys.stderr)
        return 1
    resources = sorted({res for r in all_rules() for res in r.resources})
    measures = json.loads(MEASURES.read_text()) if MEASURES.exists() else {"measures": []}
    existing = json.loads(RESULTS.read_text()) if RESULTS.exists() else {"rows": []}
    known = previous_controls_from(existing.get("rows", []))
    engine, sha, run_at = f"duckdb {duckdb.__version__}", _git_sha(), utc_now()

    new_rows: list[dict] = []
    for rel, prev in plan:
        try:
            payer = payer_settings(rel, plan_files)
        except (OSError, ValueError) as exc:
            print(f"dq_run: {exc}", file=sys.stderr)
            return 1
        settings = {"sources": archive.sources(rel), **payer}
        prev_settings = None
        prev_controls = None
        if prev:
            prev_controls = {r.rule_id: known[(prev, r.rule_id, r.rule_version)]
                             for r in rules if (prev, r.rule_id, r.rule_version) in known}
            prev_settings = {"sources": archive.sources(prev), **payer_settings(prev, plan_files)}
        t0 = time.time()
        rows = run_rules(archive.engine, settings, prev_settings, prev_controls,
                         rules=rules, redact=archive.redact, reset=archive.reset)
        for attempt in range(1, NETWORK_RETRIES + 1):
            failed = network_failures(rows, r2.is_network_error)
            if not failed:
                break
            print(f"dq_run: {rel}: {len(failed)} rule(s) failed on the network, "
                  f"retry {attempt} in {NETWORK_WAIT_S}s", flush=True)
            time.sleep(NETWORK_WAIT_S)
            archive.reset()
            again = run_rules(archive.engine, settings, prev_settings, prev_controls,
                              rules=[r for r in rules if r.rule_id in failed],
                              redact=archive.redact, reset=archive.reset)
            rows = replace_rows(rows, again)
        fp = r2_fingerprint(counts[rel], resources)
        for r in rows:
            r.update({"release_date": rel, "input_fingerprint": fp, "engine": engine,
                      "git_sha": sha, "run_at": run_at, "superseded_by": None})
            r.update(pair_measure(r, measures))
            if r["status"] != "error":
                known[(rel, r["rule_id"], r["rule_version"])] = r.get("control_count")
            print(f"  {rel} {r['rule_id']:<32} {r['status']:<15} "
                  f"{r['numerator']}/{r['denominator']} agrees={r['measure_agrees']}", flush=True)
            if r["status"] == "error":
                print(f"    {r['detail']}", flush=True)
        print(f"dq_run: {rel} done in {time.time() - t0:.0f}s", flush=True)
        new_rows += rows
    return write_results(new_rows, ", ".join(rel for rel, _ in plan))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--release", action="append", required=True, metavar="YYYY-MM-DD")
    ap.add_argument("--no-previous", action="store_true",
                    help="do not use an earlier release; control_previous is null and the "
                         "field control applies the non-zero test only")
    ap.add_argument("--rule", action="append", default=None, metavar="RULE_ID",
                    help="with --source r2, run only these rules (repeatable); rows for "
                         "other rules are left as they are")
    ap.add_argument("--source", choices=("parquet", "r2"), default="parquet",
                    help="parquet: local export directories (default). r2: the release "
                         "archive's Delta tables on Cloudflare R2, read-only key from env")
    ap.add_argument("--insurance-plan", action="append", default=[], metavar="RELEASE=PATH",
                    help="the release's InsurancePlan NDJSON(.zst), for the contract-ID "
                         "signal of payer-directory-endpoints")
    args = ap.parse_args(argv)
    try:
        plan_files = parse_plan_files(args.insurance_plan)
    except ValueError as exc:
        print(f"dq_run: {exc}", file=sys.stderr)
        return 2
    if args.source == "r2":
        return main_r2(args, plan_files)
    if args.rule:
        print("dq_run: --rule is supported with --source r2 only", file=sys.stderr)
        return 2

    plan = plan_releases(args.release, args.no_previous, PARQUET_ROOT)
    missing = missing_inputs(plan)
    if missing:
        print("dq_run: refusing to run, nothing written. Missing: " + ", ".join(missing),
              file=sys.stderr)
        return 1
    try:
        for _, rdir, pdir in plan:
            for d in (rdir, pdir):
                if d is not None:
                    assert_local([d / f"{r}.parquet" for r in RUNNER_RESOURCES
                                  if (d / f"{r}.parquet").exists()])
    except RuntimeError as exc:
        print(f"dq_run: {exc}", file=sys.stderr)
        return 1

    import duckdb  # noqa: E402
    sys.path.insert(0, str(ROOT / "ndh_quality"))
    from ndh_quality.registry import all_rules, run_release  # noqa: E402

    resources = sorted({res for r in all_rules() for res in r.resources})
    measures = json.loads(MEASURES.read_text()) if MEASURES.exists() else {"measures": []}
    engine, sha, run_at = f"duckdb {duckdb.__version__}", _git_sha(), utc_now()

    new_rows: list[dict] = []
    for rel, rdir, pdir in plan:
        try:
            fp = input_fingerprint(rdir, resources)
            rows = run_release(rdir, pdir, payer_settings(rel, plan_files))
        except RuntimeError as exc:
            print(f"dq_run: {exc}", file=sys.stderr)
            return 1
        for r in rows:
            r.update({"release_date": rel, "input_fingerprint": fp, "engine": engine,
                      "git_sha": sha, "run_at": run_at, "superseded_by": None})
            r.update(pair_measure(r, measures))
            new_rows.append(r)

    return write_results(new_rows, ", ".join(args.release))


if __name__ == "__main__":
    sys.exit(main())
