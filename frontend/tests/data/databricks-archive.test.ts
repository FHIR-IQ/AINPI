import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ARCHIVE_TABLE_COUNT,
  DERIVED_TABLES,
  DIRECTORY_TABLES,
  SHARED_CATALOG,
  SHARED_SCHEMA,
} from '@/data/databricks-archive';
import { buildInstallWelcome } from '@/lib/marketplace-install';

const REPO_ROOT = join(__dirname, '..', '..', '..');
const PUBLISH = readFileSync(join(REPO_ROOT, 'analysis', 'databricks_publish.py'), 'utf8');
const MIGRATE = readFileSync(join(REPO_ROOT, 'analysis', 'databricks_r2_migrate.py'), 'utf8');

/** The quoted names in a Python list assignment such as `TABLES = [...]`. */
function pythonList(src: string, name: string): string[] {
  const m = src.match(new RegExp(`^${name}\\s*=\\s*(?:list\\(TABLES\\)\\s*\\+\\s*)?\\[([^\\]]*)\\]`, 'm'));
  if (!m) throw new Error(`could not find ${name}`);
  return Array.from(m[1].matchAll(/"([^"]+)"/g), (x) => x[1]);
}

function pythonString(src: string, name: string): string {
  const m = src.match(new RegExp(`^${name}\\s*=\\s*"([^"]+)"`, 'm'));
  if (!m) throw new Error(`could not find ${name}`);
  return m[1];
}

describe('databricks archive description', () => {
  it('names the directory tables databricks_publish.py exports', () => {
    expect(DIRECTORY_TABLES.map(([n]) => n)).toEqual(pythonList(PUBLISH, 'TABLES'));
  });

  it('names the derived tables databricks_publish.py loads', () => {
    expect(DERIVED_TABLES.map(([n]) => n)).toEqual(pythonList(PUBLISH, 'DERIVED_TABLES'));
  });

  it('counts every table the R2 clone puts in the share', () => {
    const cloned = [...pythonList(PUBLISH, 'TABLES'), ...pythonList(MIGRATE, 'TABLES')];
    expect(new Set(cloned).size).toBe(ARCHIVE_TABLE_COUNT);
  });

  it('names the catalog the share serves', () => {
    expect(SHARED_CATALOG).toBe(pythonString(PUBLISH, 'SHARED_CATALOG'));
    expect(SHARED_SCHEMA).toBe(pythonString(PUBLISH, 'SCHEMA'));
  });

  it('gives the install welcome the same table count', () => {
    const w = buildInstallWelcome({ installedBy: 'Test Person' } as Parameters<typeof buildInstallWelcome>[0]);
    expect(w.text).toContain(`${ARCHIVE_TABLE_COUNT} tables`);
    expect(w.html).toContain(`${ARCHIVE_TABLE_COUNT} tables`);
  });
});
