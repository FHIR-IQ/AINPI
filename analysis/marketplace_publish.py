"""Create or update the AINPI Databricks Marketplace listings from a spec.

WHY A SCRIPT

Listing copy that lives only in a web form cannot be reviewed, diffed or
re-applied. The wording here is the same wording in docs/marketplace-listings.md,
so a change goes through the same review as code.

THE ONE STEP THIS CANNOT DO

A listing hangs off a provider profile, and the provider profile has no create
API. GET /api/2.1/marketplace-provider/providers works and POST to the same path
returns "No API found", so the profile is console-only: Marketplace provider
console, Profiles, then fill in name, icon, description, website, business and
support email, and the terms and privacy links. It also requires an icon file,
which this repo does not have.

Once the profile exists this script does the rest:

    python analysis/marketplace_publish.py --check     # what is missing
    python analysis/marketplace_publish.py --publish   # create or update
    python analysis/marketplace_publish.py --status
    python analysis/marketplace_publish.py --update-copy   # MCP and skills listings
"""
from __future__ import annotations

import argparse
import json
import pathlib
import subprocess
import sys
import tempfile

REPO = pathlib.Path(__file__).resolve().parent.parent
SHARE = "ainpi-ndh-archive"

# Copy is duplicated from docs/marketplace-listings.md on purpose: that file is
# the human-readable source of truth and this is the machine-applied form. A
# test asserts the headline sentences match so they cannot drift apart.
# Measured, not assumed: the API rejects a subtitle over 120 characters. The
# first draft was 144 and the create failed on it.
ARCHIVE_SUBTITLE = (
    "By AINPI: past releases that CMS no longer serves, diffable in one query. "
    "Not affiliated with or endorsed by CMS."
)

ARCHIVE_DESCRIPTION = """CMS publishes the National Provider Directory as a bulk FHIR export and serves only the current version. When a new release lands, the previous one is gone from the source. This archive keeps the ones we captured. That is the entire product, and it is free.

WHAT IS IN IT. Five releases so far, 2026-05-08, 2026-08-20, 2026-10-07, 2026-11-03 and 2026-12-10, 147,649,880 rows across six tables: Practitioner, PractitionerRole, Organization, OrganizationAffiliation, Location and Endpoint. Every row carries the untouched FHIR resource JSON, plus flattened columns so ordinary questions do not require JSON parsing. Every release is extracted by the same code, so comparing them is not comparing two parsers. Each table is partitioned by release_date, which makes a cross-release comparison a WHERE clause rather than a download.

ORGANIZATION TO ENDPOINT. Two further tables, org_endpoint and org_endpoint_summary, map FHIR endpoint URLs to organization NPIs and to the EHR vendor behind them, where either source says so. A source column says where each row came from: the directory's own managingOrganization, or the public endpoint files of eight EHR vendors. The vendor rows are each vendor's own claim; CMS has not checked them. Where the two sources name different organizations for one URL, both rows are kept. 40,005 of the 68,888 vendor rows name an organization without an NPI.

MEASURES. A further table, measures, holds the measure series: a fixed set of questions asked of every release, one row per question and release_date, with the numerator, denominator and value as AINPI published them. A comparable_to_previous column says whether two consecutive points can be read as a trend; a change of definition is marked as a break, not a move. A missing row means AINPI withheld that point, usually because a zero could not be told apart from a field that was never read. It is not a zero. Where a published value was later corrected, the row carries both the current value and the value first published.

DIRECTORY READINGS. A further table, directory_readings, holds the rows behind https://ainpi.dev/readings: AINPI's open data-quality rules (CC0) run against each archived release, one row per rule, rule version and release_date. A rule with no row for a release was not measured; it is not a zero. A row whose status is error or control_failed carries no value, numerator, denominator or detail. Superseded rows are kept with live = false, so filter on live for the current reading.

COLUMN COMMENTS AND ONTOLOGY. Every table and column carries a comment that says what the field holds and, for columns read from the NDH, which FHIR element it comes from. AINPI also serves an ontology file, ainpi-ndh.ttl, at https://ainpi.dev/api/v1/ontology/ainpi-ndh.ttl.

WHAT IT IS FOR. Questions that need two releases at once. One worked example, included as a notebook: between May and August CMS added about seven million PractitionerRole records, a 173% rise. The share of clinicians who have one moved 4.5 points, from 26.9% to 31.4%. The rest went to people the directory already described, taking the average covered clinician from two role records to nearly five. That is a real improvement and a different improvement from covering more people, and a headline record count cannot tell them apart. The 2026-10-07 release then removed 5.5 million PractitionerRole records, and coverage held, which is the same lesson read in reverse.

BEFORE YOU WRITE A DIFF. Practitioner ids embed the NPI and are stable across releases. Organization ids are stable for provider records, which are NPI-keyed; its tax records (about half the table in August, under 4% in October) carry a random UUID. CMS regenerated Endpoint and Location ids at 2026-05-08 and again at 2026-08-20 (zero overlap with the previous release each time), so an _id join can report false churn; join Endpoint on _address for every pair. The table comments carry the same warning and the notebook demonstrates it.

WHERE IT COMES FROM. Maintained by AINPI (ainpi.dev), a public-interest audit of federal provider directory data. Every measurement it publishes is pre-registered before the numbers are computed, the compute scripts are open, and corrections are published when a source changes underneath a claim.

LICENCE. The underlying federal files are US government works and are not subject to copyright. AINPI claims no rights over them and grants none, because it has none to grant. The compilation and the extraction code are Apache-2.0. Attribution is requested rather than required, for a practical reason: a figure quoted without its release date cannot be checked against the release it came from.

NOT A SOURCE OF TRUTH ABOUT ANY INDIVIDUAL. This is a measurement of a federal file. Do not make an enrolment, credentialing, payment or network decision about a named provider from a record here without checking the primary sources: the NPPES registry, the OIG exclusions list, and SAM.gov.

CORRECTIONS WELCOME. If a number here disagrees with something you can verify, we would rather hear it: https://github.com/FHIR-IQ/AINPI/issues"""

