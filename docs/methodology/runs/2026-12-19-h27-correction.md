# H27 corrected: 42 and 36, not 46 and 41

Run date: 2026-12-19. Scope: H27 (`pii-exposure-ndh`), the `ssn-exposures`
rule in `ndh_quality`, and the `ssn-exposures` measure. Counts and masked
shapes only: this document records no value, NPI or record id. No BigQuery
query ran and no warehouse woke; every count below was read from local files or
from the release archive on R2 with the read-only key.

## What was wrong

H27 counted a Practitioner resource when any JSON `"value"` in it ended in the
shape `###-##-####`, unless the shape `##-###-##-####` appeared anywhere in the
resource. Telecom values are `"value"` fields too, so an international fax
number such as `011-12-3456-78-9012` (masked shape `###-##-####-##-####`) ends in
the shape and passed the guard. The archive removal on the same day
(`2026-12-19-archive-ssn-removal.md`) found 5 such records in 2026-05-08.

## The corrected rule

A resource counts when the shape stands alone, with no digit, letter or dash on
either side, in one of the fields a person's own data is typed into: an
identifier value (the top-level `identifier` or `qualification[].identifier`),
`name[].given[]` or `name[].family`. Telecom is never read.

- `analysis/h27_pii_exposure.py`: `ssn_location()`, a pure function over the
  flagged rows the BigQuery scan already returns. The scan itself is unchanged.
- `ndh_quality` `ssn-exposures` version 2: the same rule in DuckDB. It also
  counts an identifier value equal to `[removed by AINPI]` (the archive's
  replacement), under `removed_by_ainpi`, so the archive and CMS's original read
  the same count. `analysis/tests/test_h27_rule.py` pins the two patterns equal.

## Measured on CMS's original files

| Release | Input | Old rule | Corrected rule |
| --- | --- | --- | --- |
| 2026-04-09 | `frontend/data/cms-npd/Practitioner.ndjson.zst`, converted to parquet in a scratch directory | 46 | 42 |
| 2026-05-08 | `frontend/data/parquet-export/2026-05-08/practitioner.parquet` | 41 | 36 |

The old rule reproduces both published counts exactly, which is the check that
the inputs are the files H27 read. The corrected counts come from the DuckDB rule itself and agree with a separate Python
implementation of the same rule, written for this check and run on the same files.

Where the two rules disagree (every disagreement, both releases):

| Release | Old rule only | Corrected rule only |
| --- | --- | --- |
| 2026-04-09 | 5, each carrying only a telecom value of shape `###-##-####-##-####` | 1, a qualification value of shape `###-##-#### a-aa-a` (text after the number) |
| 2026-05-08 | 5, each carrying only a telecom value of shape `###-##-####-##-####` | none |

So the correction is 5 fax false positives removed in each release, plus one
exposure on 2026-04-09 that the old rule missed because the value did not end in
the number.

By the first address's state (the field H27 groups by): 2026-05-08 reads 13
states and territories plus 6 records with no state, IL 13 (unchanged); the old
count was 14 plus 10. 2026-04-09 reads 16 plus 1 with no state, IL 18.

The local `frontend/data/parquet-export/2026-04-09/practitioner.parquet` is
truncated (no parquet footer) and could not be read. It was left in place; the
`.zst` is the only copy of the April release and was only read.

## Where the correction landed

- The H27 finding's headline and notes, rewritten with the generator's own
  `zero_headline()` and `build_notes()` for the published 2026-10-07 inputs
  rather than by a new scan. The notes carry a dated correction sentence, which
  the finding page renders.
- `measures.json`: definition 2; the 2026-05-08 point is 36 from
  `analysis/release-snapshots/recomputed/pii-exposure-ndh@2026-05-08.json`, with
  the as-published 41 kept as a restatement. 2026-08-20 and 2026-10-07 stay 0
  under definition 2: nothing was flagged at all in either, and the corrected
  rule counts only flagged records.
- `dq-results.json`: version 2 rows for the five archive releases (below), which
  supersede the version 1 rows.
- `frontend/src/data/findings.ts`, `docs/archive.md`, `CLAUDE.md`, the e2e
  accuracy spec.

## Version 2 on the release archive

`analysis/dq_run.py --source r2 --rule ssn-exposures`, read-only key, no
warehouse. The first attempt at 2026-08-20 failed on the network after five
retries and was stored as an error row; a second run recorded it.

| Release | Count | Practitioner resources | Shape anywhere | Counted as removed by AINPI | Agrees with `measures.json` |
| --- | --- | --- | --- | --- | --- |
| 2026-05-08 | 36 | 7,441,211 | 14 | 36 | yes |
| 2026-08-20 | 0 | 7,373,232 | 0 | 0 | yes |
| 2026-10-07 | 0 | 7,481,907 | 0 | 0 | yes |
| 2026-11-03 | 0 | 7,538,602 | 0 | 0 | no published point |
| 2026-12-10 | 0 | 7,578,182 | 0 | 0 | no published point |

On the archive the 36 read as `[removed by AINPI]`, so only the 14 uncounted
records still carry the shape. The version 1 rows are superseded.

## Databricks `measures` table

Reloaded on 2026-12-19 with the owner's approval: `measures_parquet.py`, then
`databricks_publish.py --upload --load --table measures` into
`workspace.ainpi`, then a DEEP CLONE of that one table into `ainpi_r2.ainpi`
under the read-write key (swapped back to the read-only key afterward), then
`--share --table measures`. Both copies hold 29 rows, and a read through the
open-sharing credential returns 36 for `ssn-exposures` at 2026-05-08, with
`as_published_numerator` 41. The documented publish command alone would not
have reached recipients: the share serves `ainpi_r2`, and `--load` writes only
`workspace.ainpi`.

## Not changed

- Dated publications keep the numbers they printed: the 2026-05-08 and
  2026-08-21 reports and their pages, `reports.ts`, the 2026-05-08 video, the
  newsletter send scripts and the persona walkthrough. The two report markdowns
  carry a dated correction note at the top. The April count of 63 in
  `docs/reports/2026-05-update.md` also counted undashed numbers and is a
  different measure. A short correction goes in the next regular newsletter.
- The 4 identifier values of shape `x###-###-##-####` in 2026-05-08 count under
  neither rule.
