import fs from 'node:fs';
import path from 'node:path';
import { parsePlanComparison, type PlanComparisonData } from './plan-comparison';

export const PLAN_COMPARISON_JSON = '/api/v1/exploratory/plan-directory-comparison.json';

// A literal path, so the output file tracer follows this file and nothing else.
const FILE = path.join(process.cwd(), 'public', 'api', 'v1', 'exploratory', 'plan-directory-comparison.json');

/** Build-time read. A missing or malformed file throws and fails the build. */
export function loadPlanComparison(): PlanComparisonData {
  return parsePlanComparison(JSON.parse(fs.readFileSync(FILE, 'utf8')));
}
