"""ndh-quality command line. CC0 1.0."""
from __future__ import annotations

import argparse
import json
import sys

from ndh_quality.registry import run_release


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
    args = p.parse_args(argv)

    extra = {}
    if args.insurance_plan:
        from ndh_quality.payer_directory import contracts_from_ndjson
        extra = {"payer_contracts": contracts_from_ndjson(args.insurance_plan),
                 "payer_plans_present": True}
    elif args.no_insurance_plan:
        extra = {"payer_contracts": {}, "payer_plans_present": False}
    rows = run_release(args.release_dir, args.previous_dir, extra)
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
