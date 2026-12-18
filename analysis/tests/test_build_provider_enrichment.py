"""Offline tests for analysis/build_provider_enrichment.py."""
from __future__ import annotations

import gzip
import json
import os
import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from analysis.build_provider_enrichment import (  # noqa: E402
    NPI_BUCKETS,
    check_floors,
    parse_affiliations,
    parse_hospitals,
    parse_hpsa,
    parse_medicare,
    parse_ownership,
    parse_rucc,
    read_csv_rows,
    shard_rows,
    write_build,
    zip_areas,
)
from analysis.zip_county import ZipCounty  # noqa: E402

AFF_COL = "Facility Affiliations Certification Number"


def test_bucket_count_matches_digest():
    from analysis.publish_provider_digest import NPI_BUCKETS as DIGEST

    assert NPI_BUCKETS == DIGEST == 3900


def test_affiliations_keep_hospitals_only():
    rows = [
        {"NPI": "1234567893", "facility_type": "Hospital", AFF_COL: "390111"},
        {"NPI": "1234567893", "facility_type": "Hospital", AFF_COL: "390111"},
        {"NPI": "1234567893", "facility_type": "Hospital", AFF_COL: "100002"},
        {"NPI": "1234567893", "facility_type": "Skilled Nursing Facility", AFF_COL: "999999"},
        {"NPI": "2000000002", "facility_type": "Skilled Nursing Facility", AFF_COL: "888888"},
    ]
    assert parse_affiliations(rows) == {"1234567893": ["100002", "390111"]}


def test_hospital_rating_not_available_is_none():
    base = {"Facility Name": "Test Hospital", "City/Town": "Town", "State": "PA",
            "Hospital Type": "Acute Care Hospitals", "Hospital Ownership": "Voluntary non-profit"}
    rows = [
        {**base, "Facility ID": "390111", "Hospital overall rating": "4"},
        {**base, "Facility ID": "390112", "Hospital overall rating": "Not Available"},
        {**base, "Facility ID": "390113", "Hospital overall rating": ""},
    ]
    out = parse_hospitals(rows)
    assert out["390111"] == {"name": "Test Hospital", "city": "Town", "state": "PA",
                             "type": "Acute Care Hospitals",
                             "ownership": "Voluntary non-profit", "rating": 4}
    assert out["390112"]["rating"] is None
    assert out["390113"]["rating"] is None


def test_medicare_never_reads_dollars():
    row = {"Rndrng_NPI": "1234567893", "Tot_Benes": "120", "Tot_Srvcs": "340.0",
           "Bene_Avg_Age": "71", "Bene_Dual_Cnt": "30", "Bene_Ndual_Cnt": "90",
           "Bene_Avg_Risk_Scre": "1.234",
           "Tot_Sbmtd_Chrg": "999999", "Tot_Mdcr_Alowd_Amt": "999999",
           "Tot_Mdcr_Pymt_Amt": "999999", "Tot_Mdcr_Stdzd_Amt": "999999"}
    out = parse_medicare([row, {**row, "Rndrng_NPI": "2000000002", "Bene_Dual_Cnt": ""}])
    assert set(out["1234567893"]) == {"benes", "services", "avg_age", "dual_pct", "risk"}
    assert out["1234567893"]["benes"] == 120
    assert out["1234567893"]["services"] == 340
    assert out["1234567893"]["dual_pct"] == 25.0
    assert out["1234567893"]["risk"] == 1.234
    assert out["2000000002"]["dual_pct"] is None
    assert "999999" not in json.dumps(out)


def test_hpsa_whole_beats_part_and_ignores_withdrawn_and_facility_types():
    def r(fips, dtype, status, comp, date="03/15/2026"):
        return {"Designation Type": dtype, "HPSA Status": status,
                "HPSA Component Type Description": comp,
                "Common State County FIPS Code": fips,
                "Data Warehouse Record Create Date": date}

    rows = [
        r("42003", "HPSA Geographic", "Designated", "Census Tract"),
        r("42003", "HPSA Geographic High Needs", "Designated", "Single County", "11/02/2026"),
        r("42005", "HPSA Geographic", "Withdrawn", "Single County"),
        r("42007", "HPSA Population", "Designated", "Single County"),
        r("1001", "HPSA Geographic", "Proposed For Withdrawal", "County Subdivision"),
    ]
    out, date = parse_hpsa(rows)
    assert out == {"42003": "whole", "01001": "part"}
    assert date == "2026-11-02"


