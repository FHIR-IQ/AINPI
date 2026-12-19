# Recomputed points

Values for an earlier release measured again under a corrected rule, from
CMS's original file for that release. Unlike `../published/`, nothing here
is a copy of a published payload: each file names the rule, the input and
the date it was measured, and `analysis/measures.py` registers the
as-published copy in `../published/` as a restatement of the same release,
so the series shows both.

| File | Release | Rule | Replaces as published |
| --- | --- | --- | --- |
| `pii-exposure-ndh@2026-05-08.json` | 2026-05-08 | ssn-exposures version 2, measured 2026-12-19 | 41 in `../published/pii-exposure-ndh@c34fe94.json` |

To reproduce: run `ndh_quality`'s `SsnExposures` rule on the release's local
Practitioner parquet (`frontend/data/parquet-export/<release>/`, gitignored).
