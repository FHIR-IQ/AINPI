/**
 * POST /api/provider-search
 *
 * Real-time, multi-source practitioner lookup. Queries six sources in
 * parallel:
 *
 *   - ndh: CMS National Provider Directory (our BigQuery copy)
 *   - nppes: NPPES NPI Registry public API (authoritative)
 *   - humana: Humana FHIR provider directory
 *   - uhc: Optum FLEX (UHC commercial + Community Plan + OptumRx)
 *   - molina: Molina via Sapphire360 (Azure APIM gateway)
 *   - cigna: Cigna FHIR provider directory (name search only)
 *
 * No auth: every endpoint is publicly queryable per CMS-9115-F or
 * (NPPES) is a federal public registry.
 *
 * Request bodies:
 *   { type: 'npi',  npi: '1234567890',  sourceIds?: string[] }
 *   { type: 'name', family: 'Smith', given?: 'John', sourceIds?: string[] }
 *
 * `sourceIds` defaults to every source. Pass a subset to restrict.
 *
 * Each source result is normalized to the same shape so the UI can render
 * a uniform card per source.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getBigQueryClient } from '@/lib/bigquery';
import { enforceRateLimit } from '@/lib/rate-limit';
import { CURRENT_RELEASE } from '@/lib/release';
import { getSuppressedNpis } from '@/lib/suppression';
import {
  buildFullName,
  fetchWithTimeout,
  normalizeFhirPractitioner,
  queryPayer,
  type NormalizedAddress,
  type NormalizedPractitioner,
  type PayerQuery,
} from '@/lib/payer-directories';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// --- Source registry -----------------------------------------------------

interface SourceMeta {
  id: string;
  name: string;
  category: 'directory' | 'authoritative' | 'payer';
  /** Display copy describing what this source covers. */
  coverage: string;
  /** Whether this source can be queried by NPI directly. */
  npiSearchable: boolean;
  /** Whether name-based search is supported. */
  nameSearchable: boolean;
}

const SOURCES: SourceMeta[] = [
  {
    id: 'ndh',
    name: 'CMS NDH (AINPI BigQuery)',
    category: 'directory',
    coverage: `CMS National Provider Directory bulk export, ${CURRENT_RELEASE}`,
    npiSearchable: true,
    nameSearchable: true,
  },
  {
    id: 'nppes',
    name: 'NPPES NPI Registry',
    category: 'authoritative',
    coverage: 'Federal NPI registry: authoritative for NPI assignment',
    npiSearchable: true,
    nameSearchable: true,
  },
  {
    id: 'humana',
    name: 'Humana',
    category: 'payer',
    coverage: 'Commercial + Medicare Advantage',
    npiSearchable: true,
    nameSearchable: true,
  },
  {
    id: 'uhc',
    name: 'UnitedHealthcare',
    category: 'payer',
    coverage: 'UHC commercial + MA + UHC Community Plan + OptumRx (Optum FLEX)',
    npiSearchable: true,
    nameSearchable: true,
  },
  {
    id: 'molina',
    name: 'Molina Healthcare',
    category: 'payer',
    coverage: 'Multi-state Medicaid (Sapphire360 backend)',
    npiSearchable: true,
    nameSearchable: true,
  },
  {
    id: 'cigna',
    name: 'Cigna',
    category: 'payer',
    coverage: 'Commercial + Medicare/Medicaid managed care (name only)',
    npiSearchable: false,
    nameSearchable: true,
  },
];

const NPI_RE = /^\d{10}$/;

interface SourceResult {
  sourceId: string;
  sourceName: string;
  category: SourceMeta['category'];
  coverage: string;
  status: 'matched' | 'not_found' | 'error' | 'skipped';
  responseMs: number;
  matchCount: number;
  practitioners: NormalizedPractitioner[];
  errorMessage?: string;
}

// --- NPPES → normalized -------------------------------------------------

