import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isFormerType,
  crossCheck,
  fetchNppesDetail,
  headlineName,
  norm,
  parseNppesDetail,
  type CrossCheck,
  type NameCheck,
  type NppesDetail,
  type ProfileFacts,
} from '@/lib/nppes-crosscheck';

// Synthetic person and a check-digit-valid test NPI; no real provider data.
const NPI = '1234567893';
const AT = '2026-12-14T16:00:00.000Z';

const REGISTRY = {
  result_count: 1,
  results: [
    {
      enumeration_type: 'NPI-1',
      basic: {
        first_name: 'JANE',
        middle_name: 'Q',
        last_name: 'SMITH',
        credential: 'MD',
        status: 'A',
        enumeration_date: '2009-05-21',
        last_updated: '2015-08-26',
      },
      other_names: [{ type: 'Former Name', first_name: 'JANE', middle_name: 'Q', last_name: 'DOE' }],
      addresses: [
        { address_purpose: 'MAILING', address_1: 'PO BOX 1', city: 'X', state: 'CA', postal_code: '90000' },
        {
          address_purpose: 'LOCATION',
          address_1: '400 MAIN ST',
          address_2: '# 12',
          city: 'SAN FRANCISCO',
          state: 'CA',
          postal_code: '941025667',
          telephone_number: '555-555-0100',
        },
      ],
      taxonomies: [
        { code: '390200000X', desc: 'Student', primary: false },
        { code: '207P00000X', desc: 'Emergency Medicine', primary: true, state: 'CA' },
      ],
    },
  ],
};

const found = () => parseNppesDetail(REGISTRY, NPI, AT);

function facts(over: Partial<ProfileFacts> = {}): ProfileFacts {
  return {
    shownFamily: 'SMITH',
    shownGiven: 'JANE',
    names: [{ family: 'SMITH', given: ['JANE', 'Q'], use: 'official' }],
    addresses: [{ line: ['400 Main St', '# 12'], postalCode: '94102' }],
    taxonomyCodes: ['207P00000X'],
    recordLastUpdated: '2026-10-07T00:50:51Z',
    ...over,
  };
}

