"""Pure-function tests for analysis/ingest_cms_ownership.py (no network)."""
import csv
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

import ingest_cms_ownership as m  # noqa: E402


def test_norm_ccn_pads_all_digit_short_ccns():
    assert m.norm_ccn("50128") == "050128"
    assert m.norm_ccn(" 40004 ") == "040004"
    assert m.norm_ccn("440058") == "440058"


def test_norm_ccn_leaves_lettered_and_long_ccns():
    assert m.norm_ccn("39T204A") == "39T204A"
    assert m.norm_ccn("39203900") == "39203900"
    assert m.norm_ccn("") == ""
    assert m.norm_ccn(None) == ""


def test_pick_dataset_takes_newest_dated_title():
    datasets = [
        {"title": "Hospital All Owners : 2026-08-01", "id": "old"},
        {"title": "Hospital All Owners : 2026-11-01", "id": "new"},
        {"title": "Hospital All Owners - Something Else : 2026-12-01", "id": "other"},
        {"title": "Hospital Enrollments : 2026-11-01", "id": "enroll"},
    ]
    assert m.pick_dataset(datasets, "Hospital All Owners")["id"] == "new"
    assert m.pick_dataset(datasets, "Hospital Enrollments")["id"] == "enroll"


def test_pick_dataset_accepts_bare_title_and_misses_cleanly():
    assert m.pick_dataset([{"title": "Hospital Enrollments", "id": "bare"}],
                          "Hospital Enrollments")["id"] == "bare"
    assert m.pick_dataset([{"title": "Unrelated"}], "Hospital Enrollments") is None


def test_build_pads_ccn_from_enrollments(tmp_path):
    enroll = tmp_path / "enroll.csv"
    owners = tmp_path / "owners.csv"
    with enroll.open("w", encoding="latin-1", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["ENROLLMENT ID", "NPI", "CCN", "ENROLLMENT STATE"])
        w.writerow(["E1", "1234567893", "50128", "CA"])
    with owners.open("w", encoding="latin-1", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["ENROLLMENT ID", "ORGANIZATION NAME", "ORGANIZATION NAME - OWNER",
                    "ROLE TEXT - OWNER", "PERCENTAGE OWNERSHIP"])
        w.writerow(["E1", "EXAMPLE HOSPITAL", "EXAMPLE HOLDINGS LLC",
                    "5% OR GREATER DIRECT OWNERSHIP INTEREST", "100"])
    rows, _ = m.build(owners, enroll)
    assert [r["ccn"] for r in rows] == ["050128"]
