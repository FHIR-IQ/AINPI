// @vitest-environment node
/** queryPayer's paging and outcome fields, read by check_payer_directory_listing. Global fetch is stubbed. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NAME_SEARCH_COUNT, queryPayer } from '@/lib/payer-directories';

const NPI = '1234567893';
const prac = (npi: string) => ({
  resourceType: 'Practitioner',
  identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: npi }],
  name: [{ family: 'ROE', given: ['JANE'] }],
});

function stub(body: unknown, status = 200) {
  const f = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', f);
  return f;
}

afterEach(() => vi.unstubAllGlobals());

describe('queryPayer', () => {
  it('counts Practitioner entries before the NPI filter and reads a next link', async () => {
    stub({
      resourceType: 'Bundle',
      link: [{ relation: 'next', url: 'https://c.example/next' }],
      entry: Array.from({ length: NAME_SEARCH_COUNT }, (_, i) => ({ resource: prac(String(1000000000 + i)) })),
    });
    const r = await queryPayer('cigna', { type: 'name', family: 'ROE', given: 'JANE', requireNpi: NPI });
    expect(r).toMatchObject({ status: 'not_found', returnedCount: NAME_SEARCH_COUNT, hasNext: true, outcomeOnly: false, httpStatus: 200 });
  });

  it('marks a Bundle with only an OperationOutcome', async () => {
    stub({ resourceType: 'Bundle', entry: [{ resource: { resourceType: 'OperationOutcome', issue: [{ severity: 'warning' }] } }] });
    const r = await queryPayer('humana', { type: 'npi', npi: NPI });
    expect(r).toMatchObject({ status: 'not_found', returnedCount: 0, outcomeOnly: true });
  });

  it('searches the bare NPI when asked, and the us-npi system otherwise', async () => {
    const f = stub({ resourceType: 'Bundle', entry: [{ resource: prac(NPI) }] });
    await queryPayer('humana', { type: 'npi', npi: NPI });
    await queryPayer('humana', { type: 'npi', npi: NPI, bareIdentifier: true });
    const urls = f.mock.calls.map((c) => new URL(String((c as unknown[])[0])).searchParams.get('identifier'));
    expect(urls).toEqual([`http://hl7.org/fhir/sid/us-npi|${NPI}`, NPI]);
  });
});
