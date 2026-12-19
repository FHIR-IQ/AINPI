// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  addressKey,
  alertEmail,
  confirmationEmail,
  watchedSources,
  watchedSourcesText,
  diffSnapshots,
  hashToken,
  isWatchEnabled,
  mergeSnapshot,
  parseNpiList,
  parseWatchRequest,
  subscriptionIdOf,
  unsubscribeToken,
  unsubscribeTokenValid,
  type WatchReading,
  type WatchSnapshot,
} from '@/lib/watch';
import {
  createShardReader,
  digestDue,
  digestReading,
  scrubDigest,
  enrollReading,
  exclusionsReading,
  nppesReading,
} from '@/lib/watch-sources';
import type { ExclusionLookup } from '@/lib/exclusions-index';
import type { DigestRow } from '@/lib/provider-digest';

// Synthetic, check-digit-valid NPIs only.
const A = '1234567893';
const B = '1234567802';
const SUB = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('isWatchEnabled', () => {
  it('is on only for WATCH_ENABLED=1', () => {
    expect(isWatchEnabled({})).toBe(false);
    expect(isWatchEnabled({ WATCH_ENABLED: 'true' })).toBe(false);
    expect(isWatchEnabled({ WATCH_ENABLED: '1' })).toBe(true);
  });
});

describe('parseNpiList / parseWatchRequest', () => {
  it('accepts NPIs separated by lines, spaces and commas, and drops repeats', () => {
    expect(parseNpiList(`${A}\n${B}, ${A};`)).toEqual({ ok: true, npis: [A, B] });
  });
  it('refuses a bad check digit and names the entry', () => {
    const r = parseNpiList(`${A} 1234567890`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Entry 2/);
  });
  it('refuses an empty list and more than 25 NPIs', () => {
    expect(parseNpiList('  ').ok).toBe(false);
    const many = '1234567802 1234567810 1234567828 1234567836 1234567844 1234567851 1234567869 1234567877 1234567885 1234567893 1234567901 1234567919 1234567927 1234567935 1234567943 1234567950 1234567968 1234567976 1234567984 1234567992 1234568008 1234568016 1234568024 1234568032 1234568040 1234568057';
    expect(parseNpiList(many).ok).toBe(false);
    expect(parseNpiList(many.split(' ').slice(0, 25).join(' ')).ok).toBe(true);
  });
  it('accepts only sendable spellings, so no lookup can tell a confirmed address from a new one', () => {
    for (const ok of ['a@example.org', 'a.b+tag@sub.example.co', 'A_B%c-d@ex-ample.org']) {
      expect(parseWatchRequest({ email: ok, npis: A }).ok).toBe(true);
    }
    for (const bad of [
      'a+x!@example.org', "a'b@example.org", 'a@example', 'a@exa_mple.org', 'a@example.c', 'a@-.org.',
      'a+..@example.org', 'a+.@example.org', '.a@example.org', `${'a'.repeat(65)}@example.org`, 'a@-example.org', 'a@example-.org',
    ]) {
      expect(parseWatchRequest({ email: bad, npis: A }).ok).toBe(false);
    }
  });
  it('validates the email and refuses links', () => {
    expect(parseWatchRequest({ email: 'a@example.org', npis: A })).toEqual({ ok: true, value: { email: 'a@example.org', npis: [A] } });
    expect(parseWatchRequest({ email: 'not-an-address', npis: A }).ok).toBe(false);
    expect(parseWatchRequest({ email: 'a@example.org', npis: `${A} https://x.example` }).ok).toBe(false);
    expect(parseWatchRequest({ email: 'www.a@example.org', npis: A }).ok).toBe(false);
    expect(parseWatchRequest(null).ok).toBe(false);
    expect(parseWatchRequest([]).ok).toBe(false);
  });
});

describe('unsubscribe tokens', () => {
  it('derives a token that validates by secret or by stored hash', () => {
    const t = unsubscribeToken(SUB, 's1');
    expect(subscriptionIdOf(t)).toBe(SUB);
    expect(unsubscribeTokenValid(t, 'x', 's1')).toBe(true);
    // Secret changed later: the hash stored at sign-up still accepts the old link.
    expect(unsubscribeTokenValid(t, hashToken(t), 's2')).toBe(true);
    expect(unsubscribeTokenValid(t, 'x', 's2')).toBe(false);
    expect(unsubscribeTokenValid(`${SUB}.forged`, 'x', 's1')).toBe(false);
    expect(subscriptionIdOf('no-dot')).toBeNull();
  });
});

const leie = (as_of: string, hits: string[] = []) => ({ as_of, hits });

