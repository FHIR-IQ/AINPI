# Ontology probe: do column comments reach archive recipients? (2026-12-17)

This run answers one question before any comment is written to every shared table. If AINPI writes a column comment on a table in the open share, does a recipient reading through OpenSharing (formerly Delta Sharing) see it? It also checks the per-release rules that the ontology's column definitions state.

Warehouse: `b5bb83df437b78af` (serverless Small). Recipient profile: the `ainpi-public` open-sharing credential. Share `ainpi-ndh-archive`, schema `ainpi`.

## 1. Recipient read before the write

Request: `GET {endpoint}/shares/ainpi-ndh-archive/schemas/ainpi/tables/<table>/metadata`, bearer token sent through curl's `--config -` on stdin.

The first attempt returned HTTP 400 `DS_UNSUPPORTED_DELTA_TABLE_FEATURES` with the header `delta-sharing-capabilities: responseformat=delta`. Every shared table carries deletion vectors, so the client must declare that it can read them. With `responseformat=delta;readerfeatures=deletionvectors` the server returned 200. `analysis/share_reader.py` now sends that header, and a test pins it (commit 3818de3).

Result: `practitioner` (14 fields) and `measures` carried no column comment on any field. `_npi` had none.

## 2. Comment syntax

On `workspace.ainpi.measures` (the staging copy, which the share does not serve), all three forms ran with state SUCCEEDED:

- `ALTER TABLE ... ALTER COLUMN slug COMMENT '...'`
- `ALTER TABLE ... ALTER COLUMN slug COMMENT '...', question COMMENT '...'`
- `COMMENT ON COLUMN ... IS '...'`

The probe text on `slug`, `question` and `unit` stays until the full write replaces it.

## 3. Write on the shared copy

Recipients read `ainpi_r2.ainpi`, stored on R2 through `ainpi-r2-location`. That location normally uses the read-only credential, so the write ran as one script:

1. `databricks external-locations update ainpi-r2-location` to `ainpi-r2-credential`.
2. `ALTER TABLE ainpi_r2.ainpi.practitioner ALTER COLUMN _npi COMMENT '<generated text>'`: SUCCEEDED.
3. In a `finally` block, swap back to `ainpi-r2-ro-credential` and read the location again. It returned `ainpi-r2-ro-credential`.

The location used the read-write credential for 8 seconds. The comment text is the `_npi` entry in `analysis/ontology/column-comments.json`.

## 4. Recipient read after the write

The same recipient request returned the `_npi` comment, equal character for character to the generated text. No other field had a comment. Column comments written on the shared tables reach open-sharing recipients, so the full write goes to the shared tables (plan Task 7), not to a separate dictionary table (Task 7-alt).

## 5. Release rules checked against the archive

The rules were checked with SQL on `workspace.ainpi`, partitioned by `release_date`. No local parquet was used, because the exports were evicted from local storage at the time.

Organization `_state`, on records with two or more addresses: does the column equal `address[0]`'s state?

| Release | Rows matching `address[0]` | Reading |
| --- | --- | --- |
| 2026-05-08 | 210,063 of 210,063 | `address[0]` |
| 2026-08-20 | 222,778 of 222,778 | `address[0]` |
| 2026-10-07 | 132,314 of 132,314 | `address[0]` |
| 2026-11-03 | 78,927 of 133,119 | physical address |
| 2026-12-10 | 86,118 of 141,122 | physical address |

The archive's 2026-10-07 partition still carries the `address[0]` values. The BigQuery warehouse was restated to the physical address on 2026-10-26 (FHI-84). The shared partition was not restated.

Practitioner `_family_name` follows `name[0]` in all five releases.

`PractitionerRole` specialty codes:

- 2026-05-08: of 2,276,748 roles with a specialty code, 155,685 are in Medicare form and 1,978,582 are NUCC codes. The other 142,481 match neither form.
- Every later release: no Medicare-form codes; every code is NUCC.

Each of these results agrees with or corrects the release notes in `analysis/ontology/ndh_ontology.yaml`. Commit 6cbeb22 removed the "provisional" markers and states the measured specialty mix.

## 6. The full write

`python3 analysis/databricks_publish.py --column-comments`, from commit c907806, did three things:

1. It wrote every column comment in `analysis/ontology/column-comments.json` to the nine `workspace.ainpi` tables, one `ALTER TABLE ... ALTER COLUMN` statement per table.
2. It wrote the same comments to the nine `ainpi_r2.ainpi` tables, with the read-write credential swapped in only for those writes.
3. It read the comments back as a recipient: "recipient sees every column comment on 9 tables".

Afterwards `ainpi-r2-location` read `ainpi-r2-ro-credential`.

`python3 analysis/databricks_publish.py --share` exited 0:

- It updated all nine share objects in place, under their `ainpi_r2.ainpi.<table>` names with `shared_as` `ainpi.<table>`.
- It reported "share comments match TABLE_COMMENTS on all 9 objects".

The share still lists exactly nine objects, so it neither renamed nor duplicated any. A second recipient read after the share update again found every column comment.

## 7. Marketplace republish

PR #247 merged as 8c24533. After the deploy, `https://ainpi.dev/api/v1/ontology/ainpi-ndh.ttl` answered 200, and `manifest.json` lists it under `ontology`.

`python3 analysis/marketplace_publish.py --check` passed. `--publish` then updated the listing "CMS National Provider Directory: Release Archive" and attached the regenerated notebook (52,507 bytes). The read-back requires exactly one embedded notebook, and it passed.

From the consumer side, listing `6cf064b7-1fca-4a8f-addf-03ffd8bfdfd6` is PUBLISHED and PUBLIC. Its description carries the ontology sentence, with the FHIR-element claim limited to columns read from the NDH.

## Cost

Read from `system.billing.usage` joined to `system.billing.list_prices`:

- 2026-12-16: $0.08 serverless SQL.
- 2026-12-17: $0.10 serverless SQL as read after the full write. Usage rows arrive hours late, so this is a lower bound that does not yet include the full write.

Both days are under the $2 stop set for this work. The recipient reads are metadata requests and move no table data.
