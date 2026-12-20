"""Audit every paid surface for a spend guardrail. Exit non-zero if one is missing.

WHY THIS EXISTS

Cost controls decay silently. A budget gets deleted, an API gets re-enabled by
a tutorial or an assistant, a cap gets removed in a refactor, a warehouse gets
resized. Nothing fails, nothing alerts, and the first signal is a bill.

On 2026-08-23 this project had six billable Google Maps Platform APIs enabled
(Static Maps, Roads, Routes, Street View twice, Time Zone) against a written
policy that the whole family stays off, and nothing had noticed. That is the
failure mode this guards.

Checks are read-only. Run it by hand, in CI, or on a schedule:

    python analysis/guardrails_audit.py
    python analysis/guardrails_audit.py --json
"""
from __future__ import annotations

import argparse
import os
import json
import time
import pathlib
import subprocess
import sys

REPO = pathlib.Path(__file__).resolve().parent.parent
GCP_PROJECT = "thematic-fort-453901-t7"
GCP_PROJECT_NUMBER = "959144392292"
KILL_SERVICE = "disable-billing-on-budget"
KILL_REGION = "us-central1"
KILL_SA = "kill-billing-sa@thematic-fort-453901-t7.iam.gserviceaccount.com"
WAREHOUSE_ID = "b5bb83df437b78af"

# The Maps Platform family. Billable, none of it used by this project, and the
# geo search was deliberately built on the directory's own coordinates plus
# Census centroids so that none of it is ever needed.
MAPS_PATTERNS = (
    "maps", "places", "geocod", "roads", "routes", "street",
    "timezone", "elevation", "distance", "navigation",
)

# Warehouse settings that keep idle and runaway cost bounded.
MAX_AUTO_STOP_MINS = 1  # lowered from 5 on 2026-12-13: every wake was billing ~4 idle minutes
MAX_CLUSTERS = 2


class Result:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def add(self, surface: str, check: str, ok: bool | None, detail: str) -> None:
        self.rows.append({"surface": surface, "check": check, "ok": ok, "detail": detail})

    @property
    def failed(self) -> list[dict]:
        return [r for r in self.rows if r["ok"] is False]

    @property
    def unknown(self) -> list[dict]:
        return [r for r in self.rows if r["ok"] is None]


def run(args: list[str], timeout: int = 90) -> tuple[int, str]:
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout
    except (subprocess.TimeoutExpired, FileNotFoundError) as e:
        return 1, str(e)


# The Databricks account ID is not a secret, but the public repo does not
# carry it: set DATABRICKS_ACCOUNT_ID (the value is in the gitignored
# CLAUDE.local.md).
ACCOUNT_ID = os.environ.get("DATABRICKS_ACCOUNT_ID", "<databricks-account-id>")


def _account_profile() -> str | None:
    """Name of a configured profile pointed at the account console, if any.

    Account APIs authenticate against accounts.cloud.databricks.com, not the
    workspace host, so the default profile cannot read a budget. Discovered
    rather than hardcoded because the profile name is whatever was typed at the
    login prompt.
    """
    rc, out = run(["databricks", "auth", "profiles", "-o", "json"])
    if rc != 0:
        return None
    try:
        profiles = json.loads(out or "{}").get("profiles") or []
    except json.JSONDecodeError:
        return None
    for p in profiles:
        if "accounts." in (p.get("host") or "") and p.get("valid"):
            return p.get("name")
    return None


