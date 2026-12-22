import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/components/Navbar', () => ({ default: () => null }));

import AccessPage, { metadata } from '@/app/access/page';

function pageText(): string {
  return renderToStaticMarkup(AccessPage()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

describe('/access page', () => {
  it('offers a developer key that lasts while used and lapses after 90 days unused', () => {
    const text = pageText();
    expect(text).toContain('Developer key');
    expect(text).toContain('lapses after 90 days');
    expect(text).toContain('https://ainpi.dev/api/account/mcp');
  });

  it('has a partner section and no trial wording or prices', () => {
    const text = pageText();
    expect(text).toContain('Partner with AINPI');
    expect(text).not.toMatch(/14-day|trial/i);
    expect(text).not.toMatch(/\$\d/);
    expect(text).not.toContain('\u2014');
  });

  it('describes itself as developer access in its metadata', () => {
    expect(String(metadata.title)).toMatch(/developer/i);
    expect(String(metadata.description)).not.toMatch(/trial/i);
  });
});
