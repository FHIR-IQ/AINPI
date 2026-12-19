# ndh-quality

Twelve data-quality rules over the CMS National Directory of Healthcare (NDH) bulk files, read from parquet exports or from the AINPI Delta archive. Released under CC0 1.0.

## Install and run

```bash
python -m venv .venv && .venv/bin/pip install -e .
.venv/bin/ndh-quality run --release-dir /path/to/release [--previous-dir /path/to/earlier-release] [--json] \
    [--insurance-plan FILE | --no-insurance-plan] [--previous-insurance-plan FILE | --previous-no-insurance-plan]
```

The InsurancePlan options feed `payer-directory-endpoints` (see the rule table). Each release gets its own: the `--previous-*` options apply only to the previous release's control.

`python -m ndh_quality run ...` does the same. The command prints one line per rule. With `--json` it prints the rows as a JSON list. It exits 1 if any `pipeline` rule is not `pass`, otherwise 0.

## Rules

| Rule | Severity | Measures |
| --- | --- | --- |
| `npi-check-digit` | expect | Share of Practitioner and Organization NPIs that are ten digits, first digit 1 or 2, with a valid check digit (implements H9; NPPES agreement is H10 and is not covered). Expectation: at least 99.9%. |
| `role-references-resolve` | expect | Share of PractitionerRole practitioner and organization references that resolve to a record in the same export (partial: H6 to H8, role side only). Expectation: at least 99%. The threshold applies to the role-reference part of H6 to H8 that this rule implements. |
| `endpoint-types-present` | pipeline | Control. Both `hl7-fhir-rest` and `direct-project` endpoint types appear in the export. |
| `fhir-rest-endpoint-share` | monitor | Share of Endpoint resources that are `hl7-fhir-rest`, the subset an integrator can GET (H28). |
| `endpoint-org-linkage` | monitor | Share of `hl7-fhir-rest` endpoints whose managing organization is present in the Organization file (H50). |
| `ssn-exposures` | monitor | Practitioner records holding a dashed SSN-shaped value in `qualification[].identifier[].value` or in a name, with international phone numbers excluded (H27). Counts only; matched values are never selected. Control: records that carry a `qualification` array. |
| `practitioner-phone-reachability` | monitor | Share of active practitioners with a phone on the Practitioner record, an active PractitionerRole, or a Location that role references (H43). |
| `organization-coded-type` | monitor | Share of Organization records whose first `type` carries a coded value, against text-only and untyped records. |
| `role-specialty-agreement` | monitor | Share of Practitioner-to-PractitionerRole specialty pairs where the role's code is among the practitioner's qualification taxonomy codes (H13). Only pairs whose role code is shaped like a NUCC taxonomy code (ten characters, the last an X) are counted; pairs with any other code, such as a Medicare specialty code, are excluded and counted in the detail. Control: the NUCC-shaped pairs, so a release coded only in Medicare specialty codes reads `control_failed`. |
| `payer-directory-endpoints` | monitor | `hl7-fhir-rest` endpoints whose address is a payer provider-directory address, by host, path, contract ID or payer name (H49). Needs the release's InsurancePlan file for contract IDs; without it the rule measures only when no address carries a contract-shaped token, and is an `error` otherwise. |
| `payer-directory-path-signal` | monitor | The same endpoints counted by URL path keyword alone, the narrower count an earlier update published. |
| `unresolved-references` | expect | For eight reference fields (PractitionerRole organization, location, endpoint; OrganizationAffiliation organization, participatingOrganization, location, endpoint; Endpoint managingOrganization) the share of present references that resolve to a record of the expected type in the same release (H59). Expectation: at least 99% for each referring type (PractitionerRole, OrganizationAffiliation, Endpoint) separately; the row's value is the worst type's. Presence and resolution are reported separately per field, and network references are reported without being scored. Control: role organization references present, and the role and affiliation records whose stored JSON organization reference matches the flattened one, so an unread JSON column reads `control_failed` rather than zero references. |

Every row also carries a control: a count that must be nonzero, and must not fall below half of the previous release's count when `--previous-dir` is given. A rule whose control fails reports `control_failed` instead of a result, because an empty or truncated field would otherwise read as a plausible number.

## Statuses

