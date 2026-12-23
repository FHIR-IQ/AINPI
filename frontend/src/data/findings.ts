/**
 * Pre-registered finding catalog.
 *
 * Each entry corresponds to one or more hypotheses (H1..H22) from the
 * methodology's check catalog. Entries here are the **pre-registration
 * record**: slug, hypothesis, null hypothesis, denominator, data source: * so they can be public *before* any results drop.
 *
 * Results (numbers, charts) come from a separate data file hydrated from
 * the pipeline output, not from this module.
 */

export type FindingStatus = 'pre-registered' | 'in-progress' | 'published';

export type ImplicationAudience =
  | 'Payer data teams'
  | 'Payer ops teams'
  | 'Provider data teams'
  | 'Provider organizations'
  | 'Regulators'
  | 'Researchers'
  | 'FHIR implementers'
  | 'Everyone using NDH'
  | 'Startups + integrators'
  | 'CMS publishing the data'
  | 'State Medicaid CMOs'
  | 'State Medicaid PI offices'
  | 'Individual providers'
  | 'Behavioral-health providers'
  | 'Behavioral-health group practices'
  | 'Methodology readers';

export interface Implication {
  audience: ImplicationAudience;
  takeaway: string;
}

export interface Finding {
  slug: string;
  hypotheses: string[];
  title: string;
  summary: string;
  nullHypothesis: string;
  denominator: string;
  dataSource: string;
  status: FindingStatus;
  /**
   * ISO date this finding's numbers last changed. Drives hub-feed timeline
   * ordering. Set it on every newly-published or re-computed finding: without
   * it the feed falls back to an H-number range lookup that caps at
   * 2026-05-22, which silently buries anything published after that date.
   */
  updated?: string;
  ogTagline?: string;
  /** Marks this finding as the hub's lead story. At most one finding may be featured. */
  featured?: boolean;
  /** Stat row pairs shown in the hub hero block. Omit to render headline-only. */
  heroStats?: { label: string; value: string }[];
  /** Audience-specific "so what": what to do with this number */
  implications?: Implication[];
  /**
   * Upstream dataset(s) this finding derives from, for schema.org `isBasedOn`.
   * Omit when the source is the NDH bulk files, which is the default. Set it
   * on every finding whose numbers come from somewhere else, or the Dataset
   * markup misattributes provenance to CMS. The rural pages already override
   * this at the page level; findings pages read it from here.
   */
  basedOn?: { name: string; url: string }[];
}