def check_gcp(r: Result) -> None:
    # --billing-project is load-bearing. Without it gcloud attributes the call
    # to whatever `gcloud config get project` happens to hold, which on a
    # machine that works across several projects is routinely not this one. It
    # then fails with "API not enabled on project <unrelated>", the audit
    # reported "could not query budgets (auth?)", and the budget looked
    # unverifiable while being perfectly intact. Caught 2026-09-09 when the
    # active project was an unrelated one.
    rc, out = run(["gcloud", "billing", "budgets", "list",
                   "--billing-account", _billing_account(),
                   "--billing-project", GCP_PROJECT, "--format", "json"])
    if rc != 0:
        r.add("GCP", "budget exists", None,
              f"could not query budgets: {out.strip()[:160]}")
    else:
        try:
            budgets = json.loads(out or "[]")
        except json.JSONDecodeError:
            budgets = []
        r.add("GCP", "budget exists", bool(budgets),
              f"{len(budgets)} budget(s): " + ", ".join(
                  b.get("displayName", "?") for b in budgets) if budgets
              else "NO BUDGET. A project with no budget has no ceiling.")
        # A budget with no project filter counts every project on the billing
        # account. Until 2026-12-13 this one spanned five projects, so once the
        # kill switch worked, spend in an unrelated project could have disabled
        # AINPI billing. It must be scoped to this project and nothing else.
        if budgets:
            scoped = [b for b in budgets
                      if (b.get("budgetFilter") or {}).get("projects") == [f"projects/{GCP_PROJECT_NUMBER}"]]
            r.add("GCP", "budget scoped to AINPI", bool(scoped),
                  "budget filtered to this project only" if scoped
                  else "no budget is filtered to this project alone; an unscoped "
                       "budget counts every project on the billing account")

    rc, out = run(["gcloud", "functions", "list", "--project", GCP_PROJECT, "--format", "json"])
    if rc != 0:
        # An unreadable list is not an absent function. The CI service
        # account cannot list functions, and reporting that as "missing"
        # failed every run while the function was ACTIVE.
        r.add("GCP", "kill-billing function", None,
              f"could not list functions: {out.strip()[:160]}")
    else:
        fns = json.loads(out or "[]")
        killer = [f for f in fns if "disable-billing" in (f.get("name") or "")]
        active = killer and killer[0].get("state") == "ACTIVE"
        r.add("GCP", "kill-billing function", bool(active),
              "disable-billing-on-budget ACTIVE" if active
              else "the auto-disable function is missing or not ACTIVE")

    # ACTIVE is not working. From at least 2026-11 to 2026-12-13 the Cloud Run
    # service behind the function had an empty IAM policy, every budget push
    # got a 403, and this audit reported green because it only read the state.
    rc, out = run(["gcloud", "run", "services", "get-iam-policy", KILL_SERVICE,
                   "--region", KILL_REGION, "--project", GCP_PROJECT, "--format", "json"])
    if rc != 0:
        r.add("GCP", "kill switch can be invoked", None,
              f"could not read the service IAM policy: {out.strip()[:160]}")
    else:
        try:
            policy = json.loads(out or "{}")
        except json.JSONDecodeError:
            policy = {}
        want = f"serviceAccount:{KILL_SA}"
        ok = any(b.get("role") == "roles/run.invoker" and want in b.get("members", [])
                 for b in policy.get("bindings", []))
        r.add("GCP", "kill switch can be invoked", ok,
              f"{KILL_SA} holds run.invoker" if ok
              else f"{KILL_SA} cannot invoke {KILL_SERVICE}: budget pushes get 403 "
                   "and billing is never disabled")

    rc, out = run(["gcloud", "services", "list", "--enabled",
                   "--project", GCP_PROJECT, "--format", "value(config.name)"])
    if rc != 0:
        r.add("GCP", "Maps APIs disabled", None, "could not list services")
    else:
        enabled = [s for s in out.split()
                   if any(p in s.lower() for p in MAPS_PATTERNS)]
        r.add("GCP", "Maps APIs disabled", not enabled,
              "whole Maps Platform family is off" if not enabled
              else "BILLABLE AND ENABLED: " + ", ".join(enabled))


def _billing_account() -> str:
    rc, out = run(["gcloud", "billing", "projects", "describe", GCP_PROJECT,
                   "--format", "value(billingAccountName)"])
    return (out or "").strip().replace("billingAccounts/", "") if rc == 0 else ""


def check_databricks(r: Result) -> None:
    rc, out = run(["databricks", "warehouses", "get", WAREHOUSE_ID])
    if rc != 0:
        r.add("Databricks", "warehouse reachable", None, "could not read warehouse")
        return
    w = json.loads(out)
    stop = w.get("auto_stop_mins")
    r.add("Databricks", "warehouse auto-stop", isinstance(stop, int) and 0 < stop <= MAX_AUTO_STOP_MINS,
          f"auto_stop_mins={stop} (idle compute is the main avoidable cost)")
    mx = w.get("max_num_clusters")
    r.add("Databricks", "no scale-out blowout", isinstance(mx, int) and mx <= MAX_CLUSTERS,
          f"max_num_clusters={mx}")
    # Informational, never a failure. A warehouse running during real work is
    # normal, and failing CI for it would train people to ignore this report.
    # The guardrail is that auto-stop exists, which is checked above.
    state = w.get("state")
    r.add("Databricks", "warehouse state", None,
          f"{state}" + (" (bills until auto-stop; fine if you are working)"
                        if state == "RUNNING" else ""))

    # The only surface here with no hard spend ceiling. Warehouse config bounds
    # idle burn; it does not cap total spend. The budget lives at account level,
    # and account APIs need auth against accounts.cloud.databricks.com rather
    # than the workspace host, so a workspace token reports "?" not "FAIL".
    prof = _account_profile()
    rc, out = run(["databricks", "account", "budgets", "list"]
                  + (["-p", prof] if prof else []))
    if rc != 0:
        r.add("Databricks", "account budget", None,
              "no account-level profile configured, so the budget cannot be read. "
              "Run: databricks auth login --host https://accounts.cloud.databricks.com "
              f"--account-id {ACCOUNT_ID}")
    else:
        try:
            budgets = json.loads(out or "[]")
        except json.JSONDecodeError:
            budgets = []
        # A budget scoped to a product tag looks like coverage and is not. The
        # first one created here filtered to databricks-product IN (genie),
        # which excluded the SQL warehouse, i.e. everything this project runs.
        unfiltered = [b for b in budgets if not (b.get("filter") or {}).get("tags")]
        names = ", ".join(b.get("display_name", "?") for b in unfiltered)
        r.add("Databricks", "account budget", bool(unfiltered),
              f"{len(unfiltered)} covering all spend ({names})"
              + (f"; {len(budgets) - len(unfiltered)} filtered to a product tag"
                 if len(budgets) > len(unfiltered) else "")
              if unfiltered
              else f"{len(budgets)} budget(s) but every one is filtered to a "
                   f"product tag, so total spend is uncapped.")

    # Recipient tokens expire, and nothing else says so: ainpi-public lapsed on
    # 2026-11-21 and the open-sharing link was dead for three weeks before
    # anyone looked. `recipients list` omits tokens, so read each one.
    rc, out = run(["databricks", "recipients", "list", "-o", "json"])
    if rc != 0:
        r.add("Databricks", "recipient tokens", None, "recipients list failed")
        return
    try:
        recips = json.loads(out[out.index("["):] if "[" in out else "[]")
    except json.JSONDecodeError:
        recips = []
    details = []
    for x in recips:
        if x.get("authentication_type") != "TOKEN":
            continue  # Databricks-to-Databricks and Marketplace recipients carry no bearer token
        rc, got = run(["databricks", "recipients", "get", x["name"], "-o", "json"])
        if rc == 0 and "{" in got:
            try:
                details.append(json.loads(got[got.index("{"):]))
            except json.JSONDecodeError:
                pass
    ok, detail = recipient_token_status(details, int(time.time() * 1000))
    r.add("Databricks", "recipient tokens", ok, detail)


