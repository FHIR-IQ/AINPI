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
    FIPS_RENAMED,
    NPI_BUCKETS,
    PARSED_FLOORS,
    ccn6,
    ccn_in_hgi_share,
    check_columns,
    check_floors,
    check_parsed,
    parsed_sizes,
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
                      "text": "Metro"},
            "25025": {"county": "Suffolk County", "state": "MA", "rucc": 1, "text": "Metro"}}
    hpsa = {"primary_care": {"42003": "whole"}, "mental_health": {"42003": "part"},
            "dental": {}}
    out = zip_areas(zc, rucc, hpsa)
    assert out["15213"]["share"] == 60.0
    assert out["15213"]["county"] == "Allegheny County"
    assert out["15213"]["hpsa"] == {"primary_care": "whole", "mental_health": "part",
                                    "dental": "none"}
    assert out["06001"]["rucc"] is None and out["06001"]["rucc_text"] is None
    assert out["06001"]["county"] is None
    # An unmatched county says nothing about HRSA, which keys on current codes.
    assert out["06001"]["hpsa"] is None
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


def test_real_floors_refuse_a_short_ppef_or_crosswalk():
    """The shipped FLOORS, not a test copy: a short PPEF or crosswalk stops the build."""
    from analysis.build_provider_enrichment import FLOORS
    full = dict(FLOORS)
    check_floors(full, FLOORS)
    for key in ("ppef", "taxonomy_crosswalk"):
        with pytest.raises(RuntimeError, match=key):
            check_floors({**full, key: FLOORS[key] - 1}, FLOORS)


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


def test_pick_medicare_title():
    from analysis.build_provider_enrichment import pick_medicare_title
    titles = [
        "Medicare Physician & Other Practitioners - by Provider : 2023-12-31",
        "Medicare Physician & Other Practitioners - by Provider : 2024-12-01",
        "Medicare Physician & Other Practitioners - by Provider and Service : 2025-12-01",
        "Hospital All Owners : 2026-11-01",
    ]
    assert pick_medicare_title(titles) == titles[1]
    with pytest.raises(RuntimeError):
        pick_medicare_title([titles[2]])


def test_pick_dated_title_newest_per_base():
    from analysis.build_provider_enrichment import pick_dated_title
    titles = ["Hospital All Owners : 2026-10-01", "Hospital All Owners : 2026-11-01",
              "Hospital Enrollments : 2026-12-01"]
    assert pick_dated_title(titles, "Hospital All Owners") == titles[1]


class _FakeClient:
    def __init__(self):
        self.puts, self.objects = [], {}

    def put_object(self, Bucket, Key, Body, **kw):
        self.puts.append(Key)
        self.objects[Key] = Body

    def get_object(self, Bucket, Key):
        import io
        return {"Body": io.BytesIO(self.objects[Key])}

    def list_objects_v2(self, Bucket, Prefix, Delimiter=None, **kw):
        if Delimiter is None:
            return {"Contents": [{"Key": k} for k in sorted(self.objects) if k.startswith(Prefix)],
                    "IsTruncated": False}
        builds = sorted({k.split("/")[1] for k in self.objects if k.startswith(Prefix) and k.count("/") > 1})
        return {"CommonPrefixes": [{"Prefix": f"{Prefix}{b}/"} for b in builds], "IsTruncated": False}

    def delete_objects(self, Bucket, Delete, **kw):
        for o in Delete["Objects"]:
            self.objects.pop(o["Key"], None)


def test_upload_order(tmp_path):
    from analysis.build_provider_enrichment import upload_build
    build = "20261218T0000Z"
    manifest = {"build": build, "counts": {"rucc": 3}}
    write_build(tmp_path, build, {}, {}, {}, manifest, {"207Q00000X": [["08", "Physician/Family Practice"]]})
    client = _FakeClient()
    upload_build(tmp_path, build, client, "bkt")
    keys = client.puts
    assert keys[-1] == "enrichment/current.json"
    assert keys[-2] == f"enrichment/{build}/manifest.json"
    assert all(k.startswith(f"enrichment/{build}/") for k in keys[:-1])
    # The crosswalk goes up with the data files, before the manifest that names it.
    assert f"enrichment/{build}/taxonomy-medicare.json.gz" in keys[:-2]
    assert len(keys) == NPI_BUCKETS + 3 + 1 + 1


def test_upload_keeps_newest_three(tmp_path):
    from analysis.build_provider_enrichment import upload_build
    client = _FakeClient()
    for b in ("20261201T0000Z", "20261202T0000Z", "20261203T0000Z"):
        client.objects[f"enrichment/{b}/manifest.json"] = b"{}"
    build = "20261218T0000Z"
    write_build(tmp_path, build, {}, {}, {}, {"build": build, "counts": {}})
    upload_build(tmp_path, build, client, "bkt")
    assert not any("20261201T0000Z" in k for k in client.objects)
    assert any("20261203T0000Z" in k for k in client.objects)
    assert any(k.startswith(f"enrichment/{build}/") for k in client.objects)
    assert json.loads(client.objects["enrichment/current.json"]) == {"build": build}


def test_upload_prune_never_deletes_new_build_or_foreign_prefix(tmp_path):
    from analysis.build_provider_enrichment import upload_build
    client = _FakeClient()
    for b in ("20300101T0000Z", "20300102T0000Z", "20300103T0000Z"):
        client.objects[f"enrichment/{b}/manifest.json"] = b"{}"
    client.objects["enrichment/tmp/keep.txt"] = b"x"
    build = "20261218T0000Z"  # sorts before every existing build
    write_build(tmp_path, build, {}, {}, {}, {"build": build, "counts": {}})
    upload_build(tmp_path, build, client, "bkt")
    assert f"enrichment/{build}/manifest.json" in client.objects
    assert json.loads(client.objects["enrichment/current.json"]) == {"build": build}
    assert "enrichment/tmp/keep.txt" in client.objects


