# The release archive

CMS publishes the National Provider Directory as a bulk FHIR export and serves
only the current version. When a new release lands, the previous one is gone
from the source.

We keep them. The archive is free, and it is meant to stay that way for a
reason worth stating: serving it costs us close to nothing, because recipients
read the files directly rather than through anything we have to run. This page
explains what is in it and how to get it.

## What is in it

| | |
| --- | --- |
| Releases | 2026-05-08, 2026-08-20, 2026-10-07, 2026-11-03, 2026-12-10 |
| Rows | 147,649,880 across the six resource tables (counted 2026-12-19) |
| Tables | Six directory tables, one per resource: Practitioner, PractitionerRole, Organization, OrganizationAffiliation, Location, Endpoint. Four derived by AINPI, not CMS files: org_endpoint and org_endpoint_summary (built from the 2026-08-20 release), measures (the measure series) and directory_readings (the rows behind [/readings](/readings)) |
| Shape | The FHIR resource JSON as CMS published it, plus flattened columns, with one change (below) |
| Partitioned by | `release_date` |

Every row keeps the resource as CMS published it, apart from the one change
below, so nothing is lost to our parsing. The
flattened columns sit alongside it so ordinary questions do not require JSON
parsing. Every release runs through the same extraction code, which matters more
than it sounds: comparing two releases should not mean comparing two parsers.

**One change from CMS's file.** In CMS's 2026-05-08 release, 36 Practitioner
records carried a social security number as the whole value of a qualification
identifier, the field that normally holds a license number
([H27](/findings/pii-exposure-ndh)). On 2026-12-19 AINPI replaced each of those
values with `[removed by AINPI]` and deleted the table's data files that held
them, so the shared table cannot return them at any version. Nothing else in
those records changed. No later release's records carry one.

H27 counts these 36 for that release, measured on CMS's original file. The
`ssn-exposures` rule behind [/readings](/readings/2026-05-08) reads each
`[removed by AINPI]` value as one of the exposures in CMS's file, so the archive
and CMS's original give the same count. H27 published 41 for this release: its
rule also counted 5 records whose only match is an international fax number with
the same digit pattern. Corrected on 2026-12-19. Those fax numbers
stay as CMS published them. The loader applies the same removal to any future
load.

## What it is for

Questions that need two releases at once. Here is one, and it is the reason the
archive exists rather than a demonstration invented for it.

Between the 2026-05-08 and 2026-08-20 releases CMS added about seven million `PractitionerRole`
records, a rise of 173%. `PractitionerRole` is the record that says where a
clinician works, and without one there is no organization, no address, and no
way for software to reach that clinician. So seven million more of them sounds
like the directory roughly doubling its usefulness.

It did not. The share of active clinicians who have one moved 4.5 points, from
26.9% to 31.4%. The rest of the new records went to people the directory already
described, taking the average covered clinician from about two role records to
nearly five.

Both of those are real improvements and they are different improvements. A
headline record count cannot tell them apart, and neither can a single release.

[Directory Readings](/readings) also come from the archive: the same open rules
run against every release it holds, one dated result per rule and release.

## One thing to know before you write a diff

Practitioner ids embed the NPI, and most Organization ids do.
**Endpoint and Location ids are random UUIDs, and CMS has regenerated them
before.** Zero survived from 2026-05-08 to 2026-08-20. Most carried over from
2026-08-20 to 2026-10-07 (87.2% of endpoints, 91.5% of locations), and nothing
guarantees the next release will do the same. A cross-release diff joined on
`_id` can report churn that did not happen.

**From 2026-12-10, ids carry no type prefix.** `Practitioner-1234567893` became
`1234567893`, and references changed with them. Strip the prefix before joining
across that boundary, or nothing matches.

Join Endpoint on `_address` instead, which matches cleanly. For Location there
is no reliable key in these columns: a normalised name-plus-address match
recovers roughly three quarters of rows, and any Location diff should state its
match rate. The table comments carry the same warning, so you meet it before
writing the join rather than after.

## How to get it

**Databricks Marketplace.** The archive is listed there, free, with a worked
example notebook.

**Directly, with no Databricks account.** The archive is served over
OpenSharing, formerly Delta Sharing, which is an open protocol. A credential
file and the `delta-sharing` Python package are enough:

```python
import delta_sharing
df = delta_sharing.load_as_pandas(
    "ainpi.share#ainpi-ndh-archive.ainpi.practitioner", limit=1000
)
```

Ask for a credential at gene@fhiriq.com and say which organization you are, so
usage is attributable to something other than a shared token.

## Licence

The underlying federal files are US government works and are not subject to
copyright. **AINPI claims no rights over them and grants none, because it has
none to grant.** The compilation and the extraction code are Apache-2.0.

Attribution is requested rather than required, and the reason is practical
rather than proprietary. Every number here is tied to a release date and a
methodology version, both of which change. A figure quoted without provenance
cannot be checked against the release it came from. Full terms at
[/data-license](/data-license).

## What this is not

A measurement of a federal file, not a source of truth about any individual
practitioner. Do not make an enrolment, credentialing, payment or network
decision about a named provider from a record here without checking the primary
sources: the NPPES registry, the OIG exclusions list, and SAM.gov. See
[/terms](/terms).

## Contributing

This is a public-good project and the corrections are the most useful thing
anyone sends.

- **A number here disagrees with something you can verify.** That is the most
  valuable message we get. [Open an issue](https://github.com/FHIR-IQ/AINPI/issues).
- **You want a release we do not have.** CMS now publishes about weekly and the
  archive holds the releases listed above. Anything CMS published before
  2026-05-08, and three releases in October and November 2026, are gone from
  CMS and we cannot recreate them. If you kept one, we would like to publish it
  with your attribution.
- **You are building on this.** Tell us what shape you need. The flattened
  columns exist because someone asked.
- **The compute is open.** Every measurement on this site ships with the script
  that produced it, at [github.com/FHIR-IQ/AINPI](https://github.com/FHIR-IQ/AINPI).
  Reproducing a finding and getting a different answer is a contribution.

## Related

- [Findings](/findings), the measurements this data supports
- [Directory Readings](/readings), every rule run against every archived release
- [Per-state audit slices](/states), all 50 states and DC
- [Methodology](/methodology), how a finding gets registered before it is computed
- [Data sources](/data-sources), every public dataset this project uses or rejects
- [Developer API](/developer), the stable JSON contract
