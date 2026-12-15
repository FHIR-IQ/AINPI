"""Tests for analysis/build_search_reference.py. No BigQuery calls."""
import json
import pathlib
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import build_search_reference as bsr  # noqa: E402

DATA = ROOT.parent / "frontend" / "src" / "data"


def test_zip3_keeps_states_at_one_percent_or_more():
    rows = [("152", "PA", 1000), ("152", "OH", 9), ("834", "ID", 99), ("834", "WY", 1)]
    assert bsr.zip3_states(rows) == {"152": ["PA"], "834": ["ID", "WY"]}


def test_zip3_lists_the_most_common_state_first():
    assert bsr.zip3_states([("205", "VA", 5), ("205", "DC", 258)]) == {"205": ["DC", "VA"]}


def test_zip3_drops_values_that_are_not_us_states_before_counting():
    # A military prefix holding 106 AP rows and 2 GU rows has 2 usable rows,
    # under the minimum, so it has no state rather than the wrong one.
    rows = [("965", "AP", 106), ("965", "GU", 2), ("431", "GROVE CITY", 1), ("431", "OH", 7913)]
    assert bsr.zip3_states(rows) == {"431": ["OH"]}


def test_zip3_drops_prefixes_under_five_rows_and_malformed_prefixes():
    assert bsr.zip3_states([("091", "NY", 4), ("1", "PA", 50), ("100", "NY", 5)]) == {"100": ["NY"]}


@pytest.mark.parametrize("raw, want", [
    ("FAMILY MEDICINE", "Family Medicine"),
    ("SPEECH-LANGUAGE PATHOLOGIST", "Speech-Language Pathologist"),
    ("ORTHOPAEDIC SURGERY OF THE SPINE", "Orthopaedic Surgery of the Spine"),
    ("OBSTETRICS & GYNECOLOGY", "Obstetrics & Gynecology"),
    ("WOMEN'S HEALTH", "Women's Health"),
    ("MAGNETIC RESONANCE IMAGING (MRI)", "Magnetic Resonance Imaging (MRI)"),
    ("END-STAGE RENAL DISEASE (ESRD) TREATMENT", "End-Stage Renal Disease (ESRD) Treatment"),
    ("FEDERALLY QUALIFIED HEALTH CENTER (FQHC)", "Federally Qualified Health Center (FQHC)"),
    ("CLINICAL GENETICS (M.D.)", "Clinical Genetics (M.D.)"),
    ("PH.D. MEDICAL GENETICS", "Ph.D. Medical Genetics"),
    ("MILITARY OR U.S. COAST GUARD AMBULANCE, GROUND TRANSPORT",
     "Military or U.S. Coast Guard Ambulance, Ground Transport"),
    ("IN VIVO & IN VITRO NUCLEAR MEDICINE", "In Vivo & In Vitro Nuclear Medicine"),
    ("LACTATION CONSULTANT, NON-RN", "Lactation Consultant, Non-RN"),
    ("PORTABLE X-RAY AND/OR OTHER PORTABLE DIAGNOSTIC IMAGING SUPPLIER",
     "Portable X-Ray and/or Other Portable Diagnostic Imaging Supplier"),
    ("VA", "VA"),
    ("EEG", "EEG"),
])
def test_title_case(raw, want):
    assert bsr.title_case(raw) == want


def test_taxonomy_names_keeps_only_nucc_codes_and_the_most_common_name():
    rows = [("207Q00000X", "FAMILY MEDICINE", 10), ("207Q00000X", "FAMILY MED", 2),
            ("14-50", "NURSE PRACTITIONER", 99), ("363L00000X", "", 3)]
    assert bsr.taxonomy_names(rows) == {"207Q00000X": "Family Medicine"}


def test_a_specialization_carries_its_profession():
    # The CMS display of a specialization names only the specialization.
    rows = [("104100000X", "SOCIAL WORKER", 9), ("1041C0700X", "CLINICAL", 9),
            ("363L00000X", "NURSE PRACTITIONER", 9), ("363LA2100X", "ACUTE CARE", 9),
            ("2084P0800X", "PSYCHIATRY", 9),
            ("332B00000X", "EQUIPMENT", 9), ("332BC3200X", "CUSTOMIZED EQUIPMENT", 9)]
    assert bsr.taxonomy_names(rows) == {
        "104100000X": "Social Worker", "1041C0700X": "Social Worker, Clinical",
        "363L00000X": "Nurse Practitioner", "363LA2100X": "Nurse Practitioner, Acute Care",
        # 208400000X has no name in the file, so this one stays as it is.
        "2084P0800X": "Psychiatry",
        # Already says it.
        "332B00000X": "Equipment", "332BC3200X": "Customized Equipment",
    }


def test_an_empty_result_is_refused(tmp_path):
    with pytest.raises(SystemExit):
        bsr.write_json(tmp_path / "x.json", {}, minimum=1)
    assert not (tmp_path / "x.json").exists()


def test_main_reads_local_csvs_without_bigquery(tmp_path):
    z, s = tmp_path / "z.csv", tmp_path / "s.csv"
    z.write_text("z3,state,n\n" + "".join(f"{i:03d},PA,10\n" for i in range(100, 1000)))
    s.write_text("code,display,n\n" + "".join(f"{i:03d}Q00000X,NAME,10\n" for i in range(200, 800)))
    bsr.main(["--zip3-csv", str(z), "--names-csv", str(s), "--out-dir", str(tmp_path)])
    assert json.loads((tmp_path / "zip3-states.json").read_text())["152"] == ["PA"]
    assert json.loads((tmp_path / "taxonomy-names.json").read_text())["207Q00000X"] == "Name"


def test_queries_run_under_a_byte_cap():
    src = (ROOT / "build_search_reference.py").read_text()
    assert "job_config=bq_job_config(" in src


def test_committed_files_are_sane():
    zip3 = json.loads((DATA / "zip3-states.json").read_text())
    names = json.loads((DATA / "taxonomy-names.json").read_text())
    assert len(zip3) > 850 and zip3["152"] == ["PA"] and zip3["100"] == ["NY"]
    assert all(s in bsr.VALID_US_JURISDICTIONS for v in zip3.values() for s in v)
    assert len(names) > 700 and names["207Q00000X"] == "Family Medicine"
    assert names["1041C0700X"] == "Social Worker, Clinical"
    assert names["363LA2100X"] == "Nurse Practitioner, Acute Care"
    assert names["2084P0800X"] == "Psychiatry"
