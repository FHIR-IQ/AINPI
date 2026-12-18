import { describe, expect, it } from 'vitest';
import { SearchRefused, searchQueryFromParams } from '@/lib/provider-search';

function refusal(qs: string): string | undefined {
  try {
    searchQueryFromParams(new URLSearchParams(qs));
  } catch (e) {
    if (e instanceof SearchRefused) return e.code;
    throw e;
  }
  return undefined;
}

describe('searchQueryFromParams', () => {
  it('reads q and state', () => {
    const q = searchQueryFromParams(new URLSearchParams('q=UPMC&state=PA'));
    expect(q.q).toBe('UPMC');
    expect(q.state).toBe('PA');
  });
  it('refuses a bad type', () => expect(refusal('type=bogus')).toBe('bad_type'));
  it('refuses q and name together', () => expect(refusal('q=a&name=b')).toBe('two_names'));
  it('refuses a flag value that is not true or false', () => expect(refusal('exact=maybe')).toBe('bad_flag'));
  it('refuses a distance without near_zip', () => expect(refusal('miles=5')).toBe('bad_miles'));
});
