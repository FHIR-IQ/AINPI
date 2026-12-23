import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MCP_SERVER_VERSION } from '@/lib/mcp-server';

const ROOT = path.resolve(__dirname, '../../..');
const server = JSON.parse(readFileSync(path.join(ROOT, 'server.json'), 'utf8'));
const proof = readFileSync(path.join(ROOT, 'frontend/public/.well-known/mcp-registry-auth'), 'utf8');

describe('server.json for the MCP Registry', () => {
  it('names the server under the ainpi.dev namespace, with the version the server reports', () => {
    expect(server.name).toBe('dev.ainpi/npd');
    expect(server.version).toBe(MCP_SERVER_VERSION);
  });
  it('stays within the registry length limits and does not claim to be CMS', () => {
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.title.length).toBeLessThanOrEqual(100);
    expect(server.description).toMatch(/independent/i);
  });
  it('lists the open endpoint with an optional secret key, and the sign-in endpoint with no key', () => {
    const [open, account] = server.remotes;
    expect(server.remotes).toHaveLength(2);
    expect(open).toMatchObject({ type: 'streamable-http', url: 'https://ainpi.dev/api/mcp' });
    expect(open.headers).toEqual([expect.objectContaining({ name: 'X-API-Key', isRequired: false, isSecret: true })]);
    expect(account).toEqual({ type: 'streamable-http', url: 'https://ainpi.dev/api/account/mcp' });
  });
});

describe('the registry ownership proof', () => {
  it('is one Ed25519 public key record and nothing else', () => {
    const m = /^v=MCPv1; k=ed25519; p=([A-Za-z0-9+/]{43}=)\n$/.exec(proof);
    expect(m).not.toBeNull();
    expect(Buffer.from(m![1], 'base64')).toHaveLength(32);
  });
});

describe('the Glama ownership file', () => {
  it('holds one public claim token and no email address', () => {
    const claim = JSON.parse(readFileSync(path.join(ROOT, 'frontend/public/.well-known/glama.json'), 'utf8'));
    expect(Object.keys(claim).sort()).toEqual(['$schema', 'claim']);
    expect(claim.claim).toMatch(/^glama_claim_[A-Za-z0-9_-]{32}$/);
  });
});
