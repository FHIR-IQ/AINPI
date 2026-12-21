/**
 * POST /api/oauth/token: authorization_code (PKCE S256) and refresh_token
 * (rotating) grants. Accepts application/x-www-form-urlencoded, as RFC 6749
 * requires, and JSON. Every client is public. A client whose client_id is a
 * Client ID Metadata Document URL may only use token_endpoint_auth_method
 * none, and a request from one that carries client authentication anyway
 * (a secret in an HTTP Basic header or the form, or a client_assertion) is refused
 * with invalid_client (draft-ietf-oauth-client-id-metadata-document-03,
 * section 5). A registered client's secret, if one sends it, is ignored, as
 * before.
 *
 * Rate limit: per sign-in, with a per-IP limit on requests that match no
 * code or refresh token and a global ceiling (src/lib/oauth-token-limit.ts).
 * Not per IP alone, because a hosted client sends every user's requests from
 * a few shared addresses.
 */
import type { NextRequest } from 'next/server';

import { prisma } from '@/lib/prisma';
import { bump, clientIp, peekBucket } from '@/lib/rate-limit';
import { basicClientId, oauthError, presentedClientAuth } from '@/lib/oauth';
import { isUrlClientId } from '@/lib/oauth-cimd';
import { grantFamily, redeemCode, refreshTokens, type OAuthDb } from '@/lib/oauth-store';
import { checkTokenLimit } from '@/lib/oauth-token-limit';
import { json, preflight } from '@/lib/oauth-http';

export const dynamic = 'force-dynamic';

async function readForm(req: NextRequest): Promise<Record<string, string>> {
  const type = req.headers.get('content-type') ?? '';
  const out: Record<string, string> = {};
  if (type.includes('application/json')) {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(b)) if (typeof v === 'string') out[k] = v;
    return out;
  }
  const params = new URLSearchParams(await req.text());
  params.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  const f = await readForm(req);
  const db = prisma as unknown as OAuthDb;
  const now = Date.now();
  try {
    const limit = await checkTokenLimit(ip, f, { bump, peek: peekBucket, family: (form) => grantFamily(form, db) }, now);
    if (!limit.ok) {
      return json(oauthError('temporarily_unavailable', 'Too many requests.'), 429, { 'retry-after': String(limit.retryAfter) });
    }

    const authorization = req.headers.get('authorization');
    const clientId = f.client_id || basicClientId(authorization);
    const auth = presentedClientAuth(f, authorization);
    if (clientId && isUrlClientId(clientId) && auth) {
      // RFC 6749 section 5.2: 401, and a challenge in the scheme the client used.
      const challenge: Record<string, string> = auth === 'client_secret_basic' ? { 'www-authenticate': 'Basic realm="ainpi"' } : {};
      return json(
        oauthError(
          'invalid_client',
          'This client signs in with a client metadata document, which allows only token_endpoint_auth_method none. Send no client secret, Authorization header or client assertion.',
        ),
        401,
        challenge,
      );
    }

    // Expired codes and tokens are swept a day after expiry (indexed deletes).
    const cutoff = new Date(now - 86_400_000);
    void prisma.oAuthCode.deleteMany({ where: { expiresAt: { lt: cutoff } } }).catch(() => {});
    void prisma.oAuthToken.deleteMany({ where: { expiresAt: { lt: cutoff } } }).catch(() => {});

    const r =
      f.grant_type === 'authorization_code'
        ? await redeemCode(f, db, now)
        : f.grant_type === 'refresh_token'
          ? await refreshTokens(f, db, now)
          : { ok: false as const, error: 'unsupported_grant_type', description: 'Use authorization_code or refresh_token.' };
    if (!r.ok) return json(oauthError(r.error, r.description), 400);
    return json(r.tokens, 200, { pragma: 'no-cache' });
  } catch {
    return json(oauthError('temporarily_unavailable', 'Sign-in is not available right now.'), 503);
  }
}
export function OPTIONS() {
  return preflight();
}
