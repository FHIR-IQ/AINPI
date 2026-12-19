"""The PECOS ingest resolves its data.json titles the way the enrichment build does."""
from __future__ import annotations

import json
import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))

import analysis.ingest_pecos_affiliations as pecos  # noqa: E402
from analysis.build_provider_enrichment import ENROLLMENT_TITLES  # noqa: E402


def _ds(title, url):
    return {"title": title, "modified": title[-10:],
            "distribution": [{"format": "API", "accessURL": "https://x/api"},
                             {"format": "CSV", "mediaType": "text/csv", "downloadURL": url}]}


CATALOG = {"dataset": [
    _ds("Medicare Fee-For-Service Public Provider Enrollment : 2026-07-01", "https://x/PPEF_2026.07.17.csv"),
    _ds("Medicare Fee-For-Service Public Provider Enrollment : 2026-10-01", "https://x/PPEF_2026.09.29.csv"),
    _ds("Revalidation Reassignment List : 2026-12-15", "https://x/reassign.csv"),
    _ds("Revalidation Reassignment List : 2026-11-15", "https://x/reassign_old.csv"),
]}


def test_ppef_title_is_the_enrichment_builds():
    assert pecos.PPEF_TITLE == ENROLLMENT_TITLES["ppef"] == "Medicare Fee-For-Service Public Provider Enrollment"
    assert pecos.SOURCES["ppef"][2] == pecos.PPEF_TITLE


def test_open_titles_resolve_to_the_newest_dated_release(monkeypatch):
    monkeypatch.setattr(pecos, "_get", lambda url: json.dumps(CATALOG))
    assert pecos.resolve_url("open", pecos.PPEF_TITLE) == ("https://x/PPEF_2026.09.29.csv", "2026-10-01")
    assert pecos.resolve_url("open", pecos.REASSIGNMENT_TITLE) == ("https://x/reassign.csv", "2026-12-15")
    with pytest.raises(RuntimeError, match="no dated title"):
        pecos.resolve_url("open", "Medicare Fee-For-Service  Public Provider Enrollment")
