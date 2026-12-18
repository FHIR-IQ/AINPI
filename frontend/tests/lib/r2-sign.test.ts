import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import { signS3Get } from '@/lib/r2-sign';

describe('signS3Get', () => {
  it('matches the AWS documented GET Object example', () => {
    const h = signS3Get({
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      date: new Date('2013-05-24T00:00:00Z'),
      payloadHash: createHash('sha256').update('').digest('hex'),
      headers: { range: 'bytes=0-9' },
    });
    expect(h.Authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date');
    expect(h.Authorization).toContain('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    expect(h['x-amz-date']).toBe('20130524T000000Z');
  });
  it('defaults the payload hash to UNSIGNED-PAYLOAD', () => {
    const h = signS3Get({ host: 'h', path: '/a', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', date: new Date(0) });
    expect(h['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
  });
});