# Listings created in the provider console rather than by this script. The
# MCP listing carries a connection, not a share, and the skills listing was
# made in the console's agent-skills flow, so a full create body from LISTINGS
# would not describe either. --update-copy changes only their subtitle and
# description, keeps every other field the server holds, and reads them back.
MCP_SUBTITLE = (
    "By AINPI: 17 tools to look up providers, check rosters, find FHIR "
    "endpoints and read the audit. Not affiliated with CMS."
)

MCP_DESCRIPTION = """**Overview**
An MCP server that lets an agent ask what the CMS National Provider Directory (NPD) and the other public federal sources say about a provider or organization, and what the AINPI audit measured about that data. Every answer names its source and that source's date, and says "not checked" rather than "none" when a source could not be read.

**Getting a key**
Install with an AINPI API key as the bearer token. A developer key is free and self-serve at https://ainpi.dev/access, with no call and no contract. It has no end date and lapses after 90 days without use. The same server works without a key outside Databricks at https://ainpi.dev/api/mcp, and with OAuth sign-in at https://ainpi.dev/api/account/mcp.

**Tools**
Providers and organizations
- `lookup_npi`: the same profile ainpi.dev/provider/<NPI> shows, with a record check across the NPD, NPPES, exclusion lists and endpoints.
- `search_practitioners`: find people by name, specialty, credential and place.
- `search_organizations`, `lookup_organization`: find organizations, and the FHIR endpoints attributed to one, labelled by source.
- `get_record_issues`: where the public sources disagree about an NPI, and where each can be corrected.

Endpoints and payers
- `find_clinical_endpoints`: FHIR endpoints and Direct addresses for an NPI, each marked deterministic or inferred.
- `get_endpoint_capabilities`: what a known FHIR endpoint says about itself (FHIR version, software, SMART).
- `check_payer_directory_listing`: whether four payers' public FHIR directories list a provider.

Exclusions, enrollment and rosters
- `check_exclusions`: up to 25 NPIs against the OIG LEIE and SAM.gov exclusion lists.
- `check_medicare_enrollment`: one NPI against six CMS public files, among them Order and Referring, Opt Out Affidavits and the Revalidation Due Date List.
- `verify_roster`: a list of NPIs checked against the NPD, live NPPES, OIG and SAM, and endpoint reach, one row per provider.

The audit
- `list_findings`, `get_finding`, `get_state_audit`, `check_npi_cohort`: published findings with numerator, denominator and method; a state's slice with verification links; the high-risk cohort.

Endpoint feedback sandbox
- `report_interaction`, `get_interaction_report`: a test service for the proposed NPD Endpoint Feedback API; needs a working-group key.

**What a result does and does not mean**
A flag means public federal sources disagree about a provider, not that anyone did anything wrong. SAM matches are flagged for review unless the name matches NPPES. Exclusion and enrollment files each carry their own date, and a copy past its age limit reads as not checked.

**Related listings**
"CMS National Provider Directory: Release Archive" and "AINPI Provider Data Skills", from the same provider.

AINPI is independent research. It is not produced, reviewed or endorsed by CMS."""

