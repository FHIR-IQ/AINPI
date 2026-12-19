"""ndh-quality command line. CC0 1.0."""
from __future__ import annotations

import argparse
import json
import sys

from ndh_quality.registry import run_release


def _plan_settings(path, none_in_release) -> dict:
    if path:
        from ndh_quality.payer_directory import contracts_from_ndjson
        return {"payer_contracts": contracts_from_ndjson(path), "payer_plans_present": True}
    if none_in_release:
        return {"payer_contracts": {}, "payer_plans_present": False}
    return {}


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="ndh-quality")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run every rule over a release directory")
    r.add_argument("--release-dir", required=True)
    r.add_argument("--previous-dir", default=None)
    r.add_argument("--json", action="store_true", help="print rows as a JSON list")
    plans = r.add_mutually_exclusive_group()
    plans.add_argument("--insurance-plan", default=None, metavar="FILE",
                       help="the release's InsurancePlan NDJSON (.ndjson or .ndjson.zst), for the "
                            "contract-ID signal of payer-directory-endpoints")
    plans.add_argument("--no-insurance-plan", action="store_true",
                       help="the release has no InsurancePlan file; the contract-ID signal is empty")
    prev_plans = r.add_mutually_exclusive_group()
    prev_plans.add_argument("--previous-insurance-plan", default=None, metavar="FILE",
                            help="the previous release's InsurancePlan NDJSON, used for its control")
    prev_plans.add_argument("--previous-no-insurance-plan", action="store_true",
                            help="the previous release has no InsurancePlan file")
    args = p.parse_args(argv)

    rows = run_release(args.release_dir, args.previous_dir,
                       _plan_settings(args.insurance_plan, args.no_insurance_plan),
                       _plan_settings(args.previous_insurance_plan, args.previous_no_insurance_plan))
    if args.json:
        print(json.dumps(rows, indent=2, default=str))
    else:
        for row in rows:
            v = "n/a" if row["value"] is None else f"{row['value']:.6f}"
            print(f"{row['status']:<15} {row['severity']:<9} {row['rule_id']:<26} "
                  f"value={v} {row['detail'] or ''}")
    return 1 if any(x["severity"] == "pipeline" and x["status"] != "pass" for x in rows) else 0


if __name__ == "__main__":
    sys.exit(main())
