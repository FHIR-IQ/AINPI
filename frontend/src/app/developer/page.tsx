import type { Metadata } from 'next';
import Link from 'next/link';
import Navbar from '@/components/Navbar';

export const dynamic = 'force-static';

export const metadata: Metadata = {
  title: 'AINPI for developers: API, schemas, examples',
  description:
    'Public AINPI APIs for building on top: stable /api/v1 JSON contract, NPI lookup, cross-source provider search across NDH + NPPES + 4 payer FHIR directories. Apache-2.0, no auth on the static contract, rate limited on the metered routes.',
  alternates: { canonical: '/developer' },
  openGraph: {
    title: 'AINPI for developers',
    description:
      'Stable JSON contract, NPI lookup, cross-source search. Apache-2.0, no auth.',
    url: 'https://ainpi.dev/developer',
    type: 'article',
  },
};

interface Endpoint {
  method: 'GET' | 'POST';
  path: string;
  summary: string;
  /** Stability tier shown next to the path. */
  tier: 'stable' | 'experimental' | 'static';
  exampleCurl?: string;
  /** Optional snippet of the response shape. Kept compact, not full schema. */
  exampleResponse?: string;
  /** Where the type lives in the repo. */
  schemaRef?: string;
}

const STATIC_API: Endpoint[] = [
  {
    method: 'GET',
    path: '/api/v1/stats.json',
    summary: 'Site-wide counters: release date, methodology version, total resources, findings tally.',
    tier: 'static',
    exampleCurl: 'curl -s https://ainpi.dev/api/v1/stats.json | jq',
    exampleResponse: `{
  "release_date": "2026-10-07",
  "generated_at": "2026-12-15T21:46:48+00:00",
  "methodology_version": "0.7.3-draft",
  "commit_sha": "a288c10",
  "counters": {
    "resources_processed": 24761939,
    "npis_checked": 9526462,
    "npis_flagged": 0,
    "endpoints_live_pct": 85.37,
    "findings_published": 35,
    "findings_in_progress": 1,
    "findings_pre_registered": 7
  },
  "counters_as_of": { "endpoints_live_pct": "2026-04-09" }
}`,
    schemaRef: 'frontend/src/lib/api-v1-types.ts:ApiV1Stats',
  },
  {
    method: 'GET',
    path: '/api/v1/findings/<slug>.json',
    summary: 'Per-finding detail: headline, numerator, denominator, chart payload, notes. One file per H-series slug.',
    tier: 'static',
    exampleCurl: 'curl -s https://ainpi.dev/api/v1/findings/endpoint-org-linkage.json | jq',
    exampleResponse: `{
  "slug": "endpoint-org-linkage",
  "title": "Endpoint-to-organization linkage",
  "hypotheses": ["H50"],
  "status": "published",
  "release_date": "2026-10-07",
  "headline": "Of 111,259 FHIR REST endpoints in the 2026-10-07 NDH release, 16,247 (14.6%) resolve to a managing organization. ...",
  "numerator": 16247,
  "denominator": 111259,
  "chart": { ... }
}`,
    schemaRef: 'frontend/src/lib/api-v1-types.ts:ApiV1Finding',
  },
  {
    method: 'GET',
    path: '/api/v1/states/<state>.json',
    summary: 'State-scoped view: VA, PA, OH (and growing). Denominators, state-vs-national findings table, verify-yourself sample NPIs.',
    tier: 'static',
    exampleCurl: 'curl -s https://ainpi.dev/api/v1/states/va.json | jq',
    schemaRef: 'frontend/src/lib/api-v1-types.ts:ApiV1State',
  },
  {
    method: 'GET',
    path: '/api/v1/states/va-cohort-critical.csv',
    summary: 'Federally-excluded VA-resident NPIs (LEIE or SAM, score ≥ 1.5) with per-NPI verification URLs (LEIE / SAM / NPPES).',
    tier: 'static',
    exampleCurl: 'curl -s https://ainpi.dev/api/v1/states/va-cohort-critical.csv',
  },
  {
    method: 'GET',
    path: '/api/v1/findings/endpoint-org-crosswalk.csv',
    summary:
      'Resolved FHIR base URL → organization, for the NDH endpoints that carry a resolvable managing organization. Columns: endpoint_id, base_url, host, status, org_id, org_npi, org_name, org_state. Every row resolves to an org with an NPI, so this doubles as a base-URL-to-NPI lookup. Covers 16,247 of 111,259 FHIR REST endpoints (14.6%) at the 2026-10-07 release; the rest have no owner in the directory (H50), and H51 shows public vendor files can name most of them. Direct Trust addresses are excluded, being messaging addresses rather than callable base URLs.',
    tier: 'static',
    exampleCurl:
      'curl -s https://ainpi.dev/api/v1/findings/endpoint-org-crosswalk.csv | head -5',
  },
  {
    method: 'GET',
    path: '/api/v1/manifest.json',
    summary: 'Discovery manifest: every published finding URL + state slice URL + schema reference. The list AI agents and crawlers should poll.',
    tier: 'static',
    exampleCurl: 'curl -s https://ainpi.dev/api/v1/manifest.json | jq',
  },
];