SKILLS_SUBTITLE = (
    "By AINPI. Nine agent skills for provider directory data: audits, matching, "
    "roster checks, FHIR endpoints, analysis."
)

SKILLS_DESCRIPTION = """Nine agent skills that teach an agent how to work with provider data: what to check, which traps to avoid and how to report a number so someone can verify it. They pair with two other listings from the same provider: CMS National Provider Directory: Release Archive, and AINPI Provider Directory Audit (MCP). `provider-directory`, `provider-roster-reconciliation` and `npd-endpoint-feedback` are specific to AINPI and the NPD; the other six apply to any provider dataset. AINPI is independent research. These skills are not produced, reviewed or endorsed by CMS or Databricks.

**The skills**
- `provider-directory` queries the archive of the CMS National Provider Directory and calls the MCP tools, including the provider profile, exclusion and Medicare enrollment checks.
- `provider-data-quality` audits a directory for accuracy, completeness and currency, and adds a positive control to any check that can return zero.
- `provider-entity-resolution` matches practitioners and organizations across sources and states its match rate.
- `provider-roster-reconciliation` sorts roster rows into act now, review and confirmed against the directory, NPPES and the OIG and SAM exclusion lists.
- `fhir-endpoint-assessment` separates an endpoint that is listed from one that responds and one that can be used.
- `provider-data-answers` keeps SQL and tool answers grounded, and abstains when the data cannot support an answer.
- `healthcare-data-analyst` covers analysis of directory, claims, enrollment, quality and FHIR data from question to result.
- `provider-data-mdm` covers provider master data for credentialing, directories and quality measurement.
- `npd-endpoint-feedback` finds references in the public NPD FHIR API and builds, checks and sends reports to the AINPI sandbox of the proposed NPD Endpoint Feedback API.

**Where the guidance comes from.** Measured failures in this project's own audit of the federal directory, and published research on directory accuracy, record linkage and grounded question answering. Each skill lists its sources or the AINPI findings it takes its definitions from.

**What the skills do not do.** They contain instructions and, for one skill, a small script; not data. A flag they help produce is a reason to check a primary source, not a finding about a provider.

**Requirements.** A Databricks workspace that can use Unity Catalog agent skills, which are in preview; your workspace may need the preview turned on. The same skills install in Claude Code from the public repository: `/plugin marketplace add FHIR-IQ/AINPI`, then `/plugin install provider-data-skills@ainpi`.

**Licence.** Apache-2.0. Terms at https://ainpi.dev/terms"""

COPY_UPDATES = [
    {"name": "AINPI Provider Directory Audit (MCP)",
     "subtitle": MCP_SUBTITLE, "description": MCP_DESCRIPTION},
    {"name": "AINPI Provider Data Skills",
     "subtitle": SKILLS_SUBTITLE, "description": SKILLS_DESCRIPTION},
]


