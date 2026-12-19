/**
 * Build-time loader for Directory Readings. Reads the committed
 * `frontend/public/api/v1/dq-results.json` (and `measures.json`, for units and
 * definition breaks) the way load-api-v1.ts reads its contracts.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  buildDirectoryReadings,
  type DirectoryReadings,
  type DqResults,
  type MeasuresLite,
} from './directory-readings';

// Literal file names, not a directory plus a variable name, so the output file
// tracer follows these two files and nothing else under public/api/v1.
const DQ_RESULTS_PATH = path.join(process.cwd(), 'public', 'api', 'v1', 'dq-results.json');
const MEASURES_PATH = path.join(process.cwd(), 'public', 'api', 'v1', 'measures.json');

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Build-time read of dq-results.json (and measures.json for units and breaks). */
export function loadDirectoryReadings(): DirectoryReadings | null {
  const results = readJson<DqResults>(DQ_RESULTS_PATH);
  if (!results || !Array.isArray(results.rows)) return null;
  return buildDirectoryReadings(results, readJson<MeasuresLite>(MEASURES_PATH));
}
