/**
 * AINPI MCP server, shared by https://ainpi.dev/api/mcp (public; keys and OAuth tokens optional)
 * and https://ainpi.dev/api/account/mcp (sign-in required, for clients that add a server
 * by URL and sign in with OAuth, such as claude.ai custom connectors).
 *
 * A thin, credential-free adapter over the public /api/v1 contract and the
 * existing public search routes, so AI agents (Claude, etc.) can query the
 * federal provider directory audit without scraping.
 *
 * COST CONTRACT: every tool below is an HTTP fetch of an ALREADY-PUBLIC
 * surface (CDN-served static JSON, or the existing public /api/npd/search
 * route). This server adds zero new BigQuery paths; anything expensive is
 * exactly as reachable with or without MCP. Static findings/states files
 * are fetched over HTTPS (not fs) because outputFileTracingExcludes strips
 * public/api/v1/** from lambda bundles: runtime fs reads would fail.
 *
 * Tool names match the schemas published in /api/v1/manifest.json.
 *
 * Connect (Claude Code):
 *   claude mcp add --transport http ainpi https://ainpi.dev/api/mcp
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextRequest } from 'next/server';
import { createMcpHandler } from 'mcp-handler';
import { bump, enforceRateLimit, type Caller, type LimitResult } from '@/lib/rate-limit';
import { prisma } from '@/lib/prisma';
import {
  checkReportRate,
  getReport,
  resolveReporter,
  submitReport,
  type StoreResult,
} from '@/lib/interaction-report-store';
import { ISSUE_VOCABULARY, MAX_BODY_BYTES, problem } from '@/lib/interaction-report';
import { z } from 'zod';
import { FINDINGS, allSlugs } from '@/data/findings';
import { allStateCodes } from '@/data/states';
import { lookupOrganization } from '@/lib/org-lookup';
import { loadOrgIndex } from '@/lib/org-index';
import { runRoster } from '@/lib/roster-run';
import { getOrgSuppressedNpis, getSuppressedNpis } from '@/lib/suppression';
import type { ProviderProfile } from '@/lib/provider-profile';
import { PROVIDER_NOT_FOUND_MESSAGE } from '@/lib/provider-not-found';

const BASE = 'https://ainpi.dev';

const DISCLAIMER =
  'Signals are data-quality flags from cross-checking public federal databases, ' +
  'not investigative findings. The SAM.gov NPI field has a documented ' +
  'false-positive history; verify any flag against the primary sources ' +
  '(NPPES Registry, OIG LEIE, SAM.gov) before acting.';

/**
 * The request's caller, set by guarded() around each MCP request so a tool can
 * act as the organization whose API key the connection carries.
 */
const requestCaller = new AsyncLocalStorage<{ caller: Caller; keyPresented: boolean; keyHeader: string | null }>();

/**
 * Fetch one of our own capped search routes as the MCP caller: forward the
 * caller's key so the route charges that key's quota rather than the
 * anonymous bucket of this lambda's outbound IP, which every keyless MCP user
 * shares.
 */
async function fetchAsCaller(url: string): Promise<Response> {
  const key = requestCaller.getStore()?.keyHeader;
  return fetch(url, {
    headers: { accept: 'application/json', ...(key ? { 'x-api-key': key } : {}) },
  });
}

async function fetchJsonAsCaller(url: string): Promise<unknown> {
  const res = await fetchAsCaller(url);
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res.json();
}

/** Small, derived only from profile.history: when the record first appeared and how it changed. */
function historySummary(history: ProviderProfile['history']) {
  if (!history) return null;
  const changed = history.entries.filter((e) => e.changes.length > 0);
  return {
    first_seen: history.first_seen,
    releases: history.releases.length,
    absent_from: history.absent_from,
    changes: history.entries.reduce((n, e) => n + e.changes.length, 0),
    last_change: changed.length ? changed[changed.length - 1].to_release : null,
  };
}