describe('parseNppesDetail', () => {
  it('reads current name, former names, practice location and primary taxonomy', () => {
    const d = found();
    if (!(d.checked && d.found)) throw new Error('expected a found record');
    expect(d.name).toEqual({ first: 'JANE', middle: 'Q', last: 'SMITH', type: null });
    expect(d.other_names).toEqual([{ first: 'JANE', middle: 'Q', last: 'DOE', type: 'Former Name' }]);
    expect(d.practice_location?.line).toBe('400 MAIN ST, # 12');
    expect(d.primary_taxonomy?.code).toBe('207P00000X');
    expect(d.last_updated).toBe('2015-08-26');
    expect(d.page_url).toBe(`https://npiregistry.cms.hhs.gov/provider-view/${NPI}`);
  });

  it('calls no taxonomy primary when the registry marks none', () => {
    const r = REGISTRY.results[0];
    const d = parseNppesDetail({ result_count: 1, results: [{ ...r, taxonomies: [{ code: '207P00000X', desc: 'Emergency Medicine', primary: false }] }] }, NPI, '2026-12-15T12:00:00Z');
    expect(d).toMatchObject({ primary_taxonomy: null, taxonomies: [{ code: '207P00000X', primary: false }] });
  });

  it('reads every address with its fax, every taxonomy with its license number, and sole proprietor status', () => {
    const r = REGISTRY.results[0];
    const d = parseNppesDetail(
      {
        result_count: 1,
        results: [{
          ...r,
          basic: { ...r.basic, sole_proprietor: 'NO' },
          addresses: [{ ...r.addresses[0], fax_number: '555-555-0101' }, { ...r.addresses[1], fax_number: '555-555-0102' }],
          practiceLocations: [{ address_purpose: 'PRACTICE', address_1: '9 SIDE ST', city: 'X', state: 'CA', postal_code: '90001', telephone_number: '555-555-0103' }],
          taxonomies: [r.taxonomies[0], { ...r.taxonomies[1], license: 'T-100' }],
        }],
      },
      NPI,
      AT,
    );
    expect(d).toMatchObject({
      sole_proprietor: false,
      mailing_address: { line: 'PO BOX 1', fax: '555-555-0101' },
      practice_location: { fax: '555-555-0102' },
      other_practice_locations: [{ line: '9 SIDE ST', phone: '555-555-0103', fax: null }],
      taxonomies: [
        { code: '390200000X', desc: 'Student', license: null, state: null, primary: false },
        { code: '207P00000X', desc: 'Emergency Medicine', license: 'T-100', state: 'CA', primary: true },
      ],
    });
  });

  it('drops a license value that is written like a social security number', () => {
    const r = REGISTRY.results[0];
    const d = parseNppesDetail({ result_count: 1, results: [{ ...r, taxonomies: [{ ...r.taxonomies[0], license: ' 000-00-0002 ' }] }] }, NPI, AT);
    expect(d).toMatchObject({ taxonomies: [{ license: null }] });
    expect(JSON.stringify(d)).not.toContain('000-00');
  });

  it('reads an organization\'s other names, subpart status and parent name, and nothing about its official or any tax number', () => {
    const d = parseNppesDetail(
      {
        result_count: 1,
        results: [{
          enumeration_type: 'NPI-2',
          basic: {
            organization_name: 'EXAMPLE CLINIC', organizational_subpart: 'YES', parent_organization_legal_business_name: 'EXAMPLE HEALTH', status: 'A',
            parent_organization_tin: '00-0000001', parent_organization_ein: '00-0000002', ein: '00-0000003',
            authorized_official_first_name: 'KIM', authorized_official_last_name: 'POE', authorized_official_telephone_number: '5555550199',
            authorized_official_title_or_position: 'CHIEF',
          },
          other_names: [{ type: 'Doing Business As', code: '3', organization_name: 'EXAMPLE CARE' }],
          taxonomies: [{ code: '207Q00000X', desc: 'Family Medicine', taxonomy_group: '193400000X - Multiple Single Specialty Group', primary: true }, { code: '208D00000X', taxonomy_group: '' }],
          identifiers: [{ code: '05', desc: 'OTHER', identifier: 'HASH-1' }],
        }],
      },
      NPI,
      AT,
    );
    expect(d).toMatchObject({
      organization_other_names: [{ name: 'EXAMPLE CARE', type: 'Doing Business As' }], subpart: true, parent_organization_name: 'EXAMPLE HEALTH', other_names: [],
      taxonomies: [{ code: '207Q00000X', group: { code: '193400000X', name: 'Multiple Single Specialty Group' } }, { code: '208D00000X', group: null }],
    });
    expect(JSON.stringify(d)).not.toMatch(/00-000000|KIM|POE|CHIEF|5555550199|HASH|official|tin\b|ein\b/i);
  });

  it('separates "not in NPPES" from "not checked"', () => {
    expect(parseNppesDetail({ result_count: 0, results: [] }, NPI, AT)).toMatchObject({ checked: true, found: false });
    expect(parseNppesDetail({ Errors: [{ description: 'x' }] }, NPI, AT)).toMatchObject({ checked: false });
    expect(parseNppesDetail('<html>', NPI, AT)).toMatchObject({ checked: false });
    expect(parseNppesDetail(null, NPI, AT)).toMatchObject({ checked: false });
  });

  it('never throws on malformed shapes', () => {
    for (const body of [
      { result_count: 1, results: [null] },
      { result_count: 1, results: [{ basic: 'x', other_names: 'y', addresses: [1, null], taxonomies: {} }] },
      { result_count: 1, results: 'nope' },
    ]) {
      expect(() => parseNppesDetail(body, NPI, AT)).not.toThrow();
    }
  });
});

