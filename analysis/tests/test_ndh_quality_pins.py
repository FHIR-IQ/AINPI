"""Pins the copies the ndh_quality package carries to the AINPI originals.

The package is CC0 and must not import from analysis/, so the payer-directory
classifier and the provider-taxonomy system URLs are copied into it. One
matcher used twice has drifted here before; these tests fail the moment the
two copies differ, in constants or in what they classify.
"""
import ast
import pathlib
import sys

import pytest

from analysis import payer_directory as original

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ndh_quality"))
from ndh_quality import payer_directory as copy  # noqa: E402

CONSTANTS = ("DIRECTORY_RE", "PATIENT_ACCESS_RE", "NON_DIRECTORY_RE", "SHARED_HOST_SUFFIXES",
             "PLACEHOLDER_RE", "TEST_HOST_RE", "BULK_RE", "KNOWN_PAYER_DIRECTORIES",
             "PAYER_NAMED_DIRECTORIES", "KNOWN_NOT_DIRECTORIES")


@pytest.mark.parametrize("name", CONSTANTS)
def test_payer_constants_equal(name):
    assert getattr(copy, name) == getattr(original, name)


def test_payer_contract_patterns_equal():
    assert copy.CONTRACT_ID_RE.pattern == original.CONTRACT_ID_RE.pattern
    assert copy.CONTRACT_ALIAS_RE.pattern == original.CONTRACT_ALIAS_RE.pattern


ADDRESSES = [
    "https://x.example/providerdirectory/r4", "https://x.example/plan-net/r4",
    "https://eapics.ibx.com/provider/v1/fhir", "https://eapics.ibx.com/patient/v1/fhir/",
    "https://mpf.example.org/H1234/index.json", "https://mpf.example.org/fhir/r4",
    "https://acct.blob.core.windows.net/H1234/index.json", "https://acct.blob.core.windows.net/other",
    "https://api.capitalhealthplanfhir.com/r4/public-ma/", "https://api.capitalhealthplanfhir.com/r4",
    "https://thp.example.org/thp-h2256-nnn/index.json", "https://qa.example.org/pdex/r4/oauth/token",
    "", "not a url",
]


def test_payer_classification_equal():
    contracts = {"H1234": "o1", "H2256": "o2"}
    for mod in (copy, original):
        mod.check_controls(contracts, plans_present=True)
    h_copy = copy.contract_hosts(ADDRESSES, contracts)
    assert h_copy == original.contract_hosts(ADDRESSES, contracts)
    for a in ADDRESSES:
        assert copy.classify(a, contracts, h_copy) == original.classify(a, contracts, h_copy), a
    rows = [copy.classify(a, contracts, h_copy) for a in ADDRESSES]
    assert copy.summarize(rows) == original.summarize(rows)


def _assigned(path: pathlib.Path, name: str):
    for node in ast.walk(ast.parse(path.read_text())):
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise AssertionError(f"{name} not assigned in {path}")


def test_taxonomy_systems_equal():
    rule = ROOT / "ndh_quality" / "ndh_quality" / "rules" / "rule_role_specialty_agreement.py"
    h13 = ROOT / "analysis" / "h10_h13_with_crosswalk.py"
    assert _assigned(rule, "TAXONOMY_SYSTEMS") == _assigned(h13, "TAXONOMY_SYSTEMS")
