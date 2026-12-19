import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const nextConfig = require('../../next.config.js');

describe('redirects', () => {
  it('sends the old production host to ainpi.dev, and only that exact host', async () => {
    const rules = await nextConfig.redirects();
    const hostRules = rules.filter((r: { has?: { type: string }[] }) => r.has?.some((h) => h.type === 'host'));
    expect(hostRules).toHaveLength(1);
    expect(hostRules[0]).toMatchObject({
      source: '/:path*',
      has: [{ type: 'host', value: 'ainpi.vercel.app' }],
      destination: 'https://ainpi.dev/:path*',
      permanent: true,
    });
  });
});
