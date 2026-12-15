import csv
import io
import json
import pathlib
import sys
from datetime import datetime, timezone

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import pytest  # noqa: E402

import suppression  # noqa: E402
from build_exclusions_index import (  # noqa: E402
    FIELDS, LEIE_TABLE, SAM_TABLE, build, check_controls, index_rows, source_dates, to_csv,
)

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


ORG_SAM = {"npi": "2000000002", "active_date": "2021-03-04", "name": "EXAMPLE CLINIC, LLC",
           "first_name": "", "last_name": "", "excluding_agency": "HHS", "record_status": "Active"}


def test_every_sam_name_under_one_npi_is_kept():
    rows = index_rows(leie=[], sam=[
        {**SAM, "first_name": "JOHN", "last_name": "ROE", "active_date": "2015-01-01"},
        SAM,
        {**SAM, "first_name": "Jane", "last_name": "Doe.", "active_date": "2018-05-05"},
    ])
    assert [(r["sam_last"], r["date"]) for r in rows] == [("Doe.", "2018-05-05"), ("ROE", "2015-01-01")]


def test_sam_name_is_the_last_column_and_tells_firms_apart():
    assert FIELDS == ["npi", "source", "date", "excl_type", "sam_first", "sam_last", "sam_agency", "sam_name"]
    rows = index_rows(leie=[LEIE], sam=[ORG_SAM, {**ORG_SAM, "name": "OTHER CLINIC"}])
    assert [r["sam_name"] for r in rows if r["source"] == "sam"] == ["EXAMPLE CLINIC, LLC", "OTHER CLINIC"]
    assert next(r for r in rows if r["source"] == "leie")["sam_name"] == ""


def test_output_order_does_not_depend_on_input_order():
    sam = [ORG_SAM, {**ORG_SAM, "name": "OTHER CLINIC"}, SAM, {**SAM, "last_name": "ROE"}]
    assert index_rows([LEIE], sam) == index_rows([LEIE], sam[::-1])


DEC15 = datetime(2026, 12, 15, 9, 30, tzinfo=timezone.utc)
MAY1 = datetime(2026, 5, 1, 2, 0, tzinfo=timezone.utc)


def test_each_source_has_its_own_date():
    assert source_dates(DEC15, MAY1, "2026-04-30") == ("2026-12-15", "2026-04-30")


def test_the_sam_date_is_never_later_than_its_load():
    assert source_dates(DEC15, MAY1, "2031-01-01") == ("2026-12-15", "2026-05-01")


@pytest.mark.parametrize("leie,sam,newest,name", [
    (None, MAY1, "2026-04-30", "LEIE"), (DEC15, None, "2026-04-30", "SAM"),
    (DEC15, MAY1, None, "SAM"), (DEC15, MAY1, "", "SAM"), (DEC15, MAY1, "04/30/2026", "SAM"),
    (DEC15, MAY1, "2026-02-31", "SAM"),
])
def test_a_source_with_no_date_stops_the_build(leie, sam, newest, name):
    with pytest.raises(ValueError, match=name):
        source_dates(leie, sam, newest)


class _Job:
    total_bytes_billed = 10

    def __init__(self, rows):
        self._rows = rows

    def result(self):
        return self._rows


class FakeClient:
    def __init__(self, sam_newest="2026-04-30"):
        self.sam_newest, self.seen = sam_newest, []

    def query(self, sql, job_config=None):
        self.seen.append((sql, job_config))
        if "MAX(" in sql:
            return _Job([{"newest": self.sam_newest}])
        if LEIE_TABLE in sql:
            return _Job([{**LEIE, "NPI": f"{1000000000 + i}"} for i in range(1000)])
        assert SAM_TABLE in sql
        return _Job([{**SAM, "npi": f"{1000000000 + i}"} for i in range(100)] + [SAM, {**SAM, "last_name": "ROE"}])

    def get_table(self, name):
        return type("T", (), {"modified": DEC15 if name == LEIE_TABLE else MAY1})()


def test_build_writes_both_dates_and_counts_every_row():
    client = FakeClient()
    rows, side, _ = build(client, "CAPPED")
    assert (side["leie_as_of"], side["sam_as_of"]) == ("2026-12-15", "2026-04-30")
    assert (side["leie_rows"], side["sam_rows"]) == (1000, 102)
    assert len(rows) == 1102
    assert all(cfg == "CAPPED" for _, cfg in client.seen)
    # The newest date is read over the whole table: most SAM rows carry no NPI.
    newest = next(sql for sql, _ in client.seen if "MAX(" in sql)
    assert "npi" not in newest.lower() and "creation_date" in newest
    assert any("first_name" in sql and " name," in sql for sql, _ in client.seen)


def test_build_stops_when_sam_has_no_date():
    with pytest.raises(ValueError, match="SAM"):
        build(FakeClient(sam_newest=None), "CAPPED")


def test_a_removal_takes_every_row_of_the_npi_and_the_counts_still_add_up(tmp_path, monkeypatch):
    monkeypatch.setattr(suppression, "PUBLIC_ROOT", tmp_path / "public")
    monkeypatch.setattr(suppression, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(suppression, "MIRROR_ROOT", tmp_path / "mirror")
    public = tmp_path / "public"
    public.mkdir()
    rows, side, _ = build(FakeClient(), "CAPPED")
    (public / "exclusions-index.csv").write_text(to_csv(rows))
    (public / "exclusions-index.json").write_text(json.dumps(side, indent=2) + "\n")
    suppression.apply([public], {"1234567893"})
    left = list(csv.DictReader(io.StringIO((public / "exclusions-index.csv").read_text())))
    after = json.loads((public / "exclusions-index.json").read_text())
    assert not any(r["npi"] == "1234567893" for r in left)
    assert after["suppressed_rows"] == 2
    assert len(left) + after["suppressed_rows"] == after["leie_rows"] + after["sam_rows"]
    assert suppression.check([public], {"1234567893"}) == ({}, {})