const LIVE_API: Endpoint[] = [
  {
    method: 'GET',
    path: '/api/npd/search?npi=<10-digit>',
    summary: 'Provider profile by NPI, the same record the /provider/<NPI> page shows: the live CMS directory record (or the newest archived release), NPPES, OIG LEIE and SAM exclusions, Medicare clinician file, endpoints, and a record check with one row per fact. Every source is found, not found, or not checked; a not-checked source never reads as a clean result. exclusions.sources gives each list its own date (as_of, the date of our copy, or null) and current, which is false when that copy is more than 45 days old or has no date: no hit then means not checked, while a hit is still a hit. exclusions.generated_at is when the index was built, not the date of a list. Lists are matched by NPI only, and most of their entries carry no NPI, so also search both by name. In record_check, a source carries as_of, its own date or null; the Medicare clinician file has joined_to instead, the CMS release it was joined to. For a person, cms.roles_read and cms.locations_read are whole, part or unread, so an empty list next to unread is not an answer. direct_addresses lists the Direct (secure messaging) addresses on the CMS record, apart from endpoints, which holds FHIR URLs. nppes carries every address, taxonomy and license number NPPES lists, and for an organization its other names and its parent\'s name. parity_gaps names each field that CMS\'s own page shows and the profile page does not, with the reason. For an organization, cms.staff (people with a role there) carries checked, complete, total and items: checked false means the list could not be read, and when complete is false, items holds some of them (at most the first 50 people) and total is the number CMS states (roles, not people) or null. CMS\'s raw FHIR records (the record itself, and for a person its roles, organizations, locations and endpoints; for an organization its locations) are counted, not returned: cms.raw_records is "omitted" and each list gives its count (roles_omitted, organizations_omitted, locations_omitted, endpoints_omitted; for an organization cms.locations.items_omitted), so an omitted list never reads as empty. Add include=cms with an API key to get them, charged one unit per started 256 KB; without a key include=cms is a 401. The same records are on CMS\'s own API. For whole lists of a large organization, read the release archive (/databricks). An invalid NPI returns 400; an NPI that is removed or found in no source returns 200 with data null.',
    tier: 'experimental',
    exampleCurl: 'curl -s "https://ainpi.dev/api/npd/search?npi=1234567893" | jq',
    exampleResponse: `{
  "type": "provider_profile",
  "data": {
    "npi": "1234567893",
    "kind": "individual",
    "record_source": { "kind": "live", "fetched_at": "2026-12-15T12:00:00.000Z" },
    "cms": { ... }, "nppes": { ... }, "digest": { ... },
    "exclusions": {
      "checked": true, "hits": [], "generated_at": "...", // hits: source, date, excl_type, sam_first, sam_last, sam_agency, sam_name
      "sources": { "leie": { "as_of": "2026-12-15", "current": true }, "sam": { "as_of": "2026-04-30", "current": false } }
    },
    "history": { "releases": [...], "first_seen": "...", "entries": [...], "absent_from": [...] },
    "record_check": { "kind": "individual", "rows": [{ "fact": "identity", "verdict": "ok", "summary": "...", "sources": [...] }], "checked_at": "..." },
    "endpoints": [{ "url": "...", "source": "ndh", "tier": "deterministic" }],
    "direct_addresses": [{ "address": "...", "organization": "...", "organization_npi": "...", "active": true }]
  }
}
// Not found (also what a removed NPI returns): { "type": "provider_profile", "data": null, "status": "not_found", "message": "..." }`,
  },
  {
    method: 'GET',
    path: '/api/npd/search?family=<name>&state=<XX>',
    summary:
      'Provider search: people and organizations, one row per NPI. Use q for one box of text ("Jane Doe PA", "Doe, Jane", a ZIP code, or an NPI, which returns the profile above), or the fields family, given, gender, specialty (words or a NUCC code), credential, city, state, zip, exact, new_patients, near_zip with miles (1 to 50, default 10), type (individual, organization or all) and limit (1 to 50 of each kind, default 25). Every search needs a state or a ZIP code. A place is matched on one address per provider, so someone listed in two states may be found in only one. The index and the live directory are each checked, not_checked or not_used; when neither could be read the answer is 503, not an empty list. sources.exclusions gives OIG LEIE and SAM apart, each with the date of our copy: old_copy means it is more than 45 days old or has no date, so a result with no label has not been cleared against it. A LEIE hit is labelled on the NPI alone. A SAM hit is labelled only when the SAM name also matches; a SAM entry under another name is not labelled in search and reads as review in the profile. A search that cannot run returns 400 with a sentence and a code.',
    tier: 'experimental',
    exampleCurl: 'curl -s "https://ainpi.dev/api/npd/search?family=smith&state=VA" | jq',
    exampleResponse: `{
  "type": "provider_search",
  "query": { "type": "individual", "family": "smith", "state": "VA", "limit": 25 },
  "total_results": 25,
  "hits": [{
    "npi": "...", "kind": "individual", "display_name": "...", "specialty": "...",
    "city": "...", "state": "VA", "new_patients": null,
    "badges": [], // "excluded", "not_in_current_cms_file"
    "source": "cms_live", // or "index"
    "profile_url": "/provider/...", "active": true, "credentials": [], "approx_miles": null,
    "matched_other_name": false, // true: the record lists the searched name, but not as its current name
    "excluded_by": [] // "leie", "sam" (name matches), "sam_review" (SAM entry under another name)
  }],
  "truncated": { "individual": true, "organization": false },
  "sources": { "cms_live": "checked", "index": "checked", 
    "exclusions": { "leie": { "status": "checked", "as_of": "2026-12-15" }, "sam": { "status": "old_copy", "as_of": "2026-04-30" } } },
  "notes": ["..."]
}
// total_results counts the hits returned, not every match. "truncated" says when there are more.`,
  },
  {
    method: 'POST',
    path: '/api/provider-search',
    summary: 'Cross-source merged search across NDH (BigQuery) + NPPES + Humana + Cigna + UnitedHealthcare + Molina. Returns a normalized payload with per-source response times and disagreement points.',
    tier: 'stable',
    exampleCurl: `curl -sX POST https://ainpi.dev/api/provider-search \\
  -H "Content-Type: application/json" \\
  -d '{"npi":"1234567893"}' | jq`,
    exampleResponse: `{
  "ok": true,
  "summary": { "sourcesQueried": 6, "matched": 2, "totalMs": 2562 },
  "results": [
    { "sourceId": "ndh", "category": "directory", "matchCount": 1, "practitioners": [...] },
    { "sourceId": "nppes", "category": "authoritative", ... }
  ]
}`,
  },
  {
    method: 'GET',
    path: '/api/npd/data-quality?view=<summary|states|specialties|endpoints>',
    summary: 'Pre-aggregated data quality breakdown sourced from Supabase (synced from BigQuery weekly).',
    tier: 'stable',
    exampleCurl:
      'curl -s "https://ainpi.dev/api/npd/data-quality?view=summary" | jq',
  },
  {
    method: 'GET',
    path: '/api/npd/validation',
    summary: 'Live BigQuery row counts for the current release against the counts recorded when it was loaded (change since load, not a check against CMS files). Reports per-resource expected/actual/delta + completeness.',
    tier: 'stable',
    exampleCurl: 'curl -s https://ainpi.dev/api/npd/validation | jq',
  },
];