def test_zip_areas_map_2010_county_codes_to_current_ones():
    assert FIPS_RENAMED == {"46113": "46102", "02270": "02158", "51515": "51019"}
    zc = ZipCounty({"57770": ("46113", 100.0), "99604": ("02270", 100.0),
                    "06001": ("09003", 98.0)}, 0, 0)
    rucc = {"46102": {"county": "Oglala Lakota County", "state": "SD", "rucc": 9, "text": "Nonmetro"},
            "02158": {"county": "Kusilvak Census Area", "state": "AK", "rucc": 9, "text": "Nonmetro"}}
    hpsa = {"primary_care": {"46102": "whole", "02158": "whole"},
            "mental_health": {"46102": "whole"}, "dental": {"46102": "part"}}
    out = zip_areas(zc, rucc, hpsa)
    assert out["57770"]["fips"] == "46102"
    assert out["57770"]["county"] == "Oglala Lakota County"
    assert out["57770"]["rucc"] == 9
    assert out["57770"]["hpsa"] == {"primary_care": "whole", "mental_health": "whole", "dental": "part"}
    assert out["99604"]["fips"] == "02158"
    assert out["99604"]["hpsa"] == {"primary_care": "whole", "mental_health": "none", "dental": "none"}
    # A Connecticut 2010 county has no single current code: unmatched, not "none".
    assert out["06001"]["fips"] == "09003"
    assert out["06001"]["rucc"] is None and out["06001"]["hpsa"] is None


def test_ccn6_pads_digits_only():
    assert ccn6("10001") == "010001"
    assert ccn6(" 390111 ") == "390111"
    assert ccn6("39T111") == "39T111"
    assert ccn6("") == ""


def test_ccns_padded_in_every_source():
    aff = parse_affiliations([{"NPI": "1234567893", "facility_type": "Hospital", AFF_COL: "10001"}])
    assert aff == {"1234567893": ["010001"]}
    hosp = parse_hospitals([{"Facility ID": "10001", "Facility Name": "H", "Hospital overall rating": "3"}])
    assert "010001" in hosp
    cross = [{"npi": "2000000002", "ccn": "10001", "owner": "Test Holdings LLC",
              "owner_role": "DIRECT", "percentage": "100"}]
    owners = [{"ENROLLMENT ID": "E1", "ASSOCIATE ID - OWNER": "A1", "TYPE - OWNER": "I"}]
    enroll = [{"ENROLLMENT ID": "E1", "CCN": "010001"}]
    by_npi, by_ccn = parse_ownership(cross, owners, enroll)
    assert by_npi == {"2000000002": ["010001"]}
    assert by_ccn["010001"]["individual_owners"] == 1
    assert ccn_in_hgi_share(cross, hosp) == 1.0


def test_ownership_blank_percentage_is_none():
    cross = [{"npi": "2000000002", "ccn": "390111", "owner": "Test Holdings LLC",
              "owner_role": "OPERATIONAL/MANAGERIAL CONTROL", "percentage": ""}]
    _, by_ccn = parse_ownership(cross, [], [])
    assert by_ccn["390111"]["owners"] == [
        {"name": "Test Holdings LLC", "role": "OPERATIONAL/MANAGERIAL CONTROL", "pct": None}]


def test_hpsa_without_a_record_date_gives_none():
    rows = [{"Designation Type": "HPSA Geographic", "HPSA Status": "Designated",
             "HPSA Component Type Description": "Single County",
             "Common State County FIPS Code": "42003", "Data Warehouse Record Create Date": ""}]
    out, date = parse_hpsa(rows)
    assert out == {"42003": "whole"} and date is None


def test_check_columns_names_source_and_column():
    with pytest.raises(RuntimeError, match=r"hospital_general: missing column 'Facility ID'"):
        check_columns("hospital_general", [{"Facility Id": "390111"}], ("Facility ID",))
    with pytest.raises(RuntimeError, match="rucc: no rows read"):
        check_columns("rucc", [], ("FIPS",))
    check_columns("rucc", [{"FIPS": "42003"}], ("FIPS",))


def test_parsed_floors_catch_an_empty_parse():
    # A renamed column parses to nothing while the row count stays healthy.
    sizes = parsed_sizes({}, {}, {}, {}, {}, {})
    assert sizes == {"npis_with_aff": 0, "npis_with_mc": 0, "rucc_fips": 0, "hospitals_with_owners": 0,
                     "hpsa_primary_care_fips": 0, "hpsa_mental_health_fips": 0, "hpsa_dental_fips": 0}
    with pytest.raises(RuntimeError, match="npis_with_aff"):
        check_parsed(sizes, PARSED_FLOORS, 1.0, 0.5)
    ok = {k: v for k, v in PARSED_FLOORS.items()}
    check_parsed(ok, PARSED_FLOORS, 0.6, 0.5)
    with pytest.raises(RuntimeError, match="ccn_in_hgi_share"):
        check_parsed(ok, PARSED_FLOORS, 0.4, 0.5)


def test_parsed_sizes_count_what_was_parsed():
    sizes = parsed_sizes(
        {"1234567893": ["390111"], "2000000002": []},
        {"1234567893": {"benes": 12}},
        {"42003": {}},
        {"primary_care": {"42003": "whole", "42005": "part"}, "mental_health": {}, "dental": {"42003": "part"}},
        {"390111": {}, "390112": {}},
        {"390111": {"owners": [], "individual_owners": 1}, "999999": {"owners": [], "individual_owners": 1}},
    )
    assert sizes == {"npis_with_aff": 1, "npis_with_mc": 1, "rucc_fips": 1, "hospitals_with_owners": 1,
                     "hpsa_primary_care_fips": 2, "hpsa_mental_health_fips": 0, "hpsa_dental_fips": 1}


