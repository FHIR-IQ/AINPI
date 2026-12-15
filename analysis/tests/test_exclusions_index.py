import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import pytest  # noqa: E402

from build_exclusions_index import check_controls, index_rows  # noqa: E402

LEIE = {"NPI": "1234567893", "EXCLDATE": "20190115", "EXCLTYPE": "1128a1", "REINDATE": "00000000"}
SAM = {"npi": "1234567893", "active_date": "2020-02-01", "first_name": "JANE",
       "last_name": "DOE", "excluding_agency": "HHS", "record_status": "Active"}


def test_rows_from_leie_and_sam():
    rows = index_rows(leie=[LEIE], sam=[SAM])
    assert len(rows) == 2
    assert {r["source"] for r in rows} == {"leie", "sam"}
    leie = next(r for r in rows if r["source"] == "leie")
    assert leie["date"] == "2019-01-15"
    assert leie["excl_type"] == "1128a1"
    sam = next(r for r in rows if r["source"] == "sam")
    assert sam["date"] == "2020-02-01"
    assert (sam["sam_first"], sam["sam_last"], sam["sam_agency"]) == ("JANE", "DOE", "HHS")


def test_reinstated_and_inactive_dropped():
    rows = index_rows(
        leie=[{**LEIE, "REINDATE": "20210101"}],
        sam=[{**SAM, "record_status": "Inactive"}],
    )
    assert rows == []


def test_blank_reindate_and_bad_npi_handled():
    rows = index_rows(
        leie=[{**LEIE, "REINDATE": ""}, {**LEIE, "NPI": "0000000000"}, {**LEIE, "NPI": "123"}],
        sam=[{**SAM, "npi": ""}],
    )
    assert len(rows) == 1 and rows[0]["source"] == "leie"


def test_one_row_per_npi_and_source():
    rows = index_rows(leie=[LEIE, {**LEIE, "EXCLDATE": "20180101"}], sam=[])
    assert len(rows) == 1
    assert rows[0]["date"] == "2018-01-01"


def test_refuses_empty_reference():
    with pytest.raises(ValueError, match="LEIE"):
        check_controls(leie_source_rows=0, sam_source_rows=500, leie_rows=2000, sam_rows=200)
    with pytest.raises(ValueError, match="SAM"):
        check_controls(leie_source_rows=500, sam_source_rows=0, leie_rows=2000, sam_rows=200)


def test_refuses_implausibly_few_kept_rows():
    with pytest.raises(ValueError, match="LEIE"):
        check_controls(leie_source_rows=5000, sam_source_rows=500, leie_rows=999, sam_rows=200)
    with pytest.raises(ValueError, match="SAM"):
        check_controls(leie_source_rows=5000, sam_source_rows=500, leie_rows=2000, sam_rows=99)
    check_controls(leie_source_rows=5000, sam_source_rows=500, leie_rows=2000, sam_rows=200)
