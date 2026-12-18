/**
 * Bucket count of the digest table and of the enrichment shard files. Must
 * equal NPI_BUCKETS in analysis/publish_provider_digest.py (a test reads that
 * file and compares); change both together, and rebuild the table and the
 * enrichment build, or lookups read the wrong bucket.
 *
 * No imports on purpose: the enrichment reader uses it and must not pull
 * BigQuery into its import graph.
 */
export const NPI_BUCKETS = 3900;
