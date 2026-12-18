import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ProfileDownloads from '@/components/provider/ProfileDownloads';
import { exportFileName, profileJson, recordCheckCsv } from '@/lib/profile-export';
import type { ProviderProfile } from '@/lib/provider-profile';
import { buildProfile, cmsPerson } from '../profile-fixtures';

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
    render(<ProfileDownloads profile={profile} />);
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
    render(<ProfileDownloads profile={profile} />);
    fireEvent.click(screen.getByRole('button', { name: /download/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Record check (CSV)' }));
    expect(createUrl).toHaveBeenCalledTimes(1);
    const blob = createUrl.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('text/csv;charset=utf-8');
    expect(await readBlob(blob)).toBe(recordCheckCsv(profile));
    expect(clicked).toEqual([{ download: exportFileName(profile, 'csv'), href: 'blob:test' }]);
    expect(revokeUrl).toHaveBeenCalledWith('blob:test');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('builds the JSON in the browser with no request', async () => {
    render(<ProfileDownloads profile={profile} />);
    fireEvent.click(screen.getByRole('button', { name: /download/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Full record (JSON)' }));
    expect(createUrl).toHaveBeenCalledTimes(1);
    const blob = createUrl.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('application/json');
    expect(await readBlob(blob)).toBe(profileJson(profile));
    expect(clicked).toEqual([{ download: exportFileName(profile, 'json'), href: 'blob:test' }]);
    expect(revokeUrl).toHaveBeenCalledWith('blob:test');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('links the verify sheet without prefetch', () => {
    render(<ProfileDownloads profile={profile} />);
    fireEvent.click(screen.getByRole('button', { name: /download/i }));
    const link = screen.getByRole('link', { name: 'Verify sheet (print)' });
    expect(link.getAttribute('href')).toBe('/provider/1234567893/verify');
    expect(link.getAttribute('rel')).toBe('nofollow');
  });
});
