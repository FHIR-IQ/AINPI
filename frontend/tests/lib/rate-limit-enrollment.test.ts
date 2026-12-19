import { describe, expect, it } from 'vitest';
import { NON_WAREHOUSE_SHAPES, ROUTE_COST } from '@/lib/rate-limit';

describe('check_medicare_enrollment pricing', () => {
  it('has its own unit price and never reaches the warehouse ledger', () => {
    expect(ROUTE_COST['mcp:enrollment']).toBe(1);
    expect(NON_WAREHOUSE_SHAPES.has('mcp:enrollment')).toBe(true);
  });
});