LISTINGS = [
    {
        "key": "archive",
        "name": "CMS National Provider Directory: Release Archive",
        "subtitle": ARCHIVE_SUBTITLE,
        "description": ARCHIVE_DESCRIPTION,
        # Enumerated from the 2,076 live consumer listings, not guessed. The
        # healthcare value is HEALTH. HEALTH_AND_LIFE_SCIENCES is not a member
        # of the enum and the API drops it silently: the create returns 200 and
        # the listing comes back carrying only PUBLIC_SECTOR. For a healthcare
        # dataset that is the one category worth losing least.
        "categories": ["HEALTH", "PUBLIC_SECTOR"],
        "share": SHARE,
        "visibility": "PUBLIC",
        "terms_of_service": "https://ainpi.dev/terms",
        "privacy_policy_link": "https://ainpi.dev/privacy",
        "notebook": "analysis/notebooks/ainpi_archive_quickstart.py",
        "notebook_display_name": "Release archive quickstart",
        # These drive Marketplace faceted search. Ours were all empty, which is
        # not neutral: a consumer filtering to free healthcare data with a
        # notebook does not see a listing that declares none of those things.
        # Measured across the 2,076 live consumer listings, 1,129 leave `cost`
        # unset, so filling it is cheap differentiation rather than table stakes.
        "cost": "FREE",
        "listing_type": "STANDARD",
        "assets": ["ASSET_TYPE_DATA_TABLE", "ASSET_TYPE_NOTEBOOK"],
        "data_source": "CMS National Provider Directory bulk FHIR export (directory.cms.gov)",
        "documentation_link": "https://ainpi.dev/archive",
        "license": "https://ainpi.dev/data-license",
        "geographical_coverage": '["United States"]',
        # CMS now publishes an export every few days to few weeks (seven from
        # 2026-10-14 to 2026-12-10). ndh-release-watch.yml copies each raw
        # export within a day, but releases reach the share only when loaded by
        # hand: 2026-10-13, 2026-11-18 and 2026-12-13 so far. This is that
        # observed pace, not a commitment. The unit is a DataRefresh enum
        # member (databricks-sdk marketplace.DataRefresh); the API drops
        # unknown enum values without an error.
        "update_frequency": {"interval": 1, "unit": "MONTHLY"},
    },
]


def sh(args: list[str]) -> tuple[int, str]:
    p = subprocess.run(args, capture_output=True, text=True)
    return p.returncode, (p.stdout or p.stderr)


def provider_id() -> str | None:
    rc, out = sh(["databricks", "api", "get", "/api/2.1/marketplace-provider/providers"])
    if rc != 0:
        return None
    try:
        data = json.loads(out or "{}")
    except json.JSONDecodeError:
        return None
    providers = data.get("providers") or []
    return providers[0].get("id") if providers else None


def do_check() -> bool:
    ok = True
    pid = provider_id()
    if pid:
        print(f"  provider profile: {pid}")
    else:
        ok = False
        print("  provider profile: MISSING. This is the one step with no API.")
        print("    Marketplace provider console > Profiles. Needs an icon file,")
        print("    description, website, business and support email, and the")
        print("    terms and privacy links (both already live on ainpi.dev).")

    # --include-shared-data is required. Without it the response carries only
    # the share's metadata and no objects at all, so a healthy six-table share
    # reads as empty and the preflight blocks a publish that should proceed.
    rc, out = sh(["databricks", "shares", "get", SHARE, "--include-shared-data"])
    shared = len(json.loads(out).get("objects", [])) if rc == 0 else 0
    print(f"  share {SHARE}: {shared} table(s)" if rc == 0 else f"  share {SHARE}: NOT FOUND")
    if rc != 0 or shared != 6:
        ok = False

    for spec in LISTINGS:
        nb = REPO / spec["notebook"]
        print(f"  notebook {spec['notebook']}: {'present' if nb.exists() else 'MISSING'}")
        if not nb.exists():
            ok = False

    # curl, not urllib. Python's TLS stack fails against local interception and
    # WAF-fronted hosts, and it fails as URLError, which reads exactly like the
    # page being down. It reported all three of these unreachable while curl got
    # 200. Same lesson as H26, H46 and the vendor downloads in H51.
    for url in ("https://ainpi.dev/terms", "https://ainpi.dev/privacy",
                "https://ainpi.dev/data-license"):
        rc, out = sh(["curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}",
                      "-L", "--max-time", "20", url])
        code = out.strip() if rc == 0 else f"curl exit {rc}"
        print(f"  {url}: {code}")
        if code != "200":
            ok = False
    return ok


