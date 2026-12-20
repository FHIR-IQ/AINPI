import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ProfileDownloads from '@/components/provider/ProfileDownloads';
import { exportFileName, profileJson, recordCheckCsv } from '@/lib/profile-export';
import type { ProviderProfile } from '@/lib/provider-profile';
import { buildProfile, cmsPerson } from '../profile-fixtures';

const SHEET = '/provider/1234567893';
let profile: ProviderProfile;
let createUrl: ReturnType<typeof vi.fn>;
let revokeUrl: ReturnType<typeof vi.fn>;
let fetchSpy: ReturnType<typeof vi.fn>;
let clicked: { download: string; href: string }[];

beforeEach(async () => {
  profile = await buildProfile(cmsPerson());
  createUrl = vi.fn(() => 'blob:test');
  revokeUrl = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeUrl });
  fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  clicked = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ download: this.download, href: this.href });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const readBlob = (b: Blob) =>
  new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.readAsText(b);
  });

describe('ProfileDownloads', () => {
  it('opens on click, closes on Escape with focus back, and closes on an outside press', () => {
    render(<ProfileDownloads profile={profile} sheetHref={SHEET} />);
    const button = screen.getByRole('button', { name: /download/i });
    expect(button.getAttribute('aria-controls')).toBe('download-menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('download-menu')).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('download-menu')).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.mouseDown(document.body);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('builds the CSV in the browser with no request', async () => {
    render(<ProfileDownloads profile={profile} sheetHref={SHEET} />);
    fireEvent.click(screen.getByRole('button', { name: /download/i }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Record check (CSV)' }));
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(revokeUrl).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(revokeUrl).toHaveBeenCalledWith('blob:test');
    vi.useRealTimers();
    const blob = createUrl.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('text/csv;charset=utf-8');
    // readAsText drops a BOM, so the bytes are read: EF BB BF, then the text.
    const bytes = await new Promise<Uint8Array>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
      r.readAsArrayBuffer(blob);
    });
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)).toBe(`\uFEFF${recordCheckCsv(profile)}`);
    expect(recordCheckCsv(profile).startsWith('\uFEFF')).toBe(false);
    expect(clicked).toEqual([{ download: exportFileName(profile, 'csv'), href: 'blob:test' }]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  const reply = (status: number, body: unknown) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
  // A live region, not role=status: the page already has a status banner.
  const small = () => ({ npi: profile.npi, record_check: profile.record_check });
  const clickJson = () => {
    fireEvent.click(screen.getByRole('button', { name: /download/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Full record (JSON)' }));
  };

  it('fetches the JSON from the profile API on click, once, and saves the same file', async () => {
    fetchSpy.mockResolvedValue(reply(200, { type: 'provider_profile', data: profile }));
    render(<ProfileDownloads profile={small()} sheetHref={SHEET} />);
    expect(fetchSpy).not.toHaveBeenCalled();
    clickJson();
    await waitFor(() => expect(createUrl).toHaveBeenCalledTimes(1));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(`/api/npd/search?npi=${profile.npi}`);
    const blob = createUrl.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('application/json');
    expect(await readBlob(blob)).toBe(profileJson(profile));
    expect(clicked).toEqual([{ download: exportFileName(profile, 'json'), href: 'blob:test' }]);
    expect(document.getElementById('download-status')?.textContent).toBe('');
  });

  it.each([
    ['a not-found answer', () => Promise.resolve(reply(200, { type: 'provider_profile', data: null, status: 'not_found' })), 'could not be downloaded'],
    ['another NPI', () => Promise.resolve(reply(200, { type: 'provider_profile', data: { ...profile, npi: '1999936853' } })), 'could not be downloaded'],
    ['a server error', () => Promise.resolve(reply(503, { error: 'x' })), 'could not be downloaded'],
    ['a network failure', () => Promise.reject(new TypeError('offline')), 'could not be downloaded'],
    ['the rate limit', () => Promise.resolve(reply(429, { error: 'x' })), 'Too many lookups'],
  ])('saves nothing and says so after %s', async (_name, answer, words) => {
    fetchSpy.mockImplementation(answer);
    render(<ProfileDownloads profile={small()} sheetHref={SHEET} />);
    clickJson();
    await waitFor(() => expect(document.getElementById('download-status')?.textContent).toContain(words));
    expect(createUrl).not.toHaveBeenCalled();
  });

  it.each(['Record check (CSV)', 'Full record (JSON)'])('returns focus to the Download button after %s', async (name) => {
    fetchSpy.mockResolvedValue(reply(200, { type: 'provider_profile', data: profile }));
    render(<ProfileDownloads profile={profile} sheetHref={SHEET} />);
    const button = screen.getByRole('button', { name: /download/i });
    fireEvent.click(button);
    const item = screen.getByRole('button', { name });
    item.focus();
    fireEvent.click(item);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
    await waitFor(() => expect(document.getElementById('download-status')?.textContent).toBe(''));
  });

  it('has no verify-sheet link without a sheet href', () => {
    render(<ProfileDownloads profile={profile} sheetHref={null} />);
    fireEvent.click(screen.getByRole('button', { name: /download/i }));
    expect(screen.queryByRole('link', { name: 'Verify sheet (print)' })).toBeNull();
  });

  it('links the verify sheet without prefetch', () => {
    render(<ProfileDownloads profile={profile} sheetHref={SHEET} />);
    fireEvent.click(screen.getByRole('button', { name: /download/i }));
    const link = screen.getByRole('link', { name: 'Verify sheet (print)' });
    expect(link.getAttribute('href')).toBe('/provider/1234567893/verify');
    expect(link.getAttribute('rel')).toBe('nofollow');
  });
});