function storeResultToTool(r: StoreResult) {
  return {
    ...(r.status >= 400 ? { isError: true } : {}),
    content: [{ type: 'text' as const, text: JSON.stringify({ httpStatus: r.status, ...r.body }, null, 1) }],
  };
}

async function reporterOrError() {
  const ctx = requestCaller.getStore();
  if (!ctx) {
    return { error: storeResultToTool({ status: 503, body: { type: 'about:blank', title: 'Service Unavailable', status: 503, detail: 'Caller context unavailable. Retry.' } }) };
  }
  const r = await resolveReporter(ctx.caller, ctx.keyPresented, prisma);
  if ('status' in r) return { error: storeResultToTool(r) };
  const limited = await checkReportRate(r, Date.now(), bump);
  if (limited) return { error: storeResultToTool(limited) };
  return { reporter: r };
}

const VOCABULARY_TEXT = Object.entries(ISSUE_VOCABULARY)
  .map(([stage, codes]) => `${stage}: ${codes.join(', ')}`)
  .join('; ');

function text(s: string) {
  return { content: [{ type: 'text' as const, text: s }] };
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res.json();
}

// Module-scope cache: parsed high-risk cohort, fetched once per lambda
// instance from the CDN (~800 KB CSV).
let cohortCache: Map<string, Record<string, string>> | null = null;

async function loadCohort(): Promise<Map<string, Record<string, string>>> {
  if (cohortCache) return cohortCache;
  const res = await fetch(`${BASE}/api/v1/findings/high-risk-cohort-export.csv`);
  if (!res.ok) throw new Error(`cohort export returned ${res.status}`);
  const raw = await res.text();
  const lines = raw.split('\n').filter((l) => l.length > 0);
  const header = lines[0].split(',');
  cohortCache = new Map();
  for (const line of lines.slice(1)) {
    // The export quotes only the name column; a light parse is sufficient.
    const cols: string[] = [];
    let cur = '';
    let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === ',' && !q) {
        cols.push(cur);
        cur = '';
      } else cur += ch;
    }
    cols.push(cur);
    const rec: Record<string, string> = {};
    header.forEach((k, i) => {
      rec[k] = cols[i] ?? '';
    });
    if (rec.npi) cohortCache.set(rec.npi, rec);
  }
  return cohortCache;
}

// lookup_organization's index is shared with roster verification: src/lib/org-index.ts.

type Annotations = {
  title: string;
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint: boolean;
};

/**
 * Tool annotations, required by connector directories and used by clients to
 * decide whether to ask before a call. Every tool reads, except
 * report_interaction, which stores one sandbox row keyed on reportId (a repeat
 * returns the same receipt, so it is idempotent and never destructive).
 * openWorldHint is true only where a call reaches a service outside AINPI:
 * verify_roster queries the live NPPES registry. A tool registered without an
 * entry here fails at startup, so a new tool cannot ship unannotated.
 */
