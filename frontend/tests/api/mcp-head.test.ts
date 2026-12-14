// @vitest-environment node
/**
 * HEAD on the MCP endpoints answers at once with 405.
 *
 * Before the routes exported HEAD, Next.js served it from GET, the MCP
 * transport never completed the request, and each one ran to the 300-second
 * function limit (logged in production as "Task timed out after 300 seconds").
 * The database mock throws, so a HEAD that reached the rate limiter or the
 * transport would fail here instead of passing by accident.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => {
  const client = new Proxy({}, {
    get() {
      throw new Error('HEAD must not touch the database');
    },
  });
  return { default: client, prisma: client };
});

import * as publicRoute from '@/app/api/mcp/route';
import * as accountRoute from '@/app/api/account/mcp/route';

describe('HEAD on the MCP endpoints', () => {
  for (const [name, route] of [
    ['/api/mcp', publicRoute],
    ['/api/account/mcp', accountRoute],
  ] as const) {
    it(`${name} answers 405 with an Allow header and no body`, async () => {
      const res = route.HEAD();
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, POST, DELETE');
      expect(await res.text()).toBe('');
    });
  }
});