def _xlsx_zip(path, rows, extra_members=()):
    """A zip holding one workbook whose first sheet has these rows."""
    import io
    import zipfile

    openpyxl = pytest.importorskip("openpyxl")
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "DeactivatedNPIs"
    for r in rows:
        ws.append(list(r))
    buf = io.BytesIO()
    wb.save(buf)
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("NPPES Deactivated NPI Report 20261214.xlsx", buf.getvalue())
        for name in extra_members:
            zf.writestr(name, b"x")
    return path


DEACT_ROWS = [("NPPES Deactivated Records as of Dec 14 2026", None),
              ("NPI", "NPPES Deactivation Date"),
              ("1234567893", "12/01/2026")]


def _enrollment_files(raw, w, or_cols=None, deact_rows=None, opt_updated="12/03/2026"):
    """The six enrollment sources for run_build, with synthetic NPIs."""
    or_row = {"NPI": "1234567893", "LAST_NAME": "SECRETNAME", "FIRST_NAME": "SECRET",
              "PARTB": "Y", "DME": "N", "HHA": "Y", "PMD": "N", "HOSPICE": "N"}
    if or_cols is not None:
        or_row = {or_cols.get(k, k): v for k, v in or_row.items()}
    return {
        "order_referring": w("order_referring.csv", [or_row]),
        "fiss_attending": w("fiss_attending.csv", [{"NPI": "1234567893", "LAST_NAME": "SECRETNAME"}]),
        "opt_out": w("opt_out.csv", [
            {"First Name": "SECRET", "Last Name": "SECRETNAME", "NPI": "2000000002",
             "Specialty": "Psychiatry", "Optout Effective Date": "01/01/2026",
             "Optout End Date": "01/01/2028", "First Line Street Address": "1 SECRET STREET",
             "City Name": "Town", "State Code": "PA", "Zip code": "15213",
             "Eligible to Order and Refer": "Y", "Last Updated": opt_updated}]),
        "revalidation": w("revalidation.csv", [
            {"Enrollment ID": "I1", "National Provider Identifier": "1234567893",
             "First Name": "SECRET", "Last Name": "SECRETNAME", "Organization Name": "",
             "Enrollment State Code": "PA", "Enrollment Type": "3",
             "Provider Type Text": "Non-DME Part B", "Enrollment Specialty": "Internal Medicine",
             "Revalidation Due Date": "", "Adjusted Due Date": "",
             "Individual Total Reassign To": "1", "Receiving Benefits Reassignment": ""}]),
        "no_digital_contact": w("no_digital_contact.csv", [{"NPI": "1234567893", " Provider Name": "SECRET"}]),
        "ppef": w("ppef.csv", [
            {"NPI": "1234567893", "MULTIPLE_NPI_FLAG": "N", "PECOS_ASCT_CNTL_ID": "1", "ENRLMT_ID": "I1",
             "PROVIDER_TYPE_CD": "14-08", "PROVIDER_TYPE_DESC": "PRACTITIONER - FAMILY PRACTICE",
             "STATE_CD": "PA", "FIRST_NAME": "SECRET", "MDL_NAME": "", "LAST_NAME": "SECRETNAME", "ORG_NAME": ""},
            {"NPI": "1234567893", "MULTIPLE_NPI_FLAG": "N", "PECOS_ASCT_CNTL_ID": "1", "ENRLMT_ID": "I2",
             "PROVIDER_TYPE_CD": "14-08", "PROVIDER_TYPE_DESC": "PRACTITIONER - FAMILY PRACTICE",
             "STATE_CD": "NJ", "FIRST_NAME": "SECRET", "MDL_NAME": "", "LAST_NAME": "SECRETNAME", "ORG_NAME": ""}]),
        "taxonomy_crosswalk": w("taxonomy_crosswalk.csv", [
            {"MEDICARE SPECIALTY CODE": "08", "MEDICARE PROVIDER/SUPPLIER TYPE DESCRIPTION": "Physician/Family Practice",
             "PROVIDER TAXONOMY CODE": "207Q00000X ",
             "PROVIDER TAXONOMY DESCRIPTION:  TYPE, CLASSIFICATION, SPECIALIZATION": "x"}]),
        "deactivated": _xlsx_zip(raw / "deactivated.zip", deact_rows or DEACT_ROWS),
    }


