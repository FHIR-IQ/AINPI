"""Loader and validator for the AINPI NDH ontology YAML.

`ndh_ontology.yaml` is the one source for table and column comments (and, later,
the OWL file). `validate()` checks only the entries present; whether every
snapshot column is present is a separate completeness test.
"""
from __future__ import annotations

import pathlib
import re
import sys

import yaml

_ANALYSIS = pathlib.Path(__file__).resolve().parent.parent
if str(_ANALYSIS) not in sys.path:
    sys.path.insert(0, str(_ANALYSIS))
from suppression import npi_check_digit_ok  # noqa: E402

YAML_PATH = pathlib.Path(__file__).resolve().parent / "ndh_ontology.yaml"
COLUMN_COMMENT_MAX = 1000
STORED = ("singular", "pipe-joined", "json", "derived")
_TEN_DIGITS = re.compile(r"(?<!\d)\d{10}(?!\d)")


def load_ontology(path: pathlib.Path = YAML_PATH) -> dict:
    return yaml.safe_load(pathlib.Path(path).read_text(encoding="utf-8"))


def table_comments(ont: dict | None = None) -> dict[str, str]:
    ont = ont if ont is not None else load_ontology()
    return {t: spec["table_comment"] for t, spec in ont["tables"].items()}


def _column_comment(col: dict) -> str:
    parts = [col["definition"]]
    if col.get("rule"):
        parts.append(col["rule"])
    if col.get("fhir_path"):
        parts.append(f"FHIR: {col['fhir_path']}.")
    if col.get("release_notes"):
        parts.append(col["release_notes"])
    return " ".join(parts)


def column_comments(ont: dict | None = None) -> dict[str, dict[str, str]]:
    ont = ont if ont is not None else load_ontology()
    return {
        t: {name: _column_comment(col) for name, col in (spec.get("columns") or {}).items()}
        for t, spec in ont["tables"].items()
    }


def contains_npi(text: str) -> bool:
    return any(npi_check_digit_ok(m) for m in _TEN_DIGITS.findall(text))


def _split_path(path: str) -> list[str]:
    return path.split(".")


def _resolve(path: str, elements: dict) -> tuple[bool, bool | None]:
    """(found, repeats). found: the path is an element id or a prefix of one.
    repeats: the element, or any ancestor below the root, has max "*" or a
    bound above 1 (Address.line is 0..4); None
    when the path matched only as a prefix and no element carries it."""
    root = _split_path(path)[0]
    profile = elements["profiles"].get(root)
    if profile is None:
        return False, None
    els = profile["elements"]
    exact = path in els
    if not exact and not any(k.startswith(path + ".") or k.startswith(path + ":") for k in els):
        return False, None
    segs = _split_path(path)
    repeats = False
    seen = False
    for i in range(2, len(segs) + 1):
        el = els.get(".".join(segs[:i]))
        if el is not None:
            seen = True
            repeats = repeats or el["max"] not in ("0", "1")
    return True, (repeats if (exact or seen) else None)


def validate(ont: dict, elements: dict, schemas: dict) -> list[str]:
    """Return problems in the entries present (empty means valid).

    A derived column may omit fhir_path; resolution and the cardinality check
    are then skipped. A path that matches only as a prefix of element ids, and
    a slice path, get the cardinality check against the path as written: the
    ancestors found along it decide, and no check runs when none is an element.
    """
    problems: list[str] = []
    classes = {spec["class"] for spec in ont["tables"].values()}
    classes |= set(ont.get("classes_without_table") or [])
    for t, spec in ont["tables"].items():
        if t not in schemas:
            problems.append(f"{t}: table not in the schema snapshot")
        snapshot = {c["name"] for c in schemas.get(t, [])}
        for name, col in (spec.get("columns") or {}).items():
            where = f"{t}.{name}"
            if name not in snapshot:
                problems.append(f"{where}: column not in the schema snapshot")
            stored = col.get("stored")
            if stored not in STORED:
                problems.append(f"{where}: stored must be one of {STORED}, got {stored!r}")
            required = ("datatype", "definition") if stored == "derived" else (
                "fhir_path", "datatype", "definition")
            for key in required:
                if not col.get(key):
                    problems.append(f"{where}: missing {key}")
            path = col.get("fhir_path")
            if path:
                found, repeats = _resolve(path, elements)
                if not found:
                    problems.append(f"{where}: fhir_path {path} is not an element path in the NDH extract")
                elif repeats is not None:
                    if stored == "pipe-joined" and not repeats:
                        problems.append(f"{where}: pipe-joined but {path} has max 1")
                    if stored == "singular" and repeats and not col.get("rule"):
                        problems.append(f"{where}: singular storage of repeating {path} needs a rule")
            if col.get("definition"):
                text = _column_comment(col)
                if len(text) > COLUMN_COMMENT_MAX:
                    problems.append(f"{where}: comment too long ({len(text)} > {COLUMN_COMMENT_MAX})")
                if contains_npi(text):
                    problems.append(f"{where}: comment contains an NPI")
    for rel in ont.get("relationships") or []:
        if rel.get("to") not in classes:
            problems.append(f"relationship {rel.get('name')}: target {rel.get('to')} is not a class")
        src = str(rel.get("from", ""))
        tbl, _, col = src.partition(".")
        if tbl not in ont["tables"] or col not in {c["name"] for c in schemas.get(tbl, [])}:
            problems.append(f"relationship {rel.get('name')}: source {src} is not a table column")
    return problems
