import { describe, it, expect } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { ICON_512_PATH, OrganizationJsonLd } from '@/components/JsonLd';

/**
 * The raster icon listings ask for: a square PNG of 512 to 2048 px under
 * 2 MB, at a path that never moves, because a listing copies it once.
 * Read the PNG header rather than trusting the file name.
 */
const file = resolve(__dirname, '../../public', ICON_512_PATH.slice(1));

describe('512 px icon', () => {
  it('is a 512x512 PNG under 2 MB at a stable public path', () => {
    expect(ICON_512_PATH).toBe('/icons/ainpi-512.png');
    const buf = readFileSync(file);
    expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(buf.readUInt32BE(16)).toBe(512);
    expect(buf.readUInt32BE(20)).toBe(512);
    expect(statSync(file).size).toBeLessThan(2 * 1024 * 1024);
  });

  it('is the Organization logo in the structured data', () => {
    const { container } = render(<OrganizationJsonLd />);
    const el = container.querySelector('script[type="application/ld+json"]');
    const data = JSON.parse(el!.textContent || '{}');
    expect(data.logo).toBe('https://ainpi.dev/icons/ainpi-512.png');
  });
});