NOTEBOOK_WS_DIR = "/Users/gene@fhiriq.com"


def listing_files(lid: str) -> list[dict]:
    rc, out = sh(["databricks", "api", "get",
                  f"/api/2.1/marketplace-provider/files"
                  f"?file_parent.parent_id={lid}&file_parent.file_parent_type=LISTING"])
    if rc != 0:
        return []
    try:
        return json.loads(out or "{}").get("file_infos", []) or []
    except json.JSONDecodeError:
        return []


def attach_notebook(lid: str, spec: dict) -> bool:
    """Export the notebook to HTML and attach it to the listing.

    The listing description says the notebook is included, so it has to be. A
    description that promises a worked example the listing does not carry is
    the one kind of defect this project cannot ship.

    Three things here were found by probing, not by reading:

    - Marketplace wants an HTML *export*, not the source. `text/html` is the
      only mime type EMBEDDED_NOTEBOOK accepts; x-ipynb, text/x-python,
      application/json and octet-stream are each rejected by name.
    - The presigned PUT is signed over `host;x-amz-server-side-encryption`, so
      the upload must send `x-amz-server-side-encryption: AES256` and must not
      add a Content-Type. Either mistake is a 403 with no explanation.
    - The URL expires in 900 seconds, so create and upload without pausing.

    The new file is uploaded before the old one is deleted. The other order
    leaves the listing with no notebook if the upload fails.
    """
    src = REPO / spec["notebook"]
    ws = f"{NOTEBOOK_WS_DIR}/{src.stem}"
    html = pathlib.Path(tempfile.gettempdir()) / f"{src.stem}.html"

    rc, out = sh(["databricks", "workspace", "import", ws, "--file", str(src),
                  "--language", "PYTHON", "--format", "SOURCE", "--overwrite"])
    if rc != 0:
        print(f"    NOTEBOOK import failed: {out[:200]}")
        return False
    html.unlink(missing_ok=True)
    rc, out = sh(["databricks", "workspace", "export", ws, "--format", "HTML",
                  "--file", str(html)])
    if rc != 0 or not html.exists() or html.stat().st_size == 0:
        print(f"    NOTEBOOK export failed: {out[:200]}")
        return False

    before = [f["id"] for f in listing_files(lid)
              if f.get("marketplace_file_type") == "EMBEDDED_NOTEBOOK"]
    rc, out = sh(["databricks", "provider-files", "create", "--json", json.dumps({
        "file_parent": {"parent_id": lid, "file_parent_type": "LISTING"},
        "marketplace_file_type": "EMBEDDED_NOTEBOOK",
        "mime_type": "text/html",
        "display_name": spec["notebook_display_name"],
    })])
    if rc != 0:
        print(f"    NOTEBOOK create failed: {out[:200]}")
        return False
    created = json.loads(out)
    rc, code = sh(["curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}",
                   "-X", "PUT", "-H", "x-amz-server-side-encryption: AES256",
                   "--data-binary", f"@{html}", created["upload_url"]])
    if code.strip() != "200":
        print(f"    NOTEBOOK upload failed: HTTP {code.strip()}")
        sh(["databricks", "provider-files", "delete", created["file_info"]["id"]])
        return False
    for old in before:
        sh(["databricks", "provider-files", "delete", old])
    print(f"    notebook attached: {created['file_info']['id']} "
          f"({html.stat().st_size:,} bytes)")
    return True


