"""Who reads the free release archive, how much, and whether anyone is over the line.

The archive is free to read. Since 2026-12-13 it is served from Cloudflare R2,
which charges nothing for egress, so a heavy reader no longer costs egress.
What can still cost money is R2 read operations past the free tier (10 million
Class B a month, then $0.36 per million) and, if the share ever moves off R2,
egress again. This report exists so heavy or careless use is seen before it
costs anything, and so the people behind it can be offered the paid services.

Source: `system.access.audit` (`deltaSharingQueriedTable` events carry the
recipient and `scannedAddFileSize`, the bytes of files the query was handed;
the consumer reads at most that much, and with column pruning usually less),
joined to `system.marketplace.listing_access_events` for the organization
behind a Marketplace recipient. One SQL statement, about one warehouse wake.

    python3 analysis/share_usage.py              # last 7 days, flags, exit 1 if any flag
    python3 analysis/share_usage.py --days 30

Output names organizations and email domains only, never a consumer's email.
Revoking a recipient is a decision for a person; this script never does it.
"""
from __future__ import annotations

import argparse
import sys

# A recipient is flagged when any of these is crossed over the window, scaled
# to 7 days. Chosen 2026-12-13 against the first measured month: the two
# heaviest Marketplace readers took ~2 TB a week each across ~1,400 queries,
# none filtered on release_date, which cost ~$30/month of egress before R2.
FLAG_GB_PER_WEEK = 500
FLAG_QUERIES_PER_DAY = 100
# Files handed out across all recipients in a 30-day month. Each file is read
# with several ranged GETs; at ~10 GETs a file, 800k files is ~8M Class B
# operations, 80% of R2's free monthly 10M.
WARN_FILES_PER_MONTH = 800_000

SQL = """
WITH q AS (
  SELECT request_params.recipient_name AS recipient,
         request_params.recipient_authentication_type AS auth,
         event_date,
         CAST(response.result:scannedAddFileSize AS DOUBLE) AS bytes,
         CAST(response.result:numFilesScannedPostFilter AS BIGINT) AS files,
         response.result:deltaSharingPartitionFilteringAccessed = 'true' AS filtered
  FROM system.access.audit
  WHERE service_name = 'unityCatalog'
    AND action_name = 'deltaSharingQueriedTable'
    AND event_date >= current_date() - {days}
),
who AS (
  SELECT consumer_delta_sharing_recipient_name AS recipient,
         max(coalesce(consumer_company, element_at(split(consumer_email, '@'), 2))) AS org
  FROM system.marketplace.listing_access_events
  WHERE event_type = 'GET_DATA'
  GROUP BY 1
)
SELECT q.recipient, q.auth, coalesce(who.org, '-') AS org,
       count(*) AS queries,
       count(DISTINCT q.event_date) AS active_days,
       round(sum(q.bytes) / 1e9, 1) AS gb,
       coalesce(sum(q.files), 0) AS files,
       sum(CASE WHEN q.filtered THEN 1 ELSE 0 END) AS filtered_queries,
       max(q.event_date) AS last_seen
FROM q LEFT JOIN who ON q.recipient = who.recipient
GROUP BY 1, 2, 3
ORDER BY gb DESC
"""


def flags_for(row: dict, days: int) -> list[str]:
    """Reasons a recipient is over the line, scaled to the window."""
    out = []
    gb_week = row["gb"] * 7 / days
    if gb_week > FLAG_GB_PER_WEEK:
        out.append(f"{gb_week:,.0f} GB/week handed out (limit {FLAG_GB_PER_WEEK})")
    if row["active_days"] and row["queries"] / row["active_days"] > FLAG_QUERIES_PER_DAY:
        out.append(f"{row['queries'] / row['active_days']:,.0f} queries per active day "
                   f"(limit {FLAG_QUERIES_PER_DAY})")
    if row["queries"] >= 50 and row["filtered_queries"] == 0:
        out.append("never filters on release_date, so every query reads every release")
    return out


def month_files_warning(rows: list[dict], days: int) -> str | None:
    files_month = sum(r["files"] for r in rows) * 30 / days
    if files_month > WARN_FILES_PER_MONTH:
        return (f"~{files_month:,.0f} files a month handed out across all recipients, "
                f"near the R2 free read tier (warn at {WARN_FILES_PER_MONTH:,})")
    return None


def parse_rows(data_array: list[list]) -> list[dict]:
    keys = ["recipient", "auth", "org", "queries", "active_days", "gb", "files",
            "filtered_queries", "last_seen"]
    rows = []
    for raw in data_array or []:
        r = dict(zip(keys, raw))
        for k in ("queries", "active_days", "files", "filtered_queries"):
            r[k] = int(r[k] or 0)
        r["gb"] = float(r["gb"] or 0)
        rows.append(r)
    return rows


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=7)
    args = ap.parse_args()
    if not 1 <= args.days <= 90:
        raise SystemExit("--days must be between 1 and 90")

    sys.path.insert(0, __file__.rsplit("/", 1)[0])
    import databricks_publish as d  # noqa: E402  (needs the workspace profile)

    res = d.sql(SQL.format(days=int(args.days)))
    state = res.get("status", {}).get("state")
    if state != "SUCCEEDED":
        raise SystemExit(f"usage query {state}: {res.get('status', {}).get('error', {}).get('message', '')[:300]}")
    rows = parse_rows(res.get("result", {}).get("data_array", []))

    print(f"Archive reads, last {args.days} days")
    print(f"{'recipient':44s} {'org':22s} {'queries':>8s} {'days':>5s} {'GB':>9s} {'files':>8s} {'filtered':>8s}  last")
    flagged = 0
    for r in rows:
        print(f"{r['recipient'][:44]:44s} {str(r['org'])[:22]:22s} {r['queries']:8,d} {r['active_days']:5d} "
              f"{r['gb']:9,.1f} {r['files']:8,d} {r['filtered_queries']:8,d}  {r['last_seen']}")
        for f in flags_for(r, args.days):
            flagged += 1
            print(f"    FLAG {f}")
    warn = month_files_warning(rows, args.days)
    if warn:
        print(f"WARN {warn}")
    if not rows:
        print("no reads in the window")
    return 1 if (flagged or warn) else 0


if __name__ == "__main__":
    sys.exit(main())
