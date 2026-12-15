import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { CmsRecord } from '@/lib/cms-fhir';
import {
  ORG, ORG_B, REMOVED, archived, buildProfile, cmsOrg, cmsPerson, digest, digestRow, direct, npiId, nppes, nppesOrg, place, refs, removal, role, whole, worker,
  type Res,
} from '../profile-fixtures';

// What a removed name may hide, and what it must leave. Two profiles read it:
// another person's, where the removed NPI is filed as an organization, and an
// organization's own, where the removed person is on the staff.

const org = (id: string, name: string, over: Res = {}): Res => ({ resourceType: 'Organization', id, name, identifier: [npiId(id)], ...over });
const group = (org_name: string) => ({ org_pac_id: '1', org_name, city: null, state: null, zip: null, specialty: null });
const at = (line: string | string[], over: Res = {}): Res => ({ address: { line: [line].flat(), city: 'Testville', state: 'PA', postalCode: '19000', ...over } });
const show = (p: ProviderProfile) => {
  cleanup();
  return render(<ProviderRecordView profile={p} variant="page" />).container;
};

interface Kept { practice?: string; address?: Res; place?: Res; organizations?: Res[]; endpoints?: Res[]; groups?: string[]; partOf?: Res }
/** Another person's profile, with one kept practice at one place. The removed NPI is filed as `removed`. */
const onPerson = (removed: string, k: Kept = {}) =>
  buildProfile(
    cmsPerson({
      roles: [role(REMOVED), role(ORG, { location: refs('Location', 'l1'), endpoint: refs('Endpoint', ...(k.endpoints ?? []).map((e) => String(e.id))) })],
      organizations: [org(REMOVED, removed), org(ORG, k.practice ?? 'SHOWN PRACTICE', { ...(k.address ?? at('1 Test St')), ...(k.partOf ? { partOf: k.partOf } : {}) }), ...(k.organizations ?? [])],
      locations: [place('l1', '1 Test St', { ...(k.address ?? {}), ...(k.place ?? {}) })],
      endpoints: k.endpoints ?? [],
    }),
    { ...removal(REMOVED), ...digest(digestRow({ medicare_groups: (k.groups ?? []).map(group) })) },
  );
/** An organization's own profile, with the removed person on its staff. */
const onOrg = (removed: string, k: Kept = {}) =>
  buildProfile(
    cmsOrg({ staff: whole([worker(REMOVED, removed)]), locations: whole([place('l1', '1 Test St', { ...(k.address ?? {}), ...(k.place ?? {}) })]) }, k.address ?? at('1 Test St')),
    removal(REMOVED),
  );
const both = { onPerson, onOrg };
const has = (p: ProviderProfile, s: string) => JSON.stringify(p).includes(JSON.stringify(s).slice(1, -1));

