/**
 * The payer FHIR provider directories that /api/provider-search queries, and
 * the normalizer both that route and the check_payer_directory_listing MCP
 * tool read them through. Moved out of the route unchanged so the two cannot
 * drift apart.
 *
 * Every base URL is public under CMS-9115-F; no credentials are sent.
 */

/** How a payer directory is searched for one practitioner. */
export interface PayerQuery {
  type: 'npi' | 'name';
  npi?: string;
  family?: string;
  given?: string;
  /** Name searches: keep only practitioners carrying this NPI. */
  requireNpi?: string;
  /**
   * NPI searches: send `identifier=<npi>` with no system. Some directories
   * index the NPI under another system URL (the NDH moved it in May 2026), so
   * a miss under the us-npi system is not yet an answer.
   */
  bareIdentifier?: boolean;
}

export interface PayerQueryResult {
  practitioners: NormalizedPractitioner[];
  status: 'matched' | 'not_found' | 'error' | 'skipped';
  errorMessage?: string;
  /** The HTTP status the payer answered with; absent when no request was made. */
  httpStatus?: number;
  /** Practitioner entries on the page before the NPI filter of a name search. */
  returnedCount?: number;
  /** The Bundle has a link with relation "next": more pages were not read. */
  hasNext?: boolean;
  /** The Bundle carries an OperationOutcome and no Practitioner: a warning or refusal, not an empty result. */
  outcomeOnly?: boolean;
}

/** Entries a name search asks for; a page this full may hold more than was read. */
export const NAME_SEARCH_COUNT = 10;

// Payer FHIR base URLs.
export const PAYER_BASES: Record<string, string> = {
  humana: 'https://fhir.humana.com/api',
  uhc: 'https://flex.optum.com/fhirpublic/R4',
  molina: 'https://api.interop.molinahealthcare.com/providerdirectory',
  cigna: 'https://fhir.cigna.com/ProviderDirectory/v1',
};

// --- Normalized output types --------------------------------------------

export interface NormalizedAddress {
  use?: string;
  type?: string;
  line?: string[];
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  telecom?: { system: string; value: string }[];
}

export interface NormalizedPractitioner {
  /** 10-digit NPI when known. */
  npi: string | null;
  /** Source-specific FHIR resource id (or NPPES enumeration). */
  sourceId: string | null;
  name: {
    family: string | null;
    given: string | null;
    prefix: string | null;
    suffix: string | null;
    full: string;
  };
  /** "M" / "F" / "U": sourced from FHIR `gender` or NPPES `basic.sex`. */
  gender: string | null;
  /** True/false on FHIR `active`; null if source doesn't expose it. */
  active: boolean | null;
  /** Credentials suffix (e.g. "MD, FACOG"): NPPES `basic.credential`. */
  credential: string | null;
  /** Taxonomies / specialties. */
  specialties: { code: string; display: string; system?: string; primary?: boolean; license?: string; state?: string }[];
  /** Practice + mailing addresses. */
  addresses: NormalizedAddress[];
  /** Languages spoken. */
  languages: string[];
  /** Qualifications (board certifications, licenses, etc.). */
  qualifications: { code?: string; display?: string; issuer?: string; period?: string }[];
  /** ISO 8601 timestamp when source last refreshed this record. */
  lastUpdated: string | null;
  /** Identifier systems carried (e.g. "us-npi", "us-ssn"): trust signal. */
  identifierSystems: string[];
}


// --- Helpers ------------------------------------------------------------

export function buildFullName(p: Partial<NormalizedPractitioner['name']>): string {
  return [p.prefix, p.given, p.family, p.suffix].filter(Boolean).join(' ');
}

export async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/fhir+json, application/json',
        'User-Agent': 'AINPI-ProviderSearch/1.0 (+https://ainpi.dev)',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

export function pickIdentifier(idents: any[] | undefined, system: string): string | null {
  if (!Array.isArray(idents)) return null;
  // Special case: NPI. Match either the legacy us-npi URL, the May 2026
  // NamingSystem/npi URL, or any identifier with type.coding[].code = 'NPI'.
  const wantsNpi = system.toLowerCase() === 'us-npi';
  for (const id of idents) {
    const sys = (id?.system || '').toLowerCase();
    const val = id?.value;
    if (typeof val !== 'string' || !val) continue;
    if (sys.includes(system.toLowerCase())) return val;
    if (wantsNpi) {
      if (sys.includes('namingsystem/npi')) return val;
      const typeCoding = Array.isArray(id?.type?.coding) ? id.type.coding : [];
      if (typeCoding.some((c: any) => (c?.code || '').toUpperCase() === 'NPI')) return val;
    }
  }
  return null;
}

// --- FHIR Practitioner → normalized -------------------------------------