export const FINDINGS: Finding[] = [
  // ── Claims-side cross-audit (Phase 1-3). Pre-registered 2026-05-14;
  // results land per the roadmap at /smd-revalidation/cross-audit-roadmap.
  {
    slug: 'excluded-paid-by-medicaid',
    hypotheses: ['H29'],
    title: 'Federally excluded providers paid by Medicaid (HHS spending dataset)',
    summary:
      'Joins the AINPI federally-excluded cohort (active OIG LEIE or SAM.gov listings) against the HHS Medicaid Provider Spending dataset (2018-2024, NPI-keyed, public). Every match is a § 455.436 audit-referral candidate for the state where the spending occurred, and catches MCO-side exposures that AINPI\'s H26 4-payer sweep currently misses behind authentication walls. Virginia is shipped as the most-developed worked example; per-state CSVs published for all 51 jurisdictions.',
    nullHypothesis:
      'Zero NPIs currently active on OIG LEIE or SAM.gov appear as Billing NPI or Servicing NPI in the HHS Medicaid Provider Spending dataset (2018-2024).',
    denominator:
      'Active LEIE rows with a populated NPI (~8,551) ∪ active SAM rows with a real NPI (~4,517), joined against every (Billing NPI, Servicing NPI) appearing in the HHS Medicaid Provider Spending dataset. State attribution via the source file\'s T-MSIS state code. Virginia subset comes from the existing 106-NPI cohort at `/api/v1/states/va-cohort-critical.csv`.',
    dataSource:
      'OIG LEIE + SAM.gov Public Extract V2 (already ingested as `cms_npd.oig_leie` and `cms_npd.sam_exclusions`) × HHS Medicaid Provider Spending dataset (2026-02-09 release, opendata.hhs.gov/datasets/medicaid-provider-spending: 238M rows, 7 columns: billing/servicing NPI, HCPCS, claim month, patients, claim lines, paid amount; no state-of-payment column). State-scoped CSV at `/api/v1/states/<state>/h29-excluded-paid.csv` carries one row per matched NPI with the AINPI directory-side priors (exclusion source, top HCPCS codes, billing/servicing axis, first/last paid month) anchoring the paid-amount headline. See `/smd-revalidation/cross-audit-roadmap` §10b for the per-row schema and `analysis/claims_sources/medicaid_provider_spending.py` for the pyarrow filter implementation.',
    status: 'published',
    ogTagline: 'Excluded providers were paid by Medicaid. AINPI quantifies how much, in context.',
    implications: [
      {
        audience: 'Regulators',
        takeaway:
          'Direct § 455.436 audit-referral signal. State PI units can pull the per-state CSV and feed it into the MMIS reconciliation queue. Every row carries the directory-side context (entity type, NPPES status, exclusion source + date, top HCPCS codes) so MMIS triage doesn\'t over-index on entity-NPIs that mix wide procedure ranges into one identifier.',
      },
      {
        audience: 'Payer ops teams',
        takeaway:
          'The HHS file aggregates fee-for-service and managed care. Matches in your state\'s slice are operationally yours to investigate even when the payment flowed through an MCO. The row-level context columns are the de-noise layer: read entity_type=2 and high top_hcpcs_codes diversity together before treating a paid_amount as comparable.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'Publication policy resolved 2026-05-14: paid amount with context, anchored in AINPI\'s directory-side priors (H10 NPPES match, H14/H15 duplicates, H22 endpoint liveness for the entity\'s parent organization where applicable). No state-comparative ranking; per-state slices only. KFF 2026-02-20 caveat about non-comparable procedure codes is addressed by the row-level top_hcpcs_codes column rather than by aggregating amounts upward.',
      },
    ],
  },
  {
    slug: 'excluded-billing-medicare-partb',
    hypotheses: ['H30', 'H30a'],
    title: 'Federally excluded VA-resident NPIs billing Medicare Part B (CY 2023)',
    summary:
      'LEIE exclusions bind across all federal programs (42 USC § 1320a-7). H30a joins the 125-NPI VA federally-excluded cohort against the CMS Medicare Physician & Other Practitioners by Provider file (CY 2023, NPI-aggregated). Any match is a direct federal compliance signal regardless of which state Medicaid program also paid them (see H29).',
    nullHypothesis:
      'Zero currently-LEIE/SAM-excluded VA-resident NPIs appear as billing providers in the CMS Medicare Physician & Other Practitioners by Provider file for CY 2023.',
    denominator:
      'VA federally-excluded cohort (106 NPIs, active LEIE or SAM, score >= 1.5; VA-resident per NPPES practice state) joined against every NPI in the Medicare Part B by-Provider file.',
    dataSource:
      'CMS Medicare Physician & Other Practitioners, by Provider (MUP_PHY_R25_P05_V20_D23_Prov.csv, ~270 MB, NPI-aggregated CY 2023). See `analysis/claims_sources/medicare_partb.py`.',
    status: 'published',
    ogTagline: '8 of the federally-excluded VA cohort are still billing Medicare Part B.',
  },
  {
    slug: 'excluded-prescribing-medicare-partd',
    hypotheses: ['H30', 'H30b'],
    title: 'Federally excluded VA-resident NPIs prescribing Medicare Part D (CY 2023)',
    summary:
      'Part D adds the prescribing dimension: an excluded prescriber writing reimbursed prescriptions. H30b joins the same 125-NPI VA cohort against the CMS Medicare Part D Prescribers by Provider file. Opioid prescribing by federally-excluded NPIs is a particularly elevated signal: the 21st Century Cures Act and 2018 SUPPORT Act extended controlled-substance enforcement to specifically cover Medicare/Medicaid prescribers.',
    nullHypothesis:
      'Zero currently-LEIE/SAM-excluded VA-resident NPIs appear as prescribers in the CMS Medicare Part D Prescribers by Provider file for CY 2023.',
    denominator:
      'VA federally-excluded cohort (106 NPIs, active LEIE or SAM, score >= 1.5; VA-resident per NPPES practice state) joined against every NPI in the Medicare Part D by-Provider file.',
    dataSource:
      'CMS Medicare Part D Prescribers, by Provider (MUP_DPR_RY25_P04_V10_DY23_NPI.csv, ~130 MB, NPI-aggregated CY 2023). See `analysis/claims_sources/medicare_partd.py`.',
    status: 'published',
    ogTagline: '10 of 125 federally-excluded VA NPIs are still prescribing Part D drugs.',
  },
  {
    slug: 'deactivated-still-billing',
    hypotheses: ['H31'],
    title: 'NPPES-deactivated VA-state NPIs still billing public claims data',
    summary:
      'NPPES deactivation should mean the provider is no longer in practice. Billing strictly after deactivation is either a data quality problem (NPI reused or misattributed) or evidence of work being done under a closed identifier. both are state PI flags. **Result: 3 of 1,495 VA-state NPPES-deactivated NPIs billed at least one public claims source strictly after their NPPES deactivation date.** Top: SHAHID, MUHAMMAD (deactivated 2015): Medicaid \\$57K + Part B \\$178K + Part D \\$32K, all three sources, all post-deactivation.',
    nullHypothesis:
      'Zero NPPES-deactivated VA-state NPIs appear in Medicaid Provider Spending, Medicare Part B, or Medicare Part D for the calendar month/year strictly following the NPPES deactivation date.',
    denominator:
      '1,495 VA-state NPPES-deactivated NPIs = NDH practitioner._state=\'VA\' ∩ NPPES npi_deactivation_date IS NOT NULL ∩ npi_reactivation_date IS NULL. NPPES nulls practice address on deactivation, so VA-state attribution comes from the NDH side (the H10 "NPPES-deactivated but still listed in NDH" signal extended to its claims-side consequence).',
    dataSource:
      'NPPES (BigQuery bigquery-public-data.nppes.npi_optimized) × HHS Medicaid Provider Spending + Medicare Part B + Medicare Part D. Match rule: claim month/year > NPPES deactivation month/year (strict post-deactivation). See `analysis/claims_sources/nppes_deactivation_join.py`.',
    status: 'published',
    ogTagline: '3 of 1,495 NPPES-deactivated VA NPIs are still billing public claims data. Top match billed all three sources.',
  },
  {
    slug: 'excluded-receiving-industry-payments',
    hypotheses: ['H32'],
    title: 'Federally excluded NPIs receiving industry payments (Open Payments)',
    summary:
      'Pharmaceutical and device manufacturers report payments to physicians and teaching hospitals under the Sunshine Act. If a manufacturer is paying a federally excluded provider, that is an industry-side compliance gap. **Result: 350 of 8,619 currently-active LEIE/SAM-excluded NPIs received industry payments in PY 2024, totaling \\$3.8M.** 9 of those 350 are VA-resident per NDH. One NPI (FRANK, ALEXANDER, OK) alone accounts for \\$3.08M.',
    nullHypothesis:
      'Zero LEIE/SAM-excluded NPIs appear as covered recipients in CMS Open Payments General Payment Data.',
    denominator:
      '8,619 active LEIE ∪ SAM NPIs (LEIE: NPI != 0000000000 AND REINDATE = 00000000; SAM: NPI matches ^[0-9]{10}$).',
    dataSource:
      'OIG LEIE + SAM (cms_npd BQ tables) × CMS Open Payments PY 2024 aggregate file (PBLCTN_SMRY_BY_CR_BY_NTR_OF_PYMT_PGYR2024_P01232026_01102026.csv, ~98 MB, recipient × nature-of-payment grouping). See `analysis/claims_sources/open_payments.py`.',
    status: 'published',
    ogTagline: '350 of 8,619 LEIE/SAM-excluded NPIs took $3.8M from drug + device manufacturers in PY 2024.',
  },
  {
    slug: 'dmepos-excluded',
    hypotheses: ['H33'],
    title: 'DMEPOS suppliers on federal exclusion lists',
    summary:
      'DMEPOS has historically been the highest-fraud category in Medicare. CMS imposed enrollment moratoria in multiple states (most recently Florida, March 2026). Cross-checking the active supplier directory against federal exclusion lists is a direct state and federal PI signal. **Result: 0 matches across 63,988 active DMEPOS suppliers**: the federal enrollment gate is working. Worth publishing as the comparison baseline against the H24, H25, H29, H30a, H30b non-zero findings.',
    nullHypothesis:
      'Zero NPIs in the current CMS DMEPOS Supplier Directory appear on the OIG LEIE or SAM.gov active exclusion lists.',
    denominator:
      'Every NPI in the most recent CMS DMEPOS Supplier Directory release (DY 2023, 63,988 suppliers), joined against the 8,619-NPI active LEIE ∪ SAM exclusion set.',
    status: 'published',
    ogTagline: '0 of 63,988 active DMEPOS suppliers are on federal exclusion lists. The enrollment gate works.',
    dataSource:
      'CMS DMEPOS Supplier Directory (DY 2023, mup_dme_ry25_p05_v10_dy23_supr.csv) × `cms_npd.oig_leie` + `cms_npd.sam_exclusions`. See `analysis/claims_sources/dmepos.py`.',
  },
  {
    slug: 'pos-deactivated-contradiction',
    hypotheses: ['H34'],
    title: 'Internal CMS contradiction: POS-certified providers also flagged NPPES-deactivated',
    summary:
      'Medicare Provider of Services (POS) says the facility is certified; NPPES says the provider is deactivated. Would be a federal data quality finding that should never be true, but **blocked on a join-key problem**. The POS files (data.cms.gov: iQIES, CLIA, Hospital_and_other) are CCN-keyed and do not carry an NPI column, so the NPPES-NPI × POS-certification join cannot be computed without a CCN ↔ NPI cross-walk. PECOS publishes a partial cross-walk for facility owners (which we touch in H35); a comprehensive CCN→NPI cross-walk for all certified facilities is the missing piece.',
    nullHypothesis:
      'Zero NPPES-deactivated NPIs appear in the current Medicare Provider of Services file as actively certified.',
    denominator:
      '~260,551 NPPES-deactivated NPIs × every NPI appearing as actively certified in the latest POS quarterly release. Currently uncomputable: POS files are CCN-keyed and lack an NPI column.',
    dataSource:
      'NPPES × CMS POS Files (data.cms.gov, quarterly). Files identified: POS_File_iQIES_Q1_2026.csv (post-acute care, 77K rows, CCN-keyed); Hospital_and_other.DATA.Q1_2026.csv (hospitals etc., 473 columns, CCN-keyed); CLIA.DATA.Q1_2026.csv (labs). None carries an NPI column. Stage B = build CCN↔NPI cross-walk via PECOS owner data or an authorized CMS source.',
    status: 'pre-registered',
  },
  {
    slug: 'nh-hospice-hh-ownership-flags',
    hypotheses: ['H35'],
    title: 'SNF, hospice, HHA, hospital owners on federal exclusion lists (Stage B: NPI-keyed + facility-state demographic)',
    summary:
      'Highest-stakes finding for vulnerable populations: the CMS Disclosure of Ownership IFR (2023) expanded ownership transparency precisely to surface concerning ownership structures. **Stage B result: 0 CONFIRMED-NPI matches and 1,779 CANDIDATE-DEMOGRAPHIC matches between owners in the four CMS Quarterly All Owners files (SNF + Hospice + HHA + Hospital) and federal exclusion lists (OIG LEIE + SAM.gov, active).** Tier 1 NPI-keyed match resolves owner ASSOCIATE_ID → NPI via the CMS PPEF (Public Provider Enrollment File, 2.47M individual NPIs) and returns 0 because exclusion forces revocation of Medicare enrollment: only 25 of 8,619 LEIE∪SAM-active NPIs are still in PPEF, and none are listed as owners. The null is itself evidence that CMS\'s exclusion-revocation pipeline is working for the active cohort. Tier 2 demographic match uses (LAST, FIRST, FACILITY_STATE): facility state stands in for owner state, which the All Owners files do not populate for individuals. 17 of the 1,779 candidate matches are VA-state facilities. **Methodology #2 fix vs v1**: v1 joined on owner STATE which is 100% empty for individual owners in the source files: that v1 "0 demographic matches" result was a structural null, not a true zero.',
    nullHypothesis:
      'Zero owners listed in the CMS SNF / Hospice / HHA / Hospital All Owners files (2026-04-01) resolve to an NPI on OIG LEIE active or SAM.gov active. Secondary: zero owners under a (LAST, FIRST, FACILITY_STATE) demographic match against LEIE.',
    denominator:
      '444,106 individual-owner rows across SNF (185,329) + Hospice (53,536) + HHA (80,208) + Hospital (125,033) in the 2026-04-01 release. PPEF cross-walk covers 2.47M individual NPIs; LEIE NPI-populated = 8,608; SAM-active with NPI = 4,707; LEIE demographic keys (LAST, FIRST, STATE) = 78,688. Tier 1 ceiling is bounded by the 25 LEIE∪SAM-active NPIs still in PPEF: most excluded providers are revoked and therefore not in PPEF.',
    dataSource:
      'CMS Quarterly All Owners files × CMS Medicare Fee-For-Service Public Provider Enrollment File (PPEF, 2026-04-01, 2.98M rows) × OIG LEIE active × SAM.gov active. Tier 1: ASSOCIATE ID - OWNER → PECOS_ASCT_CNTL_ID → NPI → check against LEIE.NPI ∪ SAM.npi. Tier 2: (LAST, FIRST, FACILITY_STATE) demographic match against LEIE, with facility state resolved via PPEF ENRLMT_ID (100% lookup hit). See `analysis/claims_sources/nh_compare_ownership.py`.',
    status: 'published',
    ogTagline: '0 confirmed-NPI / 1,779 candidate-demographic owner matches across SNF + hospice + HHA + hospital. Tier 1 null is itself evidence the revocation pipeline works.',
  },
  {
    slug: 'ndh-completeness-gap',
    hypotheses: ['H36'],
    title: 'High-volume Medicare billers absent from NDH (directory completeness)',
    summary:
      'The NDH is meant to be the federal source of truth on provider identity. Material billers absent from NDH are a directory-side failure of the federal system, distinct from H10 (NPPES match rate). **Result: 2 of 1,259,343 Medicare Part B billing NPIs in CY 2023 (0.00016%) are absent from NDH (practitioner ∪ organization tables, 2026-05-08 release) AND billed ≥ \\$10K in Medicare Part B.** Both are individual practitioners (entity_type=I) with material billing, \\$764K and \\$77K respectively. The 99.99984% NDH completeness rate against the Medicare Part B universe is a strong positive finding for the federal directory: when a provider bills Medicare materially, they are almost certainly in NDH.',
    nullHypothesis:
      'The NDH is exhaustive: no NPI with material Medicare Part B billing in CY 2023 is missing from the pinned NDH bulk export.',
    denominator:
      '1,259,343 NPIs in the CMS Medicare Physician & Other Practitioners by Provider file for CY 2023. Numerator = NPIs absent from NDH (cms_npd.practitioner ∪ cms_npd.organization, 9,440,285 NPIs) AND paid amount ≥ \\$10K in CY 2023.',
    dataSource:
      'CMS NDH bulk export (2026-05-08 release) × Medicare Physician & Other Practitioners by Provider (MUP_PHY_R25_P05_V20_D23_Prov.csv, CY 2023, ~270 MB, NPI-aggregated). NDH NPI set = UNION of practitioner._npi and organization._npi. joining against just the practitioner table would over-count organizations (labs, IDTFs) that ARE in NDH-organization. See `analysis/claims_sources/ndh_completeness.py`.',
    status: 'published',
    ogTagline: '99.99984% NDH completeness for material Medicare Part B billers: only 2 of 1.26M individual NPIs missing.',
  },
  {
    slug: 'endpoint-url-validity',
    hypotheses: ['H28'],
    title: 'Endpoint URL validity + machine-readable share',
    summary:
      'Of the 1,128,169 Endpoint resources in the NDH bulk export, only 9.8% are FHIR REST URLs an integrator can GET. The other 90.2% are Direct Trust HISP messaging addresses, which solve a different problem entirely. The right denominator for any "find FHIR endpoint by NPI" feature is the FHIR REST subset, not the full Endpoint resource count.',
    nullHypothesis:
      '100% of NDH `Endpoint.address` values are well-formed for their declared `connectionType`. There is no surprising shape mismatch between connection-type-by-count and machine-readable share.',
    denominator:
      'All `Endpoint` resources in the pinned NDH bulk export.',
    dataSource:
      'BigQuery scan of `cms_npd.endpoint`, partitioned by `_connection_type` and validated against `_address` regex by type.',
    status: 'published',
    ogTagline: '8.4%. That is the share of NDH Endpoints you can actually GET.',
    implications: [
      {
        audience: 'Startups + integrators',
        takeaway:
          'When sizing a "find this provider\'s FHIR endpoint" product, the right population is 110,973 hl7-fhir-rest endpoints, not 1,128,169 total. Direct Trust HISP addresses (provider@hisp.example.com) are clinical-messaging routes, not API URLs; treating them as substitutable will fail at integration time.',
      },
      {
        audience: 'Payer ops teams',
        takeaway:
          'CMS-9115-F adequacy reads against the FHIR REST subset only. The 9.8% machine-readable share is your effective denominator for compliance reporting, not the headline 1,128,169 total Endpoint count.',
      },
      {
        audience: 'CMS publishing the data',
        takeaway:
          'Two values share one Endpoint resource shape today. Splitting the published count by `connectionType` (or publishing a top-level "machine-readable endpoints" counter) would make the resource census far less misleading at a glance.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'Reports that compare "endpoint counts across releases" should split by connection type. The 73% drop in raw Endpoint count between April 2026-04-09 and May 2026-05-08 is dominated by Direct Trust dedup; the FHIR REST count is much steadier.',
      },
    ],
  },
  {
    slug: 'practitioner-phone-reachability',
    hypotheses: ['H43'],
    title: 'Practitioner phone-number reachability',
    summary:
      'Can you associate a practitioner in the NDH bulk export with a phone number? A phone can live on the Practitioner record (`Practitioner.telecom`), the role (`PractitionerRole.telecom`), or the referenced location (`Location.telecom`). H43 resolves all three. Result on the 2026-05-08 release: 7,195,270 of 7,196,385 active practitioners (99.98%) carry a phone directly on the Practitioner record; the role/location traversal adds nothing; 1,115 (0.015%) have no phone on any path. A "call this provider" feature can read `Practitioner.telecom` directly.',
    nullHypothesis:
      '`Practitioner.telecom` is sparse: fewer than half of active practitioners carry an on-record phone, and reachability requires the PractitionerRole → Location traversal (the NPPES pattern, where practice phone lives on the location). Rejected: 99.98% carry an on-record phone and the traversal adds nothing.',
    denominator:
      'All active Practitioner resources in the pinned NDH bulk export (7,196,385 at 2026-05-08, `_active = TRUE`). The numerator (7,195,270) counts those with a `system=\'phone\'` telecom entry on the Practitioner record, on any active PractitionerRole resolving to that practitioner, or on any Location referenced by such a role, unioned, then intersected back to the active set so dangling references drop out.',
    dataSource:
      'BigQuery scan of `cms_npd.practitioner`, `cms_npd.practitioner_role`, and `cms_npd.location`: JSON-extracting the `telecom[]` array on each resource and joining roles to locations via the pipe-joined `_location_ids` reference list. Compute script: `analysis/h43_practitioner_phone.py` (capped at the project default `maximum_bytes_billed` via `bq_job_config()`).',
    status: 'published',
    updated: '2026-06-09',
    ogTagline: '99.98% of active practitioners carry a phone right on the Practitioner record.',
    implications: [
      {
        audience: 'Startups + integrators',
        takeaway:
          'Read `Practitioner.telecom` directly: 99.98% of active practitioners carry a phone there. Keep the role → location traversal only as a fallback for the ~1,115 records with nothing on file.',
      },
      {
        audience: 'FHIR implementers',
        takeaway:
          'On-record telecom is phone + fax only in this release. email and url came back empty. Don\'t assume those channels exist without checking the source.',
      },
      {
        audience: 'CMS publishing the data',
        takeaway:
          'Practitioner phone coverage is effectively complete. Release-to-release watch items: the Location layer (May deduped −61%) and the empty email/url channels if those are intended to be populated.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'The pre-registered prior (sparse `Practitioner.telecom`, NPPES-style) was wrong; the measurement corrected it. On-record share and any-path share coincide in this release.',
      },
    ],
  },
  {
    slug: 'endpoint-metadata-coverage',
    hypotheses: ['H44'],
    title: 'Endpoint metadata coverage vs the HTE submission spec',
    summary:
      'The HTE data-release spec (ftrotter-gov/HTE_data_release_specifications) asks submitters for nine endpoint-metadata fields. H44 maps each against the NDH FHIR Endpoint profile (STU1 v1.0.0): two have a structured home (`fhir_endpoint_url` → `Endpoint.address`; `fhir_endpoint_type` → `connectionType` + the use-case extension), two map partially (SMART capabilities → the dynamic-registration extension; general sandbox → the environment-type code), and five have no representation in STU1 at all: developer-documentation, developer-signup, swagger, OpenAPI, and per-instance sandbox URLs. Adopting the spec for those five needs STU2 extensions or out-of-band storage, not data entry. The fill rate of the fields that do have a home is measured against the FHIR-REST Endpoint records.',
    nullHypothesis:
      'Every field the HTE submission spec collects already has a home in the NDH STU1 Endpoint profile, and the FHIR-REST Endpoint records populate those fields at a high rate.',
    denominator:
      'FHIR-REST Endpoint records in the pinned NDH bulk export (`connectionType.code = \'hl7-fhir-rest\'`, 110,973 at 2026-08-20 per H28). Direct Trust HISP addresses (the other 90.2% of the Endpoint table) are excluded: they are clinical-messaging addresses, not queryable FHIR APIs.',
    dataSource:
      'Structural layer: the published NDH STU1 Endpoint profile (hl7.org/fhir/us/ndh/STU1). Empirical layer: one capped BigQuery scan of `cms_npd.endpoint`, presence-scanning the serialized resource for each NDH extension\'s canonical URL. Compute script: `analysis/h44_endpoint_metadata.py` (capped via `bq_job_config()`). Cross-references H1-H5 (SMART `.well-known` discoverability) and H28 (FHIR-REST vs HISP split).',
    status: 'published',
    updated: '2026-06-25',
    ogTagline: 'Five of nine HTE endpoint fields have no home in the NDH FHIR profile yet.',
    implications: [
      {
        audience: 'CMS publishing the data',
        takeaway:
          'Five submission-spec fields (developer docs, signup, swagger, OpenAPI, per-instance sandbox URL) have no element or extension in the STU1 Endpoint profile. Collecting them via the CSV spec creates data with nowhere to land in the FHIR representation until STU2, worth deciding deliberately, not by default.',
      },
      {
        audience: 'FHIR implementers',
        takeaway:
          'Endpoint metadata is sparse in the current NDH. Do not assume the use-case, dynamic-registration, or environment-type extensions are present; check per record. SMART capability is largely auto-discoverable by crawl (81.6% of distinct hosts per H1-H5), so the declared field matters most for the crawl-invisible minority.',
      },
      {
        audience: 'Payer data teams',
        takeaway:
          'If you build against the new submission-spec fields, the developer-docs / swagger / sandbox URLs will arrive out-of-band (not in the FHIR Endpoint resource) until the IG adds extensions. Plan a side-channel rather than expecting them in the bulk export.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'Extension presence is a JSON-wide canonical-URL scan, an upper bound on real usage, reported as a presence scan, not a strict cardinality count.',
      },
    ],
  },
  {
    slug: 'rural-hospital-baseline',
    hypotheses: ['H48'],
    basedOn: [
      {
        name: 'CMS Hospital General Information',
        url: 'https://data.cms.gov/provider-data/dataset/xubh-q36u',
      },
      {
        name: 'USDA ERS Rural-Urban Continuum Codes 2023',
        url: 'https://www.ers.usda.gov/data-products/rural-urban-continuum-codes/',
      },
    ],
    title: 'National rural hospital baseline',
    updated: '2026-08-04',
    summary:
      'Where are the country\'s rural hospitals, and how much of each state\'s hospital capacity is rural? Joining every hospital CMS lists to the USDA county rural classification: 1847 of 5,366 hospitals (34.4%) sit in nonmetro counties, which hold 13.8% of US residents. Rural facilities are roughly 2.5 times as numerous as population alone would imply, because distance rather than density decides where a hospital has to be. 1,338 carry the Critical Access designation, led by Texas (93), Iowa (82), Kansas (82). 239 hospitals could not be matched to a county code and are reported separately rather than assigned to either group.',
    nullHypothesis:
      'The share of a state\'s hospitals located in nonmetro counties tracks the share of its population living in nonmetro counties. Rejected: nationally the two differ by a factor of about 2.5, and the gap varies widely by state, so the two measures cannot substitute for one another in a funding formula.',
    denominator:
      'Every hospital in CMS Hospital General Information with a US state address (5,366 across 50 states and DC; territories are excluded because ERS publishes no continuum code for them). Rural means the hospital\'s county carries USDA ERS Rural-Urban Continuum Code 4 to 9 for 2023.',
    dataSource:
      'Two public files, joined on a normalized county name because CMS and USDA disagree on spacing and punctuation: CMS Hospital General Information and USDA ERS Rural-Urban Continuum Codes 2023. Compute script: `analysis/rural_health_national.py`. No BigQuery and no paid API.',
    status: 'published',
    ogTagline:
      '34.4% of US hospitals sit in nonmetro counties serving 13.8% of the population.',
    implications: [
      {
        audience: 'Regulators',
        takeaway:
          'A rural funding formula weighted by population under-serves facilities; one weighted by facility count over-serves them relative to residents. Both figures belong in the same sentence, and this payload carries them per state.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'Rural hospital share and rural population share are separate measures that rank states differently. Sorting by either alone produces a misleading ordering, so the per-state payload publishes both.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'The county join is the fragile step. CMS writes "MC KEAN" where USDA writes "McKean", and a naive uppercase compare drops that hospital from its state rollup. Normalization is to alphanumerics only, and the 239 hospitals still unmatched are counted rather than silently discarded.',
      },
    ],
  },
  {
    slug: 'pa-rural-hospital-connectivity',
    hypotheses: ['H47'],
    basedOn: [
      {
        name: 'CMS Hospital General Information',
        url: 'https://data.cms.gov/provider-data/dataset/xubh-q36u',
      },
      {
        name: 'USDA ERS Rural-Urban Continuum Codes 2023',
        url: 'https://www.ers.usda.gov/data-products/rural-urban-continuum-codes/',
      },
    ],
    title: 'Pennsylvania rural hospitals: FHIR endpoint publication and EHR concentration',
    updated: '2026-08-04',
    summary:
      'All 187 hospitals CMS lists in Pennsylvania, joined to the certified-EHR service-base-URL bundles their vendors publish under HTI-1. The join answers two questions at once: whether a hospital is reachable by FHIR, and which EHR it runs. Result: 137 of 187 (73%) appear in a vendor bundle. Rural hospitals are not behind. 81% of hospitals in nonmetro counties appear, and 65% of Critical Access hospitals. The EHR market is concentrated: Epic 86, athenahealth 24, MEDITECH 8, TruBridge 7, Oracle Health 5. The structural finding is about how vendors publish, not about coverage: all 137 matched hospitals resolve to an endpoint, but only 51 carry `Organization.endpoint` on their own record. The rest sit beneath a brand-level organization that holds the endpoint, reached through `partOf`. Epic publishes that hierarchical shape (every one of its 1,187 national brand records carries an endpoint, while its 83,678 facility records do not), and the flat-shape vendors put an endpoint on each organization. Both are valid FHIR. An integration that checks only the matched record reports no endpoint for an Epic hospital whose endpoint is live. Separately, none of Epic\'s 84,865 published organizations carries an NPI, so its footprint cannot be joined to NPPES or the NDH on identifier at all.',
    nullHypothesis:
      'Hospitals in nonmetro Pennsylvania counties and Critical Access hospitals publish FHIR endpoints at a materially lower rate than metro hospitals, and a published organization record carries its own endpoint reference. The first half is rejected: rural publication runs above the statewide rate. The second half is rejected in a different way: resolution succeeds for every matched hospital, but for most of them only after following `partOf` to a brand-level record.',
    denominator:
      'The 187 hospitals with a Pennsylvania address in CMS Hospital General Information. County rural status is the USDA ERS Rural-Urban Continuum Code 2023 (4-9 nonmetro), covering 34 of 67 counties. Critical Access is the CMS facility-level federal rural designation, 17 hospitals. The endpoint denominator is the set of Pennsylvania organizations published in certified-EHR bundles (10,177 at the pinned snapshot).',
    dataSource:
      'Five public sources, no BigQuery and no paid API: CMS Hospital General Information; USDA ERS Rural-Urban Continuum Codes 2023; USDA ERS county median household income; Census Population Estimates vintage 2023 for median age and share 65+; and ftrotter-gov/npd_slurp_cehrt_clientfhir_cache, the CMS directory team\'s cache of ONC Lantern certified-EHR bundles. Compute script: `analysis/pa_rural_health.py`.',
    status: 'published',
    ogTagline:
      '137 of 187 PA hospitals resolve to a FHIR endpoint, but only 51 without following partOf.',
    implications: [
      {
        audience: 'Startups + integrators',
        takeaway:
          'Resolve `partOf` before deciding a hospital has no endpoint. Vendors publish in two shapes: an endpoint on each organization, or an endpoint on the brand with facilities hanging beneath it. Checking only the record you matched reports a false negative for every hospital published in the second shape, which is most Epic sites.',
      },
      {
        audience: 'CMS publishing the data',
        takeaway:
          'Two publishing shapes coexist in the HTI-1 bundles and a consumer must handle both. The larger obstacle for NDH ingestion is identifiers: Epic publishes 84,865 organizations nationally with no NPI on any of them, so that footprint cannot be joined to the federal directory on identifier. Naming an expected identifier in the submission spec would do more than requiring an endpoint reference.',
      },
      {
        audience: 'State Medicaid PI offices',
        takeaway:
          'The 50 hospitals with no vendor-bundle match are the list to check first, not a list of hospitals without endpoints. Some publish under a parent system name and federal facilities publish differently. Every row carries its match tier.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'Rural disadvantage does not show up in endpoint publication here, which is worth stating because the opposite is usually assumed. Nonmetro PA counties do carry lower median household income ($59,743 against $71,832) and an older population (23.5% aged 65+ against 20.9%), so the demand-side gap is real even where the connectivity gap is not.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'Hospital-to-vendor matching is by name and city because most bundles omit the NPI, so results are tiered: 114 exact, 23 by token overlap, 50 unmatched. Per-hospital Health Information Organization and TEFCA participation are deliberately absent because no machine-readable participant list exists.',
      },
    ],
  },
  {
    slug: 'state-medicaid-directory-coverage',
    hypotheses: ['H46'],
    basedOn: [
      {
        name: 'CMS Enterprise-CMCS SMA-Endpoint-Directory',
        url: 'https://github.com/Enterprise-CMCS/SMA-Endpoint-Directory',
      },
    ],
    title: 'State Medicaid provider-directory coverage and liveness',
    summary:
      'CMS publishes a directory-of-directories for state Medicaid provider directories (Enterprise-CMCS/SMA-Endpoint-Directory). H46 measures two layers the catalog itself does not report: how many jurisdictions carry a URL, and whether those URLs answer. Result: 32 of the 51 jurisdictions (50 states plus DC) have a listed directory, and 0 of 5 territories do. Of the 32 listed URLs, 27 answered an unauthenticated GET; 5 did not (Arizona times out, Delaware and Kansas redirect-loop, Maine returns 404, Ohio returns 500). So 27 of 51, 52.9%, have a federally-catalogued Medicaid provider directory that a member of the public can actually open. The companion Interoperability and Patient Access endpoint directory in the same repository is still an empty data-gathering workbook with zero states populated.',
    nullHypothesis:
      'Every state has a listed Medicaid provider-directory URL in the CMS catalog, and every listed URL resolves. Rejected on both layers: 19 states carry no URL (DC does), and 5 of the 32 listed URLs fail to resolve.',
    denominator:
      'The 56 jurisdiction rows in `state-medicaid-provider-directories.md` (50 states plus DC, plus 5 territories), pinned at commit 8efa0c2d. Two header rows are excluded; the territory sub-table header in particular reads as a listed directory if not filtered. The liveness denominator is the 32 rows carrying a markdown link.',
    dataSource:
      '`state-medicaid-provider-directories.md` in Enterprise-CMCS/SMA-Endpoint-Directory, pinned at commit 8efa0c2d for reproducibility, plus one HTTP GET per listed URL via curl (identified User-Agent, 25s timeout, redirects followed, no retries in the script; the 5 failures were additionally re-probed by hand before publication). The companion SMAEndpointDirectory.csv was inspected by hand at the same commit and is not parsed by the script. Compute script: `analysis/h46_sma_directory_coverage.py`. Zero BigQuery, zero paid-API cost.',
    status: 'published',
    updated: '2026-08-01',
    ogTagline:
      '27 of 51 jurisdictions have a federally-catalogued Medicaid provider directory that actually opens.',
    implications: [
      {
        audience: 'State Medicaid CMOs',
        takeaway:
          'Check whether your state is one of the 19 with no URL in the CMS catalog, or one of the 5 whose listed link fails. Both are fixable by sending CMS a working URL, and both are visible to anyone who reads the public repository.',
      },
      {
        audience: 'State Medicaid PI offices',
        takeaway:
          'The Interoperability and Patient Access endpoint directory in the same repository is still a blank questionnaire. Submitting your Patient Access and Provider Directory API details now puts your state in the first cohort of a federal endpoint catalog rather than the backfill.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'A listed URL is not a working URL. Any study that counts state directory availability from the CMS catalog alone overstates it by 5 of 32; the liveness probe is the cheap correction and the per-jurisdiction CSV ships alongside the finding.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'The first probe implementation reported 8 failures; three were our own TLS stack failing where curl succeeded. Publishing that number would have named three states as broken incorrectly. The 5 remaining failures were re-probed by hand before publication. 403, 406 and 429 are classified as "refused a crawler" rather than "down"; no listed URL fell into that class in this run.',
      },
    ],
  },
  {
    slug: 'ndh-payer-endpoint-coverage',
    hypotheses: ['H49'],
    title: 'NDH payer endpoint and organization coverage',
    summary:
      'The NDH is discussed in the CMS provider-directory community as the place where payer API endpoints and organization identifiers will live, so a consumer could discover a payer’s public Provider Directory API from one federal index instead of hunting developer portals payer by payer. H49 measures how far the shipped release is from that. Result at 2026-10-07: 997 organizations carry a "pay" type coding and own 7,575 health plans, but none of the 997 carries an endpoint or a telecom entry. At least 194 of 111,259 FHIR REST endpoints are payer provider-directory addresses (25 matched by URL path only, 144 by host only, 25 by both), and none of them is linked to a payer organization or a health plan from either side. So the file says who the payers are and, separately, lists some of their directories, without connecting the two. The Capital BlueCross control directory URL is not in the index, though the same payer’s Medicare Advantage directory is, at another address. The 2026-10-14 figure of 50 directory addresses counted only URLs that name a directory and was a floor; see the correction in the notes.',
    nullHypothesis:
      'The NDH carries payer organizations and their public Provider Directory API endpoints, so it can serve as a discovery index for payer directories. Rejected on both halves at 2026-05-08. At 2026-10-07 the first half holds: 997 payer organizations own 7,575 health plans. The second half still fails as an index: at least 194 payer directory addresses are in the file, but none is linked to a payer organization or plan, and no payer organization carries an endpoint.',
    denominator:
      'The 111,259 Endpoint resources with connectionType.code = hl7-fhir-rest in the pinned 2026-10-07 NDH release (Direct Trust HISP addresses are messaging endpoints and are excluded per H28). The organization-type denominator is the Organization resources that carry any type coding.',
    dataSource:
      'The 2026-10-07 NDJSON streamed directly (analysis/h49_recheck_release.py) for the headline, classification and linkage, with directory classification in analysis/payer_directory.py: URL path or host, where the host signal comes from CMS contract IDs in the release’s own InsurancePlan resources and short hand-checked host lists. Capped BigQuery scans of cms_npd.endpoint and cms_npd.organization (analysis/h49_ndh_payer_endpoints.py) refresh the detail block. Each classified address and the control directory are probed by curl with no credentials, and the results are recorded with the probe date.',
    status: 'published',
    updated: '2026-10-16',
    ogTagline:
      '997 payer organizations, at least 194 payer directories, no link between them.',
    implications: [
      {
        audience: 'CMS publishing the data',
        takeaway:
          'Two concrete gaps, both additive rather than breaking. No payer organization carries an endpoint, and none of the payer directory addresses the file does carry names a managingOrganization or is listed by a payer organization or health plan, so a directory cannot be resolved to the payer it serves. And at least one live, mandated directory is indexed under an address other than the one the payer publishes: the Capital BlueCross control URL is absent while its Medicare Advantage directory is present elsewhere, which means coverage cannot be checked by URL alone.',
      },
      {
        audience: 'Startups + integrators',
        takeaway:
          'The 2026-10-07 release carries at least 194 payer provider-directory addresses (25 matched by URL path only, 144 by host only, 25 by both). By URL shape, 138 are CMS Medicare Advantage bulk files, 50 are FHIR API base addresses and 6 are unfilled templates. Probed on 2026-10-16 without credentials, 38 of the 50 API addresses returned data to a Practitioner search and 117 of the 138 bulk files returned their index; 9 sit on QA or UAT hosts. None is linked to a payer organization or a health plan from either side. You can find a directory in the file, but you cannot get from a payer or plan to its directory through the NDH.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'Classifying payers by organization name does not work here. Every Pennsylvania organization matching payer-like name patterns is a provider, such as KEYSTONE RURAL HEALTH CENTER. Host-based classification of the endpoint URL is the workable route, and the per-endpoint CSV ships alongside this finding.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'The directory count is a floor, not a census. An address counts when its URL names a directory or its host is shown to serve a payer’s directory (a CMS contract ID from the release’s InsurancePlan resources, or a short hand-checked list); a directory that does neither is missed, and 86 addresses in the same CMS batch match neither signal. Payer-name matching is not used, because it matches provider EHR servers. The control probe still matters: it separates "payers built nothing" from "the index does not carry it".',
      },
    ],
  },
  {
    slug: 'payer-seed-coverage',
    hypotheses: ['H56'],
    basedOn: [
      {
        name: 'CMS Payer Endpoint Seed (beta, CC0)',
        url: 'https://github.com/ftrotter-gov/CMSPayerEndpointSeed',
      },
      {
        name: 'CMS National Provider Directory public use files',
        url: 'https://directory.cms.gov/',
      },
    ],
    title: 'CMS payer endpoint seed: how much reaches the NDH, and how much answers',
    summary:
      'CMS now curates the payer data it plans to publish through the National Provider Directory in a public seed repository: one file per payer, with its Medicare Advantage contracts and plans and, for each group of plans, the endpoints a client should call. H49 found that the bulk release names payers and lists some payer directories without connecting the two. H56 uses the seed as the stated intent and measures how much of it reaches the bulk release, whether what arrives is attached to the payer it serves, and whether the listed provider directory endpoints answer an unauthenticated request. Registered on 2026-11-03 after a first look at the data, which is disclosed here: at seed commit d3e8cdf, 784 payer files, 489 of them with at least one endpoint and 419 with a provider directory URL, 772 distinct directory URLs, and at least 45 of those present in the 2026-10-07 Endpoint file. The seed covers Medicare Advantage only at registration.',
    nullHypothesis:
      'The payer endpoints CMS curates in its own seed repository reach the NDH bulk release attached to the payer organization or health plan they serve, and the provider directory endpoints among them answer an unauthenticated request.',
    denominator:
      'Distinct endpoint URLs in the seed at a recorded commit, and separately the seed’s Medicare Advantage contract IDs and plans. Payer files that are redirect stubs are excluded. The NDH side is the hl7-fhir-rest Endpoint resources, InsurancePlan resources and payer-typed Organization resources of the pinned release.',
    dataSource:
      'github.com/ftrotter-gov/CMSPayerEndpointSeed (CC0, labelled beta), cloned at a recorded commit, and the pinned NDH release’s Endpoint, InsurancePlan and Organization NDJSON streamed directly. Compute script: analysis/h56_payer_seed_coverage.py, with the seed flattened by analysis/payer_seed.py. Each distinct directory URL is probed with curl and no credentials, at most two requests in flight per host.',
    status: 'pre-registered',
    updated: '2026-11-03',
    implications: [
      {
        audience: 'CMS publishing the data',
        takeaway:
          'The seed already holds the payer-to-endpoint link the bulk release lacks. The measurement here shows how much of it survives into the release and in what form, and lists the seed entries that are not usable as listed.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'The seed’s EIN identifiers are not read or republished. Endpoints on staging or test hosts are flagged and probed, not dropped. A URL’s shape (API or bulk file) is taken from the URL, not from the key it is listed under, because some keys for an API hold a web page or a zip file.',
      },
    ],
  },
  {
    slug: 'nppes-record-agreement',
    hypotheses: ['H57'],
    basedOn: [
      {
        name: 'CMS National Provider Directory public use files',
        url: 'https://directory.cms.gov/',
      },
      {
        name: 'NPPES monthly full replacement file (NPI Registry downloadable file)',
        url: 'https://download.cms.gov/nppes/NPI_Files.html',
      },
    ],
    title: 'Does the directory agree with NPPES, fact by fact?',
    summary:
      'Most of what the National Provider Directory says about a provider starts in NPPES, the federal register of NPIs. H57 asks, for each release, how often the two still say the same thing about the same NPI, one fact at a time: the name, the practice state, the taxonomy code (counted as agreeing when the directory’s code appears in any of the 15 NPPES taxonomy slots), and whether the NPI is active. It is the record check on each provider profile page, added up across the whole release. Each fact is reported on its own, with its own count of records where both sides state it, because a missing value and a different value are separate problems.',
    nullHypothesis:
      'For each of the four facts (name, practice state, taxonomy in any slot, active status), the directory and the NPPES monthly file agree on at least 99% of the records where both state the fact.',
    denominator:
      'Practitioner and Organization records in each archived release whose NPI is in the one NPPES monthly file loaded, the November 2026 file. CMS keeps only the current monthly file, so every release, May 2026 included, is compared with that same file, and each point states the number of days between the NPPES file date and the release date. Counted separately per fact, over the records where both the directory and NPPES carry a value for it. Records whose NPI is not in the NPPES file are counted and reported, not dropped.',
    dataSource:
      'The AINPI release archive (every release since 2026-05-08, read directly from the archive files), joined on NPI to the NPPES monthly full replacement file loaded by analysis/nppes_monthly.py, with that file’s own freshness check. Before any release is compared, the NPPES file’s newest enumeration date is checked against the release date, so a stale reference file cannot turn into false disagreement.',
    status: 'pre-registered',
    updated: '2026-12-18',
    implications: [
      {
        audience: 'Everyone using NDH',
        takeaway:
          'Where the two disagree, neither side is assumed right. The count says how often a reader of the directory would get a different answer from NPPES, and which fact moves.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'A monthly NPPES file is a snapshot too. A provider who changed a field between the NPPES file date and the release date reads as a disagreement, so the gap between the two dates is published with every point.',
      },
    ],
  },
  {
    slug: 'record-staleness',
    hypotheses: ['H58'],
    title: 'Can staleness be measured from the directory files?',
    summary:
      'A directory that is kept current should carry fewer stale records over time. To measure that from outside, each record needs a date that says when its content last changed. The only candidate in the files is meta.lastUpdated. H58 first checks whether that date varies inside a release, record by record, or is stamped on every record when the file is exported. Only if it carries real edit dates does a staleness measure follow. If it is an export stamp, this registration records that staleness cannot be measured from these files, and no staleness number is published.',
    nullHypothesis:
      'meta.lastUpdated is stamped at export: within each release and resource type, nearly every record carries the same date, on or just before the release date, so it says nothing about when a record last changed.',
    denominator:
      'Every record of the six resource types in each archived release: Practitioner, PractitionerRole, Organization, OrganizationAffiliation, Location and Endpoint. Records with no meta.lastUpdated are counted separately.',
    dataSource:
      'The AINPI release archive, every release since 2026-05-08, read directly from the archive files. The check counts distinct lastUpdated values and their spread per release and resource type. It extends H18, which found an export stamp in one release.',
    status: 'pre-registered',
    updated: '2026-12-18',
    implications: [
      {
        audience: 'Regulators',
        takeaway:
          'If the date is an export stamp, a claim that the directory is getting fresher cannot be checked from the public files alone, by anyone. That is itself the finding.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'No proxy is substituted. A record that is unchanged between two releases is not the same as a record that was checked and found current, so release-to-release diffs are not reported as staleness.',
      },
    ],
  },
  {
    slug: 'unresolved-references',
    hypotheses: ['H59'],
    title: 'References that point at nothing',
    summary:
      'Directory records point at each other: a role names the organization and the places where a clinician works and the endpoints used to reach them, an affiliation names two organizations, and an endpoint names the organization that manages it. A pointer is only useful if the record it names is in the same release. H59 counts, per release, the organization, location and endpoint references in PractitionerRole, OrganizationAffiliation and Endpoint, and how many of them name a record the release does not contain. Presence and resolution are counted separately, as H50 does, because a missing pointer and a pointer to nothing are different problems with different fixes. It extends the role-references check, which covers the practitioner and organization pointers on roles only.',
    nullHypothesis:
      'In every release, at least 99% of the organization, location and endpoint references that are present resolve to a record in the same release, for each of the three referring resource types.',
    denominator:
      'Each reference present in PractitionerRole (organization, location, endpoint), OrganizationAffiliation (organization, participatingOrganization, location, endpoint) and Endpoint (managingOrganization), counted per field and per release. A list counts once per entry. Records with no reference in a field are counted as absent, not as unresolved.',
    dataSource:
      'The AINPI release archive, every release since 2026-05-08, read directly from the archive files. Rule unresolved-references in the open ndh_quality package (CC0), run by analysis/dq_run.py.',
    status: 'pre-registered',
    updated: '2026-12-18',
    implications: [
      {
        audience: 'FHIR implementers',
        takeaway:
          'A client walking from a role to its location or endpoint needs to know how often that step returns nothing. The count is per field, so a resolver can be built around the weak ones.',
      },
      {
        audience: 'CMS publishing the data',
        takeaway:
          'An unresolved reference is a defect inside one release that a build-time check can catch. The per-field counts say where.',
      },
    ],
  },
  {
    slug: 'endpoint-org-linkage',
    hypotheses: ['H50'],
    title: 'Endpoint-to-organization linkage',
    summary:
      'An endpoint is only actionable if you can say whose it is. "There is a FHIR server at this URL" answers nothing on its own; "this URL belongs to the organization with NPI 1234567890" is what an integrator or a payer doing network validation needs. H50 measures how often Endpoint.managingOrganization is present and resolvable, and publishes the crosswalk it produces. Result at 2026-08-20: 16,262 of 110,973 FHIR REST endpoints (14.7%) resolve to a managing organization, leaving 94,711 URLs with no owner in the directory. It was 19,334 of 114,071 (16.9%) at 2026-05-08, so attribution moved backwards; the endpoint count fell too, meaning some of the change is removal rather than lost names. 88 references are present but point at an organization the file does not contain. The crosswalk this yields is published as a CSV alongside this finding. Update 2026-12-10: the link a consumer uses runs the other way, from a record that lists an endpoint. On the 2026-12-09 release 37,194 of 122,621 FHIR REST endpoints (30.3%) are listed by an Organization or PractitionerRole and 85,427 by none; 20,079 (16.4%) lead to an organization that exists. Every resolved managingOrganization names a practice that also lists the endpoint, not a hosting vendor (analysis/endpoint_linkage_both_directions.py).',
    nullHypothesis:
      'Endpoints in the NDH carry a resolvable managingOrganization, so a FHIR base URL can be attributed to an organization. Rejected: 83.1% of FHIR REST endpoints have no organization link.',
    denominator:
      'The 110,973 Endpoint resources with connectionType.code = hl7-fhir-rest in the pinned 2026-08-20 release. Direct Trust addresses (1,017,196) are reported separately and excluded from the crosswalk, because they are messaging addresses rather than callable base URLs per H28.',
    dataSource:
      'Three capped joins of cms_npd.endpoint against cms_npd.organization, reconstructing the FHIR reference as CONCAT("Organization/", o._id). Presence and resolvability are counted separately so a dangling reference could not be scored as a success. Compute script: analysis/h50_endpoint_org_linkage.py. Under a cent per run.',
    status: 'published',
    updated: '2026-08-15',
    ogTagline:
      '16.9% of NDH FHIR endpoints can be attributed to an organization. The rest are URLs with no owner.',
    implications: [
      {
        audience: 'Startups + integrators',
        takeaway:
          'The published crosswalk at /api/v1/findings/endpoint-org-crosswalk.csv resolves FHIR base URLs to an organization and its NPI. Use it rather than re-deriving the join. For the other 85%, the NDH cannot tell you whose endpoint it is, so plan a fallback rather than assuming attribution is available. H51 shows vendor files close most of that gap.',
      },
      {
        audience: 'FHIR implementers',
        takeaway:
          'Host is not a proxy for organization. EHR vendors host thousands of tenants on one domain, so api.platform.athenahealth.com identifies the vendor and never the practice. Only managingOrganization distinguishes them, which is precisely what is missing for most endpoints.',
      },
      {
        audience: 'CMS publishing the data',
        takeaway:
          'The shortfall is concentrated, not uniform, so it is addressable per vendor. Of the 23 hosts carrying at least 100 endpoints, 13 publish no organization link on any of them, covering 43,601 endpoints; others attribute most of theirs. H51 then found the stronger version of this: those same vendors publish the organization names themselves, against the same URLs, so 65% of the gap can be closed by ingesting files that are already public rather than by asking anyone to collect anything new.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'Presence and resolvability are reported separately on purpose. A reference can exist and point at nothing, and counting presence alone would score dangling references as successes. In this release 724 of the managingOrganization references dangle, against 94,711 that are simply absent. The gap is overwhelmingly absence, not breakage, and that distinction matters because absence is fixed by populating a field while breakage is fixed by repairing referential integrity.',
      },
    ],
  },
  {
    slug: 'vendor-endpoint-attribution',
    hypotheses: ['H51'],
    title: 'Vendor-published endpoint files can name most of what the NDH cannot',
    summary:
      'The point of a provider directory is to get someone from a name they recognise to a system they can connect to. A patient leaves an appointment and wants their records; an app has to turn "the clinic I visited" into "the FHIR endpoint that serves it". H50 found that 94,711 of the NDH’s FHIR endpoints carry no organization, which breaks exactly that lookup. H51 asks whether the missing names exist anywhere. They do: certified EHR vendors publish their own endpoint directories, naming the organization against the same URLs. Matching eight of the largest against the NDH, 61,432 of the 94,711 unattributed endpoints (65%) could be named from files that are public today, and 29,745 resolve to an NPI directly. That moves endpoint attribution from 14.7% to 70.0% without anyone collecting new data.',
    nullHypothesis:
      'The organization behind an unattributed NDH endpoint is not recorded in any public source, so the gap can only be closed by new collection. Rejected: 65% of the gap is already published by the EHR vendors against the same URLs.',
    denominator:
      'The 94,711 Endpoint resources with connectionType.code = hl7-fhir-rest and no managingOrganization in the pinned 2026-08-20 NDH release. The vendor side is eight of the largest publishers catalogued in ONC’s Lantern; over 200 further sources exist, so every figure here is a floor.',
    dataSource:
      'Eight public vendor endpoint files (Epic’s SMART User-access Brands bundle plus HTI-1 service base URL lists from athenahealth, eClinicalWorks, Office Ally, Practice Fusion, PointClickCare, Veradigm and Oracle Health), matched by exact normalized URL against one capped scan of cms_npd.endpoint. Compute script: analysis/h51_vendor_endpoint_attribution.py.',
    status: 'published',
    updated: '2026-08-16',
    ogTagline:
      '76% of the endpoints the NDH cannot name are already named by the vendors, in public files.',
    implications: [
      {
        audience: 'CMS publishing the data',
        takeaway:
          'This changes the ask from "get vendors to populate a field" to "ingest the field the vendors already publish". PointClickCare publishes 4,015 endpoints and the NDH holds exactly 4,015 of them at zero attribution, so the name was available at ingest time. ONC’s Lantern already aggregates over 200 of these sources.',
      },
      {
        audience: 'FHIR implementers',
        takeaway:
          'Epic publishes a SMART User-access Brands bundle rather than a flat list: 96,190 organizations hanging off 764 endpoint URLs, every one resolving through partOf, refreshed daily. The hierarchy is the more useful shape, because naming one endpoint names every care site beneath it. Resolving it requires handling urn:uuid references and walking partOf; a naive resolver returns zero matches.',
      },
      {
        audience: 'Startups + integrators',
        takeaway:
          'The merged crosswalk ships as a CSV: URL, organization, NPI where the vendor publishes one, and whether the NDH already knows the owner. It is the missing half of the post-appointment connection problem, which needs an organization-to-endpoint lookup rather than a provider search.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'Two traps worth repeating. Epic references bundle entries by urn:uuid rather than Type/id, and a naive resolver silently returns zero rather than erroring, which is the same failure that produced a wrong published claim about Epic in H47. And the vendor files carry visible test data, including an organization called "Practice Fusion Test Test account" and an address line reading "Helloooo This is important", so anything built on them needs a junk filter.',
      },
    ],
  },
  {
    slug: 'payer-affiliation-gap',
    hypotheses: ['H52'],
    basedOn: [
      {
        name: 'Capital BlueCross public FHIR provider directory (CMS-9115-F)',
        url: 'https://providerdirectory-api.capbluecross.com/r4',
      },
      {
        name: 'CMS National Provider Directory public use files',
        url: 'https://directory.cms.gov/',
      },
      {
        name: 'CMS Doctors and Clinicians National Downloadable File',
        url: 'https://data.cms.gov/provider-data/dataset/mj5m-pzi6',
      },
    ],
    title: 'Payer directories carry the affiliation the NDH leaves empty',
    summary:
      'The NDH’s largest structural gap is not endpoints, it is roles: 73% of active practitioners carry no PractitionerRole at all, so they have no organization, so no endpoint path exists for them at any confidence. Medicare claims data was the obvious way through, and it closed only 2.5% of the gap, because CMS’s Doctors and Clinicians file draws on the same Medicare enrollment population that already has roles. Payer directories draw on network contracts instead. H52 takes one payer’s entire public FHIR directory, published under the CMS-9115-F Patient Access rule, and measures how much affiliation it adds against the NDH and CMS DAC together.',
    nullHypothesis:
      'A payer FHIR directory adds no organizational affiliation beyond what the NDH and CMS DAC already publish, so the share of payer-listed practitioners gaining a net-new affiliation is indistinguishable from zero.',
    denominator:
      'Every practitioner published in the Capital BlueCross public FHIR provider directory carrying a well-formed, check-digit-valid NPI, measured against the whole directory rather than a sample. Reported alongside the directory’s own practitioner count so the NPI publication rate stays visible.',
    dataSource:
      'The Capital BlueCross public unauthenticated FHIR provider directory (providerdirectory-api.capbluecross.com/r4), a Da Vinci PDex Plan-Net server published under CMS-9115-F, harvested in full by analysis/harvest_payer_directory.py and joined against cms_npd.practitioner, cms_npd.practitioner_role and cms_npd.cms_dac_clinician_org. Compute script: analysis/h52_payer_affiliation_gap.py.',
    status: 'in-progress',
    updated: '2026-08-16',
    implications: [
      {
        audience: 'CMS publishing the data',
        takeaway:
          'Every payer subject to CMS-9115-F already publishes a provider directory containing the practitioner-to-organization edge the NDH is missing. The affiliation does not have to be collected from providers again; it has to be read from directories that are already public and already mandated.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'Two source-side defects change the counts and are measured rather than worked around. Capital BlueCross serves every PractitionerRole twice under one id, once naming the payer and once naming the real practice, so Bundle.total double-counts and any consumer deduplicating on id discards half the organizations. And _count is ignored: the page stride is fixed at 20 whatever is requested, so sizing a harvest from _count silently under-fetches.',
      },
      {
        audience: 'FHIR implementers',
        takeaway:
          'The NPI is present but marked four different ways across publishers, and three of them return nothing to a parser that reads only identifier.system. Capital BlueCross puts the practitioner NPI in identifier.type.coding and marks organization NPIs with no code at all, only assigner.display "CMS". A first pass here read 2,000 practitioners and reported zero NPIs.',
      },
    ],
  },
  {
    slug: 'ndh-new-resource-types',
    hypotheses: ['H55'],
    title: 'What arrived when the NDH went from six resource types to eight',
    summary:
      'The 2026-08-20 release added HealthcareService and InsurancePlan, announced as payer and health-plan data arriving. It is, and the shape of what arrived decides whether a consumer can use it. InsurancePlan is complete on arrival: 233 health plans, every one naming an owning organization, across 27 payers now carrying a `pay` organization type that did not exist in the previous release. HealthcareService is not: 54,445 resources of which 0.5% name a location, exactly one names a provider, and none carry a service name, type or specialty. It is a network-membership join wearing the name of a service description.',
    nullHypothesis:
      'A newly added resource type is populated to the same completeness as the established ones, so field presence on HealthcareService and InsurancePlan is indistinguishable from that on Organization or Practitioner.',
    denominator:
      'Every resource in the 04-HealthcareService and 05-InsurancePlan files of the named release, read whole from the published NDJSON. No sampling. Field presence is counted at the top level of each resource.',
    dataSource:
      'The NDH bulk export resolved through directory.cms.gov/downloads/manifest.json, streamed directly rather than through BigQuery: there are no warehouse tables for these types yet, and a release should be characterizable the day it lands. Compute script: analysis/h55_new_resource_types.py.',
    status: 'published',
    updated: '2026-08-20',
    ogTagline:
      'One of the two new resource types is complete on arrival. The other carries no descriptive field at all.',
    implications: [
      {
        audience: 'Startups + integrators',
        takeaway:
          'Do not design against HealthcareService as a service catalogue yet. It carries a network-reference extension and almost nothing else, so it answers "is this provider in this network" and not "what is offered here". InsurancePlan, by contrast, is usable today and gives you plan-to-payer ownership directly.',
      },
      {
        audience: 'CMS publishing the data',
        takeaway:
          'InsurancePlan.type is free text rather than a coded element, and the same product appears under several spellings in one file. Coding that field costs nothing now and saves every downstream consumer writing their own normaliser.',
      },
      {
        audience: 'Everyone using NDH',
        takeaway:
          'Payer identity arrived in this release and payer reachability did not. 27 payer organizations now exist and none of them carries an endpoint, which is the companion result in H49.',
      },
    ],
  },
  {
    slug: 'role-gap-composition',
    hypotheses: ['H54'],
    basedOn: [
      {
        name: 'CMS National Provider Directory public use files',
        url: 'https://directory.cms.gov/',
      },
      {
        name: 'NPPES NPI registry (BigQuery public dataset)',
        url: 'https://download.cms.gov/nppes/NPI_Files.html',
      },
      {
        name: 'NUCC Health Care Provider Taxonomy code set',
        url: 'https://www.nucc.org/index.php/code-sets-mainmenu-41/provider-taxonomy-mainmenu-40',
      },
      {
        name: 'CMS Medicare Fee-For-Service Public Provider Enrollment',
        url: 'https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment',
      },
    ],
    title: 'The role gap is a Medicare-billing gap',
    // Lead story. It is the newest finding and it changes how every other
    // number on this site should be read: a coverage percentage is really a
    // statement about Medicare-billing specialties. A reader who sees any
    // other headline first will over-read it.
    featured: true,
    ogTagline:
      'Directory coverage is not evenly spread across the professions it appears to describe. It tracks who bills Medicare.',
    heroStats: [
      { label: 'Advanced practice with a role', value: '77.9%' },
      { label: 'Pharmacy with a role', value: '526 of 12,465' },
      { label: 'PA practitioners measured', value: '230,837' },
    ],
    summary:
      'Every coverage percentage this project publishes divides by the NDH’s active Practitioner set, and nobody had checked what is in it. Measured across every active Pennsylvania practitioner against their NPPES taxonomy: role coverage does not vary a little between professions, it varies by orders of magnitude, and it tracks who bills Medicare rather than who practises. At 2026-08-20, 82.0% of advanced-practice clinicians and 74.3% of physicians carry a PractitionerRole, against 24.6% of therapists, 22.9% of behavioral-health providers, 13.3% of dentists, 4.8% of nurses and 4.2% of pharmacy providers. The 2026-08-20 release narrowed every one of those gaps: at 2026-05-08 the same figures were 77.9%, 69.8%, 19.6%, 14.8%, 4.7%, 2.7% and 1 of 12,995. The consequence is that an endpoint-coverage number is really a statement about Medicare-billing specialties, and the directory publishes no field that says so.',
    nullHypothesis:
      'Role coverage is independent of provider taxonomy, so the share of practitioners carrying a PractitionerRole is statistically indistinguishable across NUCC groupings.',
    denominator:
      'Every active Practitioner resource in the pinned NDH release whose practice state is the audited state and which carries a non-null NPI, joined to NPPES for taxonomy. Reported whole; no sampling. The NPPES join is unfiltered by state on purpose, because a state predicate costs the same in BigQuery and would drop the 6,383 Pennsylvania practitioners whose NPPES practice address is recorded elsewhere.',
    dataSource:
      'cms_npd.practitioner and cms_npd.practitioner_role from the pinned NDH release, joined to bigquery-public-data.nppes.npi_raw for taxonomy and deactivation, categorized through the NUCC Health Care Provider Taxonomy code set (analysis/nucc_taxonomy.py, newest available release), with the CMS enrollment path supplied by analysis/ingest_pecos_affiliations.py. Compute script: analysis/h54_role_gap_composition.py.',
    status: 'published',
    updated: '2026-08-16',
    implications: [
      {
        audience: 'Everyone using NDH',
        takeaway:
          'A directory-wide endpoint or affiliation percentage is not evenly distributed across the professions it appears to describe. Quoting it without the profession breakdown reads as a claim about all clinicians when the measurement is dominated by the Medicare-billing ones. The per-category rates ship in the finding JSON so the qualified version is as easy to cite as the headline.',
      },
      {
        audience: 'CMS publishing the data',
        takeaway:
          'A consumer cannot currently tell a specialty with genuinely no digital presence from one the directory simply does not describe. Both look like an empty PractitionerRole. Publishing the provenance of each role, or its absence, would separate them without collecting anything new.',
      },
      {
        audience: 'Methodology readers',
        takeaway:
          'The registered prior was that the gap is mostly NPIs holding no patient record, and the data rejected it. Students, pharmacy, aides, transport, suppliers and facilities together are 5.2% of the active set, so removing them moves coverage by about a point. That prior is kept in the record rather than quietly replaced, and it is why the finding reports profession spread instead.',
      },
    ],
  },
  {
    slug: 'cehrt-endpoint-coverage-gap',
    hypotheses: ['H45'],
    title: 'CEHRT-published FHIR endpoints missing from the NDH, by state',
    summary:
      'Certified EHR vendors must publish service-base-URL bundles under the HTI-1 rule: org name, address, often an NPI, and the FHIR endpoint URL. ONC\'s Lantern aggregates them, and the CMS directory team\'s public scrape (DSACMS/npd_ehr_fhir_npi_slurp, cached at ftrotter-gov/npd_slurp_cehrt_clientfhir_cache) flattens them into joinable records: 7,999 Organization entries and 31,255 Endpoint entries across 17 vendor hosts at the 2026-07-10 snapshot. H45 joins that scrape against the NDH to measure, per state, how many provider organizations with a publicly-published EHR FHIR endpoint either have no matching NDH Organization or match one that carries zero Endpoint references. The baseline from H5: 98.7% of NDH organizations carried no endpoint at all in the 2026-04-09 release.',
    nullHypothesis:
      'The NDH already carries a FHIR endpoint for at least 90% of organizations that publish one through their certified EHR vendor\'s HTI-1 service-base-URL bundle, and the residual gap shows no meaningful state-level concentration.',
    denominator:
      'Organization entries in the CEHRT client-FHIR scrape that carry a US state and match an NDH organization. The registered join was NPI-primary with a normalized name-plus-state fallback. Measured 2026-08-04, that ordering does not hold: of 287,916 published organizations, 148,757 (51.7%) carry a valid NPI, but 139,159 of those belong to athenahealth alone. Excluding athenahealth the rate is 9,598 of 148,650 (6.5%), and 101 of 191 vendors publish no NPI on any organization. Name-plus-city is therefore the primary method for roughly half the population, not the fallback, and every matched row carries its tier (exact, token-overlap, or unmatched) so the join quality stays visible. Pennsylvania, run first, resolved 114 exact, 23 by token overlap, and 50 unmatched of 187 hospitals.',
    dataSource:
      'Public GitHub cache of the Lantern-derived CEHRT endpoint scrape (ftrotter-gov/npd_slurp_cehrt_clientfhir_cache), joined to `cms_npd.organization` and `cms_npd.endpoint` in BigQuery, one capped scan via `bq_job_config()`. Cross-references H5 (orgs without endpoints) and H28 (FHIR-REST vs HISP split). Per-state gap counts feed the /states/[state] slices.',
    status: 'pre-registered',
    updated: '2026-07-13',
    ogTagline:
      'EHR vendors already publish org-to-endpoint mappings the NDH lacks. H45 measures the gap, state by state.',
    implications: [
      {
        audience: 'CMS publishing the data',
        takeaway:
          'The directory team\'s own Lantern scrape is the ingestion candidate; H45 quantifies what it would close, per state, against the 98.7% zero-endpoint baseline (April release). That is the before-number to cite when the ingest lands.',
      },
      {
        audience: 'Startups + integrators',
        takeaway:
          'If the NDH shows no endpoint for an organization, a publicly-published CEHRT endpoint may still exist. Until the gap closes, check the HTI-1 service-base-URL bundles (or Lantern) as a second source before concluding an org is unreachable by FHIR.',
      },
      {
        audience: 'State Medicaid PI offices',
        takeaway:
          'The per-state gap count is a concrete, verifiable measure of how much of your state\'s provider-endpoint infrastructure is invisible in the federal directory today, with public data on both sides of the join.',
      },
      {
        audience: 'FHIR implementers',
        takeaway:
          'Vendor-published Organization entries carry NPIs and addresses of varying quality; the match rate itself (NPI-join vs name+state fallback) is reported so you can judge how far self-published HTI-1 bundles can be trusted as a directory source.',
      },
    ],
  },
  {
    slug: 'endpoint-liveness',
    hypotheses: ['H1', 'H2', 'H3', 'H4', 'H5'],
    title: 'Endpoint liveness',
    summary:
      'What share of FHIR-REST endpoints in the NPD are actually reachable, parseable, and SMART-capable? Scored L0 through L7 per the ainpi-probe crawler.',
    nullHypothesis:
      'FHIR-REST endpoints are reachable and conformant at or above the implied 85% network-adequacy ceiling.',
    denominator:
      'Distinct FHIR-REST hosts after deduping `Endpoint` resources by hostname (2,974 in the 2026-04-09 release). NOT the count of `Endpoint` records, NOT practitioners: many endpoint records share a base URL.',
    dataSource:
      'CMS NPD bulk export + live HTTP probes run by the `ainpi-probe` crawler against declared `Endpoint.address` URLs.',
    status: 'published',
    ogTagline: 'How many NDH endpoints are actually alive?',
    implications: [
      { audience: 'Methodology readers', takeaway: 'The reachability rates (93.3% HTTP, 85.4% CapabilityStatement, 81.6% SMART, 90.3% Practitioner search) describe distinct FHIR-REST HOSTS, not practitioners. Practitioner-level reachability is dramatically lower because 98.7% of organizations in the federal directory carry zero `Endpoint` references at all; even when a host is alive, only a small share of practitioners hang off it via the practitioner → role → managing_org → endpoint chain. Read host-level rates as upper-bound technical reachability, not a patient-access proxy.' },
      { audience: 'Payer data teams', takeaway: 'If you build integrations against declared NDH FHIR endpoints, expect 14.6% to fail at /metadata and 18.4% to lack a valid SMART well-known. budget for partial availability rather than treating endpoint presence as functional.' },
      { audience: 'Provider data teams', takeaway: 'An endpoint URL in NDH does not prove your endpoint works. Audit yours against ainpi-probe L0-L7: DNS, TLS cert expiry, CapabilityStatement conformance, SMART discovery, unauthenticated Practitioner search.' },
      { audience: 'Regulators', takeaway: 'Technical reachability (90.4% L7) vs SMART discovery compliance (81.6%) is a 9-point gap. If rules start citing SMART conformance, current NDH is below the implied bar.' },
      { audience: 'FHIR implementers', takeaway: 'Zero R5 endpoints, zero R2: NDH is a pure R4 population. Don\u2019t spend cycles on R5 compatibility testing for this directory.' },
    ],
  },
  {
    slug: 'npi-taxonomy-correctness',
    hypotheses: ['H9', 'H10', 'H11', 'H12', 'H13'],
    title: 'NPI and taxonomy correctness',
    summary:
      'Do NDH NPIs pass the Luhn check, exist in NPPES, and agree with NPPES on name and primary specialty? NUCC taxonomy validity + currency.',
    nullHypothesis:
      'NPI structural validity is ≥99.9% and NDH-to-NPPES agreement on name and primary specialty is within documented drift thresholds.',
    denominator:
      'All `Practitioner` and `Organization` resources with an NPI identifier.',
    dataSource:
      'CMS NPD bulk export joined against the NPPES monthly full dissemination file (V.2) and the current NUCC quarterly code set.',
    status: 'published',
    ogTagline: 'Do NDH NPIs match NPPES?',
    implications: [
      { audience: 'Payer data teams', takeaway: 'When comparing NDH specialty to NPPES, match against all 15 NPPES taxonomy slots, NOT just slot 1. 15% of NPPES records have their TRUE primary (switch=Y) in a non-slot-1 position, and 6% of NDH Practitioners legitimately match only an NPPES secondary board (dual-specialists).' },
      { audience: 'FHIR implementers', takeaway: 'NDH uses TWO specialty code systems on two resources: NUCC on Practitioner.qualification, CMS Medicare Types on PractitionerRole.specialty. A consumer filtering on one won\u2019t interoperate with one using the other. Apply the CMS-published Medicare/NUCC crosswalk (updated quarterly) to bridge.' },
      { audience: 'Regulators', takeaway: '0.79% of NDH NPIs (86K) don\u2019t exist in NPPES at all. 3.49% (379K) are deactivated in NPPES but still live in NDH. NDH\u2019s update cadence lags NPPES by the gap window between releases.' },
      { audience: 'Researchers', takeaway: '99.98% CMS structural validity + 99.83% NUCC validity = the underlying code quality is excellent. The interesting signal is inconsistency BETWEEN code systems for the same practitioner (14% fail the crosswalk check), not invalid codes themselves.' },
    ],
  },
  {
    slug: 'temporal-staleness',
    hypotheses: ['H18'],
    title: 'Temporal staleness',
    summary:
      'How current is the NDH? Distribution of `meta.lastUpdated` vs 30-day (CMS-9115-F) and 90-day (REAL Health Providers Act / No Surprises Act) thresholds.',
    nullHypothesis:
      'A majority of resources carry a `meta.lastUpdated` within the 90-day statutory threshold.',
    denominator:
      'All resources across all six NDH resource types that carry a populated `meta.lastUpdated`.',
    dataSource: 'CMS NPD bulk export (pinned release).',
    status: 'published',
    ogTagline: 'How fresh is the National Provider Directory?',
    implications: [
      { audience: 'Regulators', takeaway: 'Compliance with the CMS-9115-F 30-day or REAL Health Providers Act / No Surprises Act 90-day update cadence CANNOT be measured from NDH bulk files. meta.lastUpdated is an export stamp, not a per-record signal. Upstream NPPES last_updated (or attestation logs) is the right denominator.' },
      { audience: 'Payer data teams', takeaway: 'Don\u2019t use NDH meta.lastUpdated as a freshness heuristic to decide which records to refresh from upstream. Every record carries the same release-day timestamp. Cross-reference NPPES last_updated for real cadence signal.' },
      { audience: 'Researchers', takeaway: 'Any analysis claiming NDH per-record freshness must caveat that meta.lastUpdated is release-time stamping. Use the NPD release date itself as a lower bound on staleness.' },
    ],
  },
  {
    slug: 'referential-integrity',
    hypotheses: ['H6', 'H7', 'H8'],
    title: 'Referential integrity',
    summary:
      'Dangling `Practitioner` / `Organization` references in `PractitionerRole`, unresolvable `managingOrganization` in Location and Endpoint, and whether the export carries HealthcareService.',
    nullHypothesis:
      'Cross-resource references resolve at ≥99% inside the bulk export.',
    denominator:
      'All reference fields across `PractitionerRole.practitioner`, `PractitionerRole.organization`, `Location.managingOrganization`, and `Endpoint.managingOrganization`.',
    dataSource:
      'CMS NPD bulk export, loaded into BigQuery and checked with anti-joins. Compute script: analysis/h6_h8_integrity.py.',
    status: 'published',
    ogTagline: 'Do the graph edges actually resolve?',
    implications: [
      { audience: 'Payer data teams', takeaway: 'In the 2026-10-07 release, 90.4% of NDH Endpoints name no managing organization, so you can\u2019t reliably go from an Endpoint to the organization that runs it. The endpoint-to-organization finding (H50) publishes the FHIR endpoints that do resolve, each with its organization NPI.' },
      { audience: 'Provider data teams', takeaway: 'If your organization has Endpoints registered, check whether they name your organization in managingOrganization. Most Endpoints in the directory leave that field empty.' },
      { audience: 'FHIR implementers', takeaway: 'Declared references almost always resolve. In the 2026-10-07 release, 841 of 22.4 million point at a record that is not in the file, and all 841 are Endpoint references to an Organization. The common problem is an empty reference, not a broken one.' },
      { audience: 'Regulators', takeaway: 'The export has carried eight resource types since the 2026-08-20 release, which added HealthcareService and InsurancePlan. In the 2026-10-07 release no HealthcareService record states a service name, type or specialty, so the services a provider offers cannot be measured from that resource.' },
    ],
  },
  {
    slug: 'duplicate-detection',
    hypotheses: ['H14', 'H15'],
    title: 'Duplicate detection',
    summary:
      'Same-NPI-multiple-resource-IDs for Practitioner, and normalized-name-plus-address collapse for Organization.',
    nullHypothesis:
      'Duplicate rate is below 1% for both Practitioner (by NPI) and Organization (by normalized name + address).',
    denominator:
      'All `Practitioner` and `Organization` resources.',
    dataSource: 'CMS NPD bulk export.',
    status: 'published',
    ogTagline: 'How many providers appear twice?',
    implications: [
      { audience: 'Everyone using NDH', takeaway: 'COUNT(Organization) is roughly 2× the number of unique real-world organizations. De-duplicate by _npi before treating org counts as unique entities. Practitioner dedup is clean (0 excess rows).' },
      { audience: 'Payer data teams', takeaway: 'An org that appears multiple times in NDH under different resource IDs may be legitimate (one FHIR Organization per service location) or defect (true duplicate). Either way, your match-to-internal-roster logic needs a normalization pass on NPI or (name, state, city).' },
      { audience: 'Researchers', takeaway: '70% of Org NPIs map to multiple Organization resources. Any study that treats NDH Organization count as a population figure will be inflated by ~1.7× at the entity level.' },
    ],
  },
  {
    slug: 'oig-leie-exclusions',
    hypotheses: ['H24'],
    title: 'OIG LEIE excluded providers in NDH',
    summary:
      'Active OIG List of Excluded Individuals/Entities (LEIE) NPIs that also appear in the federal NDH bulk export. Direct measurement of 42 CFR § 455.436 federal database alignment between the federal directory and the federal exclusion list.',
    nullHypothesis:
      'Zero NPIs on the active OIG LEIE also appear in the federal NDH bulk export. Federal directory and federal exclusion list are in agreement.',
    denominator:
      'Active LEIE rows with a populated NPI (NPI != "0000000000" and REINDATE = "00000000"). Approximately 8,977 of the 83,001 LEIE rows on 2026-04-29; the remaining 89% are predominantly pre-NPI-era exclusions and are out of scope for AINPI\'s NPI-keyed match.',
    dataSource:
      'OIG LEIE downloadable CSV (`UPDATED.csv` from oig.hhs.gov/exclusions/downloadables) joined to NDH `practitioner._npi` and `organization._npi`. Refreshed weekly via the GitHub Actions cron.',
    status: 'published',
    ogTagline: 'Are LEIE-excluded providers still in the federal NDH?',
    implications: [
      {
        audience: 'Regulators',
        takeaway:
          '42 CFR § 455.436 requires monthly LEIE checks. If matches exist between active LEIE and NDH, that is direct evidence of federal-level data lag between OIG enforcement and CMS directory publication. The NDH update cadence may need a tighter coupling to LEIE supplements.',
      },
      {
        audience: 'Provider data teams',
        takeaway:
          'If your practitioner or organization NPI appears here, that is a serious flag. The LEIE search portal at exclusions.oig.hhs.gov is the authoritative source: verify there first, then contact OIG\'s Exclusion Review Section if you believe the match is in error.',
      },
      {
        audience: 'Payer data teams',
        takeaway:
          'Each match is a high-priority revalidation case for the state\'s PI team. AINPI surfaces the cohort; investigation, hearing rights, and any reinstatement claim belong to the state agency and OIG, not to AINPI.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'The 89% of LEIE rows without a populated NPI are a structural limit on NPI-only matching. State MMIS systems use (lastname, firstname, DOB) demographic match for the remainder. AINPI does not implement demographic match because the data-quality risk on a national directory is too high.',
      },
    ],
  },
  {
    slug: 'sam-exclusions',
    hypotheses: ['H25'],
    title: 'SAM.gov excluded providers in NDH',
    summary:
      'Active SAM.gov exclusion records (HHS LEIE + OPM FEHBP debarment + DOJ + others, aggregated) whose NPI also appears in the federal NDH bulk export. Closes the third of four federal database checks named in 42 CFR § 455.436.',
    nullHypothesis:
      'Zero NPIs on SAM.gov\'s active exclusion list also appear in the federal NDH bulk export. Federal directory and federal exclusion list are in agreement.',
    denominator:
      'Active SAM rows (record_status = "Active") with a populated, real-format NPI. Approximately 7,063 of the 167,262 SAM rows in the V2_26120 extract; the remaining 96% are non-healthcare exclusions (OFAC sanctions, EPA contractor debarments, etc.) and are out of scope for AINPI\'s NPI-keyed match.',
    dataSource:
      'SAM.gov Public Extract V2 (sam.gov/data-services/Exclusions/Public V2) loaded via `analysis/ingest_sam_exclusions.py`, joined to NDH `practitioner._npi`. The HHS slice overlaps substantially with H24 LEIE; the OPM slice (FEHBP debarment under 5 USC 8902a) is net-new federal-screening signal not visible from LEIE alone.',
    status: 'published',
    ogTagline: 'Are SAM-excluded providers still in the federal NDH?',
    implications: [
      {
        audience: 'Regulators',
        takeaway:
          '42 CFR § 455.436 names SAM as one of four federal databases for monthly Medicaid screening. Matches between active SAM exclusions and NDH directly measure federal-level alignment; persistent matches indicate cadence drift between excluding-agency action and NDH publication.',
      },
      {
        audience: 'Payer data teams',
        takeaway:
          'The OPM-debarred slice is the operationally interesting one: those providers are barred from FEHBP but may still be in commercial network listings if your data feed treats SAM as out-of-scope. Treat OPM exclusion as an independent signal from LEIE, not a duplicate.',
      },
      {
        audience: 'Provider data teams',
        takeaway:
          'If your NPI is matched here, sam.gov/search/?index=ex is the authoritative lookup. SAM exclusions can come from agencies other than HHS: read the excluding_agency and exclusion_type fields before assuming an OIG-LEIE issue.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'NPI population in SAM is the structural ceiling: only ~4% of SAM rows carry a real NPI, because SAM is a multi-domain feed (sanctions, contractor debarment, foreign-asset blocks). Healthcare-relevant matches are concentrated in the HHS and OPM agency slices.',
      },
    ],
  },
  {
    slug: 'mco-exposure-va',
    hypotheses: ['H26'],
    title: 'VA payer networks containing federally excluded providers (methodology demo)',
    summary:
      'Cross-references the AINPI federally-excluded cohort (LEIE or SAM, score >= 1.5) for Virginia against live FHIR provider directories of 4 publicly-queryable payer endpoints: Humana, Cigna, UnitedHealthcare (Optum FLEX, covers UHC commercial + UHC Community Plan + OptumRx), and Molina Complete Care (Azure APIM → Sapphire360). Two of the six VA Medicaid MCOs (UHC Community Plan, Molina) are now wired directly. The remaining four (Anthem HealthKeepers Plus, Aetna BH of VA, Sentara Community Plan, Virginia Premier) are Stage B fast-follow. Anchored in 42 CFR § 455.436 (federal database checks) and § 438.602 (Medicaid managed care directory oversight).',
    nullHypothesis:
      'Zero federally-excluded VA-resident NPIs appear in any of the queried payer provider directories. Federal exclusion status and payer directory publication are in agreement.',
    denominator:
      'VA-resident NPIs in the AINPI high-risk cohort\'s critical bucket (composite score >= 1.5) flagged for OIG LEIE or SAM.gov active exclusion. Source: `high-risk-cohort-export.csv`, filtered to `state=VA AND bucket=critical AND (oig_excluded OR sam_excluded)`.',
    dataSource:
      'Live FHIR `Practitioner` queries against 4 publicly-queryable Da Vinci PDex Plan-Net endpoints. Humana, UHC, and Molina accept `?identifier=NPI` directly; Cigna does not (its CapabilityStatement returns `Search param not valid for resource: Practitioner by identifier` on 400) so we name-search via `?family=&given=` and post-filter the Bundle for the target NPI in `identifier[]`. UHC is reached via Optum FLEX (`https://flex.optum.com/fhirpublic/R4`) which serves UHC commercial + UHC Community Plan (Medicaid) + OptumRx in one tree of ~1,400 InsurancePlans. Molina is reached via the Azure APIM gateway at `https://api.interop.molinahealthcare.com/providerdirectory` (Sapphire360 backend, no auth required despite registration-gated dev portal). Anthem HealthKeepers Plus has a public endpoint at `cms_mandate/mcd/` but returns 500s; Aetna requires OAuth.',
    status: 'published',
    ogTagline: 'Are federally excluded providers in VA payer networks?',
    implications: [
      {
        audience: 'Regulators',
        takeaway:
          '42 CFR § 438.602 requires MCO directory oversight. v1 finds matches in Cigna\'s public directory, a payer that aggregates commercial + Medicaid managed care lines in one FHIR endpoint. Each match is a § 455.436-relevant flag for state PI staff to investigate. The substantive VA-Medicaid version requires Stage B (Anthem HealthKeepers Plus, Aetna BH of VA, UHC Community Plan) which is not yet wired.',
      },
      {
        audience: 'Payer data teams',
        takeaway:
          'Cigna is the v1 hit surface: if your organization carries any of the listed NPIs in your published provider directory, run an internal sweep against your provider data management workflow. Directory listing is operationally separate from active billing privileges, but the directory is the public-facing artifact regulators read first.',
      },
      {
        audience: 'Provider data teams',
        takeaway:
          'If your NPI is matched here AND you believe the federal exclusion is in error, the LEIE search portal at exclusions.oig.hhs.gov and SAM.gov are the authoritative sources; pursue reinstatement with the excluding agency before contesting the directory listing.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'v1 reaches Humana (identifier search) and Cigna (name+filter). Neither is a primary VA Medicaid carrier; the actual VA Medicaid MCO products (Anthem HealthKeepers Plus, Aetna BH of VA, UHC Community Plan, Sentara, Molina, Virginia Premier) all require credentialed access. The Cigna name-search has a known false-negative class: cohort names are stored as "FAMILY, GIVEN" and may not exactly match payer-published names (typographic variants, hyphenated names, suffixes).',
      },
    ],
  },
  {
    slug: 'pii-exposure-ndh',
    hypotheses: ['H27'],
    title: 'Social Security Numbers exposed in the NDH bulk export',
    summary:
      'Independently verifies the 2026-04-30 Washington Post finding that the CMS National Provider Directory bulk export contains provider Social Security Numbers, leaked through "incorrect entries of provider or provider-representative-supplied information in the wrong places" (CMS). AINPI scans the entire FHIR JSON of every Practitioner and Organization resource for the dashed SSN format and classifies hits by JSON location.',
    nullHypothesis:
      'Zero Practitioner or Organization resources in the NDH bulk export contain a Social Security Number anywhere in their FHIR JSON.',
    denominator:
      '7,441,211 Practitioner resources + 3,414,375 Organization resources in the 2026-05-08 NDH bulk export.',
    dataSource:
      'BigQuery scan of `cms_npd.practitioner` and `cms_npd.organization` for the regex `\\d{3}-\\d{2}-\\d{4}` in `TO_JSON_STRING(resource)`, then counted only when the shape stands alone (no digit, letter or dash beside it) in an identifier value (mostly `qualification[].identifier[].value`), `name[].given[]` or `name[].family`; telecom values are not read, so international phone and fax numbers do not count. Source: AINPI replication of the public Washington Post reporting (2026-04-30).',
    status: 'published',
    ogTagline: 'How many SSNs are in the federal provider directory? AINPI counts.',
    implications: [
      {
        audience: 'Regulators',
        takeaway:
          'The NDH bulk export already shipped publicly with provider PII in two consecutive monthly releases. CMS attributed it to "incorrect entries... in the wrong places," consistent with our JSON-location breakdown: most SSNs are in qualification.identifier.value (state-license slot). The April 2026-04-09 release carried 42 confirmed exposures; the May 2026-05-08 release dropped to 36 (CMS partially scrubbed but did not eliminate). Validation logic at NDH submission time would have caught every one of them. Treat as a directory-quality signal alongside the deactivated-but-listed and duplicate-organization flags AINPI tracks. Corrected 2026-12-19: published as 46 and 41, which counted 5 records per release whose only match was an international fax number and, in April, missed one license value with text after the number.',
      },
      {
        audience: 'Provider data teams',
        takeaway:
          'If your provider data management platform pushes practitioner data to the NDH, audit the qualification identifier and name.given pipelines for SSN-pattern strings before serialization. The 36 AINPI flagged in May (down from 42 in April) are a lower bound: undashed 9-digit SSNs are not detected by this scan because they collide with too many other 9-digit identifiers (EINs, account IDs, claim IDs).',
      },
      {
        audience: 'Researchers',
        takeaway:
          'AINPI replicates the WaPo finding using the same publicly-distributed bulk file CMS released. The value-add is a precise count, JSON-location breakdown, and per-state distribution that the WaPo article did not publish. The SSN values themselves are NOT republished by AINPI even though they remain in the public NDH bulk, responsible-disclosure posture.',
      },
      {
        audience: 'Everyone using NDH',
        takeaway:
          'Any pipeline that consumes the NDH bulk export should run a PII scrub pass before downstream use. Specifically: regex-strip `\\d{3}-\\d{2}-\\d{4}` from `qualification[].identifier[].value` and `name[].given[]` strings; flag for human review.',
      },
    ],
  },
  {
    slug: 'high-risk-cohort',
    hypotheses: ['H23'],
    title: 'High-risk provider cohort',
    summary:
      'A composite, transparent, audit-friendly score combining six independent NDH/NPPES quality signals into a per-NPI revalidation prioritization list. Aligned with 42 CFR § 455.436 federal database checks and § 455.450 risk-tier screening.',
    nullHypothesis:
      'Less than 1% of NDH practitioner NPIs accumulate a composite high-risk score above the 1.0 threshold, indicating that the federal directory population is broadly clean and revalidation can proceed on the standard 5-year cadence under 42 CFR § 455.414.',
    denominator:
      'All `Practitioner` resources in the NDH bulk export with a populated NPI.',
    dataSource:
      'NDH bulk export joined to NPPES `npi_raw` for match and deactivation status; the AINPI H9 Luhn check; the AINPI H13 NPPES↔NDH specialty agreement check; and the `ainpi-probe` endpoint liveness L4+ score for any endpoints declared by the practitioner’s organization. Roadmap: OIG LEIE and SAM.gov exclusion lists per 42 CFR § 455.436.',
    status: 'published',
    ogTagline: 'A transparent, citable revalidation prioritization list for state PI teams.',
    implications: [
      {
        audience: 'Regulators',
        takeaway:
          '42 CFR § 455.436 requires monthly NPPES + LEIE + SAM checks on all enrolled providers. AINPI today covers the NPPES leg with audit-trail-ready output (commit SHA, methodology version, generated_at). LEIE and SAM ingestion are roadmap items: the high-risk cohort will become a 4-database composite once ingested.',
      },
      {
        audience: 'Payer data teams',
        takeaway:
          'Composite scores are NOT fraud determinations. Each NPI in the cohort carries reason codes (e.g. `not_in_nppes`, `nppes_deactivated`, `luhn_fail`, `specialty_mismatch`). Use the reason codes to triage; do not treat the score as a substitute for investigation.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'The composite weights (1.0 / 0.8 / 1.0 / 0.4 / 0.3 / 0.2) are pre-registered and visible in the analysis script. Sensitivity analyses welcome: file an issue with a reproducible alternative weighting and we will publish the comparison.',
      },
      {
        audience: 'Everyone using NDH',
        takeaway:
          'The cohort is exported as CSV/JSON keyed by NPI with reason codes. State Medicaid PI teams can join this directly to their internal roster and produce an actionable revalidation queue inside one workday.',
      },
    ],
  },
  {
    slug: 'network-adequacy-gauge',
    hypotheses: ['H22'],
    title: 'Network adequacy gauge',
    summary:
      'Empirical endpoint-liveness rate compared against the 85% network-adequacy implied ceiling in Medicare Advantage regulation.',
    nullHypothesis:
      'Measured endpoint liveness matches or exceeds the 85% regulatory ceiling.',
    denominator:
      'Distinct FHIR-REST hosts after deduping `Endpoint` resources by hostname (2,974 in the 2026-04-09 release). Host-level, not endpoint-record-level and not practitioner-level: see /findings/endpoint-liveness for the chain.',
    dataSource:
      '`ainpi-probe` crawler results joined to the `Endpoint` resource table.',
    status: 'published',
    ogTagline: 'Empirical liveness vs the 85% regulatory line.',
    implications: [
      { audience: 'Methodology readers', takeaway: 'The 90.3% L7 number is HOST-level reachability across 2,974 distinct FHIR-REST hosts, not patient-level network access. The 85% MA network-adequacy ceiling concerns active-provider share within a service area, a different denominator entirely. The comparison is illustrative of the technical reachability floor; it is NOT a regulatory-equivalent adequacy score.' },
      { audience: 'Regulators', takeaway: 'Empirical FHIR endpoint reachability (90.3% L7) clears the 85% MA network-adequacy implied ceiling on BASIC reachability, but SMART discovery (81.6%) sits below it. If policy adds SMART conformance to the adequacy frame, the floor moves.' },
      { audience: 'Payer data teams', takeaway: 'Technical reachability ≠ regulatory adequacy. The 85% ceiling concerns active-provider share, not endpoint liveness. Don\u2019t substitute one for the other; use both as independent signals.' },
      { audience: 'Researchers', takeaway: 'This gauge maps technical reachability ONTO a regulatory proxy. The mapping is defensible but imperfect. Treat the comparison as illustrative, not regulatory-equivalent.' },
    ],
  },
  {
    slug: 'pecos-taxonomy-disagreement',
    hypotheses: ['H37'],
    title: 'PECOS PROVIDER_TYPE vs NPPES NUCC taxonomy disagreement',
    summary:
      'CMS designated PECOS as the authoritative source for Medicare enrollment under the 2026 verification rules. State Medicaid systems must demonstrate alignment with PECOS, and the window between "discrepancy found" and "enrollment affected" tightens. This finding cross-references each NPI\'s PECOS PROVIDER_TYPE_CD against its NPPES NUCC taxonomy via the CMS Medicare ↔ NUCC crosswalk. **Result: 508,064 of 1,860,307 comparable pairs (27.31%) show empty intersection between the PECOS-resolved NUCC set and the NPPES-registered NUCC set.** CA leads with 64,180, NY 43,590, TX 39,574, FL 36,190. Every mismatch is a denial-risk flag under the 2026 verification rules: the provider is Medicare-enrolled to bill services their NPPES record does not register them for.',
    nullHypothesis:
      'Every Medicare-enrolled NPI in PPEF has a PROVIDER_TYPE that maps cleanly through the CMS Medicare ↔ NUCC taxonomy crosswalk to the NPI\'s NPPES NUCC taxonomy set. No mismatches at scale.',
    denominator:
      '1,860,307 NPIs that are (a) Medicare-enrolled in PPEF (2026-04-01) with a PROVIDER_TYPE_CD that maps through the CMS Medicare ↔ NUCC crosswalk (Oct 2025), AND (b) carry at least one NUCC taxonomy code on their NPPES record. Excludes 2,722 PPEF NPIs with only org-level / non-NUCC PROVIDER_TYPE codes (Part B SUPPLIER - CLINIC/GROUP PRACTICE etc.) and 693,627 PPEF NPIs not found in the NPPES public dataset.',
    dataSource:
      'PPEF × NPPES (`bigquery-public-data.nppes.npi_optimized`) × CMS Medicare Provider and Supplier Taxonomy Crosswalk (loaded to `cms_npd.medicare_taxonomy_crosswalk`, same crosswalk H10-H13 use). Streams PPEF once, joins via NPI, applies the crosswalk in Python; intersection test on the resolved-NUCC sets. See `analysis/h37_pecos_taxonomy.py`.',
    status: 'published',
    ogTagline: '508,064 PECOS-NPPES taxonomy mismatches nationally (27.31%). Under the 2026 verification rules, every one is a denial-risk flag.',
    implications: [
      {
        audience: 'State Medicaid CMOs',
        takeaway:
          'Under the 2026 verification rules your MMIS must align with PECOS. A non-matching taxonomy on a behavioral-health provider does not generate a warning. it generates a denial, then recoupment over the entire window the wrong code was in place. AINPI\'s per-state CSV gives your PI team the cohort to pre-emptively verify.',
      },
      {
        audience: 'Individual providers',
        takeaway:
          'PECOS records do not update themselves. If you changed credentialing, switched specialties, or moved from W2 to private practice and did not refile a CMS-855B/I, your PECOS taxonomy is probably wrong. The fix is your responsibility; the cost of a wrong code now is a recoupment letter.',
      },
      {
        audience: 'Provider organizations',
        takeaway:
          'Run AINPI\'s per-state list against your roster. Anyone with a PECOS-NPPES taxonomy mismatch is at active denial risk. The 2026 timelines compress the window between flag and enforcement: preemptive cleanup wins.',
      },
    ],
  },
  {
    slug: 'pecos-behavioral-health-taxonomy',
    hypotheses: ['H38'],
    title: 'Behavioral-health PECOS taxonomy misalignment (highest-recoupment cohort)',
    summary:
      'Subset of H37 narrowed to NPIs with at least one behavioral-health NUCC code on their NPPES record. **Result: 44,875 of 147,693 comparable behavioral-health pairs (30.38%) show PECOS-NPPES mismatch: higher than the all-comers rate of 27.31% (H37).** Behavioral-health wrong-taxonomy is the highest-recoupment-risk category under the 2026 verification rules: payer rejection is automatic (not a warning), and the rejection covers the entire period the wrong code was in place. CA 5,524, NY 2,884, FL 2,403, TX 2,220 lead.',
    nullHypothesis:
      'Behavioral-health NPIs do not exhibit a higher PECOS-NPPES taxonomy mismatch rate than the all-comers H37 baseline. The subset matches at the same ~27% rate.',
    denominator:
      '147,693 NPIs that are (a) Medicare-enrolled in PPEF, (b) have a PECOS PROVIDER_TYPE that maps through the CMS Medicare ↔ NUCC crosswalk, AND (c) carry at least one behavioral-health NUCC code on their NPPES record. Behavioral-health prefixes: 101Y (counselor), 103T (psychologist), 103G (clinical neuropsychologist), 103K (behavior analyst), 1041C / 1041S (clinical/school social worker), 106E (assistant behavior analyst), 106H (marriage & family therapist).',
    dataSource:
      'H37 input dataset filtered to NPPES behavioral-health NPIs. See `analysis/h38_behavioral_health_pecos.py`. Per-state CSV at `/api/v1/states/<state>/h38-behavioral-health-pecos-mismatch.csv`.',
    status: 'published',
    ogTagline: '30.38% behavioral-health PECOS-NPPES mismatch rate. 44,875 providers at automatic-denial risk under the 2026 verification rules.',
    implications: [
      {
        audience: 'Behavioral-health providers',
        takeaway:
          'Your taxonomy code drives every payer\'s service-coverage logic. A wrong code that has been in your PECOS record for years can trigger recoupment over that same multi-year window once a payer audit catches it. Run AINPI\'s lookup, check yours.',
      },
      {
        audience: 'Behavioral-health group practices',
        takeaway:
          'Roster-wide PECOS audit before the 2026 enforcement window opens. The cost of fixing a CMS-855I refile is trivial; the cost of recoupment on a year of misclassified claims is not.',
      },
      {
        audience: 'State Medicaid PI offices',
        takeaway:
          'The behavioral-health subset is the highest-priority slice within H37 for SMD-letter Element 4 (other comprehensive measures). The cohort is small enough per state to triage manually.',
      },
    ],
  },
  {
    slug: 'pecos-multi-enrollment-state-mismatch',
    hypotheses: ['H39'],
    title: 'Multi-enrollment NPIs with conflicting state addresses',
    summary:
      'PPEF has ~2.98M rows but ~2.56M distinct NPIs, so ~400K NPIs have multiple enrollments. Many are legitimate telehealth or multi-state practice. **Result: 255,700 of 2,556,656 distinct NPIs (10.0%) have enrollment records in 2 or more distinct US states.** Top NPIs include telehealth companies enrolled in all 51 jurisdictions (VIRTA MEDICAL PC, ACCESS TELECARE PLLC). TX 36,364, FL 31,680, NY 30,320, DC 30,247 lead. DC is high because of national-scope organizations enrolling in DC for federal contracting. Under the 2026 verification rules, every multi-state enrollment is a flag requiring triage: telehealth (document) · stale (file CMS-855I to close) · fraudulent (refer).',
    nullHypothesis:
      'Every NPI with multiple PPEF enrollment records has consistent state metadata across those records. Multi-state listings only occur with consistent metadata.',
    denominator:
      '2,556,656 distinct NPIs in PPEF (2026-04-01) across 2,981,800 enrollment records. Numerator = NPIs with ≥2 distinct US-jurisdiction STATE_CD values across their enrollment records. Per-state attribution: each state where the NPI has any enrollment record (so an NPI enrolled in VA + MD appears in both states\' CSVs).',
    dataSource:
      'PPEF (`frontend/data/cms-claims/PPEF_Enrollment_Extract_2026.04.01.csv`). Single pass, GROUP BY NPI, COUNT(DISTINCT STATE_CD) > 1. Per-state CSV at `/api/v1/states/<state>/h39-pecos-multi-state.csv`. See `analysis/h39_pecos_multi_enrollment.py`.',
    status: 'published',
    ogTagline: '255,700 NPIs enrolled in ≥2 US states. Some are telehealth; some are stale. Under 2026 rules, every one needs triage.',
    implications: [
      {
        audience: 'State Medicaid PI offices',
        takeaway:
          'The conflicting-state cohort is a triage layer: any NPI in your state with a competing out-of-state PECOS record is either telehealth (verify), stale (clean up), or fraudulent (refer). Per-state CSV gives your team the working list.',
      },
      {
        audience: 'Individual providers',
        takeaway:
          'If you moved practice states and did not close the old enrollment, your PECOS has two competing records. The new authoritative-source rule means the wrong one might win during a verification check. File a CMS-855I to close the old enrollment.',
      },
    ],
  },
  {
    slug: 'excluded-billing-medicare-partb-by-hcpcs',
    hypotheses: ['H40'],
    title: 'Federally excluded NPIs billing Medicare Part B by HCPCS code post-exclusion',
    summary:
      'H30a established that federally-excluded NPIs continue to bill Medicare Part B post-exclusion. H40 sharpens the signal from "billed Part B for $30K" to "billed HCPCS J0897 47 times from POS 02 (telehealth) in [year], strictly after the LEIE exclusion effective date", the unit of work State Medicaid PI offices write recoupment letters against. Joins the federally-excluded cohort (active LEIE or SAM, score ≥ 1.5) against the CMS Medicare Physician & Other Practitioners by Provider AND Service file (one row per NPI × HCPCS × place-of-service × year). Strict-post-exclusion attribution uses the per-NPI leie_excldate / sam_active_date already carried by the cohort exporter (shipped 2026-05-14 with the H29/H30a/H30b/H32 retrofit). Per-state CSVs at `/api/v1/states/<state>/h40-excluded-partb-by-hcpcs.csv`.',
    nullHypothesis:
      'Zero currently-LEIE/SAM-excluded NPIs appear as billing providers for any HCPCS code in any place of service in the CMS Medicare Physician & Other Practitioners by Provider AND Service file for any year strictly after their exclusion effective date.',
    denominator:
      'Federally-excluded cohort (active LEIE or SAM, score ≥ 1.5; ~8,619 NPIs nationally per the latest `high-risk-cohort-export.csv`) joined against every (Rndrng_NPI, HCPCS_Cd, Place_Of_Srvc, year) row in the by-Provider-AND-Service file (latest available release; ~10M rows / ~3 GB per service year). State attribution via NPPES practice state, same partitioning the H29/H30a/H30b/H32 streams use.',
    dataSource:
      'CMS Medicare Physician & Other Practitioners by Provider AND Service (data.cms.gov/provider-summary-by-type-of-service/medicare-physician-other-practitioners/medicare-physician-other-practitioners-by-provider-and-service). One row per (Rndrng_NPI, HCPCS_Cd, Place_Of_Srvc, year) with services, beneficiaries, charges, and Medicare-allowed/paid amounts. Strict-post-exclusion filter at the (NPI, year) grain since CMS publishes year-level totals (same caveat as H30a). Streaming-once partition pattern at `analysis/claims_sources/medicare_partb_by_hcpcs.py` (to be added) mirrors `medicare_partb.py`. Public domain (CC0-equivalent), 2-year publication lag.',
    status: 'published',
    ogTagline:
      'Sharpens H30a from "billed Part B" to per-HCPCS, per-place-of-service post-exclusion billing, the per-claim recoupment unit.',
    // Was the hub lead until 2026-08-17. Still the strongest single case on
    // the site; H54 leads now because it changes how every other number here
    // should be read, and a reader needs that before the rest.
    heroStats: [
      { label: 'Confirmed cases', value: '1' },
      { label: 'CY 2023 paid', value: '$880K' },
      { label: 'Years post-exclusion', value: '8' },
    ],
    implications: [
      {
        audience: 'State Medicaid PI offices',
        takeaway:
          'Recoupment is per-claim, not per-provider. H40 is the per-(NPI, HCPCS, POS, year) working list your team builds the recoupment letter from. Pairs with H29 (Medicaid spending) so the same NPI shows up in both the state-side and federal-side audit trail with the procedure mix attached.',
      },
      {
        audience: 'Regulators',
        takeaway:
          'High-risk procedure patterns surface that the aggregate file masks: POS 02 (telehealth) E/M codes by an excluded NPI, controlled-substance J-codes, expensive injectables. Each pattern has a defined fraud-recoupment posture and a distinct prosecutorial weight.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'Strict-post-exclusion filter applied at the (NPI, year) grain because CMS publishes year-level service totals, same temporal precision as H30a, with per-HCPCS, per-POS specificity added. Full-window sidecar available for sensitivity analysis.',
      },
    ],
  },
  {
    slug: 'specialty-billing-drift',
    hypotheses: ['H41'],
    title: 'NPPES taxonomy vs Medicare-billed-specialty divergence (behavioral specialty drift)',
    summary:
      'H37 tests whether PECOS PROVIDER_TYPE matches the NPPES NUCC taxonomy, a record-vs-record test. H41 is the billing-behavior counterpart: for each NPI active in Medicare Part B, does the actual procedure mix match what the NPPES-registered taxonomy would predict? An NPPES "Family Medicine" (207Q) provider whose Part B billing is 80% pain-management J-codes and trigger-point injections is *behaviorally* practicing a different specialty than the directory says. State Medicaid systems trust NPPES taxonomy for prior-authorization rules, network-adequacy counts, and credentialing. drift on the billing side means those downstream rules are operating on stale signal. Pairs with H37 (registration drift) and H38 (behavioral-health subset) as the three-leg PECOS-NPPES-billing audit triangle.',
    nullHypothesis:
      'Every NPI with both a NPPES NUCC taxonomy and Medicare Part B billing activity bills a procedure mix consistent with that taxonomy. No NPIs show ≥80% of billed services attributable to HCPCS codes whose modal NUCC (across the full population) differs from the NPI\'s registered NUCC.',
    denominator:
      'NPIs that are (a) present in the CMS Medicare Physician & Other Practitioners by Provider AND Service file with ≥1 service row AND (b) carry ≥1 NUCC code on NPPES (~1.86M expected, same denominator as H37). Drift threshold operationalized as ≥80% of billed services attributable to HCPCS codes whose modal NUCC across the full population differs from the NPI\'s NPPES taxonomy. The 80% threshold is a publishable falsification line. sensitivity analysis at 60% / 90% as sidecar.',
    dataSource:
      'NPPES (`bigquery-public-data.nppes.npi_optimized`) × CMS Medicare Physician & Other Practitioners by Provider AND Service (same file as H40). HCPCS↔NUCC affinity table built empirically from the full dataset: for each HCPCS code, the modal NPPES NUCC across all NPIs billing it. Then per-NPI billing-share against that affinity table. Streaming-once partition at `analysis/h41_specialty_drift.py` (to be added). See methodology doc §10d for the affinity-table construction and the falsification window.',
    status: 'pre-registered',
    ogTagline:
      'NPPES says Family Medicine. Medicare billing says pain management. H41 catches the drift the directory can\'t.',
    implications: [
      {
        audience: 'Payer ops teams',
        takeaway:
          'Prior-authorization rules and network-adequacy counts trust NPPES taxonomy. H41 surfaces providers whose actual practice profile diverges sharply, the same population your specialty-of-record-based PA decisions are running against. Treat as a credentialing-team flag, not a denial trigger.',
      },
      {
        audience: 'State Medicaid PI offices',
        takeaway:
          'Specialty drift is the behavioral analog of H37 registration drift. A provider with PECOS-NPPES taxonomy alignment but billing-pattern drift is operating outside the lane the directory advertises. Per-state CSV gives your team the cohort; combine with H37 / H38 results for the same NPI to triage by signal strength.',
      },
      {
        audience: 'Researchers',
        takeaway:
          'The HCPCS↔NUCC affinity table is data-derived, not normative: it reflects what providers in each taxonomy *actually* bill, not what they should bill. Useful as an empirical anchor, not as a coding-correctness ground truth. Sensitivity windows (60% / 90%) published as sidecar so readers can pick their own falsification threshold.',
      },
    ],
  },
  {
    slug: 'excluded-telehealth-dominant-post-exclusion',
    hypotheses: ['H42'],
    title: 'Federally excluded NPIs whose post-exclusion Medicare Part B billing is telehealth-dominant',
    summary:
      'Subset of H40 with the post-exclusion HCPCS mix filtered to telehealth-specific procedure codes. Federally-excluded providers whose post-exclusion billing concentrates in telehealth-delivery codes is a known fraud pattern: virtual practice lets the excluded provider continue without a physical office that would attract local oversight, and most telehealth platforms maintain their own LEIE/SAM screening that should have caught the exclusion. Cohort is small but each row carries unusually high prosecutorial weight because the "I didn\'t know I was excluded" defense is weaker for a provider actively credentialed through a telehealth platform. Per-state CSVs at `/api/v1/states/<state>/h42-excluded-telehealth-dominant.csv`. **Methodology note**: the published Medicare Physician & Other Practitioners by Provider AND Service file aggregates `Place_Of_Srvc` to F (Facility) / O (Office) at file build, so claim-level POS 02 / POS 10 codes are not directly recoverable. H42 therefore operationalizes "telehealth" via the HCPCS code list (G2010, G2012, G2061-G2063, 99421-99423, 99441-99443, G0425-G0427, G3002-G3003), which exist primarily or exclusively as telehealth-delivery procedures.',
    nullHypothesis:
      'Zero LEIE/SAM-excluded NPIs have post-exclusion Medicare Part B billing where ≥80% of services bill under the published telehealth-specific HCPCS code list (see methodology note in summary).',
    denominator:
      'Federally-excluded cohort (~8,619 NPIs nationally, active LEIE or SAM, score ≥ 1.5), joined against the by-Provider-AND-Service file (H40\'s match table), filtered to NPIs whose post-exclusion HCPCS distribution puts ≥80% of services under telehealth-specific codes. Strict-post-exclusion temporal filter same as H40 (per-NPI leie_excldate / sam_active_date at (NPI, year) grain). The 80% threshold is publishable; sensitivity at 60% / 95% as sidecar.',
    dataSource:
      'CMS Medicare Physician & Other Practitioners by Provider AND Service (same as H40). Telehealth-HCPCS list applied after H40\'s join; service-share threshold gates inclusion. Implementation: `analysis/h42_excluded_telehealth_dominant.py` (to be added), depends on H40\'s compute stage. Reference for the telehealth-HCPCS list: CMS Telehealth Services List (`cms.gov/medicare/coverage/telehealth/list-services`).',
    status: 'published',
    ogTagline:
      'Federally excluded. Practicing entirely through telehealth. Whichever platform credentialed them did not run the check.',
    implications: [
      {
        audience: 'State Medicaid PI offices',
        takeaway:
          'High-prosecutorial-weight cohort: the recoupment math is per-claim and the credentialing-failure trail makes the platform itself a secondary inquiry target. Pair with H40\'s per-HCPCS detail for the recoupment letter\'s evidence section.',
      },
      {
        audience: 'Regulators',
        takeaway:
          'Telehealth-only post-exclusion is a defined pattern: § 455.436 screening was meant to catch exactly this. Where the pattern recurs across platforms, the screening-control failure is systemic, not provider-specific.',
      },
      {
        audience: 'Provider organizations',
        takeaway:
          'If you operate a telehealth network, the LEIE/SAM screening cadence and the date your credentialing system last refreshed it are the two numbers H42 inverts. Use the cohort to backtest your screening pipeline against AINPI\'s exclusion register.',
      },
    ],
  },
];

export function findBySlug(slug: string): Finding | undefined {
  return FINDINGS.find((f) => f.slug === slug);
}

export function allSlugs(): string[] {
  return FINDINGS.map((f) => f.slug);
}
