import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchText, withDeadline } from '@/lib/deadline';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('withDeadline', () => {
  it('gives the answer that comes in time and leaves no timer', async () => {
    expect(await withDeadline(async () => 'a', 1000)).toBe('a');
    await expect(withDeadline(async () => { throw new Error('down'); }, 1000)).rejects.toThrow('down');
    await expect(withDeadline(() => { throw new Error('at once'); }, 1000)).rejects.toThrow('at once');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects at the limit, not before, and lets the work finish', async () => {
    let finish!: (v: string) => void;
    const work = new Promise<string>((resolve) => { finish = resolve; });
    const seen = vi.fn();
    void work.then(seen);
    const end = vi.fn();
    const p = withDeadline(() => work, 5000).catch(end);
    await vi.advanceTimersByTimeAsync(4999);
    expect(end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(end).toHaveBeenCalledTimes(1);
    finish('late');
    await work;
    expect(seen).toHaveBeenCalledWith('late');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('work that fails after the limit raises nothing', async () => {
    let fail!: (e: Error) => void;
    const p = withDeadline(() => new Promise((_, reject) => { fail = reject; }), 10).catch(() => 'late');
    await vi.advanceTimersByTimeAsync(10);
    expect(await p).toBe('late');
    fail(new Error('after'));
    await vi.advanceTimersByTimeAsync(0);
  });
});

describe('fetchText', () => {
  const stalled = (part: 'headers' | 'body') =>
    vi.fn((_url: string, init?: RequestInit) => {
      const hang = new Promise<never>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
      return part === 'headers' ? hang : Promise.resolve({ ok: true, status: 200, text: () => hang } as unknown as Response);
    });

  it.each(['headers', 'body'] as const)('ends the request itself at 20 seconds when the %s never come', async (part) => {
    const f = stalled(part);
    vi.stubGlobal('fetch', f);
    const end = vi.fn();
    const p = fetchText('https://example.test/a').catch(end);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(end).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][1]!.signal!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns the text, passes the options on and leaves no timer', async () => {
    const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response('body'));
    vi.stubGlobal('fetch', f);
    expect(await fetchText('https://example.test/a', { cache: 'no-store' })).toBe('body');
    expect(f.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a status that is not a success is a failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await expect(fetchText('https://example.test/a')).rejects.toThrow('503');
  });
});
