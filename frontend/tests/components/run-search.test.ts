import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetSearches, runSearch } from '@/components/provider-search/run-search';

// fetch is mocked; no network.
const fetchMock = vi.fn();
const QUERY = 'q=Jane+Doe&state=PA';
const ALL_READ = { cms_live: 'checked', index: 'checked', exclusions: 'checked' };

const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const answer = (sources: Record<string, string> = ALL_READ) =>
  reply(200, {
    type: 'provider_search',
    query: { type: 'all', text: 'Jane Doe', state: 'PA', limit: 25 },
    hits: [],
    truncated: { individual: false, organization: false },
    sources,
    notes: [],
  });
const run = () => runSearch(QUERY, new AbortController().signal);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-15T12:00:00Z');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  forgetSearches();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('which answers are kept', () => {
  it.each([ALL_READ, { ...ALL_READ, cms_live: 'not_used' }])('a full answer is kept: %j', async (sources) => {
    fetchMock.mockImplementation(answer(sources));
    const first = await run();
    expect(first.state).toBe('answered');
    expect(await run()).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['cms_live', 'index', 'exclusions'])('an answer with %s not checked is asked for again', async (source) => {
    fetchMock.mockImplementation(answer({ ...ALL_READ, [source]: 'not_checked' }));
    expect((await run()).state).toBe('answered');
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a kept answer lasts ten minutes', async () => {
    fetchMock.mockImplementation(answer());
    await run();
    vi.setSystemTime('2026-12-15T12:09:59Z');
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime('2026-12-15T12:10:00Z');
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['refused', reply(400, { error: 'Add a state or a ZIP code.' })],
    ['limited', reply(429, { error: 'x' })],
    ['failed', reply(503, { error: 'x' })],
    ['failed', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('a %s answer is asked for again', async (state, respond) => {
    fetchMock.mockImplementation(respond);
    expect((await run()).state).toBe(state);
    expect((await run()).state).toBe(state);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a forgotten search is asked for again, and others stay', async () => {
    fetchMock.mockImplementation(answer());
    await run();
    forgetSearches('q=Roe&state=PA');
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    forgetSearches(QUERY);
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
