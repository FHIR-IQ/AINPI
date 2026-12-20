import { describe, expect, it } from 'vitest';
import { exportFileName, profileJson, profileJsonFromScript, profileScriptText, recordCheckCsv } from '@/lib/profile-export';
import { badgeFor, FACT_LABEL } from '@/lib/record-check-labels';
import { FIX_LINKS } from '@/lib/fix-links';
import { buildProfile, cmsOrg, cmsPerson, screenDown, NPI, ORG } from '../profile-fixtures';

/** Minimal RFC 4180 reader, so the tests check the file and not a split on newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

describe('recordCheckCsv', () => {
  it('writes the two header rows', async () => {
    const p = await buildProfile(cmsPerson());
    const lines = recordCheckCsv(p).split('\r\n');
    expect(lines[0]).toBe(`NPI,${p.npi},Checked at,${p.record_check.checked_at}`);
    expect(lines[1]).toBe('Fact,Verdict,Summary,Sources,Source dates,Fix at');
  });

  it('writes one row per fact in order, with the badge label as the verdict', async () => {
    const p = await buildProfile(cmsPerson());
    const rows = parseCsv(recordCheckCsv(p)).filter((r) => r.length > 1).slice(2);
    expect(rows).toHaveLength(p.record_check.rows.length);
    p.record_check.rows.forEach((r, i) => {
      expect(rows[i][0]).toBe(FACT_LABEL[r.fact]);
      expect(rows[i][1]).toBe(badgeFor(r).label);
      expect(rows[i][2]).toBe(r.summary);
    });
  });

  it('reads As stated for an ok new-patients row', async () => {
    const p = await buildProfile(cmsPerson());
    const base = p.record_check.rows[0];
    p.record_check.rows[0] = { ...base, fact: 'new_patients', verdict: 'ok' };
    const rows = parseCsv(recordCheckCsv(p)).slice(2);
    expect(rows[0][0]).toBe(FACT_LABEL.new_patients);
    expect(rows[0][1]).toBe('As stated');
  });

  it('joins sources, dates and fix targets', async () => {
    const p = await buildProfile(cmsPerson());
    p.record_check.rows[0] = {
      ...p.record_check.rows[0],
      sources: [
        { name: 'NPPES', as_of: '2026-12-01', url: null },
        { name: 'CMS directory', as_of: null, url: null },
      ],
      fix_at: ['nppes', 'state_board'],
    };
    const r = parseCsv(recordCheckCsv(p))[2];
    expect(r[3]).toBe('NPPES; CMS directory');
    expect(r[4]).toBe('NPPES: 2026-12-01; CMS directory: no date');
    expect(r[5]).toBe(`${FIX_LINKS.nppes.url}; ${FIX_LINKS.state_board.label}`);
  });

  it('quotes commas, double quotes and newlines and ends lines with CRLF', async () => {
    const p = await buildProfile(cmsPerson());
    p.record_check.rows[0] = { ...p.record_check.rows[0], summary: 'a, "b"\nc' };
    const csv = recordCheckCsv(p);
    expect(csv).toContain('"a, ""b""\nc"');
    expect(csv).toContain('\r\n');
    expect(csv.replace(/\r\n/g, '').includes('\r')).toBe(false);
    expect(parseCsv(csv)[2][2]).toBe('a, "b"\nc');
  });

  it.each(['=1+1', '+1', '-1', '@x', '\tx', '\rx'])('guards a cell starting with %j', async (s) => {
    const p = await buildProfile(cmsPerson());
    p.record_check.rows[0] = { ...p.record_check.rows[0], summary: s };
    const cell = parseCsv(recordCheckCsv(p))[2][2];
    expect(cell).toBe(`'${s}`);
  });

  it('guards source names, source dates and fix targets', async () => {
    const p = await buildProfile(cmsPerson());
    p.record_check.rows[0] = {
      ...p.record_check.rows[0],
      sources: [{ name: '=evil', as_of: '2026-12-01', url: null }],
      fix_at: ['practice'],
    };
    const original = FIX_LINKS.practice.label;
    FIX_LINKS.practice.label = '=The practice';
    try {
      const r = parseCsv(recordCheckCsv(p))[2];
      expect(r[3]).toBe("'=evil");
      expect(r[4]).toBe("'=evil: 2026-12-01");
      expect(r[5]).toBe("'=The practice");
    } finally {
      FIX_LINKS.practice.label = original;
    }
  });

  it('leaves the NPI and dates untouched', async () => {
    const p = await buildProfile(cmsPerson());
    const csv = recordCheckCsv(p);
    expect(csv.startsWith(`NPI,${NPI},Checked at,2`)).toBe(true);
    expect(csv).not.toContain("'2026");
  });
});

describe('profileJson', () => {
  it('wraps an individual profile', async () => {
    const p = await buildProfile(cmsPerson());
    expect(JSON.parse(profileJson(p))).toEqual({ type: 'provider_profile', data: JSON.parse(JSON.stringify(p)) });
  });
  it('wraps an organization with affiliations withheld', async () => {
    const p = await buildProfile(cmsOrg(), screenDown);
    expect(p.npi).toBe(ORG);
    expect(p.affiliations_withheld).toBe(true);
    expect(JSON.parse(profileJson(p))).toEqual({ type: 'provider_profile', data: JSON.parse(JSON.stringify(p)) });
  });
});

describe('profileScriptText', () => {
  it('reads back to the same file profileJson writes', async () => {
    for (const p of [await buildProfile(cmsPerson()), await buildProfile(cmsOrg(), screenDown)]) {
      expect(profileJsonFromScript(profileScriptText(p))).toBe(profileJson(p));
    }
  });
  it('cannot close its script element, and the value survives', async () => {
    const p = await buildProfile(cmsPerson());
    const odd = '</script><script>alert(1)</script><!-- & \u2028';
    const q = { ...p, cms_page_url: odd };
    const text = profileScriptText(q);
    expect(text).not.toContain('<');
    expect(JSON.parse(profileJsonFromScript(text)).data.cms_page_url).toBe(odd);
  });
});

describe('exportFileName', () => {
  it('names both files', async () => {
    const p = await buildProfile(cmsPerson());
    expect(exportFileName(p, 'csv')).toBe(`ainpi-${NPI}-record-check.csv`);
    expect(exportFileName(p, 'json')).toBe(`ainpi-${NPI}.json`);
  });
});

describe('downloads after a failed CMS read', () => {
  it('the CSV says "no date" for the CMS source and the JSON carries as_of null', async () => {
    const p = await buildProfile({ checked: false, fetched_at: '2026-12-15T12:00:00.000Z', reason: 'timeout' });
    const csv = recordCheckCsv(p);
    expect(csv).toContain('CMS National Provider Directory: no date');
    expect(csv).not.toMatch(/CMS National Provider Directory: \d{4}-/);
    const json = JSON.parse(profileJson(p)) as { data: { record_check: { rows: { sources: { name: string; as_of: string | null }[] }[] } } };
    const refs = json.data.record_check.rows.flatMap((r) => r.sources).filter((s) => s.name === 'CMS National Provider Directory');
    expect(refs.length).toBeGreaterThan(0);
    for (const s of refs) expect(s.as_of).toBeNull();
  });
});
