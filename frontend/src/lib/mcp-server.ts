/**
 * AINPI MCP server, shared by https://ainpi.dev/api/mcp (public; keys and OAuth tokens optional)
 * and https://ainpi.dev/api/account/mcp (sign-in required, for clients that add a server
 * by URL and sign in with OAuth, such as claude.ai custom connectors). The signed-in
 * endpoint serves every tool except the two sandbox tools in SANDBOX_TOOLS.
 *
 * A thin, credential-free adapter over the public /api/v1 contract and the
 * existing public search routes, so AI agents (Claude, etc.) can query the
 * federal provider directory audit without scraping.
 *
 * COST CONTRACT: every tool below is an HTTP fetch of an ALREADY-PUBLIC
 * surface (CDN-served static JSON, or the existing public /api/npd/search
 * route, which charges its own units to the caller's key). This server adds
 * zero new BigQuery paths; anything expensive is exactly as reachable with or
 * without MCP. Static findings/states files are fetched over HTTPS (not fs)
 * because outputFileTracingExcludes strips public/api/v1/** from lambda
 * bundles: runtime fs reads would fail. Three tools reach services outside
 * AINPI and charge their own units on top of the request's (ROUTE_COST):
 * check_exclusions (live NPPES, only for a SAM hit; 1 unit per NPI),
 * check_payer_directory_listing (four payer FHIR directories; 10 units) and
 * get_endpoint_capabilities (one indexed endpoint's /metadata and SMART
 * configuration, keyed callers only; 10 units). None of them is free to
 * call at an arbitrary address: see src/lib/endpoint-capabilities.ts.
 * check_medicare_enrollment reads AINPI's own enrichment build on Cloudflare
 * R2 (no egress fee, no warehouse) and charges 1 unit.
 *
 * The tools from lookup_npi on take their I/O here and their rules from
 * src/lib/mcp-provider-tools.ts.
 *
 * Connect (Claude Code):
 *   claude mcp add --transport http ainpi https://ainpi.dev/api/mcp
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { NextRequest } from 'next/server';
import { createMcpHandler } from 'mcp-handler';
import { bump, enforceForCaller, enforceRateLimit, type Caller, type LimitResult } from '@/lib/rate-limit';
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
import { lookupOrganization, normalizeUrl } from '@/lib/org-lookup';
import { loadOrgIndex } from '@/lib/org-index';
import { runRoster } from '@/lib/roster-run';
import { getOrgSuppressedNpis, getSuppressedNpis, isValidNpi } from '@/lib/suppression';
import { lookupEnrollmentBatch } from '@/lib/provider-enrichment';
import type { ProviderProfile } from '@/lib/provider-profile';
import { PROVIDER_NOT_FOUND_MESSAGE } from '@/lib/provider-not-found';
import { lookupExclusions } from '@/lib/exclusions-index';
import { fetchNppes } from '@/lib/roster-sources';
import { PAYER_BASES, queryPayer } from '@/lib/payer-directories';
import { DIGEST_RELEASES } from '@/lib/provider-digest';
import { capabilityCache, urlRefusal } from '@/lib/endpoint-capabilities';
import {
  INDEPENDENT_RESEARCH,
  capabilitiesNotChecked,
  checkExclusions,
  checkMedicareEnrollment,
  checkPayerListings,
  json,
  mapCapabilities,
  mapClinicalEndpoints,
  mapPractitionerSearch,
  mapRecordIssues,
  npiInSearch,
  parseNpiBatch,
  practitionerSearchUrl,
  type ToolResult,
} from '@/lib/mcp-provider-tools';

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

type ProfileRead = { profile: ProviderProfile } | { profile: null };

/**
 * The profile /provider/<npi> shows, read through /api/npd/search as the
 * caller (1 unit on the caller's key). A removed NPI is screened here, before
 * any outbound call, and reads exactly as an NPI no source holds. A failed or
 * refused read throws: it is a tool error, never "not found".
 */
async function profileForTool(npi: string): Promise<ProfileRead> {
  if ((await getSuppressedNpis()).has(npi)) return { profile: null };
  const res = await fetchAsCaller(`${BASE}/api/npd/search?npi=${npi}`);
  if (res.status === 400) throw new Error(`${npi} is not a valid NPI (10 digits with a correct check digit).`);
  if (!res.ok) throw new Error(`NPI lookup failed: ${BASE}/api/npd/search returned ${res.status}`);
  const body = (await res.json()) as { data?: ProviderProfile | null };
  return { profile: body.data ?? null };
}