- `pass`: the registered expectation holds for this release.
- `fail`: the registered expectation does not hold for this release. It says nothing about why.
- `control_failed`: the control did not hold, so the measured value is not trusted.
- `error`: the rule could not run (for example a missing file). The detail names the exception type and its first line. Other rules still run. A missing or renamed column is an `error` that names the column, never a `pass`.
- `recorded`: a `monitor` rule, or a rule with no threshold. The value is stored, not judged.

## Severities

- `pipeline`: our own read of the export failed if this is not `pass`. The CLI exits 1.
- `expect`: a registered expectation about the data. A `fail` is a finding, not a pipeline stop.
- `monitor`: recorded each release so change can be seen. It has no threshold, so it never reports `fail`, but it can report `control_failed` or `error`.

## Input

The rules read one table per resource, six resources in all, either `<release_dir>/<resource>.parquet` or a Delta table (see (d) below). They read these flattened columns and the stored `resource` JSON column:

| File | Columns |
| --- | --- |
| `practitioner.parquet` | `_id`, `_npi`, `_active`, `resource` |
| `organization.parquet` | `_id`, `_npi`, `resource` |
| `location.parquet` | `_id`, `resource` |
| `practitioner_role.parquet` | `_practitioner_id`, `_org_id`, `_location_ids`, `_specialty_codes`, `_active`, `resource` |
| `organization_affiliation.parquet` | `_org_id`, `_participating_org_id`, `resource` |
| `endpoint.parquet` | `_id`, `_connection_type`, `_managing_org_id`, `_address` |

A missing file or column makes the rules that read it `error` rows; the other rules still run.

`_id` is the resource id as the release stores it. The `_*_id` reference columns hold full references such as `Practitioner/Practitioner-1234567890` (through 2026-11-03) or `Practitioner/1234567890` (2026-12-10); the rules compare them to `'Practitioner/' || _id` inside one release, so either form works. Do not join ids across releases: compare releases on the NPI.

### (a) AINPI parquet export

The AINPI repository writes this layout with `analysis/export_parquet.py`, one directory per release.

### (b) OpenSharing (formerly Delta Sharing) archive

The AINPI archive is shared over open OpenSharing (formerly Delta Sharing). Share `ainpi-ndh-archive`, schema `ainpi`, one table per resource, each partitioned by `release_date`. A credential file (`ainpi.share`) comes from gene@fhiriq.com. Install the client with `pip install delta-sharing`, then pull one release:

```python
import os
import delta_sharing

profile = "ainpi.share"
release = "2026-10-07"
out = f"releases/{release}"
os.makedirs(out, exist_ok=True)
for resource in ["practitioner", "practitioner_role", "organization", "organization_affiliation",
                 "location", "endpoint"]:
    url = f"{profile}#ainpi-ndh-archive.ainpi.{resource}"
    df = delta_sharing.load_as_pandas(
        url, jsonPredicateHints='{"op":"equal","children":[{"op":"column","name":"release_date","valueType":"string"},{"op":"literal","value":"%s","valueType":"string"}]}' % release)
    df = df[df["release_date"].astype(str) == release]  # the hint is not a guarantee
    df.drop(columns=["release_date"]).to_parquet(f"{out}/{resource}.parquet")
```

Then run `ndh-quality run --release-dir releases/2026-10-07`. The partition predicate is a hint the server may ignore, so the pandas filter is required. Without the hint, the whole archive is read, which is large. Check the column types you get: `to_parquet` needs `pyarrow`.

### (c) Only the latest release exists at CMS

CMS serves only the current export; earlier releases are removed when a new one lands. To compare releases with `--previous-dir`, you need a copy of the earlier release, either your own archive or the OpenSharing archive above.

### (d) The AINPI Delta archive on object storage

`ndh_quality.r2.R2Archive` reads the archive's Delta tables directly with duckdb's `delta` and `httpfs` extensions, one release at a time through the `release_date` partition. It takes the endpoint and a read-only key from four environment variables (`R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_RO_ACCESS_KEY_ID`, `R2_RO_SECRET_ACCESS_KEY`) and never prints them; error text is redacted before it is shown. Tables are found by listing Delta logs and matched to resources by their column signature, not by path. A resource that matches no table or more than one, or a release with zero rows in a resource, stops the run before any rule reads. This path is for the archive's operator; outside users read the archive through OpenSharing as in (b).

## Notes

Rules never select NPIs or other matched values, only counts. Files marked as macOS iCloud placeholders (dataless) stop the run before any read, because reading them hangs. A missing file is not a placeholder and becomes an `error` row.

## License

CC0 1.0 Universal. See `LICENSE`.