def _fake_sources(tmp_path, monkeypatch, hpsa_date="11/02/2026", aff_col=AFF_COL, enrollment=None):
    """run_build over tiny local files: no network, no catalog."""
    import csv
    import analysis.build_provider_enrichment as b
    import analysis.zip_county as zcm

    raw = tmp_path / "raw"
    raw.mkdir()

    def w(name, rows):
        with (raw / name).open("w", newline="", encoding="utf-8") as fh:
            wr = csv.DictWriter(fh, fieldnames=list(rows[0]))
            wr.writeheader()
            wr.writerows(rows)
        return raw / name

    files = {
        "facility_affiliation": w("facility_affiliation.csv", [
            {"NPI": "1234567893", "facility_type": "Hospital", aff_col: "10001"}]),
        "hospital_general": w("hospital_general.csv", [
            {"Facility ID": "010001", "Facility Name": "H", "City/Town": "T", "State": "AL",
             "Hospital Type": "Acute Care Hospitals", "Hospital Ownership": "Voluntary non-profit",
             "Hospital overall rating": "3"}]),
        "medicare_by_provider": w("medicare_by_provider.csv", [
            {"Rndrng_NPI": "1234567893", "Tot_Benes": "20", "Tot_Srvcs": "40", "Bene_Avg_Age": "76",
             "Bene_Dual_Cnt": "", "Bene_Ndual_Cnt": "", "Bene_Avg_Risk_Scre": "1.1"}]),
        "hospital_owners": w("hospital_owners.csv", [
            {"ENROLLMENT ID": "E1", "TYPE - OWNER": "I", "ASSOCIATE ID - OWNER": "A1"}]),
        "hospital_enrollments": w("hospital_enrollments.csv", [{"ENROLLMENT ID": "E1", "CCN": "010001"}]),
        "rucc": w("rucc2023.csv", [
            {"FIPS": "46102", "State": "SD", "County_Name": "Oglala Lakota County", "Attribute": "RUCC_2023", "Value": "9"}]),
    }
    for d in ("primary_care", "mental_health", "dental"):
        files[f"hpsa_{d}"] = w(f"hpsa_{d}.csv", [
            {"Designation Type": "HPSA Geographic", "HPSA Status": "Designated",
             "HPSA Component Type Description": "Single County",
             "Common State County FIPS Code": "46102", "Data Warehouse Record Create Date": hpsa_date}])
    cross = w("crosswalk.csv", [{"npi": "2000000002", "ccn": "10001", "owner": "Test Holdings LLC",
                                 "owner_role": "DIRECT", "percentage": ""}])
    files.update(_enrollment_files(raw, w, **(enrollment or {})))
    by_name = {p.name: p for p in files.values()}
    resolved = {
        k: {"url": f"https://example.invalid/{k}.csv", "as_of": "2026-12-01", "year": 2024}
        for k in ("facility_affiliation", "hospital_general", "medicare_by_provider",
                  "hospital_owners", "hospital_enrollments")}
    for k in b.ENROLLMENT_TITLES:
        resolved[k] = {"url": f"https://example.invalid/{k}.csv", "as_of": "2026-12-10"}
    resolved["deactivated"] = {"url": "https://example.invalid/deactivated.zip", "as_of": "2026-12-14"}
    resolved["taxonomy_crosswalk"] = {"url": "https://example.invalid/taxonomy_crosswalk.csv", "as_of": "2026-08-01"}
    monkeypatch.setattr(b, "resolve_sources", lambda: resolved)
    monkeypatch.setattr(b, "_curl", lambda url, dest, ua: by_name[pathlib.Path(dest).name])
    monkeypatch.setattr(b, "CROSSWALK", cross)
    monkeypatch.setattr(b, "FLOORS", {})
    monkeypatch.setattr(b, "PARSED_FLOORS", {k: 1 for k in b.PARSED_FLOORS})
    monkeypatch.setattr(b, "CCN_IN_HGI_FLOOR", 0.9)
    monkeypatch.setattr(zcm, "load_zip_county", lambda: ZipCounty({"57770": ("46113", 100.0)}, 0, 0))
    return b


def test_run_build_end_to_end_offline(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch)
    build, manifest = b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    base = tmp_path / "out" / "enrichment" / build
    hospitals = json.loads(gzip.decompress((base / "hospitals.json.gz").read_bytes()))
    assert hospitals["010001"]["owners"] == [{"name": "Test Holdings LLC", "role": "DIRECT", "pct": None}]
    areas = json.loads(gzip.decompress((base / "zip-area.json.gz").read_bytes()))
    assert areas["57770"]["fips"] == "46102"
    assert areas["57770"]["hpsa"] == {"primary_care": "whole", "mental_health": "whole", "dental": "whole"}
    assert manifest["sources"]["hpsa"]["as_of"] == "2026-11-02"
    assert manifest["ccn_in_hgi_share"] == 1.0

    shard = json.loads(gzip.decompress(
        (base / "npi" / f"{1234567893 % NPI_BUCKETS}.json.gz").read_bytes()))
    rec = shard["1234567893"]
    assert rec["or"] == {"b": True, "d": False, "h": True, "p": False, "s": False}
    assert rec["ar"] == 1 and rec["ndc"] == 1
    assert rec["rv"] == [{"due": "TBD", "state": "PA", "type": "Non-DME Part B"}]
    assert rec["dx"] == "2026-12-01"
    assert rec["aff"] == ["010001"] and "mc" in rec
    assert rec["pt"] == [0]  # two enrollments, one type
    assert manifest["sources"]["ppef"]["types"] == [["14-08", "PRACTITIONER - FAMILY PRACTICE"]]
    xw = json.loads(gzip.decompress((base / "taxonomy-medicare.json.gz").read_bytes()))
    assert xw == {"207Q00000X": [["08", "Physician/Family Practice"]]}
    oo = json.loads(gzip.decompress(
        (base / "npi" / f"{2000000002 % NPI_BUCKETS}.json.gz").read_bytes()))["2000000002"]
    assert oo["oo"] == {"start": "2026-01-01", "end": "2028-01-01", "order_refer": True}
    # Names and the opt-out street address never reach any shard.
    every = b"".join(gzip.decompress(f.read_bytes()) for f in (base / "npi").iterdir())
    assert b"SECRET" not in every

    srcs = manifest["sources"]
    for key in ("order_referring", "fiss_attending", "opt_out", "revalidation",
                "deactivated", "no_digital_contact", "ppef", "taxonomy_crosswalk"):
        assert set(srcs[key]) == {"as_of", "rows", "url"} | ({"types"} if key == "ppef" else set()), key
        assert srcs[key]["rows"] == (2 if key == "ppef" else 1)
    assert srcs["taxonomy_crosswalk"]["as_of"] == "2026-08-01"
    assert manifest["parsed"]["npis_with_pt"] == 1 and manifest["parsed"]["crosswalk_taxonomies"] == 1
    # Opt-out and the deactivation report are dated from inside the file.
    assert srcs["opt_out"]["as_of"] == "2026-12-03"
    assert srcs["deactivated"]["as_of"] == "2026-12-14"
    assert srcs["order_referring"]["as_of"] == "2026-12-10"
    assert manifest["parsed"]["npis_with_or"] == 1 and manifest["parsed"]["npis_with_oo"] == 1
    assert manifest["revalidation_bad_due"] == 0
    assert manifest["npis"] == 2


