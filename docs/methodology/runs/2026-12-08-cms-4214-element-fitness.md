# 2026-12-08: what one NDH release can verify, element by element (CMS-4214-P)

**Status:** exploratory, not pre-registered. The question comes from CMS-4214-P (91 FR 66422): which CMS-maintained sources could verify which provider directory elements for the proposed Medicare Advantage accuracy score.

**Release:** 2026-12-02, the latest NDH bulk export on the day of the run (manifest `generated_at` 2026-12-02). The warehouse and every published finding are still on 2026-10-07.

**Output:** `frontend/public/api/v1/exploratory/cms-4214-element-fitness.json`

**Script:** `analysis/cms_4214_element_fitness.py`; tests in `analysis/tests/test_cms_4214_element_fitness.py`

**Cost:** $0. The script streams the eight NDJSON files from local disk, with no BigQuery, Databricks or other paid service. It takes about 7 minutes and 0.75 GB of memory.

## Why this run exists

On 2026-10-22, while drafting a comment on CMS-4214-P, we measured several figures on the 2026-10-07 release with a one-off BigQuery census and a read of the local NDJSON. Nothing in the repository reproduced them. This script does, and this run publishes the result on the latest release.

## Reproduction check

Before trusting the 2026-12-02 output, we ran the same script on the 2026-10-07 files (`--release 2026-10-07`). It reproduced every 2026-10-07 figure that had already been published or drafted. Three of them:

| Figure | Published or drafted (2026-10-07) | This script on 2026-10-07 |
| --- | --- | --- |
| Active practitioners with no phone on any path (H43) | 168,778 of 7,481,907 | 168,778 of 7,481,907 |
| Payer provider directory endpoints, floor (H49) | 194 of 111,259 FHIR REST; 997 payer organizations; 962 contract IDs | same |
| Plans traceable from plan to network to role | 178 of 7,575 (draft) | 178 of 7,575 |

The script also matched the other drafted figures: 233 plans naming a network, 396,075 active roles naming one through 64 network organizations (33 also plan networks), no type code on any network organization, 2,058,480 organizations whose verification status is `complete`, 5 organizations with a NUCC-format code, and 51 Location records containing "virtual".

Two drafted figures differ in definition, not in data.

- **Accepting new patients.** 9,698,531 counted the extension on every role record. On active roles only the count is 6,350,461. The payload carries both.
- **Taxonomy validity.** The published finding (`npi-taxonomy-correctness.json`) reports 99.84% and 99.95% against an earlier NUCC code list. Against NUCC release 26.1 this script reads 100.0% for both fields. The payload names the NUCC release it used.

## Results, 2026-12-02 against 2026-10-07

| Measure | 2026-10-07 | 2026-12-02 |
| --- | --- | --- |
| InsurancePlan resources | 7,575 | 7,569 |
| Plans naming a network | 233 | 1,019 |
| Active roles naming a network | 396,075 of 7,708,681 | 12,848,057 of 20,286,618 |
| Distinct network organizations named by roles | 64 | 1,038 |
| Plans traceable from plan to network to role | 178 | 1,005 |
| Network organizations carrying any type code | 0 of 78 | 0 of 1,224 |
| Plans carrying an endpoint | 0 | 5,925 |
| Plans whose endpoint is a payer provider directory address | 0 | 4,661 |
| Payer-typed organizations; with an endpoint | 997; 0 | 784; 489 |
| Payer directory endpoints, floor, of FHIR REST | 194 of 111,259 | 620 of 122,627 |
| Active roles with the accepting-new-patients extension; distinct codes | 6,350,461; 1 (`newpt`) | 6,359,187; 1 (`newpt`) |
| All roles with that extension | 9,698,531 | 9,747,288 |
| Locations; with any extension; mentioning accessibility | 2,558,069; 0; 0 | 2,680,919; 0; 0 |
| Locations containing "virtual"; "telehealth" | 51; 3 | 78; 3 |
| HealthcareService resources; with a name; with a specialty; with a type | 54,445; 0; 0; 0 | 553,662; 169,492; 205,705; 0 |
| Active practitioners with a phone on any path | 7,313,129 of 7,481,907 (97.74%) | 7,405,845 of 7,563,962 (97.91%) |
| Organizations; with a NUCC-format code anywhere | 2,058,500; 5 | 2,084,901; 5 |
| Organizations with verification status; distinct values | 2,058,480; `complete` only | 2,084,881; `complete` only |
| `meta.lastUpdated` distinct values, Practitioner / Location / Endpoint | 1 / 1 / 1 | 1 / 1 / 1 |

## What moved

**Plan-network links grew sixfold, and plans now carry endpoints.** Between the two releases CMS populated most of the structure a participation check needs: 1,005 plans can now be traced from plan to network to practitioner role, up from 178, and 5,925 plans carry an endpoint, 4,661 of them a payer provider directory address under the H49 rules. 489 payer organizations now carry an endpoint, up from 0. Still missing: none of the 1,224 network organizations carries an organization type code, and no payer directory endpoint carries a `managingOrganization`. The link runs from plan or payer organization to endpoint, not back.

**PractitionerRole nearly tripled.** Active roles went from 7,708,681 to 20,286,618, and 12,848,057 of them now name a network. As with August, a jump in records is not a jump in coverage: a later run must check how many practitioners gained a first role.

**HealthcareService went from empty to partly populated.** 553,662 services, up from 54,445; 169,492 carry a name and 205,705 a specialty. None carries a type.

**What did not move:** accepting new patients still carries one code on every record that has it. No Location carries an extension or an accessibility element. Organizations still carry no taxonomy. Every organization's verification status still reads `complete`, with no date or source. Every Practitioner, Location and Endpoint record still carries one identical `meta.lastUpdated`.

## Identifiers changed format at 2026-12-02

Every resource id lost its type prefix: `Practitioner-1003000100` became `1003000100`, `Endpoint-000f410c-…` became `000f410c-…`. References changed with them (`Practitioner/1104180975`), so joins inside one release still resolve. Across releases they do not. Joined on id as published, 0 of 1,269,382 endpoint ids and 0 of 2,569,108 location ids from 2026-11-03 appear in 2026-12-02. With the prefix removed, 1,269,286 endpoint ids (100.0%) and 2,568,959 location ids (100.0%) carry over, and so do 111,239 of 111,245 FHIR REST endpoint addresses. A cross-release join that does not strip the prefix reports the whole directory as removed and re-added. Any AINPI code that parses an NPI out of a `Practitioner-<NPI>` id needs the same fix before the warehouse moves to this release.

## Positive controls

Each count that can read zero checks its container first, and the run stops if a control fails:

- InsurancePlan records read, and `payer_directory.check_controls` passes (curated directories classify, known non-directories do not, contract IDs were read).
- Organization `type` codings read on at least one record before counting type codes.
- Location addresses read before counting extensions or accessibility.
- PractitionerRole extensions and taxonomy codings read before counting network references, the new-patients code or specialty validity.
- The NUCC-format pattern matched 99,514 of the first 100,000 Practitioner records before its 5 matches on Organization were reported.

## Limits

- Presence, not correctness. A value being present says nothing about whether it is right.
- Accessibility, "virtual" and "telehealth" are raw text searches of each Location record, so they over-count rather than miss.
- The payer directory count is a floor (the H49 classifier counts only URL-path and host signals). No endpoint was probed in this run.
- The pharmacy check drafted on 2026-10-22 (organizations with a pharmacy taxonomy in NPPES and present in the NDH) needs an NPPES file dated to this release. None was available locally, so it is not reported.
