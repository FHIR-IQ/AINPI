import { describe, expect, it } from 'vitest';
import { looksLikeEmail, MAX_EMAIL_LENGTH } from '@/lib/email-shape';

const at = (local: string, domain: string) => `${local}@${domain}`;

describe('looksLikeEmail', () => {
  it('accepts ordinary addresses', () => {
    for (const s of [at('a', 'example.com'), at('first.last+tag', 'sub.example.org'), at('x_y', 'host-1.example.net')]) {
      expect(looksLikeEmail(s)).toBe(true);
    }
  });

  it('rejects malformed ones', () => {
    const bad = ['', 'a', at('a', 'example'), at('a', '@example.com'), at('a b', 'example.com'), at('a', 'example..com'),
      at('a', '.example.com'), at('a', 'example.com.'), at('', 'example.com'), 5, null, undefined];
    for (const s of bad) expect(looksLikeEmail(s)).toBe(false);
  });

  it('rejects anything past the length cap', () => {
    expect(looksLikeEmail(at('a'.repeat(MAX_EMAIL_LENGTH), 'example.com'))).toBe(false);
  });

  it('stays fast on the input that made the old pattern backtrack', () => {
    const attack = at('!', `!.${'.'.repeat(240)}`);
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) looksLikeEmail(attack);
    expect(performance.now() - t0).toBeLessThan(250);
  });
});