const SDKS = [
  {
    name: 'Python',
    code: `import requests
stats = requests.get("https://ainpi.dev/api/v1/stats.json").json()
print(stats["counters"]["resources_processed"], "resources at", stats["release_date"])

# Lookup an NPI
r = requests.get("https://ainpi.dev/api/npd/search", params={"npi": "1234567893"})
data = r.json()["data"]  # None when no source holds the NPI
if data:
    print([(row["fact"], row["verdict"]) for row in data["record_check"]["rows"]])`,
  },
  {
    name: 'TypeScript / Node',
    code: `import type { ApiV1Stats } from "@ainpi/types"; // optional, vendored from the repo

const stats: ApiV1Stats = await fetch("https://ainpi.dev/api/v1/stats.json").then(r => r.json());
console.log(stats.counters.resources_processed, "resources");

// Cross-source merged search
const res = await fetch("https://ainpi.dev/api/provider-search", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ npi: "1234567893" }),
});`,
  },
  {
    name: 'Anthropic Claude tool / function-call',
    code: `// Define ainpi_lookup_npi as a Claude tool. The model returns provenance-rich
// answers without confabulating.
const tools = [{
  name: "ainpi_lookup_npi",
  description: "Look up a 10-digit NPI in the AINPI cross-source merged registry.",
  input_schema: {
    type: "object",
    properties: { npi: { type: "string", pattern: "^\\\\d{10}$" } },
    required: ["npi"],
  },
}];

// Tool handler:
async function handle(npi: string) {
  const r = await fetch("https://ainpi.dev/api/provider-search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ npi }),
  });
  return await r.json();
}`,
  },
];

/**
 * The tools registered in src/lib/mcp-server.ts, grouped. tests/api/openapi.test.ts
 * checks the spec's tool list against the registrations; keep this table in step.
 */
const MCP_TOOL_GROUPS: { group: string; tools: { name: string; does: string; units: string }[] }[] = [
  {
    group: 'Findings and audits',
    tools: [
      { name: 'list_findings', does: 'Every finding: slug, title, hypothesis numbers, status.', units: 'none' },
      { name: 'get_finding', does: 'One published finding: headline, numerator, denominator, chart data, notes.', units: 'none' },
      { name: 'get_state_audit', does: 'The audit slice for one state: denominators and state-against-national figures.', units: 'none' },
      { name: 'check_npi_cohort', does: 'Whether an NPI is in the high-risk cohort, with its signals and dates.', units: 'none' },
    ],
  },
  {
    group: 'Providers and organizations',
    tools: [
      { name: 'lookup_npi', does: 'The profile /provider/<NPI> shows: record check rows, sources with dates, endpoints.', units: '1' },
      { name: 'search_practitioners', does: 'People by name, specialty, credential, gender and place; up to 50 hits.', units: '18, or 28 with a distance' },
      { name: 'search_organizations', does: 'Organizations in the NDH export by name, optionally in one state; up to 20.', units: '10' },
      { name: 'lookup_organization', does: 'FHIR endpoints attributed to an organization NPI, from the NDH or a vendor file.', units: 'none' },
      { name: 'get_record_issues', does: 'What needs attention on an NPI\u2019s public record, and where to correct it.', units: '1' },
    ],
  },
  {
    group: 'Endpoints and payers',
    tools: [
      { name: 'find_clinical_endpoints', does: 'FHIR endpoints and Direct secure messaging addresses for an NPI.', units: '1' },
      { name: 'get_endpoint_capabilities', does: 'FHIR version, software and SMART capabilities of an endpoint in AINPI\u2019s index. Live reads need a key.', units: '10 for a live read' },
      { name: 'check_payer_directory_listing', does: 'Whether four payers\u2019 public FHIR provider directories list an individual NPI, each reported apart.', units: '10' },
    ],
  },
  {
    group: 'Medicare enrollment and exclusions',
    tools: [
      { name: 'check_medicare_enrollment', does: 'Six CMS public files for one NPI: order and referring, attending and rendering, opt-out, revalidation, NPPES deactivation, missing digital contact. Each with its own date.', units: '1' },
      { name: 'check_exclusions', does: 'Up to 25 NPIs against AINPI\u2019s copies of the OIG LEIE and SAM lists, each list with its date.', units: '1 per NPI' },
    ],
  },
  {
    group: 'Roster',
    tools: [
      { name: 'verify_roster', does: 'A list of NPIs against the NDH, live NPPES, exclusions, endpoints and Medicare enrollment files. API key required.', units: '5 plus 2 per NPI' },
    ],
  },
  {
    group: 'Endpoint feedback sandbox',
    tools: [
      { name: 'report_interaction', does: 'File a report to the AINPI sandbox of the proposed NPD Endpoint Feedback API v0.2. Working-group key required.', units: 'none' },
      { name: 'get_interaction_report', does: 'Read the receipt of a report your organization filed. Working-group key required.', units: 'none' },
    ],
  },
];