export function normalizeFhirPractitioner(resource: any): NormalizedPractitioner {
  const idents = Array.isArray(resource?.identifier) ? resource.identifier : [];
  const npi = pickIdentifier(idents, 'us-npi');

  const names = Array.isArray(resource?.name) ? resource.name : [];
  const officialName = names.find((n: any) => n?.use === 'official') || names[0] || {};
  const givenArr = Array.isArray(officialName?.given) ? officialName.given : [];
  const family = typeof officialName?.family === 'string' ? officialName.family : null;
  const given = givenArr.length
    ? givenArr.filter((g: unknown) => typeof g === 'string').join(' ')
    : null;
  const prefix = Array.isArray(officialName?.prefix) ? officialName.prefix.join(' ') : null;
  const suffix = Array.isArray(officialName?.suffix) ? officialName.suffix.join(' ') : null;

  // Addresses
  const addrs = Array.isArray(resource?.address) ? resource.address : [];
  const addresses: NormalizedAddress[] = addrs.map((a: any) => ({
    use: typeof a?.use === 'string' ? a.use : undefined,
    type: typeof a?.type === 'string' ? a.type : undefined,
    line: Array.isArray(a?.line) ? a.line.filter((s: unknown) => typeof s === 'string') : undefined,
    city: typeof a?.city === 'string' ? a.city : undefined,
    state: typeof a?.state === 'string' ? a.state : undefined,
    postalCode: typeof a?.postalCode === 'string' ? a.postalCode : undefined,
    country: typeof a?.country === 'string' ? a.country : undefined,
  }));

  // Telecom: promote to address-level when applicable
  const telecom = Array.isArray(resource?.telecom) ? resource.telecom : [];
  if (telecom.length && addresses.length) {
    addresses[0].telecom = telecom
      .map((t: any) => ({
        system: typeof t?.system === 'string' ? t.system : 'unknown',
        value: typeof t?.value === 'string' ? t.value : '',
      }))
      .filter((t: any) => t.value);
  }

  // Qualifications
  const quals = Array.isArray(resource?.qualification) ? resource.qualification : [];
  const qualifications = quals.map((q: any) => {
    const codeText = q?.code?.text;
    const codeCoding = Array.isArray(q?.code?.coding) ? q.code.coding[0] : null;
    return {
      code: codeCoding?.code,
      display: codeText || codeCoding?.display,
      issuer: q?.issuer?.display || q?.issuer?.reference,
      period: q?.period?.start
        ? `${q.period.start}${q.period.end ? ` → ${q.period.end}` : ''}`
        : undefined,
    };
  });

  // Languages
  const comm = Array.isArray(resource?.communication) ? resource.communication : [];
  const languages = comm
    .map((c: any) => c?.coding?.[0]?.display || c?.text || c?.coding?.[0]?.code)
    .filter((s: unknown): s is string => typeof s === 'string');

  // FHIR Practitioner doesn't carry specialties directly: those live in
  // PractitionerRole. We surface specialty info inferred from qualifications.

  return {
    npi,
    sourceId: typeof resource?.id === 'string' ? resource.id : null,
    name: { family, given, prefix, suffix, full: buildFullName({ family, given, prefix, suffix }) },
    gender: typeof resource?.gender === 'string' ? resource.gender : null,
    active: typeof resource?.active === 'boolean' ? resource.active : null,
    credential: null,
    specialties: [],
    addresses,
    languages,
    qualifications,
    lastUpdated: typeof resource?.meta?.lastUpdated === 'string' ? resource.meta.lastUpdated : null,
    identifierSystems: idents
      .map((i: any) => (typeof i?.system === 'string' ? i.system : ''))
      .filter(Boolean),
  };
}

// --- Query ----------------------------------------------------------------

export async function queryPayer(
  payerId: string,
  query: PayerQuery,
): Promise<PayerQueryResult> {
  const base = PAYER_BASES[payerId];
  if (!base) {
    return { practitioners: [], status: 'error', errorMessage: 'unknown payer' };
  }

  let url: string;
  if (query.type === 'npi') {
    if (payerId === 'cigna') {
      return {
        practitioners: [],
        status: 'skipped',
        errorMessage: 'Cigna does not support NPI search: switch to name search',
      };
    }
    const npiIdentifier = query.bareIdentifier ? String(query.npi) : `http://hl7.org/fhir/sid/us-npi|${query.npi}`;
    url = `${base}/Practitioner?identifier=${encodeURIComponent(npiIdentifier)}`;
  } else {
    const params = new URLSearchParams();
    if (query.family) params.set('family', query.family);
    if (query.given) params.set('given', query.given);
    params.set('_count', String(NAME_SEARCH_COUNT));
    url = `${base}/Practitioner?${params.toString()}`;
  }

  const res = await fetchWithTimeout(url, 10000);
  if (!res.ok) {
    // The page reads a 404 as not found; httpStatus lets a stricter caller tell it from a 200.
    if (res.status === 404) return { practitioners: [], status: 'not_found', httpStatus: 404 };
    return { practitioners: [], status: 'error', errorMessage: `HTTP ${res.status}`, httpStatus: res.status };
  }
  const text = await res.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return { practitioners: [], status: 'error', errorMessage: 'malformed JSON' };
  }
  if (body?.resourceType !== 'Bundle') {
    return { practitioners: [], status: 'error', errorMessage: `unexpected resourceType: ${body?.resourceType ?? 'none'}` };
  }
  const entries: any[] = Array.isArray(body.entry) ? body.entry : [];
  const resources = entries.map((e: any) => e?.resource);
  let practitioners = resources
    .filter((r: any) => r?.resourceType === 'Practitioner')
    .map(normalizeFhirPractitioner);
  const returnedCount = practitioners.length;
  const hasNext = (Array.isArray(body.link) ? body.link : []).some((l: any) => l?.relation === 'next');
  const outcomeOnly = returnedCount === 0 && resources.some((r: any) => r?.resourceType === 'OperationOutcome');

  // For Cigna name-search: post-filter by NPI when the user gave one.
  if (query.type === 'name' && query.requireNpi) {
    practitioners = practitioners.filter((p) => p.npi === query.requireNpi);
  }

  return {
    practitioners: practitioners.slice(0, 5),
    status: practitioners.length > 0 ? 'matched' : 'not_found',
    httpStatus: res.status,
    returnedCount,
    hasNext,
    outcomeOnly,
  };
}
