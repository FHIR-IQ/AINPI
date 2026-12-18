import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const FORBIDDEN = [
  '@/lib/provider-view',
  '@/lib/suppression',
  '@/lib/prisma',
  '@/lib/bigquery',
  '@/components/provider/RecordCheckTable',
];
const FILES = [
  'src/lib/profile-export.ts',
  'src/lib/record-check-labels.ts',
  'src/components/provider/ProfileDownloads.tsx',
];

describe('what the browser bundle may import', () => {
  it.each(FILES)('%s reaches no server module', (file) => {
    const src = readFileSync(resolve(__dirname, '../../', file), 'utf8');
    const imports = src.split('\n').filter((l) => /^\s*(import|export)\b.*\bfrom\b/.test(l) || /^\s*import\s+['"]/.test(l));
    for (const bad of FORBIDDEN) {
      expect(imports.filter((l) => l.includes(`'${bad}'`) || l.includes(`"${bad}"`)), `${file} imports ${bad}`).toEqual([]);
    }
  });
});
