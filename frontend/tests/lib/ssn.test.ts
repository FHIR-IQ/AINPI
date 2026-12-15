import { describe, expect, it } from 'vitest';
import { hasDashedSsn, withoutSsn } from '@/lib/ssn';

// Areas 000 and 900 to 999 are never issued, so none of these can be a real number.
describe('withoutSsn', () => {
  it.each([
    ['JANE 900-12-3456 DOE', 'JANE DOE'],
    ['JANE DOE 900123456', 'JANE DOE'],
    ['DOE(900-123456)', ''],
    ['900-12-3456', ''],
    ['  JANE  900-12-3456', 'JANE'],
  ])('%j becomes %j', (from, to) => expect(withoutSsn(from)).toBe(to));
  it.each(['JANE  DOE', '1234567893', '1-900-12-34567', 'SUITE 12345', ''])('%j is left as written', (s) => expect(withoutSsn(s)).toBe(s));
});

describe('hasDashedSsn', () => {
  it('finds one inside other text, and nothing undashed', () => {
    expect(hasDashedSsn('LIC 900-12-3456/PA')).toBe(true);
    for (const s of ['900123456', 'MD-123456', '1234567893', '1900-12-3456', '900-12-34567', '412-555-0100']) expect(hasDashedSsn(s)).toBe(false);
  });
});
