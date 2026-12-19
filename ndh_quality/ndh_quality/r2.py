"""Read the AINPI release archive (Delta tables on Cloudflare R2) with duckdb. CC0 1.0.

The archive holds one Delta table per NDH resource, partitioned by
`release_date`, beside a few derived tables. Table locations are opaque
storage paths, so tables are matched to resources by their column signature,
never by a path or id typed into the code. A resource that matches no table,
or more than one, raises.

`delta_source()` gives the SQL a rule reads in place of `read_parquet(...)`:
`(SELECT * FROM delta_scan('<path>') WHERE release_date = '<release>')`.
duckdb pushes the projection and the partition filter into the scan, so a rule
downloads only the columns it names, for one release.

A release that reads zero rows for a resource raises (`ReleaseMissing`), before
any rule runs. A missing release must never read as an empty result.

Credentials come from the environment and are never written anywhere:
R2_ACCOUNT_ID, R2_BUCKET, R2_RO_ACCESS_KEY_ID, R2_RO_SECRET_ACCESS_KEY. Every
error message that leaves this module passes through `redact()`, because
duckdb's IO errors carry the storage path and host.
"""
from __future__ import annotations

import os
import re
from typing import Iterable, Mapping

ENV_VARS = ("R2_ACCOUNT_ID", "R2_BUCKET", "R2_RO_ACCESS_KEY_ID", "R2_RO_SECRET_ACCESS_KEY")

# Columns that identify each NDH resource table. Each set must be found in
# exactly one table; `resource` and `release_date` are required of all six.
COMMON = frozenset({"resource", "release_date", "_id"})
SIGNATURES: dict[str, frozenset] = {
    "practitioner": COMMON | {"_npi", "_family_name", "_given_name", "_gender"},
    "organization": COMMON | {"_npi", "_name", "_org_type"},
    "practitioner_role": COMMON | {"_practitioner_id", "_org_id", "_specialty_codes", "_location_ids"},
    "organization_affiliation": COMMON | {"_org_id", "_participating_org_id"},
    "location": COMMON | {"_managing_org_id", "_position_lat", "_position_lng"},
    "endpoint": COMMON | {"_connection_type", "_address", "_managing_org_id"},
}
RESOURCES = tuple(SIGNATURES)

_RELEASE_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")


class ArchiveError(RuntimeError):
    """The archive cannot answer: a table is missing, ambiguous or unreadable."""


class ReleaseMissing(ArchiveError):
    """A requested release reads zero rows for a resource."""


def map_tables(table_columns: Mapping[str, Iterable[str]]) -> dict[str, str]:
    """{resource: table path} from {table path: column names}.

    A table matches a resource when it carries every column of the resource's
    signature. Raises ArchiveError naming the resource (never the path) when a
    resource matches zero tables or more than one.
    """
    cols = {path: frozenset(c) for path, c in table_columns.items()}
    out, problems = {}, []
    for res, sig in SIGNATURES.items():
        hits = sorted(p for p, c in cols.items() if sig <= c)
        if len(hits) == 1:
            out[res] = hits[0]
        else:
            problems.append(f"{res} matches {len(hits)} tables")
    if problems:
        raise ArchiveError("archive table mapping failed: " + "; ".join(problems))
    if len(set(out.values())) != len(out):
        raise ArchiveError("archive table mapping failed: one table matched two resources")
    return out


def _quote(s: str) -> str:
    return s.replace("'", "''")


def check_release(release: str) -> str:
    if not _RELEASE_RE.match(release or ""):
        raise ValueError(f"release must be YYYY-MM-DD, got {release!r}")
    return release


def delta_source(path: str, release: str) -> str:
    """SQL for one release of one table. `release_date` is a string partition column."""
    return (f"(SELECT * FROM delta_scan('{_quote(path)}') "
            f"WHERE release_date = '{check_release(release)}')")


def table_root(log_file: str) -> str:
    """Table root from the path of any file in its Delta log."""
    if "/_delta_log/" not in log_file:
        raise ValueError("not a Delta log path")
    return log_file.split("/_delta_log/", 1)[0]


_COMMIT = re.compile(r"/_delta_log/(\d{20})\.json$")


def table_versions(log_files: Iterable[str]) -> dict[str, int]:
    """{table root: newest commit version} from a listing of Delta log files.

    Any log file marks a table, so a table whose version-0 commit was cleaned
    up after a checkpoint is still found. Files that are not commits
    (checkpoints, .crc, _last_checkpoint) count toward finding the table but
    not toward its version; a table with no commit file left reads -1.
    """
    out: dict[str, int] = {}
    for f in log_files:
        root = table_root(f)
        m = _COMMIT.search(f)
        out[root] = max(out.get(root, -1), int(m.group(1)) if m else -1)
    return out


def redact(text: str, env: Mapping[str, str] | None = None) -> str:
    """Replace every credential, bucket and account value in `text`."""
    env = os.environ if env is None else env
    out = str(text)
    for name in ENV_VARS:
        v = env.get(name)
        if v and len(v) >= 4:
            out = out.replace(v, f"<{name}>")
    out = re.sub(r"__unitystorage/[^'\" )]*", "<table>", out)
    # Belt and braces: any R2 host or s3 bucket left after the exact
    # replacements (a value the error text altered, for example) is masked too.
    out = re.sub(r"[A-Za-z0-9_-]+\.r2\.cloudflarestorage\.com", "<R2_ACCOUNT_ID>.r2.cloudflarestorage.com", out)
    out = re.sub(r"s3://[^/\s'\"]+", "s3://<R2_BUCKET>", out)
    out = re.sub(r"(r2\.cloudflarestorage\.com/)[^/\s'\"?]+", r"\1<R2_BUCKET>", out)
    return out


