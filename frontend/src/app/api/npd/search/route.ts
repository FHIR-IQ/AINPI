import { NextRequest, NextResponse } from 'next/server';
import { getBigQueryClient } from '@/lib/bigquery';
import { parseNameQuery, groupRolesBySpecialty, type RoleRow } from '@/lib/npd-search-utils';
import { enforceRateLimit, withRateLimitHeaders } from '@/lib/rate-limit';
import { CURRENT_RELEASE } from '@/lib/release';
import { env } from '@/lib/env';
import { filterSuppressed, getOrgSuppressedNpis, getSuppressedNpis } from '@/lib/suppression';
import { crossCheck, fetchNppesDetail, type NdhName } from '@/lib/nppes-crosscheck';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Trimmed via lib/env: both carry a trailing newline in production. This
// route survived it only because it builds table names without backticks.
const PROJECT_ID = env('GCP_PROJECT_ID', 'thematic-fort-453901-t7');
const DATASET_ID = env('BQ_DATASET_ID', 'cms_npd');
const MAX_RESULTS = 50;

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
  return {
    npi: url.searchParams.get('npi') || undefined,
    name: url.searchParams.get('name') || undefined,
    state: url.searchParams.get('state')?.toUpperCase() || undefined,
    city: url.searchParams.get('city') || undefined,
    specialty: url.searchParams.get('specialty') || undefined,
    org: url.searchParams.get('org') || undefined,
    scope: url.searchParams.get('scope') || undefined,
    type: url.searchParams.get('type') || 'all',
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

function parseArray(v: unknown): unknown[] {
  if (typeof v !== 'string') return [];
  try {
    const out = JSON.parse(v);
    return Array.isArray(out) ? out : out && typeof out === 'object' ? [out] : [];
  } catch {
    return [];
  }
}

/**
 * Every NUCC taxonomy code in Practitioner.qualification[].code.coding[].
 * Credential codes (FaCeT "MD") share the array and are not taxonomies.
 */
function qualificationCodes(quals: unknown[]): string[] {
  const out: string[] = [];
  for (const q of quals) {
    const codings = (q as { code?: { coding?: unknown } })?.code?.coding;
    if (!Array.isArray(codings)) continue;
    for (const c of codings) {
      const code = (c as { code?: unknown })?.code;
      if (typeof code === 'string' && /^[0-9A-Z]{9}X$/.test(code)) out.push(code);
    }
  }
  return out;
}

async function getProviderProfile(npi: string) {
  // Find the practitioner + all their addresses (parsed from resource JSON)
  const practitioners = await runQuery(
    'SELECT _id, _npi AS npi, _family_name AS family_name, _given_name AS given_name, ' +
    '_gender AS gender, _active AS active, ' +
    'TO_JSON_STRING(JSON_EXTRACT_ARRAY(resource, "$.address")) AS addresses_json, ' +
    'TO_JSON_STRING(JSON_EXTRACT_ARRAY(resource, "$.telecom")) AS telecom_json, ' +
    'TO_JSON_STRING(JSON_EXTRACT_ARRAY(resource, "$.qualification")) AS qualification_json, ' +
    'TO_JSON_STRING(JSON_QUERY(resource, "$.name")) AS names_json, ' +
    'JSON_VALUE(resource, "$.meta.lastUpdated") AS record_last_updated ' +
    'FROM ' + tbl('practitioner') + ' WHERE _npi = @npi LIMIT 1',
    { npi }
  ) as Array<Record<string, unknown>>;

  if (practitioners.length === 0) {
    return { practitioner: null, roles: [], endpoints: [], specialties: [] };
  }

  const practitionerRef = 'Practitioner/' + practitioners[0]._id;

  // Live NPPES lookup runs alongside the two warehouse queries. The caller
  // has already ruled out suppressed NPIs, which are never sent to NPPES.
  const [rawRoles, endpoints, nppes] = await Promise.all([
    runQuery(
      'SELECT _practitioner_id, _org_id, _specialty_code, _specialty_display, _active ' +
      'FROM ' + tbl('practitioner_role') + ' WHERE _practitioner_id = @ref LIMIT 200',
      { ref: practitionerRef }
    ) as Promise<RoleRow[]>,
    runQuery(
      'SELECT e._name AS name, e._status AS status, e._connection_type AS connection_type, ' +
      'e._address AS endpoint_url, o._name AS managing_org ' +
      'FROM ' + tbl('practitioner_role') + ' pr ' +
      'JOIN ' + tbl('organization') + ' o ON pr._org_id = CONCAT("Organization/", o._id) ' +
      'JOIN ' + tbl('endpoint') + ' e ON e._managing_org_id = CONCAT("Organization/", o._id) ' +
      'WHERE pr._practitioner_id = @ref LIMIT 20',
      { ref: practitionerRef }
    ),
    fetchNppesDetail(npi),
  ]);

  const specialties = groupRolesBySpecialty(rawRoles);
  const p = practitioners[0];

  return {
    practitioner: p,
    nppes,
    cross_check: crossCheck(
      {
        shownFamily: (p.family_name as string | null) ?? null,
        shownGiven: (p.given_name as string | null) ?? null,
        names: parseArray(p.names_json) as NdhName[],
        addresses: parseArray(p.addresses_json) as { line?: unknown; postalCode?: unknown }[],
        taxonomyCodes: qualificationCodes(parseArray(p.qualification_json)),
        recordLastUpdated: (p.record_last_updated as string | null) ?? null,
      },
      nppes,
    ),
    roles: rawRoles,           // raw list (for debugging / API consumers)
    specialties,               // grouped view (for UI)
    endpoints,
  };
}

export async function GET(req: NextRequest) {
  try {
    const params = parseSearchParams(req);

    if (!params.npi && !params.name && !params.state && !params.city && !params.specialty && !params.org) {
      return NextResponse.json(
        { error: 'At least one search parameter required: npi, name, state, city, specialty, org' },
        { status: 400 }
      );
    }

    // Quota is charged by query shape, because these are not the same
    // purchase: an NPI hits the cluster key and scans ~0.04 GB, a name or
    // geography search scans ~0.4 GB. Charging per request would price a
    // bulk extraction the same as a lookup.
    const shape = params.npi
      ? 'npd/search:npi'
      : params.org
        ? 'npd/search:org'
        : params.name
          ? 'npd/search:name'
          : params.scope === 'primary'
            ? 'npd/search:name' // primary-only geo costs about what a name scan does
            : 'npd/search:geo';
    const limit = await enforceRateLimit(req, { shape });
    if (!limit.ok) return limit.response!;

    // `type` defaults to 'all', so a bare ?npi= lands here rather than in the
    // search path below. This is the branch the MCP lookup_npi tool uses and
    // the one an agent will hit hardest, so it needs the headers too: without
    // them a client has no way to see its remaining budget before a 429.
    // Individual NPIs removed on request (docs/privacy.md) answer exactly as
    // an NPI that is not in the directory, and are dropped from practitioner
    // results.
    const suppressed = await getSuppressedNpis();

    if (params.npi && params.type === 'all') {
      const profile = suppressed.has(params.npi)
        ? { practitioner: null, roles: [], endpoints: [], specialties: [] }
        : await getProviderProfile(params.npi);
      const profileRes = NextResponse.json({
        type: 'provider_profile',
        data: profile,
        source: 'cms_npd',
        release_date: CURRENT_RELEASE,
      });
      return withRateLimitHeaders(profileRes, limit);
    }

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