describe('crossCheck name', () => {
  it('matches when the shown name is the NPPES current name', () => {
    expect(crossCheck(facts(), found()).name.verdict).toBe('match');
  });

  it('flags a former name the record marks official first, and finds the current name further down', () => {
    // The 2026-10-07 shape that prompted this: former name official first, current name official last.
    const c = crossCheck(
      facts({
        shownFamily: 'DOE',
        names: [
          { family: 'DOE', given: ['JANE'], use: 'official' },
          { family: 'DOE', given: ['JANE', 'Q'], use: 'usual', period: { start: '2018-03-01T00:00:00Z' } },
          { family: 'SMITH', given: ['JANE', 'Q'], use: 'official' },
        ],
      }),
      found(),
    );
    expect(c.name.verdict).toBe('former_name');
    expect(c.name.nppes_current).toBe('JANE Q SMITH');
    expect(c.name.directory_also_lists_current).toBe(true);
    expect(c.name.directory_names.map((n) => n.is_nppes_current)).toEqual([false, false, true]);
    expect(c.name.directory_names[1]).toMatchObject({ use: 'usual', since: '2018-03-01' });
  });

  it('calls a match on a non-former NPPES other name other_name, not former_name', () => {
    const nppes = found();
    if (!nppes.checked || !nppes.found) throw new Error('fixture');
    const professional = {
      ...nppes,
      other_names: [{ first: 'JANE', middle: 'Q', last: 'DOE', type: 'Professional Name' }],
    };
    const n = crossCheck(facts({ shownFamily: 'DOE' }), professional).name;
    expect(n.verdict).toBe('other_name');
    expect(n.matched_other_type).toBe('Professional Name');
  });

  it('treats the NPPES Former Name label and code 1 as former', () => {
    expect(isFormerType('Former Name')).toBe(true);
    expect(isFormerType('1')).toBe(true);
    expect(isFormerType('Professional Name')).toBe(false);
    expect(isFormerType(null)).toBe(false);
  });

  it('says differs when the name is neither current nor former', () => {
    expect(crossCheck(facts({ shownFamily: 'JONES' }), found()).name.verdict).toBe('differs');
  });

  it('ignores case and punctuation', () => {
    expect(crossCheck(facts({ shownFamily: 'Smith,', shownGiven: 'jane' }), found()).name.verdict).toBe('match');
    expect(norm("O'Neil-Smith")).toBe('ONEILSMITH');
  });

  it('reports not_in_nppes and not_checked without comparing', () => {
    const none: NppesDetail = { checked: true, found: false, fetched_at: AT, page_url: '' };
    const down: NppesDetail = { checked: false, fetched_at: AT, page_url: '' };
    expect(crossCheck(facts(), none).name.verdict).toBe('not_in_nppes');
    const c = crossCheck(facts(), down);
    expect(c.name.verdict).toBe('not_checked');
    expect(c.practice_location.verdict).toBe('not_checked');
    expect(c.taxonomy.verdict).toBe('not_checked');
  });

  it('never throws on junk names, addresses or codes', () => {
    const junk = facts({
      names: [null, 'x', { family: 5, given: 'JANE' }] as unknown as ProfileFacts['names'],
      addresses: [null, { line: 'x' }] as unknown as ProfileFacts['addresses'],
      taxonomyCodes: [null, 3] as unknown as string[],
    });
    expect(() => crossCheck(junk, found())).not.toThrow();
  });
});

describe('crossCheck location and taxonomy', () => {
  it('finds the NPPES practice location among directory addresses by street and ZIP5', () => {
    expect(crossCheck(facts(), found()).practice_location.verdict).toBe('listed');
    const other = facts({ addresses: [{ line: ['100 Park St'], postalCode: '12801' }] });
    expect(crossCheck(other, found()).practice_location.verdict).toBe('not_listed');
  });

  it('checks the NPPES primary taxonomy against every directory qualification code', () => {
    expect(crossCheck(facts(), found()).taxonomy.verdict).toBe('listed');
    expect(crossCheck(facts({ taxonomyCodes: ['390200000X'] }), found()).taxonomy.verdict).toBe('not_listed');
  });
});

