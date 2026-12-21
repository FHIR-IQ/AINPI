/**
 * https://ainpi.dev/api/account/mcp: the MCP tools of /api/mcp, with
 * sign-in required, minus the two endpoint-feedback sandbox tools
 * (SANDBOX_TOOLS in src/lib/mcp-server.ts). Those answer only a working-group
 * key, and working-group members connect to /api/mcp with it, so offering
 * them here would show every other signed-in user two tools that refuse them.
 *
 * A request without a bearer token, or with one that is unknown, revoked or
 * expired, gets 401 and an RFC 9728 WWW-Authenticate
 * header pointing at the protected-resource metadata, which is how a client
 * such as a claude.ai custom connector knows to start OAuth. Sign-in is with
 * an AINPI API key (src/app/oauth/authorize). A raw API key also works here.
 */
import type { NextRequest } from 'next/server';
import { buildMcpHandler, guarded, headNotAllowed } from '@/lib/mcp-server';

const handler = buildMcpHandler({ sandboxTools: false });

export async function GET(req: NextRequest) {
  return guarded(req, handler, { requireAuth: true });
}
export async function POST(req: NextRequest) {
  return guarded(req, handler, { requireAuth: true });
}
export async function DELETE(req: NextRequest) {
  return guarded(req, handler, { requireAuth: true });
}
/** See headNotAllowed: without this, HEAD ran GET and hung until the 300 s limit. */
export function HEAD() {
  return headNotAllowed();
}
