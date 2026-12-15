/**
 * GET /api/npd/search, one address with three answers:
 *
 *   provider_profile  ?npi= alone, or a search box holding an NPI
 *   provider_search   people and organizations (src/lib/provider-search.ts)
 *   search            the older row shape, kept for ?org=, for locations and
 *                     endpoints, and for ?npi= with a type
 */
import { NextRequest, NextResponse } from 'next/server';
import { getBigQueryClient } from '@/lib/bigquery';
import { parseNameQuery } from '@/lib/npd-search-utils';
import { enforceRateLimit, withRateLimitHeaders } from '@/lib/rate-limit';
import { CURRENT_RELEASE } from '@/lib/release';
import { env } from '@/lib/env';
import { filterSuppressed, getOrgSuppressedNpis, getSuppressedNpis } from '@/lib/suppression';
import { getProviderProfile } from '@/lib/provider-profile';
import { PROVIDER_NOT_FOUND_BODY } from '@/lib/provider-not-found';
import {
  DEFAULT_LIMIT,
  SearchRefused,
  parseOneBox,
  resolveSearch,
  searchProviders,
  type SearchQuery,
  type SearchType,
} from '@/lib/provider-search';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Trimmed via lib/env: both carry a trailing newline in production. This
// route survived it only because it builds table names without backticks.
const PROJECT_ID = env('GCP_PROJECT_ID', 'thematic-fort-453901-t7');
const DATASET_ID = env('BQ_DATASET_ID', 'cms_npd');
const MAX_RESULTS = 50;
const DEFAULT_NEAR_MILES = 10;

function tbl(name: string): string {
  return PROJECT_ID + '.' + DATASET_ID + '.' + name;
}

async function runQuery(sql: string, params?: Record<string, string>) {
  const client = getBigQueryClient();
  const options: Record<string, unknown> = { query: sql };
  if (params) options.params = params;
  const [rows] = await client.query(options);
  return rows;
}

interface SearchParams {
  npi?: string;
  name?: string;
  state?: string;
  city?: string;
  specialty?: string;
  org?: string;
  type?: string;
  limit?: number;
  /** 'primary' restricts geography to address[0]; anything else searches all. */
  scope?: string;
}

function parseSearchParams(req: NextRequest): SearchParams {
  const url = new URL(req.url);
  const type = url.searchParams.get('type') || 'all';
  return {
    npi: url.searchParams.get('npi') || undefined,
    name: url.searchParams.get('name') || undefined,
    state: url.searchParams.get('state')?.toUpperCase() || undefined,
    city: url.searchParams.get('city') || undefined,
    specialty: url.searchParams.get('specialty') || undefined,
    org: url.searchParams.get('org') || undefined,
    scope: url.searchParams.get('scope') || undefined,
    type: type === 'individual' ? 'practitioner' : type,
    limit: Math.min(parseInt(url.searchParams.get('limit') || '20', 10), MAX_RESULTS),
  };
}