export const TOOL_ANNOTATIONS: Record<string, Annotations> = {
  list_findings: { title: 'List AINPI findings', readOnlyHint: true, openWorldHint: false },
  get_finding: { title: 'Read an AINPI finding', readOnlyHint: true, openWorldHint: false },
  get_state_audit: { title: 'Read a state audit slice', readOnlyHint: true, openWorldHint: false },
  check_npi_cohort: { title: 'Check the high-risk cohort for an NPI', readOnlyHint: true, openWorldHint: false },
  lookup_npi: { title: 'Look up a provider by NPI', readOnlyHint: true, openWorldHint: false },
  lookup_organization: { title: 'Find FHIR endpoints for an organization', readOnlyHint: true, openWorldHint: false },
  search_organizations: { title: 'Search organizations by name', readOnlyHint: true, openWorldHint: false },
  verify_roster: { title: 'Verify a roster of NPIs against federal sources', readOnlyHint: true, openWorldHint: true },
  report_interaction: {
    title: 'Report how an exchange went (sandbox)',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  get_interaction_report: { title: 'Read your interaction report receipt', readOnlyHint: true, openWorldHint: false },
};

type Annotatable = { update(u: { annotations?: Annotations }): void };

function applyToolAnnotations(server: unknown): void {
  // McpServer keeps registered tools in a private map; mcp-handler 1.1 passes
  // the server through unchanged. tests/api/mcp-tool-annotations.test.ts
  // fails if this stops reaching the tools/list response.
  const registered = (server as { _registeredTools?: Record<string, Annotatable> })._registeredTools ?? {};
  for (const [name, tool] of Object.entries(registered)) {
    const a = TOOL_ANNOTATIONS[name];
    if (!a) throw new Error(`MCP tool "${name}" has no entry in TOOL_ANNOTATIONS`);
    tool.update({ annotations: a });
  }
}

/** The MCP handler, mounted at `${basePath}/mcp`. */
export function buildMcpHandler(basePath: string) {
  return createMcpHandler(
  (server) => {
    server.tool(
      'list_findings',
      'List every AINPI finding: slug, title, hypothesis numbers, and publication status. ' +
        'Use get_finding with a slug for the measured numbers.',
      {},
      async () => {
        const rows = FINDINGS.map((f) => ({
          slug: f.slug,
          title: f.title,
          hypotheses: f.hypotheses,
          status: f.status,
          url: `${BASE}/findings/${f.slug}`,
        }));
        return text(JSON.stringify(rows, null, 1));
      },
    );

    server.tool(
      'get_finding',
      'Read a published AINPI finding: headline, numerator/denominator, chart data, and ' +
        'methodology notes. Slugs come from list_findings.',
      { slug: z.string().describe('Finding slug, e.g. "endpoint-liveness"') },
      async ({ slug }) => {
        if (!allSlugs().includes(slug)) {
          return text(
            `Unknown slug "${slug}". Valid slugs: ${allSlugs().join(', ')}`,
          );
        }
        try {
          const data = await fetchJson(`${BASE}/api/v1/findings/${slug}.json`);
          return text(JSON.stringify(data, null, 1));
        } catch {
          const f = FINDINGS.find((x) => x.slug === slug);
          return text(
            JSON.stringify(
              {
                slug,
                status: f?.status ?? 'pre-registered',
                note: 'No published JSON yet; this finding is pre-registered only.',
                nullHypothesis: f?.nullHypothesis,
                denominator: f?.denominator,
              },
              null,
              1,
            ),
          );
        }
      },
    );

    server.tool(
      'get_state_audit',
      'Read the state-scoped audit slice for a US state: denominators, state-vs-national ' +
        'finding rates, and sample NPIs with primary-source verify URLs.',
      { state: z.string().length(2).describe('Two-letter state code, e.g. "VA"') },
      async ({ state }) => {
        const code = state.toUpperCase();
        if (!allStateCodes().includes(code)) {
          return text(`Unknown state "${state}". Use a two-letter US state code or DC.`);
        }
        const data = await fetchJson(
          `${BASE}/api/v1/states/${code.toLowerCase()}.json`,
        );
        return text(JSON.stringify(data, null, 1));
      },
    );

    server.tool(
      'check_npi_cohort',
      'Check whether an NPI appears in the AINPI high-risk cohort (federal exclusion and ' +
        'registry cross-checks) and return its signals, dates, and report-card URL. ' +
        DISCLAIMER,
      { npi: z.string().regex(/^\d{10}$/).describe('10-digit NPI') },
      async ({ npi }) => {
        // A suppressed NPI (removal request) answers exactly as one that is
        // not in the cohort, even if a stale CDN copy of the CSV still has it.
        const suppressed = await getSuppressedNpis();
        const cohort = await loadCohort();
        const row = suppressed.has(npi) ? undefined : cohort.get(npi);
        if (!row) {
          return text(
            JSON.stringify(
              {
                npi,
                in_high_risk_cohort: false,
                note:
                  'Not in the current high-risk cohort. This is NOT a clean bill of ' +
                  'health by itself; it means none of the five cross-check signals ' +
                  'fired at the last weekly run. Use lookup_npi for the directory record.',
              },
              null,
              1,
            ),
          );
        }
        return text(
          JSON.stringify(
            {
              npi,
              in_high_risk_cohort: true,
              name: row.name,
              state: row.state,
              score: row.score,
              bucket: row.bucket,
              signals: (row.reasons ?? '').split('|').filter(Boolean),
              leie_exclusion_date: row.leie_excldate || null,
              sam_active_date: row.sam_active_date || null,
              nppes_deactivation_date: row.nppes_deactivation_date || null,
              report_card: `${BASE}/npi/${npi}`,
              disclaimer: DISCLAIMER,
            },
            null,
            1,
          ),
        );
      },
    );

    server.tool(
      'lookup_npi',
      'Look up a provider by 10-digit NPI and return the same profile the ainpi.dev ' +
        '/provider/<NPI> page shows. record_check is a list of rows (identity, name, ' +
        'practice_location, specialty, license, exclusions, medicare, reachable, new_patients ' +
        'for an individual; fewer for an organization). Each row has a verdict, a plain summary, ' +
        'and the sources it compared with their dates, so each verdict is traceable to where it ' +
        'came from: the CMS National Provider Directory FHIR API, the live NPPES registry, the ' +
        'OIG LEIE and SAM exclusion files, the CMS Medicare clinician file, and the endpoint files. ' +
        'Every source is in one of three states: found, not found, or not checked (a timeout or ' +
        'outage). "not_checked" means no answer was obtained; it must not be read as a clean ' +
        'result. The two exclusion lists are matched by NPI only and each carries the date of our copy; ' +
        'when a copy is more than 45 days old and holds no hit, the exclusions row is not_checked. ' +
        'The check is a comparison of public sources, not a CMS score. record_source says ' +
        'whether the CMS record was read live or came from an archived release. history_summary ' +
        'counts releases and changes since the record first appeared. endpoints lists FHIR ' +
        'endpoints with their attribution tier; direct_addresses lists the Direct secure messaging ' +
        'addresses on the CMS record, each with its organization and whether it is active, and is not ' +
        'a list of FHIR endpoints; profile_url is the full page. An NPI that is ' +
        'removed on request, or that every source was checked for and none holds, returns ' +
        'found: false. A failed or rate-limited read is a tool error, never "not found". ' +
        'Wraps the public /api/npd/search route.',
      { npi: z.string().regex(/^\d{10}$/).describe('10-digit NPI') },
      async ({ npi }) => {
        const notFound = () => text(JSON.stringify({ npi, found: false, message: PROVIDER_NOT_FOUND_MESSAGE }, null, 1));
        // Same message /api/npd/search returns for an NPI not in the sources.
        if ((await getSuppressedNpis()).has(npi)) return notFound();
        const res = await fetchAsCaller(`${BASE}/api/npd/search?npi=${npi}`);
        if (res.status === 400) throw new Error(`${npi} is not a valid NPI (10 digits with a correct check digit).`);
        if (!res.ok) throw new Error(`NPI lookup failed: ${BASE}/api/npd/search returned ${res.status}`);
        const body = (await res.json()) as { data?: ProviderProfile | null };
        const profile = body.data;
        if (!profile) return notFound();
        return text(
          JSON.stringify(
            {
              npi: profile.npi,
              kind: profile.kind,
              record_source: profile.record_source,
              record_check: profile.record_check,
              history_summary: historySummary(profile.history),
              endpoints: profile.endpoints,
              direct_addresses: profile.direct_addresses,
              profile_url: `${BASE}/provider/${profile.npi}`,
            },
            null,
            1,
          ),
        );
      },
    );

    server.tool(
      'lookup_organization',
      'Find the FHIR endpoints attributed to an organization NPI, with the organization ' +
        'name(s), state and EHR vendor. Two sources, labelled per endpoint: "ndh" is the ' +
        'NDH Endpoint resource naming this organization as its managingOrganization (CMS ' +
        'data); "vendor_file" is an EHR vendor\'s own published endpoint list naming it, ' +
        'which is the vendor\'s claim and not CMS data. Each vendor_file claim carries ' +
        'npis_on_url, how many NPIs the vendor lists beside that URL; above 10 ' +
        '(practice_wide_list: true) it is a practice-wide or brand-wide list, so the URL ' +
        'is not shown to serve this organization in particular. An NPI in neither source returns ' +
        'an explicit not-found result. Reads two published CSVs; no live database query.',
      { npi: z.string().regex(/^\d{10}$/).describe('10-digit organization NPI') },
      async ({ npi }) => {
        try {
          const { index, stale } = await loadOrgIndex();
          // Full scope only: a confirmed individual's NPI, even where a vendor
          // file lists it as an organization, gets the ordinary not-found
          // result. An unverified NPI never hides organization data.
          const view = (await getOrgSuppressedNpis()).has(npi)
            ? { ...index, ndhByNpi: new Map(), vendorByNpi: new Map() }
            : index;
          return text(JSON.stringify(lookupOrganization(view, npi, { stale }), null, 1));
        } catch (err) {
          // Never answer "not found" when the sources could not be read: an
          // empty index would make every NPI look like it has no endpoint.
          const msg = err instanceof Error ? err.message : String(err);
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text:
                  `lookup_organization could not load its source files (${msg}). ` +
                  'This is a temporary failure, not a "not found" result; retry later.',
              },
            ],
          };
        }
      },
    );

    server.tool(
      'search_organizations',
      'Find organizations in the NDH bulk export by name, optionally within one state. ' +
        'Returns NPI, name, type, state and city for up to 20 matches; pass an NPI to ' +
        'lookup_organization for its endpoints. Wraps the public /api/npd/search route.',
      {
        name: z.string().min(3).max(100).describe('Part of the organization name, e.g. "Geisinger"'),
        state: z.string().length(2).optional().describe('Two-letter state code, e.g. "PA"'),
      },
      async ({ name, state }) => {
        const qs = new URLSearchParams({ org: name, type: 'organization', limit: '20' });
        if (state) qs.set('state', state.toUpperCase());
        const data = await fetchJsonAsCaller(`${BASE}/api/npd/search?${qs}`);
        return text(JSON.stringify(data, null, 1));
      },
    );

    server.tool(
      'verify_roster',
      'Verify a list of NPIs against the public federal sources in one call: the CMS National ' +
        'Provider Directory (record, active flag, active roles), the live NPPES registry (status, ' +
        'type, primary taxonomy), OIG LEIE and SAM.gov exclusions, and whether a FHIR endpoint is ' +
        'reachable through the NPI\'s organizations. Returns per-NPI results with flags, each ' +
        'source and its date, and primary-source verify URLs, plus a summary. Needs an AINPI API ' +
        'key (a 14-day trial is free at https://ainpi.dev/trial); up to 25 NPIs per call on a ' +
        'trial or free key, 200 on partner, 500 on enterprise. Flags are signals, not findings: a source marked ' +
        '"checked: false" was not consulted, and sam_excluded_needs_review means the SAM name ' +
        'did not match NPPES or could not be compared. Medicare enrollment is not checked in this version.',
      {
        npis: z.array(z.string()).min(1).max(500).describe('10-digit NPIs, practitioners or organizations'),
      },
      async ({ npis }) => {
        const ctx = requestCaller.getStore();
        if (!ctx) {
          return { isError: true, content: [{ type: 'text' as const, text: 'Caller context unavailable. Retry.' }] };
        }
        const out = await runRoster(ctx.caller, npis, 'mcp');
        return {
          ...(out.status !== 200 ? { isError: true } : {}),
          content: [{ type: 'text' as const, text: JSON.stringify(out.status === 200 ? out.body : { httpStatus: out.status, ...out.body }, null, 1) }],
        };
      },
    );

    server.tool(
      'report_interaction',
      'Report how an exchange with another organization went, to the AINPI sandbox of the ' +
        'proposed NPD Endpoint Feedback API (v0.2). This is a test service, not an NPD API: ' +
        'reports are private to the reporting organization and deleted after 90 days. Requires ' +
        'an API key issued to an NPD MCP working group participant (https://ainpi.dev/npd-mcp), ' +
        'sent on the MCP connection as Authorization: Bearer <key>. The reporter is the key\'s ' +
        'organization, never a field in the report. Generate a new UUID v4 reportId per report ' +
        'and reuse it on retry. Never include patient data, secrets, tokens or raw payloads. ' +
        'Issue vocabulary (stage: codes): ' + VOCABULARY_TEXT + '. Code "other" is allowed with ' +
        'any stage and then needs a description.',
      {
        report: z
          .record(z.string(), z.unknown())
          .describe(
            'The report body exactly as POST /api/v1/interaction-reports takes it: schemaVersion "1.0", ' +
              'reportId, reporterRole, optional counterpartyReference / counterpartyFpi / endpointReference, ' +
              'interaction {startedAt, endedAt, optional fhirVersion, operation, resourceType, httpMethod, ' +
              'httpStatus}, outcome, optional rating 1-5, issues[].',
          ),
      },
      async ({ report }) => {
        const r = await reporterOrError();
        if ('error' in r) return r.error!;
        if (Buffer.byteLength(JSON.stringify(report), 'utf8') > MAX_BODY_BYTES) {
          return storeResultToTool({ status: 413, body: problem(413, 'The report exceeds the 256 KiB limit.') });
        }
        return storeResultToTool(await submitReport(r.reporter!, report, Date.now(), prisma));
      },
    );

    server.tool(
      'get_interaction_report',
      'Read the receipt of an interaction report your own organization submitted to the AINPI ' +
        'sandbox, by reportId. Another organization\'s report returns not found. Requires the same ' +
        'API key as report_interaction.',
      { reportId: z.string().describe('The UUID v4 reportId you submitted') },
      async ({ reportId }) => {
        const r = await reporterOrError();
        if ('error' in r) return r.error!;
        return storeResultToTool(await getReport(r.reporter!, reportId, Date.now(), prisma));
      },
    );

    applyToolAnnotations(server);
  },
  {
    serverInfo: { name: 'ainpi', version: '1.0.0' },
  },
  {
    basePath,
    // The legacy SSE transport runs tool calls from Redis callbacks outside
    // the request's AsyncLocalStorage context, so a report tool could act as
    // the wrong caller. Streamable HTTP only.
    disableSse: true,
    verboseLogs: false,
    maxDuration: 60,
  },
);
}

