"""The listing copy in the script must match docs/marketplace-listings.md.

The script's docstring promised this test before the test existed. Two copies of
the same paragraph in two files drift the moment one of them is edited, and the
one a consumer reads is the one in the script.

Also pins the two API limits that were learned by hitting them: the 120-character
subtitle cap, which the API enforces, and the category enum, which it does not.
"""
from __future__ import annotations

import importlib.util
import pathlib
import re

REPO = pathlib.Path(__file__).resolve().parent.parent.parent
DOC = REPO / "docs" / "marketplace-listings.md"

_spec = importlib.util.spec_from_file_location(
    "marketplace_publish", REPO / "analysis" / "marketplace_publish.py")
mp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mp)


def _flat(text: str) -> str:
    """Collapse whitespace so a wrapped markdown line matches an unwrapped one."""
    return re.sub(r"\s+", " ", text).strip()


def test_subtitle_matches_the_doc():
    doc = _flat(DOC.read_text())
    for spec in mp.LISTINGS:
        assert _flat(spec["subtitle"]) in doc


def test_subtitle_fits_the_api_cap():
    # Measured: create fails with "exceeds 120 characters". A 144-character
    # draft was rejected outright.
    for spec in mp.LISTINGS:
        assert len(spec["subtitle"]) <= 120, spec["name"]


def test_categories_are_real_enum_members():
    # Enumerated from the live consumer listings. An unknown value is dropped
    # silently by the API, so a typo here costs the listing its audience with
    # no error anywhere. HEALTH_AND_LIFE_SCIENCES is the one that already did.
    known = {
        "ADVERTISING_AND_MARKETING", "CLIMATE_AND_ENVIRONMENT", "COMMERCE",
        "DEMOGRAPHICS", "ECONOMICS", "EDUCATION", "ENERGY", "FINANCIAL",
        "GAMING", "GEOSPATIAL", "HEALTH", "LOOKUP_TABLES", "MANUFACTURING",
        "MEDIA", "OPEN_SOURCE", "OTHER", "PUBLIC_SECTOR", "RETAIL",
        "SCIENCE_AND_RESEARCH", "SECURITY", "SPORTS",
        "TRANSPORTATION_AND_LOGISTICS", "TRAVEL_AND_TOURISM",
    }
    for spec in mp.LISTINGS:
        assert set(spec["categories"]) <= known, spec["categories"]
        assert "HEALTH" in spec["categories"], "healthcare data needs HEALTH"


def test_description_headline_sentences_match_the_doc():
    doc = _flat(DOC.read_text())
    checked = 0
    for spec in mp.LISTINGS:
        for para in spec["description"].split("\n\n"):
            # Strip the ALLCAPS lead-in the script uses where the markdown uses
            # bold, before splitting, or the lead-in is the whole sentence.
            body = re.sub(r"^[A-Z][A-Z ,]+\.\s*", "", _flat(para))
            first = body.split(". ")[0]
            if len(first) < 40:
                continue
            assert first in doc, first[:80]
            checked += 1
    assert checked >= 5, f"only {checked} sentences compared; the test is not doing its job"


def test_policy_urls_are_the_published_ones():
    for spec in mp.LISTINGS:
        assert spec["terms_of_service"] == "https://ainpi.dev/terms"
        assert spec["privacy_policy_link"] == "https://ainpi.dev/privacy"


def test_notebook_points_at_ontology():
    src = (REPO / "analysis/notebooks/ainpi_archive_quickstart.py").read_text()
    assert "https://ainpi.dev/api/v1/ontology/ainpi-ndh.ttl" in src
    assert "DESCRIBE TABLE" in src


def test_copy_updates_match_the_doc_and_fit():
    doc = _flat(DOC.read_text())
    for spec in mp.COPY_UPDATES:
        assert len(spec["subtitle"]) <= 120, spec["name"]
        assert _flat(spec["subtitle"]) in doc, spec["name"]
        first = spec["description"].split("\n\n")[0].replace("**Overview**", "").strip()
        assert _flat(first) in doc, spec["name"]


def test_mcp_copy_names_every_registered_tool():
    src = (REPO / "frontend" / "src" / "lib" / "mcp-server.ts").read_text()
    tools = set(re.findall(r"registerTool\(\s*'([a-z_]+)'", src))
    assert len(tools) == 17
    mcp = next(c for c in mp.COPY_UPDATES if "(MCP)" in c["name"])
    named = set(re.findall(r"`([a-z_]+)`", mcp["description"]))
    assert tools <= named, sorted(tools - named)
    assert f"{len(tools)} tools" in mcp["subtitle"]


def test_skills_copy_names_every_skill_folder():
    folders = {p.parent.name for p in (REPO / "databricks" / "skills").glob("*/SKILL.md")}
    sk = next(c for c in mp.COPY_UPDATES if "Skills" in c["name"])
    named = set(re.findall(r"`([a-z-]+)`", sk["description"]))
    assert folders <= named, sorted(folders - named)


def test_update_frequency_matches_the_doc():
    # The doc said "roughly quarterly" long after CMS moved to exports every
    # few days to few weeks. Pin the stated field to the one the script sends.
    doc = _flat(DOC.read_text())
    units = {"DAILY", "HOURLY", "MINUTE", "MONTHLY", "NONE", "QUARTERLY",
             "SECOND", "WEEKLY", "YEARLY"}  # databricks-sdk marketplace.DataRefresh
    for spec in mp.LISTINGS:
        freq = spec.get("update_frequency")
        if not freq:
            continue
        assert freq["unit"] in units, freq
        assert isinstance(freq["interval"], int) and freq["interval"] > 0, freq
        assert f"interval {freq['interval']}, unit {freq['unit']}" in doc
    assert "roughly quarterly" not in doc


def test_mcp_listing_offers_the_developer_key_not_the_retired_trial():
    # /trial redirects to /access since 2026-12-22, and no 14-day key is issued.
    specs = {s["name"]: s["description"] for s in mp.LISTINGS + mp.COPY_UPDATES}
    assert "https://ainpi.dev/access" in specs["AINPI Provider Directory Audit (MCP)"]
    for name, text in specs.items():
        assert "ainpi.dev/trial" not in text, name
        assert "14-day" not in text, name
