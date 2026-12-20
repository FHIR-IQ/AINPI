/**
 * Whether a string has the shape of an email address: one @, no spaces, and a
 * domain of non-empty dot-separated labels. Not a deliverability check.
 *
 * The earlier pattern, /^[^\s@]+@[^\s@]+\.[^\s@]+$/, let the domain's character
 * class also match the dot, so a long run of dots backtracked quadratically
 * (CodeQL js/polynomial-redos). Here the labels exclude the dot, every split is
 * forced and matching is linear; the length cap (RFC 5321 path limit) bounds
 * the work before the pattern runs at all.
 */
export const MAX_EMAIL_LENGTH = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

export function looksLikeEmail(s: unknown): s is string {
  return typeof s === 'string' && s.length <= MAX_EMAIL_LENGTH && EMAIL_SHAPE.test(s);
}