/**
 * Rate limiting for the MCP surface.
 *
 * The `mcp-handler` package owns the request lifecycle, so the limiter runs as
 * a wrapper around the handler rather than inside each tool. That means one
 * charge per MCP request rather than per tool call, which is the right
 * granularity: a request is what an agent retries.
 *
 * Agents retry aggressively and without backoff when a call fails, so an
 * unprotected MCP endpoint is a worse exposure than a browser-facing route: no
 * human notices it looping. Every tool here reads CDN-served static files
 * (JSON, or CSVs cached in module scope, as `check_npi_cohort` and
 * `lookup_organization` do) except `lookup_npi`, which wraps the capped
 * /api/npd/search route, so the charge reflects the worst case rather than
 * the average. `lookup_organization` therefore needs no shape of its own.
 */
export const RESOURCE_METADATA_URL = 'https://ainpi.dev/.well-known/oauth-protected-resource/api/account/mcp';

/** RFC 9728 challenge: tells an MCP client where to start OAuth. */
export function authChallenge(error?: 'invalid_token'): Response {
  const params = [`resource_metadata="${RESOURCE_METADATA_URL}"`];
  if (error) params.push(`error="${error}"`);
  return new Response(JSON.stringify({ error: error ?? 'unauthorized', error_description: 'Sign in with your AINPI API key.' }), {
    status: 401,
    headers: { 'content-type': 'application/json', 'www-authenticate': `Bearer ${params.join(', ')}`, 'cache-control': 'no-store' },
  });
}