describe('diffSnapshots (table)', () => {
  const base: WatchSnapshot = {
    v: 1,
    leie: leie('2026-12-01'),
    sam: leie('2026-12-01'),
    nppes: { read_on: '2026-12-01', found: true, status: 'A' },
    enroll: { or: { as_of: '2026-11-30', value: { b: true } } },
    digest: { release: '2026-12-10' },
  };

  const cases: Array<{ name: string; prev: WatchSnapshot | null; reading: WatchReading; expect: RegExp[] | 0 }> = [
    { name: 'first snapshot sends nothing', prev: null, reading: { leie: leie('2026-12-02', ['exclusion date 2026-11-01']) }, expect: 0 },
    { name: 'unchanged', prev: base, reading: { leie: leie('2026-12-02'), sam: leie('2026-12-02'), nppes: { read_on: '2026-12-02', found: true, status: 'A' } }, expect: 0 },
    { name: 'source not read is not compared', prev: base, reading: {}, expect: 0 },
    {
      name: 'new LEIE hit names source and both dates',
      prev: base,
      reading: { leie: leie('2026-12-02', ['exclusion date 2026-11-01, type 1128a1']) },
      expect: [/^The OIG LEIE exclusion list dated 2026-12-02 lists this NPI \(exclusion date 2026-11-01, type 1128a1\); our copy dated 2026-12-01 did not\.$/],
    },
    {
      name: 'a list that still names the NPI with a different entry is a changed entry, not a removal',
      prev: { ...base, leie: leie('2026-12-01', ['exclusion date 2026-11-01, type 1128a1']) },
      reading: { leie: leie('2026-12-02', ['exclusion date 2026-11-20, type 1128b4']) },
      expect: [/^The OIG LEIE exclusion list dated 2026-12-02 still lists this NPI, with a changed entry: now \(exclusion date 2026-11-20, type 1128b4\); our copy dated 2026-12-01 had \(exclusion date 2026-11-01, type 1128a1\)\.$/],
    },
    {
      name: 'a list with no hits left reports that it no longer lists the NPI',
      prev: { ...base, leie: leie('2026-12-01', ['exclusion date 2026-11-01, type 1128a1']) },
      reading: { leie: leie('2026-12-02') },
      expect: [/^The OIG LEIE exclusion list dated 2026-12-02 no longer lists this NPI; our copy dated 2026-12-01 did \(exclusion date 2026-11-01, type 1128a1\)\.$/],
    },
    {
      name: 'SAM hit carries the name-check note',
      prev: base,
      reading: { sam: leie('2026-12-02', ['active date 2026-11-01']) },
      expect: [/SAM\.gov exclusion list dated 2026-12-02 lists this NPI.*check the name on the record/],
    },
    {
      name: 'NPPES deactivation',
      prev: base,
      reading: { nppes: { read_on: '2026-12-02', found: true, status: 'D' } },
      expect: [/^NPPES NPI Registry, read on 2026-12-02: status deactivated; it was active on 2026-12-01\.$/],
    },
    {
      name: 'NPPES record gone',
      prev: base,
      reading: { nppes: { read_on: '2026-12-02', found: false, status: null } },
      expect: [/no record returned for this NPI/],
    },
    {
      name: 'order and referring file drops the NPI',
      prev: base,
      reading: { enroll: { or: { as_of: '2026-12-15', value: null } } },
      expect: [/^Medicare's Order and Referring file dated 2026-12-15 does not list this NPI; our copy dated 2026-11-30 lists this NPI as eligible to order or refer for Part B\.$/],
    },
    {
      name: 'an enrollment source seen for the first time is a baseline',
      prev: base,
      reading: { enroll: { oo: { as_of: '2026-12-15', value: { start: '2026-01-01', end: '2028-01-01', order_refer: true } } } },
      expect: 0,
    },
    {
      name: 'directory release drops the NPI',
      prev: base,
      reading: { digest: { release: '2027-01-10', previous: '2026-12-10', was_present: true, present: false, changes: [] } },
      expect: [/^CMS National Provider Directory release 2027-01-10 does not include this NPI; release 2026-12-10 did\.$/],
    },
    {
      name: 'directory field change with a directory-wide share',
      prev: base,
      reading: {
        digest: {
          release: '2027-01-10', previous: '2026-12-10', was_present: true, present: true,
          changes: [{ field: 'address', change: 'added', before: null, after: '1 Main St', directory_wide_pct: 36 }],
        },
      },
      expect: [/compared with release 2026-12-10: address added: 1 Main St\. CMS changed this field for 36% of providers/],
    },
    {
      name: 'digest baseline (no previous) sends nothing',
      prev: { ...base, digest: undefined },
      reading: { digest: { release: '2027-01-10', previous: null, was_present: null, present: null, changes: [] } },
      expect: 0,
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const lines = diffSnapshots(c.prev, c.reading);
      if (c.expect === 0) expect(lines).toEqual([]);
      else {
        expect(lines).toHaveLength(c.expect.length);
        c.expect.forEach((re, i) => expect(lines[i]).toMatch(re));
      }
      for (const l of lines) expect(l).not.toMatch(/—|verified|score|clear/i);
    });
  }
});