def test_rucc_long_format():
    rows = [
        {"FIPS": "42003", "State": "PA", "County_Name": "Allegheny County",
         "Attribute": "RUCC_2023", "Value": "1"},
        {"FIPS": "42003", "State": "PA", "County_Name": "Allegheny County",
         "Attribute": "Description", "Value": "Metro - 1 million population or more"},
        {"FIPS": "42003", "State": "PA", "County_Name": "Allegheny County",
         "Attribute": "Population_2020", "Value": "1250578"},
    ]
    assert parse_rucc(rows) == {"42003": {
        "county": "Allegheny County", "state": "PA", "rucc": 1,
        "text": "Metro - 1 million population or more"}}


def test_ownership_orgs_from_crosswalk_individuals_counted_only():
    cross = [
        {"npi": "2000000002", "ccn": "390111", "owner": "Test Holdings LLC",
         "owner_role": "5% OR GREATER DIRECT OWNERSHIP INTEREST", "percentage": "100"},
    ]
    owners = [
        {"ENROLLMENT ID": "E1", "ASSOCIATE ID - OWNER": "A1", "TYPE - OWNER": "I",
         "FIRST NAME - OWNER": "SECRET", "LAST NAME - OWNER": "PERSON"},
        {"ENROLLMENT ID": "E1", "ASSOCIATE ID - OWNER": "A1", "TYPE - OWNER": "I",
         "FIRST NAME - OWNER": "SECRET", "LAST NAME - OWNER": "PERSON"},
        {"ENROLLMENT ID": "E1", "ASSOCIATE ID - OWNER": "A2", "TYPE - OWNER": "I"},
        {"ENROLLMENT ID": "E1", "ASSOCIATE ID - OWNER": "A3", "TYPE - OWNER": "O"},
    ]
    enroll = [{"ENROLLMENT ID": "E1", "CCN": "390111"}]
    by_npi, by_ccn = parse_ownership(cross, owners, enroll)
    assert by_npi == {"2000000002": ["390111"]}
    assert by_ccn == {"390111": {
        "owners": [{"name": "Test Holdings LLC",
                    "role": "5% OR GREATER DIRECT OWNERSHIP INTEREST", "pct": "100"}],
        "individual_owners": 2}}
    assert "SECRET" not in json.dumps(by_ccn)


def test_zip_areas_low_share_and_missing_rucc():
    zc = ZipCounty({"02134": ("25025", 100.0), "15213": ("42003", 60.0),
                    "06001": ("09003", 98.0)}, 1, 1)
    rucc = {"42003": {"county": "Allegheny County", "state": "PA", "rucc": 1,
                      "text": "Metro"}}
    hpsa = {"primary_care": {"42003": "whole"}, "mental_health": {"42003": "part"},
            "dental": {}}
    out = zip_areas(zc, rucc, hpsa)
    assert out["15213"]["share"] == 60.0
    assert out["15213"]["county"] == "Allegheny County"
    assert out["15213"]["hpsa"] == {"primary_care": "whole", "mental_health": "part",
                                    "dental": "none"}
    assert out["06001"]["rucc"] is None and out["06001"]["rucc_text"] is None
    assert out["06001"]["county"] is None
    assert out["02134"]["fips"] == "25025"
    assert out["02134"]["hpsa"] == {"primary_care": "none", "mental_health": "none",
                                    "dental": "none"}


def test_shard_rows_every_bucket_and_sparse_keys():
    npi = "1234567893"
    shards = shard_rows({npi: ["390111"]}, {"2000000002": {"benes": 12}}, {npi: []})
    assert sorted(shards) == list(range(NPI_BUCKETS))
    assert shards[int(npi) % NPI_BUCKETS][npi] == {"aff": ["390111"]}
    assert shards[2000000002 % NPI_BUCKETS]["2000000002"] == {"mc": {"benes": 12}}
    assert sum(len(v) for v in shards.values()) == 2