function EndpointCard({ ep }: { ep: Endpoint }) {
  const tierColor =
    ep.tier === 'static'
      ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
      : ep.tier === 'stable'
        ? 'bg-blue-100 text-blue-800 border-blue-200'
        : 'bg-amber-100 text-amber-800 border-amber-200';

  return (
    <div className="bg-white border rounded-lg p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <span className="font-mono text-xs font-bold uppercase rounded bg-gray-900 text-white px-2 py-1">
          {ep.method}
        </span>
        <code className="font-mono text-sm sm:text-base text-gray-900 break-all">
          {ep.path}
        </code>
        <span
          className={`ml-auto text-[10px] uppercase tracking-wider font-semibold rounded-full border px-2.5 py-0.5 ${tierColor}`}
        >
          {ep.tier}
        </span>
      </div>
      <p className="text-sm text-gray-700 mb-3">{ep.summary}</p>
      {ep.exampleCurl && (
        <pre className="text-[12px] sm:text-xs bg-gray-900 text-gray-100 rounded p-3 overflow-x-auto mb-3">
          <code>{ep.exampleCurl}</code>
        </pre>
      )}
      {ep.exampleResponse && (
        <details className="text-xs">
          <summary className="cursor-pointer text-gray-600 hover:text-gray-900 mb-2">
            Example response
          </summary>
          <pre className="text-[12px] bg-gray-50 border rounded p-3 overflow-x-auto text-gray-800">
            <code>{ep.exampleResponse}</code>
          </pre>
        </details>
      )}
      {ep.schemaRef && (
        <p className="text-xs text-gray-500 mt-3">
          Schema:{' '}
          <a
            className="font-mono text-primary-600 hover:underline"
            href={`https://github.com/FHIR-IQ/AINPI/blob/main/${ep.schemaRef.split(':')[0]}`}
          >
            {ep.schemaRef}
          </a>
        </p>
      )}
    </div>
  );
}