describe('mergeSnapshot', () => {
  it('keeps a source that was not read and replaces one that was', () => {
    const prev: WatchSnapshot = { v: 1, leie: leie('2026-12-01'), nppes: { read_on: '2026-12-01', found: true, status: 'A' } };
    const m = mergeSnapshot(prev, { leie: leie('2026-12-02', ['x']) });
    expect(m.leie).toEqual(leie('2026-12-02', ['x']));
    expect(m.nppes).toEqual(prev.nppes);
  });
});

describe('source readings', () => {
  const lookup = (current: boolean): ExclusionLookup => ({
    checked: true,
    generated_at: '2026-12-18',
    hits: [{ source: 'leie', date: '2026-11-01', excl_type: '1128a1', sam_first: null, sam_last: null, sam_agency: null, sam_name: null }],
    sources: { leie: { as_of: '2026-12-01', current }, sam: { as_of: null, current: false } },
  });
  it('uses a list only when its copy is current and dated', () => {
    expect(exclusionsReading(lookup(true))).toEqual({ leie: { as_of: '2026-12-01', hits: ['exclusion date 2026-11-01, type 1128a1'] } });
    expect(exclusionsReading(lookup(false))).toEqual({});
    expect(exclusionsReading({ checked: false })).toEqual({});
  });
  it('NPPES not read is undefined, never "not found"', () => {
    expect(nppesReading(undefined, '2026-12-18')).toBeUndefined();
    expect(nppesReading({ checked: false }, '2026-12-18')).toBeUndefined();
    expect(nppesReading({ checked: true, found: false }, '2026-12-18')).toEqual({ read_on: '2026-12-18', found: false, status: null });
  });
  it('enrollment: only sources the build carries, within their age limit', () => {
    const now = Date.parse('2026-12-18T06:00:00Z');
    const r = enrollReading(
      {
        checked: true,
        sources: { order_referring: { as_of: '2026-12-10' }, opt_out: { as_of: '2026-09-01' } },
        record: { or: { b: true } },
      },
      now,
    );
    // opt_out copy is 108 days old (limit 60), revalidation not carried: both left out.
    expect(r).toEqual({ or: { as_of: '2026-12-10', value: { b: true } } });
    expect(enrollReading({ checked: true, sources: { order_referring: { as_of: '2026-12-10' } }, record: null }, now))
      .toEqual({ or: { as_of: '2026-12-10', value: null } });
    expect(enrollReading({ checked: false }, now)).toBeUndefined();
  });
});

describe('digest', () => {
  const row = (release_date: string, taxonomy: string[]): DigestRow => ({
    npi: A, release_date, kind: 'individual', active: true, names: [], addresses: [], taxonomy_codes: taxonomy,
    role_orgs: [], new_patients: null, identity_verified: null, medicare_enrolled: null, medicare_groups: [],
    medicare_accepts_assignment: null, telehealth: null, gender: null, credentials: [], family_norm: null, given_norm: null,
  } as unknown as DigestRow);
  const releases = ['2026-11-03', '2026-12-10'];

  it('is due only with a stored release older than the newest', () => {
    expect(digestDue(null, '2026-12-10')).toBe(false);
    expect(digestDue({ v: 1 }, '2026-12-10')).toBe(false);
    expect(digestDue({ v: 1, digest: { release: '2026-11-03' } }, '2026-12-10')).toBe(true);
    expect(digestDue({ v: 1, digest: { release: '2026-12-10' } }, '2026-12-10')).toBe(false);
  });
  it('digest rows are scrubbed as the profile scrubs them before any line is written', () => {
    const HIDDEN_ORG = '1234567810';
    const r = { ...row('2026-12-10', []), role_orgs: [
      { org_npi: HIDDEN_ORG, org_name: 'HIDDEN PRACTICE' },
      { org_npi: '1234567828', org_name: 'OPEN PRACTICE' },
    ] } as unknown as DigestRow;
    const out = scrubDigest({ checked: true, rows: [r] }, new Set([HIDDEN_ORG]), new Set([HIDDEN_ORG]));
    expect(out.checked && out.rows[0].role_orgs?.map((o) => o.org_name)).toEqual(['OPEN PRACTICE']);
    // Confirmed list unread: no affiliation kept at all.
    const unread = scrubDigest({ checked: true, rows: [r] }, new Set(), null);
    expect(unread.checked && unread.rows[0].role_orgs).toBeNull();
    expect(scrubDigest({ checked: false }, new Set(), null)).toEqual({ checked: false });
  });
  it('a refused or failed query records nothing', () => {
    expect(digestReading('2026-11-03', '2026-12-10', { checked: false, refused: true }, releases)).toBeUndefined();
  });
  it('compares the stored release with the newest', () => {
    const r = digestReading('2026-11-03', '2026-12-10', { checked: true, rows: [row('2026-11-03', ['207R00000X']), row('2026-12-10', [])] }, releases);
    expect(r?.previous).toBe('2026-11-03');
    expect(r?.was_present).toBe(true);
    expect(r?.present).toBe(true);
    expect(r?.changes.length).toBeGreaterThan(0);
  });
  it('an NPI missing from the newest release reads as absent', () => {
    const r = digestReading('2026-11-03', '2026-12-10', { checked: true, rows: [row('2026-11-03', [])] }, releases);
    expect(r).toMatchObject({ was_present: true, present: false });
  });
});