/**
 * Answer HEAD on an MCP endpoint without running the transport.
 *
 * Next.js serves HEAD from the GET handler when a route exports no HEAD, and
 * the MCP transport never finishes a HEAD request: every one ran until the
 * 300-second function limit and was logged as a timeout (uptime checkers and
 * link crawlers send them). MCP clients use POST, GET and DELETE, never HEAD,
 * so 405 with an Allow header is the accurate answer, and it costs no rate
 * limit units and no database call.
 */
export function headNotAllowed(): Response {
  return new Response(null, {
    status: 405,
    headers: { allow: 'GET, POST, DELETE', 'cache-control': 'no-store' },
  });
}

export async function guarded(
  req: NextRequest,
  run: (r: NextRequest) => Promise<Response> | Response,
  opts: { requireAuth?: boolean } = {},
): Promise<Response> {
  if (opts.requireAuth) {
    const presented = Boolean(req.headers.get('authorization') || req.headers.get('x-api-key'));
    if (!presented) return authChallenge();
  }
  const rl = await enforceRateLimit(req, { shape: 'mcp:lookup' });
  if (!rl.ok) {
    // An unknown or expired token on the sign-in endpoint restarts OAuth.
    if (opts.requireAuth && rl.response?.status === 401) return authChallenge('invalid_token');
    return rl.response!;
  }
  if (opts.requireAuth && rl.caller.subject.startsWith('dberror:')) {
    return new Response(JSON.stringify({ error: 'temporarily_unavailable' }), {
      status: 503,
      headers: { 'content-type': 'application/json', 'retry-after': '30', 'cache-control': 'no-store' },
    });
  }
  if (opts.requireAuth && !rl.caller.keyId) return authChallenge('invalid_token');
  const keyHeader =
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || req.headers.get('x-api-key') || null;
  const res = await requestCaller.run(
    { caller: rl.caller, keyPresented: Boolean(keyHeader), keyHeader },
    () => run(req),
  );
  return annotate(res, rl);
}

