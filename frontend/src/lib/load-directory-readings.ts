/**
 * Build-time loader for Directory Readings. Reads the committed
 * `frontend/public/api/v1/dq-results.json` (and `measures.json`, for units
 * only) the way load-api-v1.ts reads its contracts.
 *
 * A missing, unreadable or malformed file throws, so the build fails rather
 * than publishing /readings as a 404.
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

function readJson<T>(file: string): T {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error(`[directory-readings] cannot read ${path.basename(file)}: ${(e as Error).message}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`[directory-readings] ${path.basename(file)} is not valid JSON: ${(e as Error).message}`);
  }
}

/** Build-time read of dq-results.json (and measures.json, for units only). Throws on a bad file. */
export function loadDirectoryReadings(): DirectoryReadings {
  const results = readJson<DqResults>(DQ_RESULTS_PATH);
  if (!results || !Array.isArray(results.rows) || results.rows.length === 0) {
    throw new Error('[directory-readings] dq-results.json has no rows array, or it is empty');
  }
  const measures = readJson<MeasuresLite>(MEASURES_PATH);
  if (!measures || !Array.isArray(measures.measures)) {
    throw new Error('[directory-readings] measures.json has no measures array');
  }
  return buildDirectoryReadings(results, measures);
}
