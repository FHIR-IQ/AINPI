"""Tests for analysis/org_endpoint_latest.py on a tiny release (NDH side only;
the vendor side reuses H51's own tested parsing and needs the network)."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import org_endpoint_latest as ol  # noqa: E402

REST = {"code": "hl7-fhir-rest"}
NPI_SYS = "http://terminology.hl7.org/NamingSystem/npi"


def _write(d: Path, name: str, rows: list[dict]) -> None:
    raw = d / f"{name}.ndjson"
    raw.write_text("".join(json.dumps(r) + "\n" for r in rows))
    subprocess.run(["zstd", "-q", "--rm", str(raw)], check=True)


@pytest.fixture()
def release(tmp_path: Path) -> Path:
    if shutil.which("zstd") is None:
        pytest.skip("zstd not installed")
    d = tmp_path / "cms-npd-2026-12-10"
    d.mkdir()
    (d / "manifest.json").write_text(json.dumps({"generated_at": "2026-12-10T05:00:00Z"}))
    _write(d, "01-Organization", [
        {"resourceType": "Organization", "id": "Organization-1234567893", "name": "Clinic A",
         "identifier": [{"system": NPI_SYS, "value": "1234567893"}],
         # billing first, physical second: the physical state must win (FHI-84)
         "address": [{"type": "postal", "state": "RI"}, {"type": "physical", "state": "PA"}]},
        {"resourceType": "Organization", "id": "o-no-npi", "name": "No NPI Org"},
    ])
    _write(d, "03-Endpoint", [
        {"id": "e1", "connectionType": REST, "status": "active",
         "address": "https://FHIR.Example.org/r4",
         "managingOrganization": {"reference": "Organization/Organization-1234567893"}},
        {"id": "e2", "connectionType": REST, "address": "https://x.example/fhir",
         "managingOrganization": {"reference": "Organization/o-no-npi"}},
        {"id": "e3", "connectionType": REST, "address": "https://dangle.example/fhir",
         "managingOrganization": {"reference": "Organization/gone"}},
        {"id": "e4", "connectionType": REST, "address": "https://none.example/fhir"},
        {"id": "e5", "connectionType": {"code": "direct-project"}, "address": "a@b.direct",
         "managingOrganization": {"reference": "Organization/Organization-1234567893"}},
    ])
    return d


def test_release_of_reads_manifest(release: Path):
    assert ol.release_of(release) == "2026-12-10"


def test_crosswalk_matches_h50_rules(release: Path):
    rows, rest = ol.crosswalk_rows(release)
    # FHIR REST only; Direct addresses excluded from both outputs
    assert len(rest) == 4
    # resolved owners only: e1 and e2; dangling e3 and absent e4 are not rows
    assert {r[0] for r in rows} == {"e1", "e2"}
    by_id = {r[0]: dict(zip(ol.CROSSWALK_HEADER, r)) for r in rows}
    e1 = by_id["e1"]
    assert e1["org_npi"] == "1234567893"
    assert e1["org_state"] == "PA"
    assert e1["host"] == "fhir.example.org"
    assert e1["base_url"] == "https://FHIR.Example.org/r4"  # as published
    assert by_id["e2"]["org_npi"] == ""
    owned = {r["addr"] for r in rest if r["_managing_org_id"]}
    assert owned == {"https://fhir.example.org/r4", "https://x.example/fhir"}


def test_to_csv_header_and_rows():
    text = ol.to_csv(["a", "b"], [["1", "x,y"]])
    assert text == 'a,b\n1,"x,y"\n'
