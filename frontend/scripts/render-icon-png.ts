/**
 * Render src/app/icon.svg (the favicon) to public/icons/ainpi-512.png, the
 * square PNG that connector directories and app listings ask for.
 *
 *   npx tsx scripts/render-icon-png.ts
 *
 * The SVG draws its "A" with a system serif (Georgia), so the PNG is rendered
 * once, on a machine that has Georgia, and committed; it is not built in CI.
 * The 3/32 corner radius is dropped so the PNG is a full square with no
 * transparent or white corners: directories crop to their own shape.
 * Check the result with `sips -g pixelWidth -g pixelHeight public/icons/ainpi-512.png`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const SIZE = 512;
const svgPath = resolve(__dirname, '../src/app/icon.svg');
const outPath = resolve(__dirname, '../public/icons/ainpi-512.png');

async function main() {
  const svg = readFileSync(svgPath, 'utf8')
    .replace(' rx="3"', '')
    .replace('<svg ', `<svg width="${SIZE}" height="${SIZE}" style="display:block" `);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#faf8f5">${svg}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: outPath, clip: { x: 0, y: 0, width: SIZE, height: SIZE } });
  } finally {
    await browser.close();
  }
  console.log(`wrote ${outPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