def test_every_bucket_written(tmp_path):
    npi = "1234567893"
    shards = shard_rows({npi: ["390111"]}, {}, {})
    write_build(tmp_path, "20261218T1200Z", shards, {"390111": {"name": "H"}},
                {"15213": {"fips": "42003"}}, {"build": "20261218T1200Z"})
    base = tmp_path / "enrichment" / "20261218T1200Z"
    files = [base / "npi" / f"{b}.json.gz" for b in range(NPI_BUCKETS)]
    assert all(f.exists() for f in files)
    empty = 5 if int(npi) % NPI_BUCKETS != 5 else 6
    assert json.loads(gzip.decompress((base / "npi" / f"{empty}.json.gz").read_bytes())) == {}
    full = base / "npi" / f"{int(npi) % NPI_BUCKETS}.json.gz"
    assert json.loads(gzip.decompress(full.read_bytes())) == {npi: {"aff": ["390111"]}}
    manifest = base / "manifest.json"
    assert manifest.exists()
    assert (base / "hospitals.json.gz").exists() and (base / "zip-area.json.gz").exists()
    newest_shard = max(os.stat(f).st_mtime_ns for f in files)
    assert os.stat(manifest).st_mtime_ns >= newest_shard


def test_floors_raise_naming_source():
    with pytest.raises(RuntimeError, match="medicare_by_provider"):
        check_floors({"medicare_by_provider": 10, "hospitals": 50},
                     {"medicare_by_provider": 100, "hospitals": 50})
    check_floors({"hospitals": 50}, {"hospitals": 50})


def test_latin1_fallback_whole_file(tmp_path):
    p = tmp_path / "f.csv"
    p.write_bytes(b"a,b\n1,x\n2,caf\xe9\n")
    rows = read_csv_rows(p)
    assert [r["a"] for r in rows] == ["1", "2"]
    assert rows[1]["b"] == "caf\u00e9"


def test_utf8_bom_read(tmp_path):
    p = tmp_path / "f.csv"
    p.write_bytes("a,b\n1,caf\u00e9\n".encode("utf-8-sig"))
    assert read_csv_rows(p) == [{"a": "1", "b": "caf\u00e9"}]


def test_ownership_two_org_npis_on_one_ccn_counts_owners_once():
    cross = [
        {"npi": "2000000002", "ccn": "390111", "owner": "Test Holdings LLC",
         "owner_role": "DIRECT", "percentage": "100"},
        {"npi": "2000000010", "ccn": "390111", "owner": "Test Holdings LLC",
         "owner_role": "DIRECT", "percentage": "100"},
    ]
    owners = [{"ENROLLMENT ID": "E1", "ASSOCIATE ID - OWNER": "A1", "TYPE - OWNER": "I"}]
    enroll = [{"ENROLLMENT ID": "E1", "CCN": "390111"}]
    by_npi, by_ccn = parse_ownership(cross, owners, enroll)
    assert by_npi == {"2000000002": ["390111"], "2000000010": ["390111"]}
    assert by_ccn["390111"]["owners"] == [
        {"name": "Test Holdings LLC", "role": "DIRECT", "pct": "100"}]
    assert by_ccn["390111"]["individual_owners"] == 1


def test_medicare_blank_counts_are_none_not_zero():
    row = {"Rndrng_NPI": "1234567893", "Tot_Benes": "", "Tot_Srvcs": " ",
           "Bene_Avg_Age": "", "Bene_Dual_Cnt": "", "Bene_Ndual_Cnt": "",
           "Bene_Avg_Risk_Scre": ""}
    out = parse_medicare([row, {**row, "Rndrng_NPI": "2000000002",
                                "Tot_Benes": "0", "Tot_Srvcs": "0"}])
    assert out["1234567893"] == {"benes": None, "services": None, "avg_age": None,
                                 "dual_pct": None, "risk": None}
    assert out["2000000002"]["benes"] == 0 and out["2000000002"]["services"] == 0
