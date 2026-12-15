/**
 * Which entry of a practitioner's `name` list to show: the first marked
 * official, else the first not marked old or maiden, else the first. The same
 * rule as picked_name() in analysis/fast_ingest_ndh.py; change both together.
 */
export function pickedName(names: Record<string, unknown>[]): Record<string, unknown> | null {
  return (
    names.find((n) => n.use === 'official') ??
    names.find((n) => n.use !== 'old' && n.use !== 'maiden') ??
    names[0] ??
    null
  );
}
