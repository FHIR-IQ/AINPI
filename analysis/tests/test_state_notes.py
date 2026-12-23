"""State audit files must describe their own sample and endpoint coverage.

The note once said the sampled NPIs were missing from NPPES long after the
sample had moved to the OIG exclusion list: a false statement about named
people, in all 51 files.
"""
import json
import pathlib

import pytest

import state_findings as sf

FILES = sorted(p for p in sf.STATE_OUTPUT_DIR.glob("??.json"))


def test_all_51_slices_are_checked():
    assert len(FILES) == 51


@pytest.mark.parametrize("path", FILES, ids=lambda p: p.stem)
def test_published_note_matches_the_sample(path):
    d = json.loads(path.read_text())
    assert {s["flagged_by"] for s in d["verify_samples"]} == {"oig-leie-exclusions"}
    assert sf.verify_sample_note(d["state"], len(d["verify_samples"])) in d["notes"]
    text = json.dumps(d, ensure_ascii=False)
    assert "not present in NPPES" not in text
    assert "97% of NDH Endpoints" not in text
    assert "~3%" not in text


def test_endpoint_share_is_read_from_the_published_finding():
    d = json.loads((sf.NATIONAL_FINDINGS_DIR / "endpoint-org-linkage.json").read_text())
    sentence = sf.endpoint_link_sentence()
    assert f"{d['numerator']:,} of {d['denominator']:,}" in sentence
    assert d["release_date"] in sentence