function profileNotFound(npi: string): ToolResult {
  return json({ npi, found: false, message: PROVIDER_NOT_FOUND_MESSAGE, disclaimer: INDEPENDENT_RESEARCH });
}

/**
 * Charge a tool's own units to the caller, on top of the request's mcp:lookup.
 * Returns a tool error when the quota refuses, else null.
 */
async function chargeTool(shape: string, units: number): Promise<ToolResult | null> {
  const ctx = requestCaller.getStore();
  if (!ctx) return json({ error: 'Caller context unavailable. Retry.' }, true);
  const charge = await enforceForCaller(ctx.caller, { shape, units });
  if (charge.ok) return null;
  const status = charge.response?.status ?? 429;
  const body = (await charge.response?.json().catch(() => null)) as { error?: string } | null;
  return json({ httpStatus: status, error: body?.error ?? 'Quota exceeded.' }, true);
}

const NPI_ARG = z.string().regex(/^\d{10}$/).describe('10-digit NPI');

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
 * openWorldHint is true where a call can read a service outside AINPI, whether
 * the tool calls it or AINPI's own search route does: verify_roster and
 * check_exclusions read the live NPPES registry; lookup_npi,
 * find_clinical_endpoints and get_record_issues read the profile, built from
 * the live CMS and NPPES APIs; search_practitioners reads the live CMS API;
 * check_payer_directory_listing four payer directories; and
 * get_endpoint_capabilities the endpoint itself. A tool registered without an
 * entry here fails at startup, so a new tool cannot ship unannotated.
 */
export const TOOL_ANNOTATIONS: Record<string, Annotations> = {
  list_findings: { title: 'List AINPI findings', readOnlyHint: true, openWorldHint: false },
  get_finding: { title: 'Read an AINPI finding', readOnlyHint: true, openWorldHint: false },
  get_state_audit: { title: 'Read a state audit slice', readOnlyHint: true, openWorldHint: false },
  check_npi_cohort: { title: 'Check the high-risk cohort for an NPI', readOnlyHint: true, openWorldHint: false },
  lookup_npi: { title: 'Look up a provider by NPI', readOnlyHint: true, openWorldHint: true },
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
  search_practitioners: { title: 'Search individual providers', readOnlyHint: true, openWorldHint: true },
  check_exclusions: { title: 'Look up NPIs in the federal exclusion lists', readOnlyHint: true, openWorldHint: true },
  find_clinical_endpoints: { title: 'List FHIR endpoints and Direct addresses for an NPI', readOnlyHint: true, openWorldHint: true },
  get_endpoint_capabilities: { title: 'Read a FHIR endpoint\'s capabilities', readOnlyHint: true, openWorldHint: true },
  get_record_issues: { title: 'List what needs attention on an NPI\'s record', readOnlyHint: true, openWorldHint: true },
  check_payer_directory_listing: { title: 'Search payer provider directories for an NPI', readOnlyHint: true, openWorldHint: true },
  check_medicare_enrollment: { title: 'Read six CMS public files on Medicare enrollment and NPPES for an NPI', readOnlyHint: true, openWorldHint: false },
};

/**
 * Every tool is registered with its annotations from TOOL_ANNOTATIONS. A
 * tool name with no entry throws while the server is built, so a new tool
 * cannot ship unannotated.
 */
function annotationsFor(name: string): Annotations {
  const a = TOOL_ANNOTATIONS[name];
  if (!a) throw new Error(`MCP tool "${name}" has no entry in TOOL_ANNOTATIONS`);
  return a;
}

/** Served only where a working-group key can reach them: see buildMcpHandler. */
export const SANDBOX_TOOLS = ['report_interaction', 'get_interaction_report'] as const;

export interface McpHandlerOptions {
  /**
   * Register the two endpoint-feedback sandbox tools (SANDBOX_TOOLS). They
   * answer only an API key issued to an NPD MCP working-group participant,
   * and working-group members connect to /api/mcp with that key. Default
   * true; /api/account/mcp passes false, so a signed-in user who is not in
   * the group is never offered a tool that would refuse them.
   */
  sandboxTools?: boolean;
}

