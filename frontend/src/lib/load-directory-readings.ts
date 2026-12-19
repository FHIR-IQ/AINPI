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

const PUBLIC_API_ROOT = path.join(process.cwd(), 'public', 'api', 'v1');

function readJson<T>(name: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(PUBLIC_API_ROOT, name), 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Build-time read of dq-results.json (and measures.json for units and breaks). */
export function loadDirectoryReadings(): DirectoryReadings | null {
  const results = readJson<DqResults>('dq-results.json');
  if (!results || !Array.isArray(results.rows)) return null;
  return buildDirectoryReadings(results, readJson<MeasuresLite>('measures.json'));
}