describe('a street or a city that shares words with a removed name stays', () => {
  it.each([
    ['KING MARTIN', '1400 Martin Luther King Jr Blvd'],
    ['KING MARTIN', 'Dr Martin Luther King Jr Blvd'],
    ['KING MARTIN', '1400 Martin King Blvd'],
    ['KING MARTIN', 'Dr Martin King Blvd'],
    ['KING MARTIN', 'DR MARTIN KING JR DRIVE, STE 4'],
    ['KENNEDY, JOHN', '10 John F Kennedy Blvd'],
    ['MAIN STREET DENTAL', '12 Main Street'],
    ['MAIN STREET', '12 Main Street'],
  ])('%s leaves %s', async (removed, street) => {
    for (const build of Object.values(both)) {
      const p = await build(removed, { address: at(street) });
      const n = JSON.stringify(p).split(street).length - 1;
      expect(n).toBeGreaterThanOrEqual(2);
      expect(has(await build(removed, { address: at(street, { text: `${street}, Testville, PA` }) }), `${street}, Testville, PA`)).toBe(true);
    }
    // The same street as the name of a place.
    expect(has(await onPerson(removed, { place: { name: street } }), street)).toBe(true);
  });

  it.each([
    ['NEW YORK PHYSICIANS', { city: 'NEW YORK' }],
    ['NEW YORK', { city: 'NEW YORK' }],
    ['ROE SAM', { city: 'ROE SAM', district: 'SAM ROE', state: 'ROE SAM', postalCode: 'ROE SAM', country: 'SAM ROE' }],
  ])('%s leaves the city, district, state, ZIP code and country', async (removed, over: Res) => {
    for (const build of Object.values(both)) {
      const text = JSON.stringify(await build(removed, { address: at('1 Test St', over) }));
      for (const [k, v] of Object.entries(over)) expect(text.split(`"${k}":"${v}"`).length - 1).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('a removed name in an address line goes when it stands as a name', () => {
  it.each(['C/O Sam Roe', 'c/o Roe, Sam', 'ATTN: SAM ROE MD', 'Attention Sam Q Roe', 'Dr. Sam Roe', 'SAM ROE', 'ROE, SAM', 'Sam Roe MD PC'])('%s', async (line) => {
    for (const build of Object.values(both)) {
      const p = await build('SAM ROE', { address: at([line, '7 Left St']) });
      expect(has(p, line)).toBe(false);
      expect(JSON.stringify(p)).not.toMatch(/\broe\b/i);
      expect(show(p).textContent).toContain('7 Left St');
    }
  });
  it('and the street written after it on the same line stays', async () => {
    for (const build of Object.values(both)) for (const line of ['C/O Sam Roe, 7 Left St', 'C/O ROE, SAM MD 7 Left St']) {
      const text = JSON.stringify(await build('SAM ROE', { address: at(line) }));
      expect(text).toContain('"line":["7 Left St"]');
      expect(text).not.toMatch(/\broe\b/i);
    }
  });
  it.each([
    ['C/O Sam Roe Ste 200', 'Ste 200'], ['ATTN SAM ROE MD PO BOX 9', 'PO BOX 9'], ['Attention Sam Roe Bldg B', 'Bldg B'], ['C/O Sam Roe 7 Left St', '7 Left St'],
    ['C/O Roe, Sam, E Left St', 'E Left St'], ['Dr Sam Roe, Suite 5', 'Suite 5'], ['DR. SAM Q ROE M.D. 7 LEFT ST', '7 LEFT ST'],
  ])('%s leaves %s', async (line, rest) => {
    for (const build of Object.values(both)) {
      const text = JSON.stringify(await build('SAM ROE', { address: at(line) }));
      expect(text).toContain(`"line":["${rest}"]`);
      expect(text).not.toMatch(/\broe\b/i);
    }
  });
  it('a business name too, as a whole line or after C/O', async () => {
    for (const line of ['MAIN STREET DENTAL', 'C/O Main Street Dental, LLC']) expect(has(await onPerson('MAIN STREET DENTAL', { address: at([line, '7 Left St']) }), line)).toBe(false);
  });
});

describe('the name of a practice or a place', () => {
  const keeps = async (removed: string, name: string) => {
    const person = await onPerson(removed, { organizations: [], practice: name });
    const inOrg = await onOrg(removed, { place: { name } });
    return [has(person, name), has(inOrg, name)];
  };
  it.each([
    ['KING MARTIN', 'Martin Luther King Community Hospital'],
    ['JOHNSON, ROBERT', 'Robert Wood Johnson University Hospital'],
    ['SAM ROE', 'Sam Jones and Jane Roe MD'],
    ['SAM ROE', 'Roe Family Practice of Sam Jones'],
    ['SAM ROE', 'Samuel Monroe MD'],
  ])('%s leaves %s', async (removed, name) => expect(await keeps(removed, name)).toEqual([true, true]));

  it.each([
    ['SAM ROE', 'Sam Roe MD PC'],
    ['SAM ROE', 'ROE, SAM'],
    ['ROE SAM', 'Sam Q Roe'],
    ['SAM ROE', 'Sam Q. Roe, M.D., P.C.'],
    ['SAM ROE', 'Office of Dr Sam Quincy Roe'],
    ['SAM ROE', 'ROE JR, SAM'],
    ['ROE, SAM QUINCY', 'Sam Quincy Roe Memorial Hospital'],
    ['SAM Q ROE', 'Sam Quincy Roe Health Center'],
  ])('%s takes %s away', async (removed, name) => expect(await keeps(removed, name)).toEqual([false, false]));

  it('of a business hides the same whole name, and no other', async () => {
    const left = async (removed: string, name: string) => has(await onPerson(removed, { practice: name }), name);
    expect(await left('THE EYE CENTER OF TEXAS', 'THE HEART CENTER OF TEXAS')).toBe(true);
    expect(await left('NEW YORK PHYSICIANS', 'NEW YORK DENTAL GROUP')).toBe(true);
    expect(await left('MAIN STREET DENTAL PA', 'MAIN STREET PHARMACY PA')).toBe(true);
    for (const generic of ['MEDICAL CENTER', 'THE CLINIC']) for (const name of [generic, `SHOWN ${generic}`]) expect(await left(generic, name)).toBe(true);
    expect(await left('THE EYE CENTER OF TEXAS', 'The Eye Center of Texas, L.L.C.')).toBe(false);
    expect(await left('MAIN STREET DENTAL, INC.', 'Main-Street Dental')).toBe(false);
    // A credential says it is a person's, whatever else is in it.
    expect(await left('SAM ROE MD FAMILY PRACTICE', 'ROE, SAM')).toBe(false);
  });
});

describe('a removed NPI that a kept record only points to', () => {
  const clean = (over: Res = {}) => cmsPerson({ roles: [role(ORG, { location: refs('Location', 'l1') })], organizations: [org(ORG, 'SHOWN PRACTICE')], locations: [place('l1', '1 Test St')], ...over });
  const groups = (...names: string[]) => digest(digestRow({ medicare_groups: names.map(group) }));
  const same = async (cms: CmsRecord, base: CmsRecord = clean()) => {
    const a = await buildProfile(cms, { ...removal(REMOVED), ...groups('ROE SAM MD', 'SUNNY DENTAL', 'G') });
    const b = await buildProfile(base, { ...removal(REMOVED), ...groups('SUNNY DENTAL', 'G') });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  };
  const to = (display: string, id = REMOVED) => ({ reference: `Organization/${id}`, display });

  it('as the parent of a practice: the link goes, and its name everywhere else', async () => {
    await same(clean({ organizations: [org(ORG, 'SHOWN PRACTICE', { partOf: to('SAM ROE') })] }));
    const p = await onPerson('FILED OTHERWISE DENTAL', { partOf: { reference: `Organization/Organization-${REMOVED}` } });
    expect(JSON.stringify(p)).not.toMatch(new RegExp(`${REMOVED}|partOf`));
  });
  it('as the manager of a place', async () => {
    await same(clean({ locations: [place('l1', '1 Test St', { managingOrganization: to('SAM ROE') })] }));
  });
  it('through an organization listed under another id', async () => {
    const hidden = { ...org('uuid-9', 'FILED OTHERWISE DENTAL'), identifier: [npiId(REMOVED)] };
    await same(clean({ organizations: [org(ORG, 'SHOWN PRACTICE', { partOf: to('SAM ROE', 'uuid-9') }), hidden] }));
  });
  it('on an organization\'s own profile', async () => {
    const own = (resource: Res, loc: Res) => buildProfile(cmsOrg({ locations: whole([place('l1', '1 Test St', loc)]) }, resource), {
      ...removal(REMOVED), fetchNppes: async () => nppesOrg({ organization_other_names: [{ name: 'SAM ROE MD', type: 'Other Name' }, { name: 'EXAMPLE CARE', type: 'Other Name' }] }),
    });
    for (const p of [await own({ partOf: to('ROE, SAM') }, {}), await own({}, { managingOrganization: to('ROE, SAM') })]) {
      expect(JSON.stringify(p)).not.toMatch(new RegExp(`ROE|${REMOVED}`));
      expect(JSON.stringify(p)).toContain('EXAMPLE CARE');
    }
  });
  it('another parent stays', async () => {
    expect(JSON.stringify(await onPerson('SAM ROE', { partOf: to('PARENT GROUP', ORG_B) }))).toContain('PARENT GROUP');
  });
});

describe('a Direct address', () => {
  const left = async (removed: string, local: string) => has(await onPerson(removed, { endpoints: [direct('e1', `${local}@direct.example`)] }), `${local}@direct.example`);
  it.each(['joannlee', 'ann.leeds', 'joann.lee', 'annleeson', 'brannlee', 'ann.jones.lee', 'lee', 'office'])('%s@ is not Ann Lee', async (l) => expect(await left('ANN LEE', l)).toBe(true));
  it.each(['annlee', 'leeann', 'ann.lee', 'lee_ann', 'annqlee', 'ann.q.lee', 'annlee2', 'ann2lee', 'drannlee', 'annleemd', 'annlee-md', 'annleemdphd'])('%s@ is', async (l) => expect(await left('ANN LEE', l)).toBe(false));
  it.each(['sam.roe', 'roesam'])('%s@ is Sam Roe', async (l) => expect(await left('SAM ROE', l)).toBe(false));
  it('in an e-mail address of an organization, too', async () => {
    const mail = (local: string) => onOrg('ANN LEE', { place: { telecom: [{ system: 'email', value: `${local}@mail.example` }] } });
    expect(has(await mail('joannlee'), 'joannlee@')).toBe(true);
    expect(has(await mail('annlee'), 'annlee@')).toBe(false);
  });
});

describe('credentials beside the name', () => {
  const q = (text: string) => ({ code: { text } });
  const coded = (code: string) => ({ code: { coding: [{ system: 'https://example.org/CodeSystem/Credentials', code }] } });
  const page = async (registry: string | null, qualification: Res[] = [], row: string[] = []) => {
    const c = show(await buildProfile(cmsPerson({}, { qualification }), { fetchNppes: async () => nppes({ credential: registry }), ...digest(digestRow({ credentials: row })) }));
    const dt = [...c.querySelectorAll('dt')].find((d) => d.textContent === 'Credentials')!;
    return [c.querySelector('header')!.textContent!, [...dt.nextElementSibling!.children].map((x) => x.textContent).join('|') || dt.nextElementSibling!.textContent!];
  };
  it.each(['SURGERY', 'STUDENT', 'RETIRED'])('%s stays out of the header and may be in the list', async (w) => {
    for (const args of [[w, []], [null, [q(w)]], [null, [], [w]]] as [string | null, Res[], string[]?][]) {
      const [head, row] = await page(...args);
      expect(head).not.toContain(w);
      expect(row).toBe(w);
    }
  });
  it('the header falls back to what CMS codes or the list knows', async () => {
    expect((await page('STUDENT', [q('SURGERY'), q('MD')]))[0]).toMatch(/Jane Example, MD(?!,)/);
    expect((await page('RETIRED, M.D.', [q('PhD')]))[0]).toMatch(/Jane Example, MD(?!,)/);
    expect((await page(null, [coded('XYZQ')]))[0]).toContain('Jane Example, XYZQ');
  });
  it('a known one is kept when an unlisted word stands beside it', async () => {
    expect((await page('PA-C. reg.helper', [q('PA')]))[0]).toContain('Jane Example, PA-C');
    expect((await page('RN BSN ZZZQ'))[0]).toMatch(/Jane Example, RN, BSN(?!,)/);
    for (const w of ['STUDENT PT', 'PT (student)', 'Will do']) expect((await page(w))[0]).not.toContain('Jane Example,');
  });
  it.each(['NON', 'NONE', 'N/A', 'SELF', 'None', 'n/a'])('%s is never shown', async (w) => {
    for (const args of [[w, []], [null, [q(w)]], [null, [coded(w)]], [null, [], [w]]] as [string | null, Res[], string[]?][]) {
      const [head, row] = await page(...args);
      expect(head).not.toContain(`, ${w}`);
      expect(row).toBe('Not listed');
    }
  });
  it.each(['CSW', 'LMT', 'ATC', 'CRNP', 'LCADC'])('%s is known', async (w) => expect((await page(w.toLowerCase()))[0]).toContain(`Jane Example, ${w}`));
});
