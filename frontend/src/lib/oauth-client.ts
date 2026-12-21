import { prisma } from '@/lib/prisma';
import { bump } from '@/lib/rate-limit';
import { defaultProbeDeps } from '@/lib/endpoint-capabilities';
import { createCimdResolver, isUrlClientId, type CimdResolver } from '@/lib/oauth-cimd';
import { revokeClient, type OAuthDb } from '@/lib/oauth-store';

/** A registered OAuth client, or null when unknown or the lookup fails. */
export async function loadClient(clientId: string | undefined): Promise<{ id: string; clientName: string | null; redirectUris: string[] } | null> {
  if (!clientId || !/^[0-9a-f-]{36}$/i.test(clientId)) return null;
  try {
    const row = await prisma.oAuthClient.findUnique({ where: { id: clientId } });
    if (!row) return null;
    const uris = Array.isArray(row.redirectUris) ? row.redirectUris.filter((u): u is string => typeof u === 'string') : [];
    return { id: row.id, clientName: row.clientName, redirectUris: uris };
  } catch {
    return null;
  }
}

export interface ResolvedClient {
  id: string;
  clientName: string | null;
  redirectUris: string[];
  /** The client_id URL's host for a metadata-document client; null for a registered one. */
  metadataHost: string | null;
}

export type ClientLookup =
  | { ok: true; client: ResolvedClient }
  /** busy: try again later (fetch limit or a recent failure), not an unknown client. Never redirect on either. */
  | { ok: false; busy: boolean; description: string };

export interface ClientDeps {
  registered: typeof loadClient;
  cimd: CimdResolver;
}

let cimd: CimdResolver | null = null;
/** The module-scope document resolver (one cache per server instance). */
export function defaultCimdResolver(): CimdResolver {
  cimd ??= createCimdResolver({
    probe: defaultProbeDeps,
    bump,
    now: Date.now,
    onClientIdMismatch: async (url) => {
      const r = await revokeClient(url, prisma as unknown as OAuthDb, Date.now());
      // Counts and the client's host only: no token, code or key.
      console.warn(`oauth: client metadata document at ${new URL(url).host} names another client_id; revoked ${r.tokens} tokens and ${r.codes} codes`);
    },
  });
  return cimd;
}

const UNKNOWN: ClientLookup = { ok: false, busy: false, description: 'Unknown application (client_id).' };

/**
 * The client an authorization request names: a registered client (a UUID from
 * POST /api/oauth/register, read from the database exactly as before) or a
 * Client ID Metadata Document (an https URL, fetched under oauth-cimd.ts's
 * fences and limits). `ip` is the caller's, for the fetch limit.
 */
export async function resolveClient(
  clientId: string | undefined,
  ip: string,
  deps: ClientDeps = { registered: loadClient, cimd: defaultCimdResolver() },
): Promise<ClientLookup> {
  if (!clientId) return UNKNOWN;
  if (isUrlClientId(clientId)) {
    const r = await deps.cimd.resolve(clientId, ip);
    return r.ok ? { ok: true, client: r.client } : { ok: false, busy: r.busy, description: r.description };
  }
  const row = await deps.registered(clientId);
  return row ? { ok: true, client: { ...row, metadataHost: null } } : UNKNOWN;
}