describe('fetchNppesDetail', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads a registry failure as not checked, and does not cache it', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response('busy', { status: 503 }));
    vi.stubGlobal('fetch', f);
    expect(await fetchNppesDetail('1234567801')).toMatchObject({ checked: false });
    f.mockResolvedValueOnce(new Response(JSON.stringify(REGISTRY), { status: 200 }));
    expect(await fetchNppesDetail('1234567801')).toMatchObject({ checked: true, found: true });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('caches an answer', async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify(REGISTRY), { status: 200 }));
    vi.stubGlobal('fetch', f);
    await fetchNppesDetail('1234567802');
    await fetchNppesDetail('1234567802');
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('headlineName', () => {
  const base = (over: Partial<NameCheck>): CrossCheck =>
    ({
      name: {
        verdict: 'former_name',
        directory_shown: 'JANE ROE',
        nppes_current: 'JANE Q DOE',
        nppes_other: [],
        matched_other_type: null,
        directory_names: [
          { name: 'JANE ROE', use: 'official', since: null, is_nppes_current: false },
          { name: 'JANE Q DOE', use: 'official', since: null, is_nppes_current: true },
        ],
        directory_also_lists_current: true,
        ...over,
      },
    }) as unknown as CrossCheck;

  it('headlines the directory entry that NPPES lists as current', () => {
    expect(headlineName('JANE ROE', base({}))).toEqual({ name: 'JANE Q DOE', source: 'nppes_match' });
  });

  it('keeps the directory pick when it already matches NPPES', () => {
    expect(headlineName('JANE ROE', base({ verdict: 'match' }))).toEqual({ name: 'JANE ROE', source: 'directory' });
  });

  it('never shows a name the directory record does not contain', () => {
    const check = base({
      verdict: 'differs',
      directory_names: [{ name: 'JANE ROE', use: 'official', since: null, is_nppes_current: false }],
      directory_also_lists_current: false,
    });
    expect(headlineName('JANE ROE', check)).toEqual({ name: 'JANE ROE', source: 'directory' });
  });

  it('falls back to the directory pick without a cross-check', () => {
    expect(headlineName('JANE ROE', undefined)).toEqual({ name: 'JANE ROE', source: 'directory' });
    expect(headlineName('JANE ROE', base({ verdict: 'not_checked', directory_names: [] }))).toEqual({
      name: 'JANE ROE',
      source: 'directory',
    });
  });
});

describe('parseNppesDetail: organization name and license states', () => {
  const body = (result: Record<string, unknown>) => ({ result_count: 1, results: [result] });

  it('collects distinct upper-cased states across every taxonomy and skips a missing state', () => {
    const d = parseNppesDetail(
      body({
        enumeration_type: 'NPI-1',
        basic: { first_name: 'JANE', last_name: 'SMITH', status: 'A' },
        taxonomies: [
          { code: '207Q00000X', primary: true, state: 'CA' },
          { code: '207R00000X', primary: false, state: 'ca' },
          { code: '208D00000X', primary: false, state: 'nv' },
          { code: '207X00000X', primary: false },
          { code: '207Y00000X', primary: false, state: '' },
        ],
      }),
      NPI,
      AT,
    );
    expect(d).toMatchObject({ found: true, organization_name: null });
    expect((d as { license_states: string[] }).license_states.sort()).toEqual(['CA', 'NV']);
  });

  it('reads the organization name of an NPI-2 body and gives no license states without taxonomies', () => {
    const d = parseNppesDetail(
      body({ enumeration_type: 'NPI-2', basic: { organization_name: 'TEST CLINIC LLC', status: 'A' } }),
      '2000000002',
      AT,
    );
    expect(d).toMatchObject({ found: true, organization_name: 'TEST CLINIC LLC', license_states: [] });
  });
});