def do_publish(private: bool = False) -> bool:
    pid = provider_id()
    if not pid:
        raise SystemExit("no provider profile; run --check for what to do in the console")
    rc, out = sh(["databricks", "provider-listings", "list"])
    existing = {}
    if rc == 0:
        try:
            for l in json.loads(out or "[]"):
                existing[(l.get("summary") or {}).get("name")] = l.get("id")
        except json.JSONDecodeError:
            pass

    ok = True
    for spec in LISTINGS:
        body = {"listing": {
            "summary": {
                "name": spec["name"],
                "subtitle": spec["subtitle"],
                "provider_id": pid,
                "categories": spec["categories"],
                "listingType": spec.get("listing_type", "STANDARD"),
                "setting": {"visibility": "PRIVATE" if private else spec["visibility"]},
                "share": {"name": spec["share"], "type": "FULL"},
                # Visibility is a setting on a draft. Publishing is a separate
                # state, and the API defaults it to DRAFT while omitting the
                # field from every response (proto zero value), so a listing
                # created here with visibility=PUBLIC reads as public on the
                # provider side and does not exist on the consumer side. That
                # is what happened between 2026-09-06 and 2026-09-15.
                "status": "PUBLISHED",
            },
            "detail": {
                "description": spec["description"],
                "terms_of_service": spec["terms_of_service"],
                "privacy_policy_link": spec["privacy_policy_link"],
                **{k: spec[k] for k in (
                    "cost", "assets", "data_source", "documentation_link",
                    "license", "geographical_coverage", "update_frequency",
                ) if k in spec},
            },
        }}
        lid = existing.get(spec["name"])
        if lid:
            rc, out = sh(["databricks", "provider-listings", "update", lid,
                          "--json", json.dumps(body)])
            print(f"  {spec['name']}: {'updated' if rc == 0 else 'UPDATE FAILED ' + out[:200]}")
        else:
            rc, out = sh(["databricks", "provider-listings", "create",
                          "--json", json.dumps(body)])
            print(f"  {spec['name']}: {'created' if rc == 0 else 'CREATE FAILED ' + out[:200]}")
        if rc != 0:
            if "private exchange provider" in out:
                print("    The account is a private-exchange provider. Public")
                print("    Marketplace listings need Databricks to approve the")
                print("    provider application first. Re-run with --private to")
                print("    publish into a private exchange in the meantime.")
            ok = False
            continue
        lid = lid or json.loads(out).get("listing_id")
        if not attach_notebook(lid, spec):
            ok = False
        if not verify_listing(lid, spec):
            ok = False
    # Exit non-zero when any listing failed. Printing FAILED and exiting 0 is
    # how a broken publish gets read as a done one.
    return ok


def verify_listing(lid: str, spec: dict) -> bool:
    """Read the listing back and compare it to what was sent.

    The API accepts an unknown category and drops it without an error, so a
    create that returns 200 is not evidence the listing says what the spec
    says. Whatever the server stored is the only thing a consumer will read.
    """
    rc, out = sh(["databricks", "provider-listings", "get", lid])
    if rc != 0:
        print(f"    VERIFY FAILED: cannot read back {lid}")
        return False
    got = json.loads(out).get("listing", {})
    summary, detail = got.get("summary", {}), got.get("detail", {})
    ok = True
    for label, sent, stored in (
        ("categories", sorted(spec["categories"]), sorted(summary.get("categories") or [])),
        ("subtitle", spec["subtitle"], summary.get("subtitle")),
        ("terms", spec["terms_of_service"], detail.get("terms_of_service")),
        ("privacy", spec["privacy_policy_link"], detail.get("privacy_policy_link")),
        ("cost", spec.get("cost"), detail.get("cost")),
        ("assets", sorted(spec.get("assets") or []), sorted(detail.get("assets") or [])),
        ("docs", spec.get("documentation_link"), detail.get("documentation_link")),
        ("listingType", spec.get("listing_type", "STANDARD"), summary.get("listingType")),
        ("status", "PUBLISHED", summary.get("status")),
    ):
        if sent is None:
            continue
        if sent != stored:
            print(f"    MISMATCH {label}: sent {sent!r}, stored {stored!r}")
            ok = False
    notebooks = [f for f in listing_files(lid)
                 if f.get("marketplace_file_type") == "EMBEDDED_NOTEBOOK"]
    if len(notebooks) != 1:
        print(f"    MISMATCH notebook: expected 1 attached, found {len(notebooks)}."
              " The description tells the reader one is included.")
        ok = False
    if ok and not consumer_can_see(lid, summary.get("provider_id")):
        ok = False
    if ok:
        print(f"    verified: {lid}")
    return ok


