"""Snapshot of every shared table's columns, derived from the code that builds them.

The committed `shared-schemas.json` lets later checks assert that every column
of every shared table has a definition, without a warehouse or credentials.
`derive_schemas()` reads the builders; `load_schemas()` reads the snapshot; a
test asserts the two agree, so a new column fails until the snapshot (and the
ontology) is updated. Run `python3 analysis/ontology/shared_schemas.py` to
rewrite the snapshot.
"""
from __future__ import annotations

import json
import pathlib
import sys

_ANALYSIS = pathlib.Path(__file__).resolve().parent.parent
if str(_ANALYSIS) not in sys.path:
    sys.path.insert(0, str(_ANALYSIS))

SCHEMAS_PATH = pathlib.Path(__file__).resolve().parent / "shared-schemas.json"


def _columns(schema) -> list[dict]:
    return [{"name": f.name, "type": str(f.type)} for f in schema]


def derive_schemas() -> dict[str, list[dict]]:
    """Table name -> [{"name", "type"}] in column order, from the builders."""
    import pyarrow as pa
    import export_parquet
    import measures_parquet
    import org_endpoint_table
    import readings_parquet
    from fast_ingest_ndh import RESOURCES

    out: dict[str, list[dict]] = {}
    for _name, table, extractor in RESOURCES:
        schema = export_parquet.schema_for(extractor)
        # select_from_parquet appends release_date to the six NDH tables.
        schema = schema.append(pa.field("release_date", pa.string()))
        out[table] = _columns(schema)
    out["org_endpoint"] = _columns(org_endpoint_table.table_schema())
    out["org_endpoint_summary"] = _columns(org_endpoint_table.summary_schema())
    out["measures"] = _columns(measures_parquet.schema())
    out["directory_readings"] = _columns(readings_parquet.schema())
    return out


def load_schemas(path: pathlib.Path = SCHEMAS_PATH) -> dict[str, list[dict]]:
    return json.loads(pathlib.Path(path).read_text())


def main() -> None:
    schemas = derive_schemas()
    SCHEMAS_PATH.write_text(json.dumps(schemas, indent=1) + "\n")
    print(f"wrote {SCHEMAS_PATH} ({len(schemas)} tables, "
          f"{sum(len(v) for v in schemas.values())} columns)")


if __name__ == "__main__":
    main()