async function searchPractitioners(params: SearchParams) {
  const where: string[] = [];
  const qp: Record<string, string> = {};

  if (params.npi) {
    where.push('_npi = @npi');
    qp.npi = params.npi;
  }

  if (params.name) {
    const { family, given } = parseNameQuery(params.name);
    if (family && given) {
      where.push(
        '((LOWER(_family_name) LIKE LOWER(@familyTok) AND LOWER(_given_name) LIKE LOWER(@givenTok)) ' +
        'OR (LOWER(_family_name) LIKE LOWER(@givenTok) AND LOWER(_given_name) LIKE LOWER(@familyTok)))'
      );
      qp.familyTok = '%' + family + '%';
      qp.givenTok = '%' + given + '%';
    } else if (family) {
      where.push('(LOWER(_family_name) LIKE LOWER(@name) OR LOWER(_given_name) LIKE LOWER(@name))');
      qp.name = '%' + family + '%';
    }
  }

  // Geography can be matched two ways and they differ 23x in cost.
  //
  //   deep (default)  every address in address[], via the resource JSON.
  //                   9.74 GB per call. Measured 2026-08-22.
  //   primary         the flattened _state / _city, which is address[0].
  //                   0.43 GB per call.
  //
  // Deep stays the default because the recall is real, not theoretical:
  // 1,095,257 practitioners (14.85%) list addresses in more than one state,
  // and a patient searching their own state wants the clinician whose second
  // office is there. `scope=primary` is offered for integrators doing bulk
  // work who can accept address[0] only, and is priced accordingly.
  const deepGeo = params.scope !== 'primary';

  if (params.state) {
    where.push(
      deepGeo
        ? '(_state = @state OR EXISTS(' +
          'SELECT 1 FROM UNNEST(JSON_EXTRACT_ARRAY(resource, "$.address")) a ' +
          'WHERE JSON_EXTRACT_SCALAR(a, "$.state") = @state))'
        : '_state = @state'
    );
    qp.state = params.state;
  }

  if (params.city) {
    where.push(
      deepGeo
        ? '(LOWER(_city) LIKE LOWER(@city) OR EXISTS(' +
          'SELECT 1 FROM UNNEST(JSON_EXTRACT_ARRAY(resource, "$.address")) a ' +
          'WHERE LOWER(JSON_EXTRACT_SCALAR(a, "$.city")) LIKE LOWER(@city)))'
        : 'LOWER(_city) LIKE LOWER(@city)'
    );
    qp.city = '%' + params.city + '%';
  }

  if (where.length === 0) return [];

  // Return a deduplicated list of states across all addresses so the UI can
  // show "CA, NY, PA" rather than just the first one.
  return runQuery(
    'SELECT ' +
    '_npi AS npi, _family_name AS family_name, _given_name AS given_name, ' +
    '_gender AS gender, _state AS state, _city AS city, _postal_code AS postal_code, ' +
    '_active AS active, ' +
    '(SELECT STRING_AGG(DISTINCT JSON_EXTRACT_SCALAR(a, "$.state"), ",") ' +
    ' FROM UNNEST(JSON_EXTRACT_ARRAY(resource, "$.address")) a ' +
    ' WHERE JSON_EXTRACT_SCALAR(a, "$.state") IS NOT NULL) AS all_states ' +
    'FROM ' + tbl('practitioner') + ' ' +
    'WHERE ' + where.join(' AND ') + ' LIMIT ' + params.limit,
    qp
  );
}

async function searchOrganizations(params: SearchParams) {
  const where: string[] = [];
  const qp: Record<string, string> = {};

  if (params.npi) {
    where.push('_npi = @npi');
    qp.npi = params.npi;
  }
  if (params.org || params.name) {
    const q = (params.org || params.name || '').trim();
    // Match _name OR any alias in resource.alias[] (alias array is 0%-populated
    // in the 2026-05-08 release but including it keeps us forward-compatible
    // and costs essentially nothing per query).
    where.push(
      '(LOWER(_name) LIKE LOWER(@orgName) OR EXISTS(' +
      'SELECT 1 FROM UNNEST(JSON_EXTRACT_STRING_ARRAY(resource, "$.alias")) a ' +
      'WHERE LOWER(a) LIKE LOWER(@orgName)))'
    );
    qp.orgName = '%' + q + '%';
  }
  // Organization _state is the physical address (FHI-84, 2026-10-26), not
  // address[0], which the NDH often fills with the billing address.
  if (params.state) {
    where.push('_state = @state');
    qp.state = params.state;
  }
  if (where.length === 0) return [];

  // Include partOf so the UI can show parent-org relationships.
  return runQuery(
    'SELECT _id AS id, _npi AS npi, _name AS name, _org_type AS org_type, ' +
    '_state AS state, _city AS city, _active AS active, ' +
    'JSON_EXTRACT_SCALAR(resource, "$.partOf.reference") AS part_of_ref ' +
    'FROM ' + tbl('organization') + ' ' +
    'WHERE ' + where.join(' AND ') + ' LIMIT ' + params.limit,
    qp
  );
}