def consumer_can_see(lid: str, pid: str | None) -> bool:
    """The provider side reported this listing as PUBLIC for nine days while
    no consumer could find it. The provider API answers "what did I set"; only
    the consumer API answers "does it exist". Check the second."""
    ok = True
    if pid:
        rc, out = sh(["databricks", "api", "get",
                      f"/api/2.1/marketplace-consumer/providers/{pid}"])
        if rc != 0 or "not found" in out.lower():
            print(f"    CONSUMER: provider {pid} is not in the public directory")
            ok = False
    rc, out = sh(["databricks", "api", "get",
                  f"/api/2.1/marketplace-consumer/listings/{lid}"])
    if rc != 0 or "removed by the provider" in out.lower():
        print(f"    CONSUMER: listing {lid} is not visible ({out.strip()[:120]})")
        ok = False
    if ok:
        print(f"    consumer-visible: {lid}")
    return ok


def listing_row(listing: dict, spec_names: set[str]) -> dict:
    """One provider listing flattened for the status report.

    Pure, so it can be tested without the CLI. A listing created in the
    console before it has a spec here (an MCP server, say) has no share and,
    as a draft, no `status` key at all: the API omits the enum at its zero
    value, so absent means DRAFT rather than unknown.
    """
    s = listing.get("summary") or {}
    d = listing.get("detail") or {}
    share = (s.get("share") or {}).get("name")
    assets = d.get("assets") or []
    if share:
        kind = f"share={share}"
    elif assets:
        kind = "assets=" + ",".join(assets)
    else:
        kind = "kind=unknown"
    status = s.get("status")
    return {
        "id": listing.get("id"),
        "name": s.get("name"),
        "provider_id": s.get("provider_id"),
        "status": status or "DRAFT (absent)",
        "published": status == "PUBLISHED",
        "visibility": (s.get("setting") or {}).get("visibility"),
        "kind": kind,
        "in_spec": s.get("name") in spec_names,
    }


def format_row(row: dict) -> str:
    line = (f"    {row['name']}  status={row['status']}"
            f"  visibility={row['visibility']}  {row['kind']}")
    if not row["in_spec"]:
        line += "  (not managed by this script: no spec in LISTINGS)"
    return line


def owned_by(listings: list[dict], pid: str | None) -> list[dict]:
    """Keep listings owned by our provider. A listing that does not name its
    provider is kept rather than hidden: an unexplained row is better than a
    silently missing one. With no provider id resolved, keep everything."""
    if not pid:
        return list(listings)
    return [l for l in listings
            if (l.get("summary") or {}).get("provider_id") in (pid, None)]


def status_ok(results: list[tuple[dict, bool]]) -> bool:
    """A draft failing the consumer check is expected. A PUBLISHED listing
    that consumers cannot see is the nine-day failure this script exists to
    catch, so that alone makes the status report fail."""
    return all(visible or not row["published"] for row, visible in results)


