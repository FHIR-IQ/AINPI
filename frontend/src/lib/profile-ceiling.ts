/**
 * Daily ceiling on the BigQuery digest queries a profile makes. A launch-night
 * burst of about 22,000 uncached lookups in 5 hours is what it bounds. Cache
 * hits and in-flight joins never reach it; only a query about to run does.
 * A counter that cannot be read allows the query (fail open: a broken counter
 * must not take the profile's release history away).
 */
const DAY_TTL_MS = 26 * 60 * 60 * 1000;
export const DEFAULT_PROFILE_QUERY_CEILING = 3000;

export function createProfileCeiling(o: {
  bump: (id: string, units: number, ttlMs: number) => Promise<number | null>;
  ceiling: number;
  now: () => Date;
  alert: (ceiling: number) => Promise<void>;
}): () => Promise<boolean> {
  return async () => {
    const day = o.now().toISOString().slice(0, 10);
    const n = await o.bump(`profile-bq:d:${day}`, 1, DAY_TTL_MS);
    if (n === null || n <= o.ceiling) return true;
    if (n === o.ceiling + 1) {
      try { await o.alert(o.ceiling); } catch { /* an alert that fails must not change the answer */ }
    }
    return false;
  };
}

function configuredCeiling(): number {
  const n = Number(process.env.PROFILE_QUERY_DAILY_CEILING);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_PROFILE_QUERY_CEILING;
}

export async function allowProfileQuery(): Promise<boolean> {
  const { bump } = await import('@/lib/rate-limit');
  const { sendProfileQueryCeilingAlert } = await import('@/lib/admin-email');
  return createProfileCeiling({
    bump, ceiling: configuredCeiling(), now: () => new Date(), alert: sendProfileQueryCeilingAlert,
  })();
}
