/**
 * Labels and badges for the record check. Pure and free of server modules, so
 * the browser bundle (the Download menu) can use it. Types only are imported.
 */
import type { CheckRow, Fact, Verdict } from '@/lib/record-check';

export const FACT_LABEL: Record<Fact, string> = {
  identity: 'Identity',
  name: 'Name',
  practice_location: 'Practice location',
  specialty: 'Specialty',
  license: 'License',
  exclusions: 'Exclusions',
  medicare: 'Medicare',
  reachable: 'Reachable electronically',
  new_patients: 'Accepting new patients',
};

// The verdict is always written out. Colour only reinforces it, and
// "not checked" has its own dashed style so it never reads as a clean result.
const BADGE: Record<Verdict, { label: string; tone: string }> = {
  ok: { label: 'OK', tone: 'border-green-700 bg-green-50 text-green-900' },
  problem: { label: 'Problem', tone: 'border-signal bg-red-50 text-signal' },
  review: { label: 'Review', tone: 'border-amber-700 bg-amber-50 text-amber-900' },
  not_checked: { label: 'Not checked', tone: 'border-dashed border-gray-500 bg-white text-gray-700' },
  not_stated: { label: 'Not stated', tone: 'border-gray-400 bg-gray-100 text-gray-700' },
  none_found: { label: 'None found', tone: 'border-gray-500 bg-gray-50 text-gray-800' },
};

export function badgeFor(row: CheckRow): { label: string; tone: string } {
  // "Not accepting" is also verdict `ok`, so this row never says OK.
  if (row.fact === 'new_patients' && row.verdict === 'ok') {
    return { label: 'As stated', tone: 'border-gray-400 bg-gray-100 text-gray-800' };
  }
  return BADGE[row.verdict];
}