async function searchLocations(params: SearchParams) {
  const where: string[] = [];
  const qp: Record<string, string> = {};

  if (params.state) { where.push('_state = @state'); qp.state = params.state; }
  if (params.city) { where.push('LOWER(_city) LIKE LOWER(@city)'); qp.city = '%' + params.city + '%'; }
  if (params.name) { where.push('LOWER(_name) LIKE LOWER(@lname)'); qp.lname = '%' + params.name + '%'; }
  if (where.length === 0) return [];

  return runQuery(
    'SELECT _name AS name, _status AS status, _state AS state, _city AS city, ' +
    '_postal_code AS postal_code, _managing_org_id AS managing_org_id ' +
    'FROM ' + tbl('location') + ' ' +
    'WHERE ' + where.join(' AND ') + ' LIMIT ' + params.limit,
    qp
  );
}

async function searchEndpoints(params: SearchParams) {
  const where: string[] = [];
  const qp: Record<string, string> = {};

  if (params.org) { where.push('LOWER(o._name) LIKE LOWER(@org)'); qp.org = '%' + params.org + '%'; }
  if (params.name) { where.push('LOWER(e._name) LIKE LOWER(@ename)'); qp.ename = '%' + params.name + '%'; }
  if (where.length === 0) return [];

  return runQuery(
    'SELECT e._name AS name, e._status AS status, e._connection_type AS connection_type, ' +
    'e._address AS endpoint_url, o._name AS managing_org ' +
    'FROM ' + tbl('endpoint') + ' e ' +
    'LEFT JOIN ' + tbl('organization') + ' o ON e._managing_org_id = CONCAT("Organization/", o._id) ' +
    'WHERE ' + where.join(' AND ') + ' LIMIT ' + params.limit,
    qp
  );
}

const PROVIDER_TYPES: Record<string, SearchType> = {
  all: 'all',
  individual: 'individual',
  practitioner: 'individual',
  organization: 'organization',
};

function flag(sp: URLSearchParams, name: string): boolean {
  const v = (sp.get(name) ?? '').trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(v)) return true;
  if (['', '0', 'false', 'no'].includes(v)) return false;
  throw new SearchRefused('bad_flag', `${name} is true or false.`);
}

/** The provider search parameters. Throws `SearchRefused` on a value that has no meaning. */
function providerQuery(sp: URLSearchParams): SearchQuery {
  const get = (name: string) => sp.get(name)?.trim() || undefined;
  const type = PROVIDER_TYPES[get('type') ?? 'all'];
  if (!type) {
    throw new SearchRefused('bad_type', 'The type is individual, organization, all, location or endpoint.');
  }
  if (get('q') && get('name')) {
    throw new SearchRefused('two_names', 'q and name are the same search box. Send one of them.');
  }
  const nearZip = get('near_zip');
  if (get('miles') && !nearZip) {
    throw new SearchRefused('bad_miles', 'A distance needs near_zip, the ZIP code to measure from.');
  }
  return {
    type,
    q: get('q') ?? get('name'),
    family: get('family'),
    given: get('given'),
    gender: get('gender'),
    specialty: get('specialty'),
    credential: get('credential'),
    city: get('city'),
    state: get('state'),
    zip: get('zip'),
    exact: flag(sp, 'exact'),
    newPatients: flag(sp, 'new_patients'),
    near: nearZip ? { zip: nearZip, miles: Number(get('miles') ?? DEFAULT_NEAR_MILES) } : undefined,
    limit: Number(get('limit') ?? DEFAULT_LIMIT),
  };
}

async function providerSearchResponse(req: NextRequest, sp: URLSearchParams): Promise<Response> {
  let q: SearchQuery;
  try {
    q = providerQuery(sp);
    // Checked before the quota is charged: a refusal reads no source and costs nothing.
    resolveSearch(q);
  } catch (e) {
    if (e instanceof SearchRefused) return NextResponse.json({ error: e.message, code: e.code }, { status: 400 });
    throw e;
  }
  const limit = await enforceRateLimit(req, { shape: 'npd/search:index' });
  if (!limit.ok) return limit.response!;

  const { query, hits, truncated, sources, notes } = await searchProviders(q);
  if (sources.index !== 'checked' && sources.cms_live !== 'checked') {
    return withRateLimitHeaders(
      NextResponse.json(
        { error: 'The provider sources could not be checked just now, so this is not an answer about who is listed. Try again in a minute.' },
        { status: 503 },
      ),
      limit,
    );
  }
  return withRateLimitHeaders(
    NextResponse.json({ type: 'provider_search', query, total_results: hits.length, hits, truncated, sources, notes }),
    limit,
  );
}

