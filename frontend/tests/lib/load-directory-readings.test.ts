import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A bad dq-results.json must fail the build, never publish /readings as a 404.
 * The loader resolves its file paths from process.cwd() when the module loads,
 * so each case points cwd at a scratch directory and imports a fresh copy.
 */
describe('loadDirectoryReadings on a bad file', () => {
  let dir: string | null = null;

  async function scratch(files: Record<string, string>): Promise<() => unknown> {
    dir = mkdtempSync(join(tmpdir(), 'readings-'));
    const v1 = join(dir, 'public', 'api', 'v1');
    mkdirSync(v1, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(v1, name), text);
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    vi.resetModules();
    const mod = await import('@/lib/load-directory-readings');
    return mod.loadDirectoryReadings;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  const MEASURES = JSON.stringify({ measures: [] });

  it('throws when dq-results.json is missing', async () => {
    const load = await scratch({ 'measures.json': MEASURES });
    expect(() => load()).toThrow(/cannot read dq-results\.json/);
  });

  it('throws when dq-results.json is not valid JSON', async () => {
    const load = await scratch({ 'dq-results.json': '{"rows": [', 'measures.json': MEASURES });
    expect(() => load()).toThrow(/dq-results\.json is not valid JSON/);
  });

  it('throws when dq-results.json has no rows', async () => {
    const load = await scratch({ 'dq-results.json': JSON.stringify({ rows: [] }), 'measures.json': MEASURES });
    expect(() => load()).toThrow(/no rows array, or it is empty/);
  });

  it('throws when measures.json is corrupt', async () => {
    const load = await scratch({ 'dq-results.json': JSON.stringify({ rows: [{}] }), 'measures.json': 'not json' });
    expect(() => load()).toThrow(/measures\.json is not valid JSON/);
  });
});
