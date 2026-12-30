---
name: fhir-endpoint-assessment
description: Assess whether a provider or payer FHIR endpoint exists, responds, and can be used, and attribute endpoints to the organizations they serve. Use when asked whether a provider, organization or health plan can be reached over FHIR, when counting FHIR endpoints, when probing endpoint liveness, or when linking an endpoint URL to an organization NPI.
---

# FHIR endpoint assessment

Use this skill when the question is whether a system can exchange data with a
provider or payer over a FHIR API, and how sure you are.

## Count the right thing

Most Endpoint resources in the CMS National Provider Directory are not FHIR
APIs. About nine in ten are Direct secure-messaging addresses. Filter on
`_connection_type = 'hl7-fhir-rest'` before counting or probing (AINPI H28).

## Availability is a ladder, report the rung

1. **Listed:** a directory or vendor file names the URL.
2. **Attributed:** the URL is linked to a specific organization (by NPI where
   possible). Only a minority of NDH FHIR endpoints carry a resolvable managing
   organization (AINPI H50); EHR vendors' public endpoint files name most of the
   rest (AINPI H51).
3. **Responds:** the base URL answers, for example `GET [base]/metadata` returns
   a CapabilityStatement.
4. **Usable:** the resources you need can be read with the access you have, and
   whether registration or credentials are required is known.

Say which rung you reached. "Has an endpoint" usually means rung 1.

## Test behaviour, not the claim

A server's CapabilityStatement says what it supports; what it returns can
differ. Exhaustive testing of FHIR search found most servers
conformant, with discrepancies between some servers' capability claims and
their behaviour (Boufahja and Verma 2025), and use of validation and testing tools
goes with higher compliance (Walonoski et al. 2018). When usability matters,
issue the query you need and validate the returned resources against the
profile.

## Probing, practically

- Use `curl`, not Python's `urllib`. WAF-fronted payer and state endpoints, and
  local TLS interception, fail Python's TLS stack and return false negatives
  that curl does not.
- Distinguish 401 or 403 (exists, needs credentials) from 404, timeouts and DNS
  failure (may not exist). Record the status code, not a boolean.
- Payer servers may ignore `_count` and use a fixed page size. Follow `next`
  links until a page comes back empty, and record failed pages so a short run is
  not mistaken for a complete one.
- Probe politely: a few concurrent requests, a timeout, and no repeated retries
  against a failing host.

## Attribution

- In `workspace.ainpi.org_endpoint`, `source = 'ndh'` is the directory's own
  link; `source = 'vendor_file'` is an EHR vendor's claim. Report the source.
- A vendor URL that lists more than 10 NPIs is a practice-wide or brand-wide
  list; it is weaker evidence that a given clinician is reachable there.
- Endpoints sit on the brand-level parent in vendor hierarchies. Walk
  `Organization.partOf`, and resolve bundle references written as `urn:uuid:`.
- To find a payer's provider directory, read `Organization.endpoint` on the payer
  organization or `InsurancePlan.endpoint` on the plan, then the Endpoint
  address. In the 2026-12-10 release 491 of 786 payer organizations list an
  endpoint; at 2026-10-07 none did (AINPI H49). Those endpoints name no
  `managingOrganization`, so do not look for the payer from the endpoint side.
  For a payer that lists none, use its own published address.

## Sources

- Walonoski J, Scanlon R, Dowling C, Hyland M, Ettema R, Posnack S. 2018.
  Validation and Testing of Fast Healthcare Interoperability Resources Standards
  Compliance: Data Analysis. JMIR Medical Informatics.
  https://pmc.ncbi.nlm.nih.gov/articles/PMC6231749/
- Boufahja A, Verma T. 2025. Extensive Conformance Testing and Validation of
  FHIR Data Exchange Variabilities. HEALTHINF 2025.
  https://doi.org/10.5220/0013370000003911
- HL7 FHIR National Directory of Healthcare Providers and Services (NDH)
  Implementation Guide, STU1. https://hl7.org/fhir/us/ndh/STU1/
- AINPI findings H28 (endpoint URL validity), H49 (payer endpoints), H50
  (endpoint-to-organization linkage), H51 (vendor endpoint attribution):
  https://ainpi.dev/findings
