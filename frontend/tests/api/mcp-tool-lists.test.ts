// @vitest-environment node
/**
 * The tool list of each MCP endpoint, pinned by name through the real routes.
 *
 * /api/mcp serves every tool. /api/account/mcp, the sign-in endpoint a
 * connector directory lists, serves every tool except the two endpoint-feedback
 * sandbox tools, which refuse any key not issued to a working-group
 * participant; working-group members reach them on /api/mcp. Both routes
 * build their handler from the one registration list in src/lib/mcp-server.ts,
 * so these tests also show the two handlers do not share state.
 *
 * A tool added to or removed from either endpoint must be added or removed here.
 */
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const LIVE_KEY = { id: 'key-1', tier: 'free', active: true, revokedAt: null, expiresAt: null, dailyUnitCap: null };

vi.mock('@/lib/prisma', () => {
  const client = {
    apiKey: { findUnique: async () => LIVE_KEY, update: async () => ({}) },
    oAuthToken: { findUnique: async () => null },
    $queryRaw: async () => [{ units: 1 }],
    usageLedger: { update: async () => ({}) },
  };
  return { default: client, prisma: client };
});

import { POST as publicPOST } from '@/app/api/mcp/route';
import { POST as accountPOST } from '@/app/api/account/mcp/route';
import { SANDBOX_TOOLS } from '@/lib/mcp-server';

const PUBLIC_TOOLS = [
  'list_findings',
  'get_finding',
  'get_state_audit',
  'check_npi_cohort',
  'lookup_npi',
  'lookup_organization',
  'search_organizations',
  'verify_roster',
  'report_interaction',
  'get_interaction_report',
  'search_practitioners',
  'check_exclusions',
  'find_clinical_endpoints',
  'get_record_issues',
  'get_endpoint_capabilities',
  'check_payer_directory_listing',
  'check_medicare_enrollment',
];

const ACCOUNT_TOOLS = PUBLIC_TOOLS.filter((t) => t !== 'report_interaction' && t !== 'get_interaction_report');

type Post = (req: NextRequest) => Promise<Response>;

async function rpc(post: Post, url: string, method: string, params: unknown, ip: string) {
  const res = await post(
    new NextRequest(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-forwarded-for': ip,
        'x-api-key': 'ainpi_live_testkeytestkeytestkey00',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  expect(res.status).toBe(200);
  const body = await res.text();
  const line = body.split('\n').find((l) => l.startsWith('data: '));
  return JSON.parse(line ? line.slice(6) : body) as {
    result?: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[] };
    error?: { code: number; message: string };
  };
}

const listNames = async (post: Post, url: string, ip: string) =>
  ((await rpc(post, url, 'tools/list', {}, ip)).result?.tools ?? []).map((t) => t.name);

describe('MCP tool lists', () => {
  it('/api/mcp lists every tool, the sandbox tools included', async () => {
    expect(await listNames(publicPOST, 'https://ainpi.dev/api/mcp', '203.0.113.21')).toEqual(PUBLIC_TOOLS);
  });

  it('/api/account/mcp lists every tool except the sandbox tools', async () => {
    const names = await listNames(accountPOST, 'https://ainpi.dev/api/account/mcp', '203.0.113.22');
    expect(names).toEqual(ACCOUNT_TOOLS);
    for (const t of SANDBOX_TOOLS) expect(names).not.toContain(t);
  });

  it('SANDBOX_TOOLS names exactly the tools the two endpoints differ by', () => {
    expect([...SANDBOX_TOOLS].sort()).toEqual(PUBLIC_TOOLS.filter((t) => !ACCOUNT_TOOLS.includes(t)).sort());
  });

  it('/api/mcp still lists the sandbox tools after the account handler is built', async () => {
    await listNames(accountPOST, 'https://ainpi.dev/api/account/mcp', '203.0.113.23');
    const names = await listNames(publicPOST, 'https://ainpi.dev/api/mcp', '203.0.113.24');
    for (const t of SANDBOX_TOOLS) expect(names).toContain(t);
  });

  it('calling a sandbox tool on /api/account/mcp finds no such tool', async () => {
    for (const name of SANDBOX_TOOLS) {
      const msg = await rpc(
        accountPOST,
        'https://ainpi.dev/api/account/mcp',
        'tools/call',
        { name, arguments: name === 'get_interaction_report' ? { reportId: '00000000-0000-4000-8000-000000000000' } : { report: {} } },
        '203.0.113.25',
      );
      const text = msg.error?.message ?? msg.result?.content?.[0]?.text ?? '';
      expect(msg.error !== undefined || msg.result?.isError === true, name).toBe(true);
      expect(text, name).toMatch(/not found/i);
    }
  });
});