TOKEN_WARN_DAYS = 14


def recipient_token_status(recipients: list[dict], now_ms: int,
                           warn_days: int = TOKEN_WARN_DAYS) -> tuple[bool, str]:
    """Fail when an open-sharing recipient's newest token is expired or close.

    An expired token drops out of `tokens`, so a TOKEN recipient with no token
    left is expired, not tokenless. The newest expiry counts, because a
    rotation leaves the old token in place until it lapses.
    """
    horizon = now_ms + warn_days * 86_400_000
    bad, good = [], []
    for rec in recipients:
        name = rec.get("name", "?")
        exps = [t["expiration_time"] for t in rec.get("tokens") or [] if t.get("expiration_time")]
        newest = max(exps) if exps else None
        if newest is None or newest <= now_ms:
            bad.append(f"{name} expired")
        elif newest <= horizon:
            bad.append(f"{name} expires in {(newest - now_ms) // 86_400_000} day(s)")
        else:
            good.append(name)
    if bad:
        return False, ("; ".join(bad) + ". Rotate with `databricks recipients rotate-token <name>`, "
                       "or delete the recipient if its access has ended.")
    return True, f"{len(good)} open-sharing recipient(s), none expiring within {warn_days} days"


def check_repo(r: Result) -> None:
    """Cost controls that live in code rather than in a console."""
    bq = REPO / "frontend" / "src" / "lib" / "bigquery.ts"
    txt = bq.read_text() if bq.exists() else ""
    r.add("BigQuery", "per-query byte cap", "maximumBytesBilled" in txt,
          "cap injected at the client so no call site can bypass it"
          if "maximumBytesBilled" in txt else "DEFAULT_MAX_BYTES_BILLED not wired in")

    cohorts = REPO / "analysis" / "claims_sources" / "_cohorts.py"
    r.add("BigQuery", "python query cap", cohorts.exists() and "maximum_bytes_billed" in cohorts.read_text(),
          "bq_job_config() sets maximum_bytes_billed")

    rl = REPO / "frontend" / "src" / "lib" / "rate-limit.ts"
    txt = rl.read_text() if rl.exists() else ""
    r.add("App", "rate limiting present", "DAILY_BREAKER_UNITS" in txt,
          "cost-unit limiter with a daily breaker" if "DAILY_BREAKER_UNITS" in txt
          else "rate-limit module missing")

    scan = REPO / ".github" / "scripts" / "scan-anti-patterns.sh"
    txt = scan.read_text() if scan.exists() else ""
    r.add("CI", "anti-pattern scanner", "enforceRateLimit" in txt,
          "CI fails a billable route that skips enforceRateLimit()")

    npi = REPO / "frontend" / "src" / "app" / "npi" / "[npi]" / "page.tsx"
    txt = npi.read_text() if npi.exists() else ""
    r.add("App", "/npi has no live BQ fallback", "dynamicParams = false" in txt,
          "force-static with dynamicParams=false; a crawled route cannot hit BigQuery")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()

    r = Result()
    check_gcp(r)
    check_databricks(r)
    check_repo(r)

    if a.json:
        print(json.dumps(r.rows, indent=2))
    else:
        surface = None
        for row in r.rows:
            if row["surface"] != surface:
                surface = row["surface"]
                print(f"\n{surface}")
            mark = {True: "ok  ", False: "FAIL", None: "?   "}[row["ok"]]
            print(f"  [{mark}] {row['check']:26s} {row['detail']}")
        print()
        if r.failed:
            print(f"{len(r.failed)} guardrail(s) missing:")
            for row in r.failed:
                print(f"  - {row['surface']}: {row['check']}")
        if r.unknown:
            print(f"{len(r.unknown)} check(s) could not run (usually auth).")
        if not r.failed:
            print("All checkable guardrails are in place.")

    sys.exit(1 if r.failed else 0)


if __name__ == "__main__":
    main()
