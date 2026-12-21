/**
 * What the Databricks share `ainpi-ndh-archive` serves, for the pages that
 * describe it (/databricks, the Marketplace install welcome).
 *
 * The table names mirror `TABLES` and `DERIVED_TABLES` in
 * analysis/databricks_publish.py and the catalog mirrors its `SHARED_CATALOG`.
 * tests/data/databricks-archive.test.ts reads that file and fails when the two
 * drift, so add a table there and here in the same change. The releases the
 * share holds are ARCHIVED_RELEASES in src/lib/release.ts.
 */

/** The catalog the share serves, stored on Cloudflare R2 since 2026-12-13. */
export const SHARED_CATALOG = 'ainpi_r2';
export const SHARED_SCHEMA = 'ainpi';
/** Where releases are loaded first, then deep-cloned into SHARED_CATALOG. */
export const STAGING_CATALOG = 'workspace';

/** One table per NDH resource type, each carrying every archived release. */
export const DIRECTORY_TABLES = [
  ['practitioner', 'Individual providers, keyed by NPI'],
  ['practitioner_role', 'Practitioner to organization, with specialty'],
  ['organization', 'Groups, facilities and tax records'],
  ['organization_affiliation', 'Organization to organization edges'],
  ['location', 'Sites, with coordinates for 98% of rows'],
  ['endpoint', 'FHIR REST and Direct Trust addresses'],
] as const;

/**
 * Tables AINPI derives rather than exports from the NDH. They do not carry
 * every archived release, so each says what it covers.
 */
export const DERIVED_TABLES = [
  [
    'org_endpoint',
    'FHIR endpoint URL to organization NPI and EHR vendor, from the directory and from vendor files. Built from the 2026-08-20 release.',
  ],
  [
    'org_endpoint_summary',
    'One row per organization NPI in org_endpoint. Built from the 2026-08-20 release.',
  ],
  [
    'measures',
    'The measure series: one row per measure and release, for the releases each measure was computed on.',
  ],
  [
    'directory_readings',
    'The rows behind /readings: one row per data-quality rule run and release.',
  ],
] as const;

export const ARCHIVE_TABLE_COUNT = DIRECTORY_TABLES.length + DERIVED_TABLES.length;