export default function DeveloperPage() {
  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <header className="mb-12">
          <p className="text-xs uppercase tracking-widest text-primary-600 font-mono mb-3">
            Build on AINPI
          </p>
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-gray-900 mb-4">
            AINPI for developers
          </h1>
          <p className="text-lg text-gray-700 max-w-3xl">
            Every number on this site is reachable as JSON. Apache-2.0, no auth on the static files, rate limits on the metered routes.
            The static <code className="font-mono text-sm">/api/v1/*</code> tier is the stable
            contract: breaking changes bump to <code className="font-mono text-sm">/api/v2/</code>{' '}
            and never change shape in place. Live <code className="font-mono text-sm">/api/npd/*</code>{' '}
            and <code className="font-mono text-sm">/api/provider-search</code> are read-only against
            BigQuery + payer FHIR endpoints.
          </p>
          <ul className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-sm list-none p-0 m-0">
            <li>
              <Link href="/developer/guide" className="font-semibold text-primary-600 hover:underline">
                Guide to the CMS directory
              </Link>
            </li>
            <li>
              <Link href="/developer/api" className="font-semibold text-primary-600 hover:underline">
                API reference
              </Link>{' '}
              <span className="text-gray-500">every route, its parameters, auth, units and errors</span>
            </li>
            <li>
              <a href="/api/v1/openapi.json" className="font-mono text-primary-600 hover:underline">
                openapi.json
              </a>{' '}
              <span className="text-gray-500">OpenAPI 3.1</span>
            </li>
            <li>
              <Link href="/changelog" className="text-primary-600 hover:underline">
                Changelog
              </Link>
            </li>
            <li>
              <a href="#mcp" className="text-primary-600 hover:underline">
                Connect the MCP server
              </a>
            </li>
          </ul>
        </header>

        {/* Quick start */}
        <section className="mb-14">
          <h2 className="text-xl font-semibold text-gray-900 mb-4">Quick start</h2>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 mb-6">
            <a
              href="/api/v1/stats.json"
              className="block bg-white border rounded-lg p-5 hover:border-primary-400 transition"
            >
              <p className="font-mono text-xs text-primary-600 mb-1">/api/v1/stats.json</p>
              <p className="text-sm text-gray-700">Site-wide counters. Stable across releases.</p>
            </a>
            <a
              href="/api/v1/manifest.json"
              className="block bg-white border rounded-lg p-5 hover:border-primary-400 transition"
            >
              <p className="font-mono text-xs text-primary-600 mb-1">/api/v1/manifest.json</p>
              <p className="text-sm text-gray-700">Discovery: every finding + state slice URL.</p>
            </a>
            <a
              href="https://github.com/FHIR-IQ/AINPI/blob/main/frontend/src/lib/api-v1-types.ts"
              className="block bg-white border rounded-lg p-5 hover:border-primary-400 transition"
            >
              <p className="font-mono text-xs text-primary-600 mb-1">api-v1-types.ts</p>
              <p className="text-sm text-gray-700">TypeScript schema. Vendor or import.</p>
            </a>
          </div>
        </section>

        {/* Static contract */}
        <section className="mb-14">
          <div className="flex items-baseline justify-between mb-4">
            <h2 className="text-xl font-semibold text-gray-900">
              Static contract: <code className="font-mono text-base">/api/v1/*</code>
            </h2>
            <span className="text-xs uppercase tracking-wider text-emerald-700 font-semibold">
              stable
            </span>
          </div>
          <p className="text-sm text-gray-600 mb-4">
            Pre-rendered JSON files. Cache as long as you like. Refreshed weekly via the GitHub Actions
            cron and on every NDH release.
          </p>
          <div className="grid grid-cols-1 gap-3">
            {STATIC_API.map((ep) => (
              <EndpointCard key={ep.path} ep={ep} />
            ))}
          </div>
          <div className="mt-4 border border-gray-200 bg-white p-4 text-xs text-gray-700">
            <p className="mb-2 font-semibold text-gray-900">
              Connectivity ledger: five keys narrowed on 2026-10-16 (FHI-73)
            </p>
            <p className="mb-2">
              In <code className="font-mono">/api/v1/states/&lt;state&gt;-connectivity.json</code>{' '}
              these keys kept their names and lost the matches made through a vendor NPI on a
              URL listing more than 10 NPIs (a practice-wide or brand-wide list), which now count
              as the inferred <code className="font-mono">vendor-npi-list</code> tier. Values are
              not comparable with files written before that date. The payload states the same
              thing in <code className="font-mono">field_notes</code>.
            </p>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                <code className="font-mono">summary.organizations_with_endpoint</code>: NDH or
                vendor NPI on a URL listing 10 or fewer. List matches are in{' '}
                <code className="font-mono">organizations_with_endpoint_via_vendor_npi_list</code>.
              </li>
              <li>
                <code className="font-mono">confidence.yellow</code>: vendor NPI on a URL listing
                10 or fewer. List matches are{' '}
                <code className="font-mono">confidence.vendor_list</code>.
              </li>
              <li>
                <code className="font-mono">systems.rows[].endpoint_count_deterministic</code>:
                endpoints reached through the NDH or a vendor NPI on a URL listing 10 or fewer.
              </li>
              <li>
                <code className="font-mono">systems.systems_reaching_an_endpoint_deterministic</code>:
                systems with at least one such endpoint.
              </li>
              <li>
                <code className="font-mono">graph.nodes[].connected_deterministic</code>: false
                for a system reached only through a vendor NPI list, alias, name or brand match,
                or CMS enrollment.
              </li>
            </ul>
            <p className="mt-2">
              Tier order, strongest first: ndh, vendor-npi, alias, vendor-npi-list, name-state,
              brand-state, cms-enrollment-own-endpoint. A curated alias outranks a practice-wide
              list. <code className="font-mono">organizations_top[]</code> now also carries H53
              tiers, with <code className="font-mono">endpoint_inferred</code> and{' '}
              <code className="font-mono">npis_on_url</code>.
            </p>
          </div>
        </section>

        {/* Live API */}
        <section className="mb-14">
          <div className="flex items-baseline justify-between mb-4">
            <h2 className="text-xl font-semibold text-gray-900">
              Live API: <code className="font-mono text-base">/api/npd/*</code> +{' '}
              <code className="font-mono text-base">/api/provider-search</code>
            </h2>
            <span className="text-xs uppercase tracking-wider text-blue-700 font-semibold">
              live, no stability promise
            </span>
          </div>
          <p className="text-sm text-gray-600 mb-4">
            Per-request reads against BigQuery (NDH) + NPPES + 4 payer FHIR directories. Median
            latency ~400ms; tail latency depends on which payers respond. A key is optional and
            raises the{' '}
            <a href="#rate-limits" className="text-primary-600 hover:underline">
              rate limit
            </a>
            . Full parameters and error codes are in the{' '}
            <Link href="/developer/api" className="text-primary-600 hover:underline">
              API reference
            </Link>
            .
          </p>
          <p className="text-sm text-gray-600 mb-4">
            <strong>2026-12-15:</strong> the response of{' '}
            <code className="font-mono text-xs">/api/npd/search?npi=</code> changed shape. It now
            returns the provider profile described below and no longer returns the earlier{' '}
            <code className="font-mono text-xs">practitioner</code>, <code className="font-mono text-xs">roles</code>,{' '}
            <code className="font-mono text-xs">specialties</code>, <code className="font-mono text-xs">source</code> and{' '}
            <code className="font-mono text-xs">release_date</code> fields. These live routes carry no
            stability promise, unlike <code className="font-mono text-xs">/api/v1/*</code>; read the
            shape from a live call and expect it to change.
          </p>
          <p className="text-sm text-gray-600 mb-4">
            <strong>2026-12-15:</strong> name, place and specialty searches on{' '}
            <code className="font-mono text-xs">/api/npd/search</code> also changed shape. They now
            return <code className="font-mono text-xs">provider_search</code> with one list of{' '}
            <code className="font-mono text-xs">hits</code>, and no longer return{' '}
            <code className="font-mono text-xs">data.practitioners</code> and{' '}
            <code className="font-mono text-xs">data.organizations</code>. A name without a state or a
            ZIP code is now refused. Searches with{' '}
            <code className="font-mono text-xs">org=</code>,{' '}
            <code className="font-mono text-xs">type=location</code> or{' '}
            <code className="font-mono text-xs">type=endpoint</code>, and{' '}
            <code className="font-mono text-xs">npi=</code> with a type, keep the earlier shape, but a search
            with <code className="font-mono text-xs">org=</code> now always returns an empty{' '}
            <code className="font-mono text-xs">data.practitioners</code> and{' '}
            <code className="font-mono text-xs">data.locations</code>: they used to list people and
            places in the same state, whether or not they had a tie to the organization. Its{' '}
            <code className="font-mono text-xs">data.organizations</code> rows no longer carry{' '}
            <code className="font-mono text-xs">part_of_ref</code>, the parent organization, and it
            matches the organization name only. It also used to check aliases, but no organization in
            the 2026-10-07 file has one. The same lack of a stability promise applies.
          </p>
          <div className="grid grid-cols-1 gap-3">
            {LIVE_API.map((ep) => (
              <EndpointCard key={ep.path} ep={ep} />
            ))}
          </div>
        </section>

        {/* SDK snippets */}
        <section className="mb-14">
          <h2 className="text-xl font-semibold text-gray-900 mb-4">Code samples</h2>
          <div className="grid grid-cols-1 gap-4">
            {SDKS.map((s) => (
              <div key={s.name} className="bg-white border rounded-lg p-5">
                <p className="font-semibold text-gray-900 mb-3">{s.name}</p>
                <pre className="text-[12px] sm:text-xs bg-gray-900 text-gray-100 rounded p-4 overflow-x-auto">
                  <code>{s.code}</code>
                </pre>
              </div>
            ))}
          </div>
        </section>

        {/* AI agent / MCP */}
        <section className="mb-14 bg-white border rounded-lg p-6">
          <p className="text-xs uppercase tracking-widest font-mono text-primary-600 mb-2">
            For AI labs · MCP / function-calling
          </p>
          <h2 className="text-xl font-semibold text-gray-900 mb-3">
            Wire AINPI into Claude / ChatGPT as a grounded provider-data tool
          </h2>
          <p className="text-sm text-gray-700 mb-4 max-w-3xl">
            Every answer names its sources and their dates (release date, methodology version,
            commit SHA, the source of each fact), so a model can say where a fact came from and
            when a source was not checked, for questions such as &quot;is this provider listed,
            active, or federally excluded?&quot;
          </p>
          <div id="mcp" className="border-t border-gray-300 pt-5 mb-6 scroll-mt-20">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Connect the MCP server</h3>
            <p className="text-sm text-gray-700 mb-3 max-w-3xl">
              AINPI runs a remote MCP server at{' '}
              <code className="font-mono text-xs">https://ainpi.dev/api/mcp</code>. It uses the
              streamable HTTP transport and needs no sign-in. To add it to Claude Code:
            </p>
            <pre className="text-xs bg-gray-900 text-gray-100 p-3 overflow-x-auto mb-3">
              <code>claude mcp add --transport http ainpi https://ainpi.dev/api/mcp</code>
            </pre>
            <p className="text-sm text-gray-700 mb-3 max-w-3xl">
              Any other MCP client takes the same URL. To use your own quota instead of the shared
              anonymous one, send an AINPI API key as a header (a{' '}
              <Link href="/access" className="text-primary-600 hover:underline">
                developer key
              </Link>{' '}
              is free). An unrecognised or revoked key gets <code className="font-mono text-xs">401</code>,
              never an anonymous answer.
            </p>
            <pre className="text-xs bg-gray-900 text-gray-100 p-3 overflow-x-auto mb-3">
              <code>{'claude mcp add --transport http ainpi https://ainpi.dev/api/mcp \\\n  --header "Authorization: Bearer $AINPI_KEY"'}</code>
            </pre>
            <p className="text-sm text-gray-700 mb-3 max-w-3xl">
              <strong>Signed-in endpoint.</strong> For clients that connect through OAuth, such as a
              custom connector in Claude or ChatGPT, use{' '}
              <code className="font-mono text-xs">https://ainpi.dev/api/account/mcp</code>. The
              client registers itself or names its metadata document, sends you to{' '}
              <code className="font-mono text-xs">/oauth/authorize</code>, and you paste an AINPI API
              key there. OAuth 2.1 with PKCE and either dynamic client registration or a client ID metadata document (an https URL as client_id); metadata at{' '}
              <code className="font-mono text-xs">/.well-known/oauth-authorization-server</code>. A
              client that names a metadata document is a public client: a token request from it that
              carries a non-empty client secret (as client_secret or in a Basic header) or a client
              assertion is refused with invalid_client. The
              client gets a 1-hour access token and a 30-day refresh token that rotates on use. To
              revoke access, revoke the key: every token issued for it stops working. This endpoint
              serves every tool below except <code className="font-mono text-xs">report_interaction</code>{' '}
              and <code className="font-mono text-xs">get_interaction_report</code>, which need a
              working-group key and are served at <code className="font-mono text-xs">/api/mcp</code>.
            </p>
            <p className="text-sm text-gray-700 mb-4 max-w-3xl">
              Every request costs 2 units; the tools below that read more add their own. Every
              source in an answer is found, none or not checked, with its own date, and a failed
              read is never reported as none. Answers are independent research from public sources,
              not produced or endorsed by CMS, HHS or any payer. Request and response shapes are in
              the{' '}
              <Link href="/developer/api#mcpPost" className="text-primary-600 hover:underline">
                API reference
              </Link>
              . The server is also listed in the MCP Registry as{' '}
              <code className="font-mono text-xs">dev.ainpi/npd</code> and on{' '}
              <a
                href="https://glama.ai/mcp/connectors/dev.ainpi/npd"
                className="text-primary-600 hover:underline"
              >
                Glama
              </a>
              .
            </p>
            <div className="overflow-x-auto">
              <table className="text-sm w-full border-collapse">
                <thead>
                  <tr className="border-b border-gray-300 text-left">
                    <th scope="col" className="py-2 pr-4 font-medium text-gray-600">Tool</th>
                    <th scope="col" className="py-2 pr-4 font-medium text-gray-600">What it returns</th>
                    <th scope="col" className="py-2 font-medium text-gray-600">Extra units</th>
                  </tr>
                </thead>
                {MCP_TOOL_GROUPS.map((g) => (
                  <tbody key={g.group}>
                    <tr>
                      <th colSpan={3} scope="colgroup" className="pt-4 pb-1 text-left text-[11px] uppercase tracking-widest font-semibold text-gray-500">
                        {g.group}
                      </th>
                    </tr>
                    {g.tools.map((t) => (
                      <tr key={t.name} className="border-t border-gray-200 align-top">
                        <td className="py-1.5 pr-4 font-mono text-xs text-gray-900">{t.name}</td>
                        <td className="py-1.5 pr-4 text-gray-700">{t.does}</td>
                        <td className="py-1.5 text-gray-700 whitespace-nowrap">{t.units}</td>
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
            <p className="text-xs text-gray-600 mt-2">
              <strong>Roster verification over HTTP:</strong>{' '}
              <code className="font-mono">POST /api/v1/roster/verify</code> with{' '}
              <code className="font-mono">{'{"npis": ["..."]}'}</code> and your key. Per NPI: NDH
              record and active roles, live NPPES status, OIG LEIE and SAM exclusions (a SAM match
              whose name differs from NPPES, or cannot be compared, is <code className="font-mono">needs_review</code>),
              endpoint reach, and six CMS public files (four Medicare enrollment files, the NPPES deactivation report and the missing digital contact report) read from AINPI&apos;s weekly copy
              (<code className="font-mono">nppes_deactivated</code> when NPPES returns no record and
              a current deactivation report lists the NPI), with each source&apos;s date. Up to 25 NPIs per call on a trial
              key, 200 on partner and 500 on enterprise; each call costs 5 units plus 2 per distinct
              NPI (duplicates are not charged).
            </p>
            <p className="text-xs text-gray-600 mt-2">
              <code className="font-mono">lookup_organization</code> takes an organization NPI
              and returns every FHIR endpoint attributed to it, with the EHR vendor where known.
              Each endpoint says where the attribution comes from:{' '}
              <code className="font-mono">ndh</code> when the directory&apos;s own Endpoint
              record names the organization (CMS data), or{' '}
              <code className="font-mono">vendor_file</code> when an EHR vendor&apos;s published
              endpoint list names it, which is the vendor&apos;s claim and not CMS data. It reads{' '}
              <code className="font-mono">/api/v1/findings/endpoint-org-crosswalk.csv</code> and{' '}
              <code className="font-mono">/api/v1/findings/vendor-endpoint-attribution.csv</code>.
              The vendor file has one row per (url, org_npi); a URL with no NPI has one row
              with an empty org_npi. Since FHI-73 a URL may repeat, once per NPI its
              publisher lists, so do not key it on the URL alone. The H51 finding JSON
              reports the pair count as <code className="font-mono">published_url_npi_pairs</code>.
              The last column, <code className="font-mono">npis_on_url</code>, is the number of
              distinct NPIs the vendor lists for that URL (0 on a row with no NPI). Above 10 the
              URL is a practice-wide or brand-wide list: the NPI is published beside it, but the
              URL is not shown to serve that one organization. Read columns by header name.
              athenahealth&apos;s shared base URL, used by all its customers, is excluded.
              The tool returns that count on each vendor claim as{' '}
              <code className="font-mono">vendor_file.npis_on_url</code>, with{' '}
              <code className="font-mono">vendor_file.practice_wide_list</code> set to true
              above 10 (null for a file written before the column existed).
            </p>
            <p className="text-xs text-gray-600 mt-2">
              The server is public. A client that must send credentials, such as a
              Databricks Unity Catalog HTTP connection, which accepts only authenticated
              servers, can use a free AINPI API key as{' '}
              <code className="font-mono">Authorization: Bearer &lt;key&gt;</code>. See{' '}
              <a href="#rate-limits" className="text-primary-600 hover:underline">
                rate limits
              </a>{' '}
              for how to get one. An unrecognised or revoked key is refused with{' '}
              <code className="font-mono">401</code> rather than served anonymously.
            </p>
            <p className="text-xs text-gray-600 mt-2">
              The report tools write to an AINPI sandbox of the proposed NPD Endpoint Feedback
              API (v0.2), also served over HTTP at{' '}
              <code className="font-mono">/api/v1/interaction-reports</code>. To get a key, test
              the tools or help draft the next one (update a record once), join the{' '}
              <Link href="/npd-mcp" className="text-primary-600 hover:underline">
                NPD MCP working group
              </Link>
              .
            </p>
          </div>
          <div id="skills" className="border border-gray-200 rounded-lg p-4 mb-4 scroll-mt-20">
            <p className="text-sm font-semibold text-gray-900 mb-1">Agent skills</p>
            <pre className="text-xs bg-gray-900 text-gray-100 rounded p-3 overflow-x-auto mb-2">
              <code>{'/plugin marketplace add FHIR-IQ/AINPI\n/plugin install provider-data-skills@ainpi'}</code>
            </pre>
            <p className="text-xs text-gray-600">
              Nine skills in the agentskills.io format that teach an agent how to work with
              provider data and the tools above: querying the NDH archive, grounded answers,
              data-quality audits, entity resolution, roster reconciliation, FHIR endpoint
              assessment, healthcare data analysis, provider master data management, and
              filing reports to the proposed NPD Endpoint Feedback API. Each rule cites the
              paper, federal report, proposal or AINPI finding it rests on. Install them in
              Claude Code with the two commands above, or copy the folders from{' '}
              <a
                href="https://github.com/FHIR-IQ/AINPI/tree/main/databricks/skills"
                className="text-primary-600 hover:underline"
              >
                databricks/skills
              </a>{' '}
              into any agent that reads SKILL.md files. Apache-2.0.
            </p>
          </div>
          <ul className="text-sm text-gray-700 space-y-2 mb-4">
            <li>
              <strong>Discovery:</strong>{' '}
              <code className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">
                /api/v1/manifest.json
              </code>{' '}: single GET returns every published finding URL + schema reference.
            </li>
            <li>
              <strong>NPI lookup tool:</strong>{' '}
              <code className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">
                GET /api/npd/search?npi=&lt;10-digit&gt;
              </code>{' '}: returns the provider profile (record check rows, sources with dates, endpoints). The
              MCP <code className="font-mono">lookup_npi</code> tool returns the same record_check, FHIR
              endpoints and Direct secure messaging addresses.
            </li>
            <li>
              <strong>Cross-source verification tool:</strong>{' '}
              <code className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">
                POST /api/provider-search
              </code>{' '}: returns per-source agreement / disagreement so the model can surface conflicts to
              the user instead of collapsing them.
            </li>
            <li>
              <strong>Federal-screening tool:</strong>{' '}
              <code className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">
                /api/v1/findings/oig-leie-exclusions.json
              </code>{' '}
              and{' '}
              <code className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">
                /api/v1/findings/sam-exclusions.json
              </code>{' '}: pre-joined LEIE + SAM cohorts. Use the headline number directly.
            </li>
          </ul>
          <p className="text-sm text-gray-700">
            Clients that do not speak MCP can paste the REST endpoints above directly into
            Claude tool definitions or OpenAI function-call schemas.
          </p>
        </section>

        {/* Rate limits */}
        <section className="mb-14" id="rate-limits">
          <h2 className="text-xl font-semibold text-gray-900 mb-3">Rate limits</h2>
          <p className="text-sm text-gray-700 max-w-3xl mb-4">
            Everything under <code className="font-mono text-xs">/api/v1/</code> is
            static JSON on a CDN. It is free, needs no key, and is not rate
            limited, because serving it costs us nothing. The limits below apply
            only to the live query routes, which run a BigQuery scan per call.
          </p>
          <p className="text-sm text-gray-700 max-w-3xl mb-4">
            Quota is counted in <strong>cost units</strong> rather than requests,
            because the calls are not the same size. Looking up an NPI reads
            about 10&nbsp;MB, the least BigQuery bills for. Searching locations by
            place reads about 0.43&nbsp;GB. Charging both as &ldquo;one
            request&rdquo; would price a bulk extraction like a lookup.
          </p>
          <div className="overflow-x-auto">
            <table className="text-sm w-full max-w-3xl border-collapse mb-4">
              <thead>
                <tr className="border-b-2 border-gray-300 text-left">
                  <th className="py-2 pr-4 font-medium text-gray-600">Tier</th>
                  <th className="py-2 pr-4 font-medium text-gray-600 text-right">Units/min</th>
                  <th className="py-2 pr-4 font-medium text-gray-600 text-right">Units/day</th>
                  <th className="py-2 font-medium text-gray-600">How to get it</th>
                </tr>
              </thead>
              <tbody className="text-gray-700">
                <tr className="border-b border-gray-200">
                  <td className="py-2 pr-4">Anonymous</td>
                  <td className="py-2 pr-4 text-right tabular-nums">120</td>
                  <td className="py-2 pr-4 text-right tabular-nums">2,000</td>
                  <td className="py-2">No key needed.</td>
                </tr>
                <tr className="border-b border-gray-200">
                  <td className="py-2 pr-4">Free key</td>
                  <td className="py-2 pr-4 text-right tabular-nums">600</td>
                  <td className="py-2 pr-4 text-right tabular-nums">20,000</td>
                  <td className="py-2">
                    Email{' '}
                    <a href="mailto:gene@fhiriq.com" className="text-primary-600 hover:underline">
                      gene@fhiriq.com
                    </a>{' '}
                    with what you are building.
                  </td>
                </tr>
                <tr className="border-b border-gray-200">
                  <td className="py-2 pr-4">Developer key</td>
                  <td className="py-2 pr-4 text-right tabular-nums">600</td>
                  <td className="py-2 pr-4 text-right tabular-nums">20,000</td>
                  <td className="py-2">
                    Self-serve and free:{' '}
                    <Link href="/access" className="text-primary-600 hover:underline">
                      get a developer key
                    </Link>
                    . Lapses after 90 days without use. Paused with anonymous traffic when the daily ceiling trips.
                  </td>
                </tr>
                <tr className="border-b border-gray-200">
                  <td className="py-2 pr-4">Trial key</td>
                  <td className="py-2 pr-4 text-right tabular-nums">1,000</td>
                  <td className="py-2 pr-4 text-right tabular-nums">20,000</td>
                  <td className="py-2">
                    Keys issued before 2026-12-22; new requests get a developer key. Paused with anonymous
                    traffic when the daily ceiling trips.
                  </td>
                </tr>
                <tr className="border-b border-gray-200">
                  <td className="py-2 pr-4">Partner</td>
                  <td className="py-2 pr-4 text-right tabular-nums">3,000</td>
                  <td className="py-2 pr-4 text-right tabular-nums">100,000</td>
                  <td className="py-2">
                    <Link href="/access#partner" className="text-primary-600 hover:underline">
                      Apply for partner access
                    </Link>
                    . Reviewed by hand; terms agreed case by case. Keeps working when the daily ceiling trips.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-sm text-gray-700 max-w-3xl mb-4">
            Cost per call, measured rather than estimated:{' '}
            <strong>provider profile by NPI 1 unit</strong>,{' '}
            <strong>provider search 18, or 28 with near_zip</strong>, <strong>search with{' '}
            <code className="font-mono text-xs">org=</code> 23, or 10 with type=organization</strong>,{' '}
            <strong>location search 25 by name or 27 by place</strong>. A search that is
            refused with a 400 is not charged.
          </p>
          <p className="text-sm text-gray-700 max-w-3xl mb-4">
            Send a key as{' '}
            <code className="font-mono text-xs">Authorization: Bearer &lt;key&gt;</code> or{' '}
            <code className="font-mono text-xs">X-API-Key: &lt;key&gt;</code>. Every
            response carries{' '}
            <code className="font-mono text-xs">x-ratelimit-tier</code>,{' '}
            <code className="font-mono text-xs">x-ratelimit-cost-units</code> and{' '}
            <code className="font-mono text-xs">x-ratelimit-limit-day</code>. Over
            the limit returns <code className="font-mono text-xs">429</code> with a{' '}
            <code className="font-mono text-xs">Retry-After</code> header.
          </p>
          <p className="text-sm text-gray-700 max-w-3xl">
            There is also a daily ceiling across all callers. If it trips,
            anonymous requests to the live query routes get{' '}
            <code className="font-mono text-xs">503</code> while keyed partners
            keep working, so one stranger&rsquo;s scraper cannot take out someone
            else&rsquo;s integration. The static contract under{' '}
            <code className="font-mono text-xs">/api/v1/</code> is never affected.
          </p>
        </section>

        {/* Use rights */}
        <section className="mb-14">
          <h2 className="text-xl font-semibold text-gray-900 mb-3">License + use rights</h2>
          <ul className="text-sm text-gray-700 space-y-2 max-w-3xl">
            <li>
              <strong>Code:</strong> Apache-2.0. Fork freely.
            </li>
            <li>
              <strong>Data:</strong> Underlying CMS NDH bulk export is US federal-government public
              domain. AINPI&apos;s aggregated outputs are released under the same terms.
            </li>
            <li>
              <strong>Citation:</strong> Use{' '}
              <a
                className="text-primary-600 hover:underline"
                href="https://github.com/FHIR-IQ/AINPI/blob/main/CITATION.cff"
              >
                CITATION.cff
              </a>
              . Pin to a release tag for audit-grade reproducibility.
            </li>
            <li>
              <strong>AI inference + redistribution:</strong> OK to use AINPI numbers as grounded
              answers in an LLM, OK to redistribute the static{' '}
              <code className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">
                /api/v1/*
              </code>{' '}
              JSON, OK to embed in product UI. Attribution to AINPI / FHIR-IQ requested but not
              required.
            </li>
            <li>
              <strong>SSN values, individual PII:</strong>{' '}
              <em>not</em> redistributed by AINPI even though present in the public NDH file. Don&apos;t
              re-publish them downstream.
            </li>
          </ul>
        </section>

        {/* Status / SLA */}
        <section className="mb-14 bg-amber-50 border border-amber-200 rounded-lg p-5">
          <p className="text-xs uppercase tracking-widest font-mono text-amber-900 mb-2">
            Today&apos;s posture
          </p>
          <p className="text-sm text-amber-900">
            AINPI is a research project, not a production SaaS. There is no SLA. The live routes are
            rate limited and a key is optional; the static contract files need no key and are the
            stable surface. Numbers are recomputed weekly and on every NDH release. If you&apos;re building a paid product on top, file an issue at{' '}
            <a
              className="underline"
              href="https://github.com/FHIR-IQ/AINPI/issues"
            >
              github.com/FHIR-IQ/AINPI/issues
            </a>{' '}
            so we can size SLA work and rate-limiting policy.
          </p>
        </section>
      </main>
    </div>
  );
}