/**
 * The MCP handler. mcp-handler 2 does not read the request path, so each
 * route that mounts it (/api/mcp, /api/account/mcp) is the endpoint.
 */
export function buildMcpHandler({ sandboxTools = true }: McpHandlerOptions = {}) {
  return createMcpHandler(
  (server) => {
    server.registerTool(
      'list_findings',
      {
        description:
          'List every AINPI finding: slug, title, hypothesis numbers, and publication status. ' +
          'Use get_finding with a slug for the measured numbers.',
        inputSchema: {},
        title: annotationsFor('list_findings').title,
        annotations: annotationsFor('list_findings'),
      },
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

    server.registerTool(
      'get_finding',
      {
        description:
          'Read a published AINPI finding: headline, numerator/denominator, chart data, and ' +
          'methodology notes. Slugs come from list_findings.',
        inputSchema: { slug: z.string().describe('Finding slug, e.g. "endpoint-liveness"') },
        title: annotationsFor('get_finding').title,
        annotations: annotationsFor('get_finding'),
      },
      async ({ slug }) => {
        if (!allSlugs().includes(slug)) {
          return text(
            `Unknown slug "${slug}". Valid slugs: ${allSlugs().join(', ')}`,
          );
        }
        const f = FINDINGS.find((x) => x.slug === slug);
        const res = await fetch(`${BASE}/api/v1/findings/${slug}.json`, { headers: { accept: 'application/json' } });
        // Only a missing file for a finding not marked published means there is
        // no result yet. Any other failure is a tool error, never "pre-registered".
        if (res.status === 404 && f?.status !== 'published') {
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
        if (!res.ok) throw new Error(`Finding "${slug}" could not be read: the published file returned ${res.status}. Retry later.`);
        return text(JSON.stringify(await res.json(), null, 1));
      },
    );

    server.registerTool(
      'get_state_audit',
      {
        description:
          'Read the state-scoped audit slice for a US state: denominators, state-vs-national ' +
          'finding rates, and sample NPIs with primary-source verify URLs.',
        inputSchema: { state: z.string().length(2).describe('Two-letter state code, e.g. "VA"') },
        title: annotationsFor('get_state_audit').title,
        annotations: annotationsFor('get_state_audit'),
      },
      async ({ state }) => {
        // allStateCodes() and the published file names are lowercase.
        const code = state.toLowerCase();
        if (!allStateCodes().includes(code)) {
          return text(`Unknown state "${state}". Use a two-letter US state code or DC.`);
        }
        const data = await fetchJson(`${BASE}/api/v1/states/${code}.json`);
        return text(JSON.stringify(data, null, 1));
      },
    );

    server.registerTool(
      'check_npi_cohort',
      {
        description:
          'Check whether an NPI appears in the AINPI high-risk cohort (federal exclusion and ' +
          'registry cross-checks) and return its signals, dates, and report-card URL. ' +
          DISCLAIMER,
        inputSchema: { npi: z.string().regex(/^\d{10}$/).describe('10-digit NPI') },
        title: annotationsFor('check_npi_cohort').title,
        annotations: annotationsFor('check_npi_cohort'),
      },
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

    server.registerTool(
      'lookup_npi',
      {
        description:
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
        inputSchema: { npi: z.string().regex(/^\d{10}$/).describe('10-digit NPI') },
        title: annotationsFor('lookup_npi').title,
        annotations: annotationsFor('lookup_npi'),
      },
      async ({ npi }) => {
        // Same message /api/npd/search returns for an NPI not in the sources.
        const { profile } = await profileForTool(npi);
        if (!profile) return text(JSON.stringify({ npi, found: false, message: PROVIDER_NOT_FOUND_MESSAGE }, null, 1));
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

    server.registerTool(
      'lookup_organization',
      {
        description:
          'Find the FHIR endpoints attributed to an organization NPI, with the organization ' +
          'name(s), state and EHR vendor. Two sources, labelled per endpoint: "ndh" is the ' +
          'NDH Endpoint resource naming this organization as its managingOrganization (CMS ' +
          'data); "vendor_file" is an EHR vendor\'s own published endpoint list naming it, ' +
          'which is the vendor\'s claim and not CMS data. Each vendor_file claim carries ' +
          'npis_on_url, how many NPIs the vendor lists beside that URL; above 10 ' +
          '(practice_wide_list: true) it is a practice-wide or brand-wide list, so the URL ' +
          'is not shown to serve this organization in particular. An NPI in neither source returns ' +
          'an explicit not-found result. Reads two published CSVs; no live database query.',
        inputSchema: { npi: z.string().regex(/^\d{10}$/).describe('10-digit organization NPI') },
        title: annotationsFor('lookup_organization').title,
        annotations: annotationsFor('lookup_organization'),
      },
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

    server.registerTool(
      'search_organizations',
      {
        description:
          'Find organizations in the NDH bulk export by name, optionally within one state. ' +
          'Returns NPI, name, type, state and city for up to 20 matches; pass an NPI to ' +
          'lookup_organization for its endpoints. Wraps the public /api/npd/search route.',
        inputSchema: {
          name: z.string().min(3).max(100).describe('Part of the organization name, e.g. "Geisinger"'),
          state: z.string().length(2).optional().describe('Two-letter state code, e.g. "PA"'),
        },
        title: annotationsFor('search_organizations').title,
        annotations: annotationsFor('search_organizations'),
      },
      async ({ name, state }) => {
        const qs = new URLSearchParams({ org: name, type: 'organization', limit: '20' });
        if (state) qs.set('state', state.toUpperCase());
        const data = await fetchJsonAsCaller(`${BASE}/api/npd/search?${qs}`);
        return text(JSON.stringify(data, null, 1));
      },
    );

    server.registerTool(
      'verify_roster',
      {
        description:
          'Verify a list of NPIs against the public federal sources in one call: the CMS National ' +
          'Provider Directory (record, active flag, active roles), the live NPPES registry (status, ' +
          'type, primary taxonomy), OIG LEIE and SAM.gov exclusions, and whether a FHIR endpoint is ' +
          'reachable through the NPI\'s organizations. Returns per-NPI results with flags, each ' +
          'source and its date, and primary-source verify URLs, plus a summary. Needs an AINPI API ' +
          'key (a free developer key is at https://ainpi.dev/access); up to 25 NPIs per call on a ' +
          'developer, trial or free key, 200 on partner, 500 on enterprise. Flags are signals, not findings: a source marked ' +
          '"checked: false" was not consulted, and sam_excluded_needs_review means the SAM name ' +
          'did not match NPPES or could not be compared. Medicare enrollment: six CMS public files (order and ' +
          'referring, attending and rendering, opt-out, revalidation, NPPES deactivation, missing digital contact) from ' +
          'AINPI\'s weekly copy, each found, none or not_checked with its date; nppes_deactivated means NPPES returned no ' +
          'record and a current NPPES Deactivated NPI Report lists the NPI. summary.complete covers the directory, NPPES, ' +
          'exclusion and endpoint checks; summary.medicare_enrollment_complete covers the enrollment files.',
        inputSchema: {
          npis: z.array(z.string()).min(1).max(500).describe('10-digit NPIs, practitioners or organizations'),
        },
        title: annotationsFor('verify_roster').title,
        annotations: annotationsFor('verify_roster'),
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

    // The endpoint-feedback sandbox: only a working-group key may call these,
    // so they are left off an endpoint built with sandboxTools: false.
    if (sandboxTools) {
      server.registerTool(
        'report_interaction',
        {
          description:
            'Report how an exchange with another organization went, to the AINPI sandbox of the ' +
            'proposed NPD Endpoint Feedback API (v0.2). This is a test service, not an NPD API: ' +
            'reports are private to the reporting organization and deleted after 90 days. Requires ' +
            'an API key issued to an NPD MCP working group participant (https://ainpi.dev/npd-mcp), ' +
            'sent on the MCP connection as Authorization: Bearer <key>. The reporter is the key\'s ' +
            'organization, never a field in the report. Generate a new UUID v4 reportId per report ' +
            'and reuse it on retry. Never include patient data, secrets, tokens or raw payloads. ' +
            'Issue vocabulary (stage: codes): ' + VOCABULARY_TEXT + '. Code "other" is allowed with ' +
            'any stage and then needs a description.',
          inputSchema: {
            report: z
              .record(z.string(), z.unknown())
              .describe(
                'The report body exactly as POST /api/v1/interaction-reports takes it: schemaVersion "1.0", ' +
                  'reportId, reporterRole, optional counterpartyReference / counterpartyFpi / endpointReference, ' +
                  'interaction {startedAt, endedAt, optional fhirVersion, operation, resourceType, httpMethod, ' +
                  'httpStatus}, outcome, optional rating 1-5, issues[].',
              ),
          },
          title: annotationsFor('report_interaction').title,
          annotations: annotationsFor('report_interaction'),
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

      server.registerTool(
        'get_interaction_report',
        {
          description:
            'Read the receipt of an interaction report your own organization submitted to the AINPI ' +
            'sandbox, by reportId. Another organization\'s report returns not found. Requires the same ' +
            'API key as report_interaction.',
          inputSchema: { reportId: z.string().describe('The UUID v4 reportId you submitted') },
          title: annotationsFor('get_interaction_report').title,
          annotations: annotationsFor('get_interaction_report'),
        },
        async ({ reportId }) => {
          const r = await reporterOrError();
          if ('error' in r) return r.error!;
          return storeResultToTool(await getReport(r.reporter!, reportId, Date.now(), prisma));
        },
      );
    }

    server.registerTool(
      'search_practitioners',
      {
        description:
          'Find individual providers (people, not organizations) by name, specialty, credential, gender ' +
          'and place, the same search as ainpi.dev/npd. Every search needs a state or a ZIP code. ' +
          'Returns up to 50 hits, each with NPI, name, specialty, city, state and a profile URL; pass an ' +
          'NPI to lookup_npi for the full record. Each source is found, none or not_checked with its ' +
          'date: the AINPI index built from the CMS National Provider Directory bulk file, the live CMS ' +
          'FHIR API, and the two exclusion lists used to label hits. A search that cannot run returns ' +
          'the reason and a code (needs_place, needs_more, unknown_zip, ...). Wraps the public ' +
          '/api/npd/search route. ' + INDEPENDENT_RESEARCH,
        inputSchema: {
          q: z.string().max(200).optional().describe('Free text: a name, optionally with a specialty or place, e.g. "Smith cardiology Pittsburgh PA"'),
          family: z.string().max(100).optional().describe('Last name'),
          given: z.string().max(100).optional().describe('First name'),
          specialty: z.string().max(100).optional().describe('Specialty name or NUCC taxonomy code'),
          credential: z.string().max(20).optional().describe('Credential, e.g. "MD", "NP"'),
          gender: z.enum(['female', 'male']).optional(),
          city: z.string().max(100).optional(),
          state: z.string().length(2).optional().describe('Two-letter state code'),
          zip: z.string().regex(/^\d{5}$/).optional().describe('5-digit ZIP code'),
          near_zip: z.string().regex(/^\d{5}$/).optional().describe('Search around this ZIP code'),
          miles: z.number().int().min(1).max(50).optional().describe('Distance from near_zip, 1 to 50 miles (the route default is 10)'),
          new_patients: z.boolean().optional().describe('Only providers whose record says they accept new patients'),
          limit: z.number().int().min(1).max(50).optional(),
        },
        title: annotationsFor('search_practitioners').title,
        annotations: annotationsFor('search_practitioners'),
      },
      async (args) => {
        const npi = npiInSearch(args);
        if (npi) {
          return json({ searched: false, code: 'npi_in_search', message: `For an NPI (${npi}) use lookup_npi, which returns the full record.` }, true);
        }
        const res = await fetchAsCaller(practitionerSearchUrl(args));
        if (res.status === 400) {
          const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
          return json({ searched: false, code: body?.code ?? 'refused', message: body?.error ?? 'The search could not run.' }, true);
        }
        if (res.status === 503) throw new Error('Provider search is unavailable: neither the index nor the live CMS API could be read. Retry later; this is not an empty result.');
        if (!res.ok) throw new Error(`Provider search failed: ${BASE}/api/npd/search returned ${res.status}`);
        const body = (await res.json()) as { type?: string };
        if (body.type !== 'provider_search') {
          return json({ searched: false, code: 'npi_in_search', message: 'The query was read as an NPI. Use lookup_npi for an NPI.' }, true);
        }
        return json(mapPractitionerSearch(body, { now: Date.now(), indexRelease: DIGEST_RELEASES[DIGEST_RELEASES.length - 1] ?? null }));
      },
    );

    server.registerTool(
      'check_exclusions',
      {
        description:
          'Look up up to 25 NPIs in AINPI\'s copies of the OIG LEIE and the SAM.gov exclusions extract. ' +
          'For each NPI and list: found (with the listed date, and for SAM the name on the list and whether ' +
          'it matches NPPES), none, or not_checked with a reason. Each list carries the date of our copy; ' +
          'a copy more than 45 days old, or undated, does not count when it holds no match. Matching is by ' +
          'NPI only and most list entries carry no NPI, so the answer includes links to search both lists ' +
          'by name. A SAM match is needs_review unless its name matches the live NPPES record, read only for ' +
          'NPIs with a SAM match. Costs 1 unit per NPI. ' + INDEPENDENT_RESEARCH,
        inputSchema: { npis: z.array(z.string()).min(1).max(25).describe('10-digit NPIs, individuals or organizations') },
        title: annotationsFor('check_exclusions').title,
        annotations: annotationsFor('check_exclusions'),
      },
      async ({ npis }) => {
        const parsed = parseNpiBatch(npis);
        if (!parsed.ok) return json({ error: parsed.error }, true);
        const refused = await chargeTool('mcp:exclusions', parsed.valid.length + parsed.invalid.length);
        if (refused) return refused;
        const out = await checkExclusions(
          npis,
          {
            getSuppressed: getSuppressedNpis,
            lookup: lookupExclusions,
            fetchNppes: (list) => fetchNppes(list, Date.now() + 8_000),
          },
          Date.now(),
        );
        return 'error' in out ? json(out, true) : json(out);
      },
    );

    server.registerTool(
      'find_clinical_endpoints',
      {
        description:
          'List the FHIR endpoints and Direct secure messaging addresses AINPI attributes to an NPI, from the ' +
          'same profile lookup_npi reads. Each FHIR endpoint has a tier: deterministic (a source names this ' +
          'provider or its organization for the URL) or inferred (the URL comes through a list naming many ' +
          'providers). Direct addresses are messaging addresses, not FHIR endpoints. Each of the two is found, ' +
          'none or not_checked with a reason and a date. get_endpoint_capabilities reads a URL from here only when it is also in AINPI\'s endpoint index. ' +
          INDEPENDENT_RESEARCH,
        inputSchema: { npi: NPI_ARG },
        title: annotationsFor('find_clinical_endpoints').title,
        annotations: annotationsFor('find_clinical_endpoints'),
      },
      async ({ npi }) => {
        const { profile } = await profileForTool(npi);
        if (!profile) return profileNotFound(npi);
        return json(mapClinicalEndpoints(profile));
      },
    );

    server.registerTool(
      'get_record_issues',
      {
        description:
          'List what needs attention on an NPI\'s public record: the rows of the lookup_npi record check where ' +
          'the sources disagree (problem), need a person to look (review), or could not be read (not_checked), ' +
          'each with its sources and dates and where the record is corrected (NPPES, PECOS, CMS, the state ' +
          'board). Rows where the sources agree are left out. status is found when any problem or review row ' +
          'is present, not_checked when only unread rows are, none when nothing needs attention. ' +
          INDEPENDENT_RESEARCH,
        inputSchema: { npi: NPI_ARG },
        title: annotationsFor('get_record_issues').title,
        annotations: annotationsFor('get_record_issues'),
      },
      async ({ npi }) => {
        const { profile } = await profileForTool(npi);
        if (!profile) return profileNotFound(npi);
        return json(mapRecordIssues(profile));
      },
    );

    server.registerTool(
      'get_endpoint_capabilities',
      {
        description:
          'Read what a FHIR endpoint says about itself: FHIR version, software name and version, security ' +
          'services from its CapabilityStatement (<base>/metadata), and its SMART capabilities ' +
          '(<base>/.well-known/smart-configuration). Only for a URL in AINPI\'s endpoint index (the CMS ' +
          'endpoint crosswalk and the EHR vendor endpoint files); any other address is refused without being ' +
          'contacted. Without an AINPI API key you get a kept reading only, or not_checked with reason ' +
          'not_probed; with a key a missing reading is taken live (10 units, 5 second limit). Each part is ' +
          'found, none or not_checked with a reason: a document that answers 404 or 410 is none (the endpoint ' +
          'does not publish it), any other failure is not_checked. A reading is kept for 6 hours (10 minutes ' +
          'when it failed) in the memory of the server instance that took it, so another instance may not ' +
          'have it. ' + INDEPENDENT_RESEARCH,
        inputSchema: {
          url: z.string().max(2048).describe('FHIR base URL, e.g. from lookup_organization or find_clinical_endpoints'),
        },
        title: annotationsFor('get_endpoint_capabilities').title,
        annotations: annotationsFor('get_endpoint_capabilities'),
      },
      async ({ url }) => {
        const base = normalizeUrl(url) ?? '';
        const refusedForm = urlRefusal(base);
        if (refusedForm) {
          return json(capabilitiesNotChecked(base, 'refused_address', `This address is not read (${refusedForm}). Only https FHIR base URLs from AINPI's endpoint index are read.`));
        }
        let known = false;
        let indexRead = true;
        try {
          known = (await loadOrgIndex()).index.knownUrls.has(base);
        } catch {
          indexRead = false;
        }
        if (!known) {
          return indexRead
            ? json(capabilitiesNotChecked(base, 'not_in_index', 'This URL is not in AINPI\'s endpoint index (the CMS endpoint crosswalk and the EHR vendor files), so it is not read.'))
            : json(capabilitiesNotChecked(base, 'index_unavailable', 'AINPI\'s endpoint index could not be read just now, so the URL could not be confirmed and was not read. Retry later.'));
        }
        const kept = capabilityCache.get(base);
        if (kept) return json(mapCapabilities(kept, 'cached'));
        if (!requestCaller.getStore()?.caller.keyId) {
          return json(capabilitiesNotChecked(base, 'not_probed', 'AINPI holds no reading of this endpoint from the last 6 hours. A live read needs an AINPI API key (a free developer key is at https://ainpi.dev/access).'));
        }
        const refused = await chargeTool('mcp:endpoint-probe', 10);
        if (refused) return refused;
        return json(mapCapabilities(await capabilityCache.probe(base), 'live'));
      },
    );

    server.registerTool(
      'check_payer_directory_listing',
      {
        description:
          'Search four payers\' public FHIR provider directories (CMS-9115-F) live for an individual NPI: ' +
          'Humana, UnitedHealthcare (Optum FLEX) and Molina by NPI, Cigna by the NPPES name then filtered on ' +
          'the NPI. Each payer is reported separately as listed, not_listed or not_checked with a reason and ' +
          'the date it was read; a payer error or timeout is not_checked, never not_listed. A listing says a ' +
          'directory holds a record with this NPI, nothing about plans, networks or locations. Organization ' +
          'NPIs are not searched. Costs 10 units for an individual. ' + INDEPENDENT_RESEARCH,
        inputSchema: { npi: NPI_ARG },
        title: annotationsFor('check_payer_directory_listing').title,
        annotations: annotationsFor('check_payer_directory_listing'),
      },
      async ({ npi }) => {
        // The profile gate screens removed and unknown NPIs before any payer is called.
        const { profile } = await profileForTool(npi);
        if (!profile) return profileNotFound(npi);
        if (profile.kind === 'individual') {
          const refused = await chargeTool('mcp:payer-directory', 10);
          if (refused) return refused;
        }
        return json(await checkPayerListings(profile, { query: queryPayer, bases: PAYER_BASES }, Date.now()));
      },
    );

    server.registerTool(
      'check_medicare_enrollment',
      {
        description:
          'Read six CMS public files for one NPI, from AINPI\'s weekly copy of them: Order and Referring ' +
          '(which kinds of orders and referrals Medicare lists the NPI for), FISS Attending and Rendering, ' +
          'Opt Out Affidavits (start, end, whether the clinician may still order and refer, and where the ' +
          'opt-out stood on the list date), the Revalidation Due Date List (each enrollment and its due ' +
          'date), the NPPES Deactivated NPI Report (the deactivation date) and the CMS report of providers ' +
          'with no digital contact information in NPPES. Each file is found, none or not_checked with a ' +
          'reason, the file\'s own date (as_of), its name and URL. A copy past its age limit (30 to 150 ' +
          'days by file), or a read that fails or is late, is not_checked, never none. Read by NPI only. ' +
          'Costs 1 unit. ' + INDEPENDENT_RESEARCH,
        inputSchema: { npi: NPI_ARG },
        title: annotationsFor('check_medicare_enrollment').title,
        annotations: annotationsFor('check_medicare_enrollment'),
      },
      async ({ npi }) => {
        if (!isValidNpi(npi)) return json({ error: `${npi} is not a valid NPI (10 digits with a correct check digit).` }, true);
        // Charged before the removal check, so a removed NPI and an unknown one cost the same.
        const refused = await chargeTool('mcp:enrollment', 1);
        if (refused) return refused;
        return json(await checkMedicareEnrollment(npi, { getSuppressed: getSuppressedNpis, read: lookupEnrollmentBatch }, Date.now()));
      },
    );

  },
  {
    // name stays 'ainpi': clients key saved connections on it.
    serverInfo: { name: 'ainpi', version: MCP_SERVER_VERSION },
    instructions:
      'AINPI: independent measurements of the CMS National Provider Directory. Not affiliated with or ' +
      'endorsed by CMS. Every answer names its source and that source\'s date, and reads found, none ' +
      'found or not checked; not checked is never a clean result. Verify any decision about a named ' +
      'provider against NPPES, the OIG exclusions list and SAM.gov.',
    verboseLogs: false,
    // AINPI sends no server notifications, so a `subscriptions/listen` stream
    // would only hold a function open on a public route. Refuse them.
    maxSubscriptions: 0,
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
 * human notices it looping. Most tools read CDN-served static files (JSON,
 * or CSVs cached in module scope, as `check_npi_cohort` and
 * `lookup_organization` do). The tools that wrap the capped /api/npd/search
 * route (`lookup_npi`, `search_practitioners`, `find_clinical_endpoints`,
 * `get_record_issues`, and the profile read of the payer and endpoint
 * tools) forward the caller's key, so that route charges its own units to
 * the same caller. The tools that reach outside AINPI charge theirs through
 * enforceForCaller inside the tool (`chargeTool`): check_exclusions per NPI,
 * check_payer_directory_listing, a live get_endpoint_capabilities read and
 * check_medicare_enrollment.
 */
/** Also in server.json at the repo root: bump both, because the registry takes each version once. */
export const MCP_SERVER_VERSION = '1.0.0';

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
 * link crawlers send them). mcp-handler 2 serves MCP over POST only and
 * answers GET and DELETE with 405 itself, so 405 with `Allow: POST` is the
 * accurate answer, and it costs no rate limit units and no database call.
 */
export function headNotAllowed(): Response {
  return new Response(null, {
    status: 405,
    headers: { allow: 'POST', 'cache-control': 'no-store' },
  });
}

/**
 * The largest MCP request body accepted, in bytes. The largest legitimate
 * call is report_interaction, whose report may be MAX_BODY_BYTES (256 KiB)
 * inside a JSON-RPC envelope; verify_roster's 500 NPIs are about 7 KB.
 *
 * The MCP SDK has its own 4 MiB limit, but mcp-handler 2.6 parses the body
 * itself with `req.clone().json()` and passes the parsed value on, so the
 * SDK's limit never runs. This one runs first, before the rate limiter and
 * before anything reads the body.
 */
export const MCP_MAX_BODY_BYTES = 1024 * 1024;

function bodyTooLarge(): Response {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `Request body exceeds ${MCP_MAX_BODY_BYTES} bytes` } }),
    { status: 413, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
  );
}

/**
 * Read a POST body up to MCP_MAX_BODY_BYTES and return a request carrying
 * exactly those bytes, or a 413. A declared Content-Length over the limit is
 * refused unread; a body sent without one (chunked) is counted as it streams
 * and refused the moment it passes the limit.
 */
export async function boundedRequest(req: NextRequest): Promise<NextRequest | Response> {
  if (req.method !== 'POST' || !req.body) return req;
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MCP_MAX_BODY_BYTES) return bodyTooLarge();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MCP_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return bodyTooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  return new NextRequest(req.url, { method: 'POST', headers: req.headers, body, signal: req.signal });
}

export async function guarded(
  req: NextRequest,
  run: (r: NextRequest) => Promise<Response> | Response,
  opts: { requireAuth?: boolean } = {},
): Promise<Response> {
  const bounded = await boundedRequest(req);
  if (bounded instanceof Response) return bounded;
  req = bounded;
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