/**
 * Put the tier and remaining budget on successful MCP responses.
 *
 * `withRateLimitHeaders` in the limiter takes a NextResponse, and mcp-handler
 * returns a plain streaming Response, so this is the same three headers
 * applied to what this route actually produces. /api/npd/search and
 * /api/npd/geo-search already advertise them; without this the MCP surface was
 * the only rate-limited route that told a caller nothing.
 *
 * That matters most for a bearer token. A caller who presents a key has no
 * other way to find out whether the server recognised it: the tool result for
 * a keyed request and an anonymous one is byte-identical, so a key that is
 * revoked, mistyped or sent under the wrong header looks exactly like one that
 * works, right up until the anonymous ceiling stops them.
 *
 * The body is passed through as a stream rather than buffered, because the
 * transport is server-sent events and reading it here would break streaming.
 */
function annotate(res: Response, rl: LimitResult): Response {
  const values: [string, string][] = [
    ['x-ratelimit-tier', rl.caller.tier.name],
    ['x-ratelimit-cost-units', String(rl.units)],
    ['x-ratelimit-limit-day', String(rl.caller.dailyUnitCap)],
  ];
  try {
    for (const [k, v] of values) res.headers.set(k, v);
    return res;
  } catch {
    // Some Response objects arrive with immutable headers. Rebuild around the
    // same body stream rather than giving up on the headers.
    const headers = new Headers(res.headers);
    for (const [k, v] of values) headers.set(k, v);
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
}