def do_status() -> bool:
    rc, out = sh(["databricks", "provider-listings", "list"])
    if rc != 0:
        print("  could not list listings:", out[:200])
        return False
    pid = provider_id()
    listings = owned_by(json.loads(out or "[]"), pid)
    spec_names = {spec["name"] for spec in LISTINGS}
    print(f"  {len(listings)} listing(s)")
    results = []
    for l in listings:
        row = listing_row(l, spec_names)
        print(format_row(row))
        results.append((row, consumer_can_see(row["id"], row["provider_id"] or pid)))
    visible = sum(1 for _, v in results if v)
    published = sum(1 for r, _ in results if r["published"])
    unmanaged = sum(1 for r, _ in results if not r["in_spec"])
    print(f"  summary: {len(results)} listing(s), {published} published, "
          f"{visible} consumer-visible, {unmanaged} not in spec")
    return status_ok(results)


def do_update_copy() -> bool:
    """Change only the subtitle and description of the console-made listings.

    Reads each listing, swaps the two fields, keeps everything else the server
    holds (connection, share, assets, links, categories), keeps it PUBLISHED,
    and reads it back. An accepted write is not evidence of what was stored.
    """
    rc, out = sh(["databricks", "provider-listings", "list"])
    if rc != 0:
        print("  cannot list listings"); return False
    by_name = {(l.get("summary") or {}).get("name"): l.get("id") for l in json.loads(out or "[]")}
    ok = True
    for spec in COPY_UPDATES:
        lid = by_name.get(spec["name"])
        if not lid:
            print(f"  {spec['name']}: not found"); ok = False; continue
        rc, out = sh(["databricks", "provider-listings", "get", lid])
        if rc != 0:
            print(f"  {spec['name']}: cannot read"); ok = False; continue
        listing = json.loads(out)["listing"]
        listing.pop("id", None)
        summary = listing.setdefault("summary", {})
        for k in ("created_at", "created_by", "updated_at", "updated_by",
                  "published_at", "published_by", "created_by_id", "updated_by_id"):
            summary.pop(k, None)
        summary["subtitle"] = spec["subtitle"]
        summary["status"] = "PUBLISHED"
        listing.setdefault("detail", {})["description"] = spec["description"]
        rc, out = sh(["databricks", "provider-listings", "update", lid,
                      "--json", json.dumps({"listing": listing})])
        if rc != 0:
            print(f"  {spec['name']}: UPDATE FAILED {out[:300]}"); ok = False; continue
        rc, out = sh(["databricks", "provider-listings", "get", lid])
        got = json.loads(out).get("listing", {}) if rc == 0 else {}
        s2, d2 = got.get("summary", {}), got.get("detail", {})
        for label, sent, stored in (("subtitle", spec["subtitle"], s2.get("subtitle")),
                                    ("description", spec["description"], d2.get("description")),
                                    ("status", "PUBLISHED", s2.get("status"))):
            if sent != stored:
                print(f"    MISMATCH {label}"); ok = False
        if ok and not consumer_can_see(lid, s2.get("provider_id")):
            ok = False
        print(f"  {spec['name']}: {'updated and verified' if ok else 'NOT VERIFIED'}")
    return ok


def main() -> None:
    ap = argparse.ArgumentParser()
    for f in ("check", "publish", "status", "update-copy"):
        ap.add_argument(f"--{f}", action="store_true")
    ap.add_argument("--private", action="store_true",
                    help="publish into a private exchange instead of the public "
                         "Marketplace; never applied automatically, because a "
                         "listing nobody can see is not the thing that was asked for")
    a = ap.parse_args()
    if not any(vars(a).values()):
        ap.print_help(); return
    if a.check:
        sys.exit(0 if do_check() else 1)
    if a.publish:
        if not do_publish(private=a.private):
            sys.exit(1)
    if a.update_copy:
        if not do_update_copy():
            sys.exit(1)
    if a.status:
        # Non-zero only when a PUBLISHED listing is invisible to consumers.
        if not do_status():
            sys.exit(1)


if __name__ == "__main__":
    main()
