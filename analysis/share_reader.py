"""Read shared-table column comments as an open Delta Sharing recipient.

Uses curl, not urllib: local TLS interception breaks Python's TLS stack. The
bearer token is passed to curl on stdin through --config, so it never appears
in argv, an exception message or a repr.
"""
from __future__ import annotations

import json
import subprocess

TRUNC = 80
_MARK = "\n__HTTP__"


def parse_field_comments(ndjson_text: str) -> dict[str, str | None]:
    """Column -> comment (None when absent) from a metadata response body."""
    for line in ndjson_text.splitlines():
        line = line.strip()
        if not line:
            continue
        meta = json.loads(line).get("metaData")
        if not meta:
            continue
        schema = meta.get("schemaString") or (meta.get("deltaMetadata") or {}).get("schemaString")
        if schema is None:
            raise ValueError("metaData line carries no schemaString")
        fields = json.loads(schema).get("fields", [])
        return {f["name"]: (f.get("metadata") or {}).get("comment") for f in fields}
    raise ValueError("no metaData line in response")


def _load_profile(path: str) -> tuple[str, str]:
    with open(path) as fh:
        prof = json.load(fh)
    return prof["endpoint"].rstrip("/"), prof["bearerToken"]


def table_field_comments(
    profile_path: str, table: str, share: str = "ainpi-ndh-archive", schema: str = "ainpi"
) -> dict[str, str | None]:
    endpoint, token = _load_profile(profile_path)
    url = f"{endpoint}/shares/{share}/schemas/{schema}/tables/{table}/metadata"
    # The shared tables carry deletion vectors, and without readerfeatures the
    # server answers 400 DS_UNSUPPORTED_DELTA_TABLE_FEATURES.
    cfg = (
        f'header = "Authorization: Bearer {token}"\n'
        'header = "delta-sharing-capabilities: responseformat=delta;readerfeatures=deletionvectors"\n'
    )
    argv = ["curl", "-sS", "--max-time", "60", "--config", "-", "-w", _MARK + "%{http_code}", url]
    proc = subprocess.run(argv, input=cfg, capture_output=True, text=True)
    out = proc.stdout or ""
    body, _, status = out.rpartition(_MARK)
    if proc.returncode != 0 or status != "200":
        raise RuntimeError(f"share metadata read failed for table {table}: HTTP {status or 'none'}")
    return parse_field_comments(body)


def _cut(s: str | None) -> str:
    s = "" if s is None else s
    return s if len(s) <= TRUNC else s[:TRUNC] + "..."


def compare_comments(live: dict[str, str | None], want: dict[str, str]) -> list[str]:
    probs: list[str] = []
    for col, text in want.items():
        if col not in live:
            probs.append(f"{col}: missing from the share")
        elif live[col] != text:
            probs.append(f"{col}: live {_cut(live[col])!r} != want {_cut(text)!r}")
    for col, text in live.items():
        if col not in want:
            probs.append(f"{col}: extra column on the share, not in the ontology (live {_cut(text)!r})")
    return sorted(probs)