def test_run_build_enrollment_missing_column_raises_before_writing(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch, enrollment={"or_cols": {"PARTB": "PART_B"}})
    with pytest.raises(RuntimeError, match="order_referring: missing column 'PARTB'"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


def test_run_build_enrollment_floor_raises_before_writing(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch)
    monkeypatch.setattr(b, "FLOORS", {"no_digital_contact": 5})
    with pytest.raises(RuntimeError, match="no_digital_contact: 1 rows, floor 5"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


def test_run_build_enrollment_parsed_floor_raises_before_writing(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch)
    monkeypatch.setattr(b, "PARSED_FLOORS", {**b.PARSED_FLOORS, "npis_with_rv": 5})
    with pytest.raises(RuntimeError, match="npis_with_rv"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


def test_run_build_raises_without_an_opt_out_date(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch, enrollment={"opt_updated": ""})
    with pytest.raises(RuntimeError, match="opt_out: no Last Updated date"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


def test_run_build_raises_without_a_deactivation_report_date(tmp_path, monkeypatch):
    rows = [("NPI", "NPPES Deactivation Date"), ("1234567893", "12/01/2026")]
    b = _fake_sources(tmp_path, monkeypatch, enrollment={"deact_rows": rows})
    with pytest.raises(RuntimeError, match="deactivated: no report date"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


def test_run_build_raises_without_an_hpsa_date_and_writes_nothing(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch, hpsa_date="")
    with pytest.raises(RuntimeError, match="hpsa_primary_care: no record date"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


def test_run_build_renamed_column_raises_before_writing(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch, aff_col="Facility Affiliation CCN")
    with pytest.raises(RuntimeError, match="facility_affiliation: missing column"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


def test_run_build_parsed_floor_raises_before_writing(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch)
    monkeypatch.setattr(b, "PARSED_FLOORS", {**b.PARSED_FLOORS, "npis_with_mc": 5})
    with pytest.raises(RuntimeError, match="npis_with_mc"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


# ---------------------------------------------------------------------------
# Medicare enrollment files
# ---------------------------------------------------------------------------

def _csv(tmp_path, name, text, encoding="utf-8"):
    p = tmp_path / name
    p.write_bytes(text.encode(encoding))
    return p


def test_stream_csv_checks_header_before_any_row(tmp_path):
    from analysis.build_provider_enrichment import stream_csv
    p = _csv(tmp_path, "ndc.csv", "NPI, Provider Name\n1234567893,SOMEONE\n")
    assert list(stream_csv("no_digital_contact", p, ("NPI",))) == [
        {"NPI": "1234567893", "Provider Name": "SOMEONE"}]
    with pytest.raises(RuntimeError, match="opt_out: missing column 'Last Updated'"):
        stream_csv("opt_out", p, ("NPI", "Last Updated"))
    empty = _csv(tmp_path, "empty.csv", "")
    with pytest.raises(RuntimeError, match="fiss_attending: no rows read"):
        stream_csv("fiss_attending", empty, ("NPI",))


def test_stream_csv_latin1_and_bom(tmp_path):
    from analysis.build_provider_enrichment import detect_encoding, stream_csv
    lat = tmp_path / "lat.csv"
    lat.write_bytes(b"NPI,Name\n1234567893,caf\xe9\n")
    assert detect_encoding(lat) == "latin-1"
    assert list(stream_csv("x", lat, ("NPI",)))[0]["Name"] == "caf\u00e9"
    bom = _csv(tmp_path, "bom.csv", "NPI,Name\n1234567893,a\n", "utf-8-sig")
    assert detect_encoding(bom) == "utf-8-sig"
    assert list(stream_csv("x", bom, ("NPI",))) == [{"NPI": "1234567893", "Name": "a"}]


def test_counted_counts_rows_passed():
    from analysis.build_provider_enrichment import Counted
    c = Counted(iter([{"a": 1}, {"a": 2}]))
    assert list(c) == [{"a": 1}, {"a": 2}] and c.n == 2


def test_iso_date_forms():
    from datetime import datetime
    from analysis.build_provider_enrichment import iso_date
    assert iso_date("2026-12-10") == "2026-12-10"
    assert iso_date("12/01/2026") == "2026-12-01"
    assert iso_date(datetime(2026, 12, 14, 0, 0)) == "2026-12-14"
    assert iso_date("") is None and iso_date("soon") is None and iso_date(None) is None


def test_order_referring_mask_keeps_every_y_and_all_n_rows():
    from analysis.build_provider_enrichment import or_value, parse_order_referring
    def r(npi, **flags):
        base = {"NPI": npi, "LAST_NAME": "SECRETNAME", "FIRST_NAME": "SECRET",
                "PARTB": "N", "DME": "N", "HHA": "N", "PMD": "N", "HOSPICE": "N"}
        return {**base, **flags}
    out = parse_order_referring([
        r("1234567893", PARTB="Y"), r("1234567893", HOSPICE="Y"),
        r("2000000002"), r("not-an-npi", PARTB="Y")])
    assert set(out) == {"1234567893", "2000000002"}
    assert or_value(out["1234567893"]) == {"b": True, "d": False, "h": False, "p": False, "s": True}
    assert or_value(out["2000000002"]) == {"b": False, "d": False, "h": False, "p": False, "s": False}
    assert "SECRET" not in json.dumps({k: or_value(v) for k, v in out.items()})


def test_npi_set_skips_invalid():
    from analysis.build_provider_enrichment import parse_npi_set
    rows = [{"NPI": "1234567893"}, {"NPI": "1234567893"}, {"NPI": ""}, {"NPI": "12345"}]
    assert parse_npi_set(rows) == {"1234567893"}


def test_opt_out_latest_affidavit_and_no_address():
    from analysis.build_provider_enrichment import parse_opt_out
    def r(start, end, flag="Y", updated="11/01/2026"):
        return {"NPI": "1234567893", "First Name": "SECRET", "Last Name": "SECRETNAME",
                "First Line Street Address": "1 SECRET STREET",
                "Optout Effective Date": start, "Optout End Date": end,
                "Eligible to Order and Refer": flag, "Last Updated": updated}
    out, newest = parse_opt_out([
        r("01/01/2024", "01/01/2026"),
        r("01/01/2026", "01/01/2028", "N", "12/03/2026"),
        r("01/01/2026", "06/01/2027", "Y", "10/01/2026"),
        {**r("02/01/2026", "02/01/2028", "?"), "NPI": "2000000002"},
    ])
    assert out["1234567893"] == {"start": "2026-01-01", "end": "2028-01-01", "order_refer": False}
    assert out["2000000002"]["order_refer"] is None
    assert newest == "2026-12-03"
    assert "SECRET" not in json.dumps(out)


def test_opt_out_prefers_the_affidavit_in_force_on_the_list_date():
    from analysis.build_provider_enrichment import parse_opt_out
    def r(start, end, updated="12/03/2026"):
        return {"NPI": "1234567893", "Optout Effective Date": start, "Optout End Date": end,
                "Eligible to Order and Refer": "Y", "Last Updated": updated}
    # In force on 2026-12-03, and a renewal that starts later: the one in force is kept.
    out, _ = parse_opt_out([r("01/01/2025", "01/01/2027"), r("01/01/2027", "01/01/2029")])
    assert out["1234567893"]["start"] == "2025-01-01"
    # None in force: the latest start wins.
    out, _ = parse_opt_out([r("01/01/2020", "01/01/2022"), r("01/01/2027", "01/01/2029")])
    assert out["1234567893"]["start"] == "2027-01-01"


def test_revalidation_tbd_dedupe_sort_and_bad_dates():
    from analysis.build_provider_enrichment import parse_revalidation
    def r(npi, due, state="PA", ptype="Non-DME Part B"):
        return {"National Provider Identifier": npi, "Enrollment State Code": state,
                "Provider Type Text": ptype, "Revalidation Due Date": due,
                "First Name": "SECRET", "Organization Name": "SECRET ORG"}
    out, bad = parse_revalidation([
        r("1234567893", "05/31/2027", "PA"),
        r("1234567893", "05/31/2027", "PA"),          # repeated enrollment row
        r("1234567893", "", "NJ"),                    # blank: TBD
        r("1234567893", "03/01/2027", "NJ", "DME"),
        r("1234567893", "someday", "OH"),             # unreadable: skipped, counted
        r("", "05/31/2027"),
    ])
    assert out == {"1234567893": [
        {"due": "2027-03-01", "state": "NJ", "type": "DME"},
        {"due": "TBD", "state": "NJ", "type": "Non-DME Part B"},
        {"due": "2027-05-31", "state": "PA", "type": "Non-DME Part B"},
    ]}
    assert bad == 1
    assert "SECRET" not in json.dumps(out)


def test_deactivated_title_date_and_rows():
    from datetime import datetime
    from analysis.build_provider_enrichment import parse_deactivated
    rows = [("NPPES Deactivated Records as of Dec 14 2026", None),
            ("NPI", "NPPES Deactivation Date"),
            ("1234567893", "12/01/2026"),
            (2000000002, datetime(2026, 11, 3)),
            (2000000010.0, "10/02/2026"),
            ("bad", "12/01/2026"),
            ()]
    out, as_of, n = parse_deactivated(rows)
    assert out == {"1234567893": "2026-12-01", "2000000002": "2026-11-03", "2000000010": "2026-10-02"}
    assert as_of == "2026-12-14"
    assert n == 5


def test_deactivated_float_npi_cell():
    from analysis.build_provider_enrichment import parse_deactivated
    rows = [("NPI", "NPPES Deactivation Date"), (1234567893.0, "12/01/2026"), (1234567893.5, "12/01/2026")]
    out, _, n = parse_deactivated(rows)
    assert out == {"1234567893": "2026-12-01"} and n == 2


def test_deactivated_without_header_raises():
    from analysis.build_provider_enrichment import parse_deactivated
    with pytest.raises(RuntimeError, match="deactivated: missing column 'NPI'"):
        parse_deactivated([("as of Dec 14 2026",), ("Npi", "Deactivated On"), ("1234567893", "12/01/2026")])


def test_deactivated_xlsx_in_zip(tmp_path):
    from analysis.build_provider_enrichment import iter_xlsx_rows, parse_deactivated
    z = _xlsx_zip(tmp_path / "d.zip", DEACT_ROWS)
    out, as_of, n = parse_deactivated(iter_xlsx_rows(z))
    assert out == {"1234567893": "2026-12-01"} and as_of == "2026-12-14" and n == 1
    two = _xlsx_zip(tmp_path / "two.zip", DEACT_ROWS, extra_members=("other.xlsx",))
    with pytest.raises(RuntimeError, match="expected one .xlsx"):
        list(iter_xlsx_rows(two))


def test_add_to_shards_sets_dicts_and_pairs():
    from analysis.build_provider_enrichment import add_to_shards
    shards = shard_rows({}, {}, {})
    add_to_shards(shards, "ndc", {"1234567893"})
    add_to_shards(shards, "dx", {"1234567893": "2026-12-01", "2000000002": None})
    add_to_shards(shards, "or", iter([("2000000002", {"b": True})]))
    assert shards[1234567893 % NPI_BUCKETS]["1234567893"] == {"ndc": 1, "dx": "2026-12-01"}
    assert shards[2000000002 % NPI_BUCKETS]["2000000002"] == {"or": {"b": True}}


def test_date_in_file_name():
    from analysis.build_provider_enrichment import date_in_file_name
    assert date_in_file_name("https://x/OrderReferring_20261210.csv") == "2026-12-10"
    assert date_in_file_name("https://x/FISS_AR_20261210.csv") == "2026-12-10"
    assert date_in_file_name(
        "https://x/Q3_2026_Providers%20without%20Endpoints%20-30Sep2026%2003-01-16.csv") == "2026-09-30"
    assert date_in_file_name("https://x/PPEF_Enrollment_Extract_2026.09.29.csv") == "2026-09-29"
    assert date_in_file_name("https://x/Medicare_Provider_and_Supplier_Taxonomy_Crosswalk_August_2026.csv") is None
    assert date_in_file_name("https://x/revalidation_base.csv") is None
    assert date_in_file_name("https://x/Opt_Out_List_October2026_v2.csv") is None


def _ds(title, url, temporal=None):
    d = {"title": title, "distribution": [{"downloadURL": url, "mediaType": "text/csv"}]}
    if temporal:
        d["temporal"] = temporal
    return d


def test_resolve_enrollment_picks_newest_and_skips_decoys():
    from analysis.build_provider_enrichment import resolve_enrollment
    ds = [
        _ds("Order and Referring : 2026-11-11", "https://x/OrderReferring_20261110.csv"),
        _ds("Order and Referring : 2026-12-11", "https://x/OrderReferring_20261210.csv"),
        _ds("Fiscal Intermediary Shared System Attending and Rendering : 2026-12-11",
            "https://x/FISS_AR_20261210.csv"),
        _ds("Opt Out Affidavits : 2026-10-02", "https://x/Opt_Out_List_October2026_v2.csv"),
        _ds("Revalidation Due Date List : 2026-12-01", "https://x/revalidation_base.csv"),
        _ds("Revalidation Due Date List : 2024-04-01a1", "https://x/old_a1.csv"),
        _ds("Revalidation Reassignment List : 2026-12-15", "https://x/reassign.csv"),
        _ds("Revalidation Clinic Group Practice Reassignment : 2026-12-15", "https://x/group.csv"),
        _ds("Public Reporting of Missing Digital Contact Information : 2026-09-01",
            "https://x/Q3_2026_Providers%20without%20Endpoints%20-30Sep2026%2003-01-16.csv",
            [{"startDate": "2026-07-01", "endDate": "2026-09-30"}]),
        # Older dated copies of PPEF stay in the catalog; the newest title wins.
        _ds("Medicare Fee-For-Service Public Provider Enrollment : 2026-07-01",
            "https://x/PPEF_Enrollment_Extract_2026.07.17.csv"),
        _ds("Medicare Fee-For-Service Public Provider Enrollment : 2026-10-01",
            "https://x/PPEF_Enrollment_Extract_2026.09.29.csv"),
        _ds("Medicare Fee-For-Service Public Provider Enrollment : 2026-01-02",
            "https://x/PPEF_Enrollment_Extract_2026.04.01.csv"),
        _ds("Medicare Fee-For-Service  Public Provider Enrollment : 2026-12-01", "https://x/decoy.csv"),
    ]
    out = resolve_enrollment(ds)
    # The file's own date, not the catalog title's.
    assert out["ppef"] == {"url": "https://x/PPEF_Enrollment_Extract_2026.09.29.csv", "as_of": "2026-09-29"}
    assert out["order_referring"] == {"url": "https://x/OrderReferring_20261210.csv", "as_of": "2026-12-10"}
    assert out["fiss_attending"]["as_of"] == "2026-12-10"
    assert out["opt_out"]["as_of"] == "2026-10-02"  # replaced by Last Updated once read
    assert out["revalidation"] == {"url": "https://x/revalidation_base.csv", "as_of": "2026-12-01"}
    assert out["no_digital_contact"]["as_of"] == "2026-09-30"


def test_resolve_enrollment_digital_contact_falls_back_to_period_end():
    from analysis.build_provider_enrichment import ENROLLMENT_TITLES, resolve_enrollment
    ds = [_ds(f"{base} : 2026-12-01", f"https://x/{k}.csv") for k, base in ENROLLMENT_TITLES.items()
          if k not in ("no_digital_contact", "ppef")]
    ds.append(_ds(f"{ENROLLMENT_TITLES['ppef']} : 2026-10-01", "https://x/PPEF_Enrollment_Extract_2026.09.29.csv"))
    ds.append(_ds("Public Reporting of Missing Digital Contact Information : 2026-09-01",
                  "https://x/q3.csv", [{"startDate": "2026-07-01", "endDate": "2026-09-30"}]))
    out = resolve_enrollment(ds)
    assert out["no_digital_contact"]["as_of"] == "2026-09-30"
    assert out["order_referring"]["as_of"] == "2026-12-01"  # no date in the name: the title's


def test_resolve_enrollment_refuses_an_undated_ppef_file():
    """The PPEF title's date can be months from the data date, so it is never used as one."""
    import pytest
    from analysis.build_provider_enrichment import ENROLLMENT_TITLES, resolve_enrollment
    ds = [_ds(f"{base} : 2026-12-01", f"https://x/{k}.csv") for k, base in ENROLLMENT_TITLES.items()]
    with pytest.raises(RuntimeError, match="ppef: no date in the file name"):
        resolve_enrollment(ds)


def test_pick_deactivated_newest_by_date_and_v2():
    from analysis.build_provider_enrichment import pick_deactivated
    html = """
      <a href='./NPPES_Deactivated_NPI_Report_121426.zip'>Dec</a>
      <a href='./NPPES_Deactivated_NPI_Report_121426_V2.zip'>Dec V2</a>
      <a href="NPPES_Deactivated_NPI_Report_011126_V2.zip">Jan</a>
    """
    out = pick_deactivated(html)
    assert out == {"url": "https://download.cms.gov/nppes/NPPES_Deactivated_NPI_Report_121426_V2.zip",
                   "as_of": "2026-12-14"}
    with pytest.raises(RuntimeError, match="no report named"):
        pick_deactivated("<html></html>")


def test_opt_out_ignores_a_future_last_updated():
    from analysis.build_provider_enrichment import parse_opt_out
    rows = [{"NPI": "1234567893", "Optout Effective Date": "01/01/2026", "Optout End Date": "01/01/2028",
             "Eligible to Order and Refer": "Y", "Last Updated": d} for d in ("12/03/2026", "12/03/2062")]
    _, newest = parse_opt_out(rows, today="2026-12-18")
    assert newest == "2026-12-03"


def test_ppef_types_deduped_sorted_shared_and_no_names():
    from analysis.build_provider_enrichment import parse_ppef

    def row(npi, code, desc):
        return {"NPI": npi, "PROVIDER_TYPE_CD": code, "PROVIDER_TYPE_DESC": desc,
                "FIRST_NAME": "SECRET", "LAST_NAME": "SECRETNAME", "ORG_NAME": "SECRET ORG"}
    out, types = parse_ppef([
        row("1234567893", "33-06", "ORDER AND REFERRING ONLY - CARDIOLOGY"),
        row("1234567893", "14-06", "PRACTITIONER  - CARDIOVASCULAR DISEASE (CARDIOLOGY)"),
        row("1234567893", "14-06", "PRACTITIONER - CARDIOVASCULAR DISEASE (CARDIOLOGY)"),
        row("1999936853", "14-06", "PRACTITIONER - CARDIOVASCULAR DISEASE (CARDIOLOGY)"),
        row("123", "14-06", "x"), row("2000000002", "", "x"),
    ])
    assert types == [["33-06", "ORDER AND REFERRING ONLY - CARDIOLOGY"],
                     ["14-06", "PRACTITIONER - CARDIOVASCULAR DISEASE (CARDIOLOGY)"]]
    # Indexes into the table, sorted by code.
    assert out == {"1234567893": [1, 0], "1999936853": [1]}
    assert "SECRET" not in json.dumps([out, types])


def test_ppef_latin1_file(tmp_path):
    from analysis.build_provider_enrichment import REQUIRED_COLUMNS, parse_ppef, stream_csv
    p = _csv(tmp_path, "ppef.csv",
             "NPI,PROVIDER_TYPE_CD,PROVIDER_TYPE_DESC,LAST_NAME\n1234567893,12-70,PART B SUPPLIER - CLINIC/GROUP PRACTICE,PE\u00d1A\n",
             encoding="latin-1")
    assert parse_ppef(stream_csv("ppef", p, REQUIRED_COLUMNS["ppef"])) == (
        {"1234567893": [0]}, [["12-70", "PART B SUPPLIER - CLINIC/GROUP PRACTICE"]])


def test_taxonomy_crosswalk_footnotes_spaces_blank_and_multi():
    from analysis.build_provider_enrichment import parse_taxonomy_crosswalk

    def row(code, desc, tax):
        return {"MEDICARE SPECIALTY CODE": code, "MEDICARE PROVIDER/SUPPLIER TYPE DESCRIPTION": desc,
                "PROVIDER TAXONOMY CODE": tax}
    out = parse_taxonomy_crosswalk([
        row("11", "Physician/Internal Medicine", "207RC0000X"),
        row("06", "Physician/Cardiovascular Disease (Cardiology)", "207RC0000X"),
        row("87[3]", "All Other Suppliers", "332B00000X"),
        row("61", "Voluntary Health or Charitable Agency[1]", "251V00000X"),
        row("E2", "Licensed Professional Counselor", "101YP2500X "),
        row("E2", "Licensed Professional Counselor ", "101yp2500x"),
        row("73", "Mass Immunizer Roster Biller[2]", ""),
    ])
    assert out == {
        "207RC0000X": [["06", "Physician/Cardiovascular Disease (Cardiology)"], ["11", "Physician/Internal Medicine"]],
        "332B00000X": [["87", "All Other Suppliers"]],
        "251V00000X": [["61", "Voluntary Health or Charitable Agency"]],
        "101YP2500X": [["E2", "Licensed Professional Counselor"]],
    }


def test_run_build_crosswalk_missing_column_raises_before_writing(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch)
    import csv
    with (tmp_path / "raw" / "taxonomy_crosswalk.csv").open("w", newline="") as fh:
        csv.writer(fh).writerows([["Medicare Specialty Code", "PROVIDER TAXONOMY CODE"], ["08", "207Q00000X"]])
    with pytest.raises(RuntimeError, match="taxonomy_crosswalk: missing column"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()


def test_run_build_ppef_parsed_floor_raises_before_writing(tmp_path, monkeypatch):
    b = _fake_sources(tmp_path, monkeypatch)
    monkeypatch.setattr(b, "PARSED_FLOORS", {**b.PARSED_FLOORS, "npis_with_pt": 5})
    with pytest.raises(RuntimeError, match="npis_with_pt"):
        b.run_build(tmp_path / "out", raw_dir=tmp_path / "raw")
    assert not (tmp_path / "out").exists()