def setup_sql(env: Mapping[str, str] | None = None) -> list[str]:
    """Statements that make R2 readable on one duckdb connection."""
    env = os.environ if env is None else env
    missing = [n for n in ENV_VARS if not env.get(n)]
    if missing:
        raise ArchiveError("R2 source needs environment variables: " + ", ".join(missing))
    return [
        "INSTALL httpfs", "LOAD httpfs", "INSTALL delta", "LOAD delta",
        "CREATE OR REPLACE SECRET ndh_r2 (TYPE S3, "
        f"KEY_ID '{_quote(env['R2_RO_ACCESS_KEY_ID'])}', "
        f"SECRET '{_quote(env['R2_RO_SECRET_ACCESS_KEY'])}', "
        f"ENDPOINT '{_quote(env['R2_ACCOUNT_ID'])}.r2.cloudflarestorage.com', "
        "REGION 'auto', URL_STYLE 'path')",
    ]


NETWORK_MARKERS = ("could not resolve hostname", "http get error", "objectstoreerror",
                   "error performing get", "connection reset", "timed out", "timeout",
                   "http error")


def is_network_error(text: str | None) -> bool:
    """True when an error message reads as a failed network read, which is worth retrying."""
    t = (text or "").lower()
    return any(m in t for m in NETWORK_MARKERS)


def network_setup(timeout_s: int = 120, retries: int = 8, wait_ms: int = 2000) -> list[str]:
    """Longer HTTP timeout and more retries for long scans on a slow link.

    duckdb's defaults (30 s, 3 retries) failed a 2,000 s practitioner scan on
    2026-12-18 with a single HTTP GET error, which made the whole rule an error.
    """
    return [f"SET http_timeout = {int(timeout_s)}", f"SET http_retries = {int(retries)}",
            f"SET http_retry_wait_ms = {int(wait_ms)}"]


def spill_setup(temp_dir: str | None = None) -> list[str]:
    """Let large joins spill to local disk instead of failing on memory."""
    import tempfile

    d = temp_dir or os.path.join(tempfile.gettempdir(), "ndh_quality_spill")
    return [f"SET temp_directory = '{_quote(d)}'", "SET preserve_insertion_order = false"]


class R2Archive:
    """The archive's six resource tables, located by column signature.

    Opens its own engine (`engine`), configured for R2 on every connection.
    extra_setup: further statements run on each connection (e.g. spill_setup()).
    """

    def __init__(self, env: Mapping[str, str] | None = None, extra_setup: Iterable[str] = ()):
        import sqlalchemy
        from sqlalchemy import event
        from sqlalchemy.pool import StaticPool

        self._env = dict(os.environ if env is None else env)
        statements = setup_sql(self._env) + list(extra_setup)
        self.engine = sqlalchemy.create_engine("duckdb:///:memory:", poolclass=StaticPool)

        @event.listens_for(self.engine, "connect")
        def _configure(dbapi_conn, _record):  # pragma: no cover - needs network
            cur = dbapi_conn.cursor()
            for s in statements:
                cur.execute(s)
            cur.close()

        self.versions: dict[str, int] = {}
        self.tables = self._discover()
        self._counts: dict[tuple, int] = {}

    def _sql(self, sql: str) -> list:
        import sqlalchemy
        try:
            with self.engine.connect() as c:
                return list(c.execute(sqlalchemy.text(sql)).fetchall())
        except Exception as exc:  # noqa: BLE001 - re-raised redacted
            raise ArchiveError(self.redact(f"{type(exc).__name__}: {exc}")) from None

    def redact(self, text: str) -> str:
        return redact(text, self._env)

    def reset(self) -> None:
        """Drop the connection; the next use opens a fresh, reconfigured one."""
        self.engine.dispose()

    def _discover(self) -> dict[str, str]:
        bucket = _quote(self._env["R2_BUCKET"])
        logs = [r[0] for r in self._sql(
            f"SELECT file FROM glob('s3://{bucket}/**/_delta_log/*')")]
        versions = table_versions(logs)
        if not versions:
            raise ArchiveError("no Delta tables found in the archive bucket")
        cols = {}
        for root in versions:
            cols[root] = [r[0] for r in self._sql(
                f"DESCRIBE SELECT * FROM delta_scan('{_quote(root)}')")]
        tables = map_tables(cols)
        self.versions = {res: versions[root] for res, root in tables.items()}
        return tables

    def source(self, resource: str, release: str) -> str:
        return delta_source(self.tables[resource], release)

    def sources(self, release: str, resources: Iterable[str] = RESOURCES) -> dict[str, str]:
        return {r: self.source(r, release) for r in resources}

    def count(self, resource: str, release: str) -> int:
        key = (resource, release)
        if key not in self._counts:
            self._counts[key] = int(self._sql(
                f"SELECT count(*) FROM {self.source(resource, release)}")[0][0])
        return self._counts[key]

    def releases(self, resource: str = "endpoint") -> list[str]:
        rows = self._sql(f"SELECT DISTINCT release_date FROM delta_scan('{_quote(self.tables[resource])}') ORDER BY 1")
        return [str(r[0]) for r in rows]

    def require(self, releases: Iterable[str], resources: Iterable[str] = RESOURCES) -> dict:
        """Row counts per (release, resource); raises ReleaseMissing on any zero."""
        out, empty = {}, []
        for rel in releases:
            for res in resources:
                n = self.count(res, rel)
                out.setdefault(rel, {})[res] = n
                if n == 0:
                    empty.append(f"{res} {rel}")
        if empty:
            raise ReleaseMissing("archive holds zero rows for: " + ", ".join(empty))
        return out