function normalizeNppesResult(r: any): NormalizedPractitioner {
  const basic = r?.basic ?? {};
  const family = basic?.last_name ?? basic?.organization_name ?? null;
  const given = [basic?.first_name, basic?.middle_name].filter(Boolean).join(' ') || null;
  const prefix = basic?.name_prefix || null;
  const suffix = basic?.name_suffix || null;

  const addrsRaw: any[] = Array.isArray(r?.addresses) ? r.addresses : [];
  const addresses: NormalizedAddress[] = addrsRaw.map((a: any) => ({
    use: a?.address_purpose === 'MAILING' ? 'mailing' : 'work',
    type: a?.address_type,
    line: [a?.address_1, a?.address_2].filter(Boolean),
    city: a?.city,
    state: a?.state,
    postalCode: a?.postal_code,
    country: a?.country_code,
    telecom: [
      a?.telephone_number ? { system: 'phone', value: a.telephone_number } : null,
      a?.fax_number ? { system: 'fax', value: a.fax_number } : null,
    ].filter(Boolean) as { system: string; value: string }[],
  }));

  const taxonomies: any[] = Array.isArray(r?.taxonomies) ? r.taxonomies : [];
  const specialties = taxonomies.map((t: any) => ({
    code: t?.code ?? '',
    display: t?.desc ?? '',
    system: 'http://nucc.org/provider-taxonomy',
    primary: !!t?.primary,
    license: t?.license,
    state: t?.state,
  }));

  return {
    npi: r?.number ?? null,
    sourceId: r?.number ?? null,
    name: { family, given, prefix, suffix, full: buildFullName({ family, given, prefix, suffix }) },
    gender: basic?.sex ?? basic?.gender ?? null,
    active: basic?.status === 'A' ? true : basic?.status === 'D' ? false : null,
    credential: basic?.credential ?? null,
    specialties,
    addresses,
    languages: [],
    qualifications: [],
    lastUpdated: basic?.last_updated ?? null,
    identifierSystems: ['http://hl7.org/fhir/sid/us-npi'],
  };
}

// --- Source query implementations ---------------------------------------

async function queryNppes(
  query: NormalizedQuery,
): Promise<{ practitioners: NormalizedPractitioner[]; status: SourceResult['status']; errorMessage?: string }> {
  const params = new URLSearchParams({ version: '2.1' });
  if (query.type === 'npi') {
    params.set('number', query.npi!);
  } else {
    if (query.family) params.set('last_name', query.family);
    if (query.given) params.set('first_name', query.given);
    params.set('limit', '20');
  }
  const url = `https://npiregistry.cms.hhs.gov/api/?${params.toString()}`;
  const res = await fetchWithTimeout(url, 8000);
  if (!res.ok) {
    return { practitioners: [], status: 'error', errorMessage: `HTTP ${res.status}` };
  }
  const body = await res.json();
  const results: any[] = Array.isArray(body?.results) ? body.results : [];
  const practitioners = results.slice(0, 5).map(normalizeNppesResult);
  return {
    practitioners,
    status: practitioners.length > 0 ? 'matched' : 'not_found',
  };
}