describe('createShardReader', () => {
  it('does not keep a failed read: the next NPI in the run tries again', async () => {
    const env = { R2_ACCOUNT_ID: 'acct', R2_ENRICH_BUCKET: 'b', R2_ENRICH_RO_KEY_ID: 'k', R2_ENRICH_RO_SECRET: 's' };
    const { gzipSync } = await import('node:zlib');
    let calls = 0;
    const fetchFn = (async (url: string) => {
      calls++;
      if (url.endsWith('current.json')) {
        if (calls === 1) return new Response('down', { status: 503 });
        return new Response(JSON.stringify({ build: 'b1' }));
      }
      if (url.endsWith('manifest.json')) return new Response(JSON.stringify({ sources: {} }));
      return new Response(gzipSync(Buffer.from('{}')));
    }) as unknown as typeof fetch;
    const read = createShardReader({ env, fetch: fetchFn });
    expect(await read(A)).toEqual({ checked: false });
    expect(await read(A)).toEqual({ checked: true, sources: {}, record: null });
  });
});

describe('watched sources', () => {
  it('every source before any run; after one, those it read, the directory always', () => {
    expect(watchedSources(null)).toEqual(['directory', 'nppes', 'leie', 'sam', 'or', 'ar', 'oo', 'rv', 'dx']);
    expect(watchedSources({ directory: 0, nppes: 3, leie: 3, sam: 0, or: 2 })).toEqual(['directory', 'nppes', 'leie', 'or']);
    expect(watchedSourcesText(['leie'])).toBe('the OIG LEIE exclusion list');
  });
});

describe('addressKey', () => {
  it('keys a rate-limit bucket on an HMAC of the address, never the address', () => {
    const k = addressKey('a@example.org', 's');
    expect(k).toMatch(/^[0-9a-f]{24}$/);
    expect(k).not.toContain('example');
    expect(addressKey('a@example.org', 's')).toBe(k);
    expect(addressKey('a@example.org', 't')).not.toBe(k);
    expect(addressKey('b@example.org', 's')).not.toBe(k);
  });
});

describe('emails', () => {
  it('confirmation lists the NPIs and the link, with the disclaimer', () => {
    const e = confirmationEmail('a@example.org', [A, B], 'tok', 'https://ainpi.dev');
    expect(e.text).toContain('https://ainpi.dev/api/v1/watch/confirm?t=tok');
    expect(e.text).toContain(A);
    expect(e.text).toMatch(/not produced or\s+endorsed by CMS/);
    expect(e.text).toMatch(/press the Confirm button/);
    expect(e.text).toMatch(/FISS Attending and Rendering file/);
    expect(e.text).toContain('up to 1,000 watched NPIs a day');
    expect(e.text).not.toMatch(/—|every 2 days/);
  });
  it('confirmation names only the sources the last run read', () => {
    const e = confirmationEmail('a@example.org', [A], 'tok', 'https://ainpi.dev', ['directory', 'leie']);
    expect(e.text).toMatch(/We check the CMS National Provider Directory record, on each new release and the OIG LEIE exclusion list\./);
    expect(e.text).not.toMatch(/NPPES status|Order and Referring/);
  });
  it('alert carries the change lines and a one-click unsubscribe link and header', () => {
    const t = unsubscribeToken(SUB, 's');
    const e = alertEmail('a@example.org', [{ npi: A, lines: ['line one'] }], t, '2026-12-18', 'https://ainpi.dev');
    expect(e.text).toContain('- line one');
    expect(e.text).toContain(`/api/v1/watch/unsubscribe?t=${encodeURIComponent(t)}`);
    expect(e.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(e.text).not.toMatch(/—/);
  });
});
