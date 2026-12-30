# H49 on the 2026-12-10 release: 438 of 786 payers now link to a directory

Run on 2026-12-30 with `analysis/h49_recheck_release.py`, from CMS's own files for the 2026-12-10 release (`01-Organization`, `03-Endpoint`, `05-InsurancePlan`). No BigQuery, no warehouse.

```bash
python analysis/h49_recheck_release.py --dir <release dir> --release 2026-12-10 --write --probe-skip '<pattern>'
```

## Results

| Measure | 2026-10-07 | 2026-12-10 |
| --- | --- | --- |
| Payer organizations (type `pay`) | 997 | 786 |
| Payer organizations that list an endpoint | 0 | 491 |
| Payer organizations that list a provider directory address | 0 | 438 |
| Health plans (InsurancePlan) | 7,575 | 7,338 |
| Health plans that list an endpoint | 0 | 5,824 |
| Health plans that list a provider directory address | 0 | 4,662 |
| Payer provider directory addresses, floor | 194 of 111,259 | 610 of 122,621 |
| Of those, listed by a payer organization | 0 | 609 |
| Of those, naming a managing organization | 0 | 0 |

The links were already in the 2026-12-02 file ([run of 2026-12-08](2026-12-08-cms-4214-element-fitness.md)). The classifier is the same for both columns; Directory Readings gives the same 194 and 610 from the archive copy.

## Checks on the links

- All 776 distinct endpoints that payer organizations list resolve to a FHIR REST Endpoint in the same release.
- 504 listed directory addresses carry a CMS contract ID. All 504 are listed by the organization that owns that contract's plans. The other 105 listed addresses carry no contract ID, so this check does not cover them.
- The classifier's controls passed: known directories classify, known non-directories do not, and 960 contract IDs were read from InsurancePlan.

## Live check, 2026-12-30

One request per address with curl and no credentials. 431 of 476 bulk files returned their index, and 42 of 70 other addresses (mostly FHIR APIs) returned a Bundle to a Practitioner search. 62 classified addresses were left out on purpose with `--probe-skip`, and 2 unfilled templates cannot be contacted. Without `--probe-skip` the run contacts all 608. An address that did not answer once may answer later.

## Limits

- The directory count is a floor. 167 endpoints listed by payer organizations match neither signal. Many look like directories; others are prior-authorization APIs or developer portals.
- One of the 610 is a payer's web home page, counted because its host also serves directory files.
- A listed endpoint is what CMS published. This run did not check whether a directory's contents are complete or correct.

## What changed in the code

- Every number in the finding, `detail` included, now comes from the release files. Before, `detail` came from the warehouse and could describe another release.
- The weekly BigQuery refresh leaves the finding alone while the warehouse holds an older release.
- Values of credential-like query parameters in an address are replaced with `REDACTED` before anything is written.
- The 2026-10-07 payload is kept in `analysis/release-snapshots/published/` so the measure series keeps that point. The series does not hold 2026-12-10 yet; Directory Readings does.
