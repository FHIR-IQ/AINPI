/** "2026-12-15T12:00:00.000Z" as "2026-12-15 12:00 UTC"; anything else is returned as it came. */
export function fmtUtc(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}
