/**
 * AWS Signature Version 4 for a plain S3 GET Object (Cloudflare R2 speaks it).
 * Node `crypto` only. Server-only: it handles a secret key.
 */
import { createHash, createHmac } from 'crypto';

export interface SignS3GetOptions {
  host: string;
  /** Absolute path, already URI-encoded as it will be sent. */
  path: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  date: Date;
  /** Defaults to `UNSIGNED-PAYLOAD`. */
  payloadHash?: string;
  /** Extra headers to sign and send, e.g. `range`. */
  headers?: Record<string, string>;
}

const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();
const sha256Hex = (data: string) => createHash('sha256').update(data).digest('hex');

/** Request headers for the GET, including `Authorization`, `x-amz-date` and `x-amz-content-sha256`. */
export function signS3Get(o: SignS3GetOptions): Record<string, string> {
  const amzDate = o.date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = o.payloadHash ?? 'UNSIGNED-PAYLOAD';
  const signed: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.headers ?? {})) signed[k.toLowerCase()] = v.trim();
  signed.host = o.host;
  signed['x-amz-content-sha256'] = payloadHash;
  signed['x-amz-date'] = amzDate;
  const names = Object.keys(signed).sort();
  const canonicalHeaders = names.map((n) => `${n}:${signed[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = ['GET', o.path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonical)].join('\n');
  const kDate = hmac(`AWS4${o.secretAccessKey}`, day);
  const key = hmac(hmac(hmac(kDate, o.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {
    ...signed,
    Authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