async function queryNdh(
  query: NormalizedQuery,
): Promise<{ practitioners: NormalizedPractitioner[]; status: SourceResult['status']; errorMessage?: string }> {
  try {
    const client = getBigQueryClient();
    let sql: string;
    let params: Record<string, unknown>;
    if (query.type === 'npi') {
      sql = `
        SELECT resource
        FROM \`thematic-fort-453901-t7.cms_npd.practitioner\`
        WHERE _npi = @npi
        LIMIT 5
      `;
      params = { npi: query.npi };
    } else {
      const conditions: string[] = [];
      params = {};
      if (query.family) {
        conditions.push('UPPER(_family_name) = UPPER(@family)');
        params.family = query.family;
      }
      if (query.given) {
        conditions.push('UPPER(_given_name) LIKE UPPER(@givenLike)');
        params.givenLike = `%${query.given}%`;
      }
      sql = `
        SELECT resource
        FROM \`thematic-fort-453901-t7.cms_npd.practitioner\`
        WHERE ${conditions.join(' AND ')}
        LIMIT 5
      `;
    }
    const [rows] = await client.query({ query: sql, params });
    const practitioners = rows
      .map((r: any) => {
        try {
          const obj = typeof r.resource === 'string' ? JSON.parse(r.resource) : r.resource;
          return normalizeFhirPractitioner(obj);
        } catch {
          return null;
        }
      })
      .filter((p): p is NormalizedPractitioner => p !== null);
    return {
      practitioners,
      status: practitioners.length > 0 ? 'matched' : 'not_found',
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { practitioners: [], status: 'error', errorMessage: msg.slice(0, 200) };
  }
}

async function querySource(meta: SourceMeta, query: NormalizedQuery): Promise<SourceResult> {
  const start = Date.now();
  let result: { practitioners: NormalizedPractitioner[]; status: SourceResult['status']; errorMessage?: string };
  try {
    if (meta.id === 'nppes') result = await queryNppes(query);
    else if (meta.id === 'ndh') result = await queryNdh(query);
    else result = await queryPayer(meta.id, query);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    result = { practitioners: [], status: 'error', errorMessage: /aborted/i.test(msg) ? 'timed out' : msg.slice(0, 200) };
  }
  // NPIs removed on request (docs/privacy.md) are dropped from every
  // source's results, and a source left with none reads as not found.
  const suppressed = await getSuppressedNpis();
  if (suppressed.size > 0 && result.practitioners.length > 0) {
    const kept = result.practitioners.filter((p) => !(p.npi && suppressed.has(p.npi)));
    if (kept.length !== result.practitioners.length) {
      result = {
        ...result,
        practitioners: kept,
        status: kept.length === 0 && result.status === 'matched' ? 'not_found' : result.status,
      };
    }
  }
  return {
    sourceId: meta.id,
    sourceName: meta.name,
    category: meta.category,
    coverage: meta.coverage,
    responseMs: Date.now() - start,
    matchCount: result.practitioners.length,
    ...result,
  };
}

// --- Request handlers ---------------------------------------------------

type NormalizedQuery = PayerQuery;

export async function POST(req: NextRequest) {
  // Charged above a plain NPI lookup: this route runs a BigQuery query and
  // then fans out to four payer FHIR directories over the network.
  const rl = await enforceRateLimit(req, { shape: 'provider-search' });
  if (!rl.ok) return rl.response!;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const type = body?.type === 'name' ? 'name' : 'npi';
  let query: NormalizedQuery;

  if (type === 'npi') {
    const npi = String(body?.npi ?? '').trim();
    if (!NPI_RE.test(npi)) {
      return NextResponse.json({ error: 'NPI must be exactly 10 digits' }, { status: 400 });
    }
    query = { type: 'npi', npi };
  } else {
    const family = String(body?.family ?? '').trim().slice(0, 100);
    const given = String(body?.given ?? '').trim().slice(0, 100);
    if (!family && !given) {
      return NextResponse.json({ error: 'name search requires family and/or given' }, { status: 400 });
    }
    query = {
      type: 'name',
      family: family || undefined,
      given: given || undefined,
      requireNpi: typeof body?.requireNpi === 'string' && NPI_RE.test(body.requireNpi) ? body.requireNpi : undefined,
    };
  }

  // Resolve which sources to query. Back-compat: also accept `payerIds`.
  const requestedIds: string[] = Array.isArray(body?.sourceIds)
    ? body.sourceIds.filter((s: unknown) => typeof s === 'string')
    : Array.isArray(body?.payerIds)
    ? body.payerIds.filter((s: unknown) => typeof s === 'string')
    : [];
  const targets = requestedIds.length > 0 ? SOURCES.filter((s) => requestedIds.includes(s.id)) : SOURCES;

  if (targets.length === 0) {
    return NextResponse.json(
      { error: 'no valid sourceIds; valid ids: ' + SOURCES.map((s) => s.id).join(', ') },
      { status: 400 },
    );
  }

  const startedAt = new Date();
  const results = await Promise.all(targets.map((s) => querySource(s, query)));

  const matched = results.filter((r) => r.status === 'matched').length;
  const notFound = results.filter((r) => r.status === 'not_found').length;
  const errors = results.filter((r) => r.status === 'error').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  const totalMs = results.reduce((s, r) => s + r.responseMs, 0);

  return NextResponse.json({
    ok: true,
    query,
    queriedAt: startedAt.toISOString(),
    summary: {
      sourcesQueried: results.length,
      matched,
      notFound,
      errors,
      skipped,
      totalMs,
      avgMs: Math.round(totalMs / results.length),
    },
    results,
  });
}

export async function GET() {
  return NextResponse.json({ sources: SOURCES });
}