/**
 * The profile the /provider/<NPI> page shows, from the same builder. The
 * builder checks the suppression list before any outbound call, and a removed
 * NPI answers exactly as an NPI found nowhere (one shared body, same status).
 */
async function profileResponse(req: NextRequest, npi: string): Promise<Response> {
  const limit = await enforceRateLimit(req, { shape: 'provider/profile' });
  if (!limit.ok) return limit.response!;
  const outcome = await getProviderProfile(npi);
  if (outcome.status === 'invalid') {
    return withRateLimitHeaders(
      NextResponse.json(
        { error: 'The value is not a valid NPI: it must be 10 digits with a correct check digit.' },
        { status: 400 },
      ),
      limit,
    );
  }
  if (outcome.status === 'ok') {
    return withRateLimitHeaders(NextResponse.json({ type: 'provider_profile', data: outcome.profile }), limit);
  }
  // suppressed and not_found
  return withRateLimitHeaders(NextResponse.json(PROVIDER_NOT_FOUND_BODY), limit);
}

export async function GET(req: NextRequest) {
  try {
    const params = parseSearchParams(req);
    const sp = new URL(req.url).searchParams;

    if (params.npi && params.type === 'all') return await profileResponse(req, params.npi);

    const olderShape = !!params.npi || !!params.org || params.type === 'location' || params.type === 'endpoint';
    if (!olderShape) {
      const boxNpi = parseOneBox(sp.get('q') || sp.get('name') || '').npi;
      return boxNpi ? await profileResponse(req, boxNpi) : await providerSearchResponse(req, sp);
    }

    if (!params.npi && !params.name && !params.state && !params.city && !params.specialty && !params.org) {
      return NextResponse.json(
        { error: 'At least one search parameter required: npi, name, state, city, specialty, org' },
        { status: 400 }
      );
    }

    // Quota is charged by query shape, because these are not the same
    // purchase: an NPI hits the cluster key and scans ~0.04 GB, a name or
    // geography search scans ~0.4 GB. Charging per request would price a
    // bulk extraction the same as a lookup. Headers carry the quota counters
    // so a client can see its budget before a 429.
    const shape = params.npi
      ? 'npd/search:npi'
      : params.org
        ? 'npd/search:org'
        : params.name
          ? 'npd/search:name'
          : 'npd/search:geo';
    const limit = await enforceRateLimit(req, { shape });
    if (!limit.ok) return limit.response!;

    const suppressed = await getSuppressedNpis();

    const results: Record<string, unknown[]> = {};
    if (params.type === 'all' || params.type === 'practitioner') {
      results.practitioners = filterSuppressed(await searchPractitioners(params), suppressed);
    }
    // Organization results use the full-scope list only: an NPI whose type
    // is still unconfirmed (basis 'unverified') never touches organization
    // data. A full-scope match here is an individual's NPI on an
    // organization record, dropped the same way.
    if (params.type === 'all' || params.type === 'organization') {
      results.organizations = filterSuppressed(await searchOrganizations(params), await getOrgSuppressedNpis());
    }
    if (params.type === 'all' || params.type === 'location') results.locations = await searchLocations(params);
    if (params.type === 'all' || params.type === 'endpoint') results.endpoints = await searchEndpoints(params);

    const totalResults = Object.values(results).reduce((sum, arr) => sum + arr.length, 0);

    const res = NextResponse.json({
      type: 'search',
      query: params,
      total_results: totalResults,
      data: results,
      source: 'cms_npd',
      release_date: CURRENT_RELEASE,
      // Hint for the UI about how we expanded the search
      search_scope_notes: [
        params.name ? 'Name matches use fuzzy multi-token + credential-suffix stripping.' : null,
        params.state ? 'State matches any address in the practitioner\'s address[] array, not just the primary one.' : null,
        params.org ? `Org matches both _name and Organization.alias[]. Note: alias was 0% populated as of ${CURRENT_RELEASE}.` : null,
      ].filter(Boolean),
    });
    return withRateLimitHeaders(res, limit);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('NPD search error:', message);
    return NextResponse.json({ error: 'Search failed: ' + message }, { status: 500 });
  }
}
