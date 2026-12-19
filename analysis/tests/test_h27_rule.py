"""H27 field rule (ssn_location) and the published text it produces.

Synthetic values only (000-12-3456 and the like); no real number appears here.
"""
import json
import pathlib
import re

import pytest

from analysis.h27_pii_exposure import (
    EARLIER_RELEASES,
    SSN_ALONE,
    build_notes,
    correction_note,
    ssn_location,
    zero_headline,
)

ROOT = pathlib.Path(__file__).resolve().parents[2]
FINDINGS = ROOT / "frontend" / "public" / "api" / "v1" / "findings"


def qual(value):
    return {"qualification": [{"identifier": [{"value": value}]}]}


@pytest.mark.parametrize("resource,where", [
    (qual("000-12-3456"), "identifier"),
    ({"identifier": [{"value": "000-12-3456"}]}, "identifier"),
    (qual("000-12-3456 RN-NC-A"), "identifier"),          # text after the number
    ({"name": [{"given": ["JO", "000-12-3456"]}]}, "given"),
    ({"name": [{"family": "000-12-3456"}]}, "family"),
    ({"name": "000-12-3456"}, "family"),                    # an Organization's name
])
def test_counted(resource, where):
    assert ssn_location(resource) == where


@pytest.mark.parametrize("resource", [
    {"telecom": [{"system": "fax", "value": "011-12-3456-78-9012"}]},
    {"telecom": [{"system": "phone", "value": "000-12-3456"}]},   # telecom is never read
    qual("000-12-3456-01"),
    qual("000-12-3456-78-9012"),
    qual("MD000-12-3456"),
    qual("A123-000-12-3456"),
    qual("2012-01-1234"),
    qual("000123456"),
    qual(None),
    {},
])
def test_not_counted(resource):
    assert ssn_location(resource) is None


def test_pattern_matches_the_cc0_rule():
    rule = (ROOT / "ndh_quality" / "ndh_quality" / "rules" / "rule_ssn_exposures.py").read_text()
    m = re.search(r'^ALONE = r"(.+)"$', rule, re.M)
    assert m and m.group(1) == SSN_ALONE


def test_earlier_releases_are_the_corrected_counts():
    assert EARLIER_RELEASES == (("2026-04-09", 42, 46), ("2026-05-08", 36, 41))
    note = correction_note()
    assert "46 (2026-04-09) and 41 (2026-05-08)" in note and note.endswith("give 42 and 36.")


def test_published_finding_is_what_the_generator_writes():
    pub = json.loads((FINDINGS / "pii-exposure-ndh.json").read_text())
    assert pub["numerator"] == 0
    qual_present = int(re.search(r"([\d,]+) of those Practitioner", pub["headline"])
                       .group(1).replace(",", ""))
    assert pub["headline"] == zero_headline(release=pub["release_date"],
                                            total=pub["denominator"], qual_present=qual_present)
    notes = build_notes(release=pub["release_date"], confirmed=0, states=0, in_given_name=0,
                        org_matches=0, qual_present=qual_present, total=pub["denominator"])
    assert pub["notes"].startswith(notes)
    for stale in ("46 confirmed", "41 in 2026-05-08", "46 (2026-04-09) and 41"):
        assert stale not in pub["headline"]
