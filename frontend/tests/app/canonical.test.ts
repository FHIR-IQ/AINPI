import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// The root layout's metadata is inherited by every page. A canonical or an
// og:url there makes every page point at the homepage, which tells search
// engines to fold every finding page into it (live until 2026-12-19).
const LAYOUT = fs.readFileSync(path.join(process.cwd(), 'src', 'app', 'layout.tsx'), 'utf8');
const metadataBlock = LAYOUT.slice(LAYOUT.indexOf('export const metadata'), LAYOUT.indexOf('export default'));

describe('root layout metadata', () => {
  it('sets no canonical URL that every page would inherit', () => {
    expect(metadataBlock).not.toMatch(/canonical\s*:/);
  });
  it('sets no og:url that every page would inherit', () => {
    expect(metadataBlock).not.toMatch(/\burl\s*:\s*'https:\/\/ainpi\.dev'/);
  });
});
