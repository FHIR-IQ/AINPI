---
name: provider-entity-resolution
description: Match practitioners and organizations across provider sources (NDH, NPPES, payer directories, rosters, EHR vendor endpoint files, CMS enrollment files) and group organizations into health systems. Use when joining two provider datasets, deduplicating providers, linking an endpoint or a roster row to an NPI, or deciding whether two records are the same provider or organization.
---

# Provider entity resolution

Use this skill when two provider records have to be declared the same, or not.
Most wrong numbers in provider data come from a join that silently matched too
little or too much.

## Match in tiers, strongest first

1. **NPI, after extracting it correctly.** The NPI is marked four different
   ways across sources: the old system URL `http://hl7.org/fhir/sid/us-npi`, the
   new `http://terminology.hl7.org/NamingSystem/npi`, an
   `identifier.type.coding` code of `NPI` with no system, and, in some payer
   directories, no coded marker at all with only an assigner of CMS. A parser
   that reads only `identifier.system` returns an empty list on the last three
   and raises nothing. Check all four. Validate the check digit (Luhn with the
   80840 prefix) on any NPI you infer rather than read from a coded field,
   because 10-digit NCPDP identifiers sit in the same arrays.
2. **A sourced alias.** A curated name mapping with a citation, for example an
   EHR vendor's brand label for a known health system.
3. **Normalized name plus state**, then name plus city or address. Upper-case,
   strip punctuation and legal suffixes, and compare.
4. **Probabilistic scoring** for what is left: Fellegi-Sunter weights with
   blocking (as in Splink; Linacre et al. 2022). Report the threshold and the
   match weight distribution, not only yes or no.
5. **A language model as the last resort**, for pairs the deterministic tiers
   cannot settle. LLMs are competitive at entity matching (Narayan et al. 2022;
   Peeters et al. 2023), and comparing a record against several candidates
   at once works better than judging pairs one at a time (Wang et al. 2024).
   Validate on a labelled sample of provider pairs before trusting it, and keep
   that sample as a regression test.

Label every match with the tier that made it, and report counts per tier. A
consumer needs to know which matches are deterministic and which are inference.

## Report the match rate, always

Every join between sources gets a sentence of the form "matched M of N (P%)
on [tier]; A ambiguous; U unmatched". For example, AINPI found 95,054
Pennsylvania clinicians in a CMS-enrolled group, and 74,405 of them (78.3%) in
the NDH by NPI. Say what happened to the unmatched rows. A Location join across NDH releases, for example, has no
reliable key and must state its rate; an Endpoint join on the URL is near
complete.

## Traps that look like matches

- **One URL, many NPIs.** EHR vendors publish practice-wide or brand-wide
  endpoint lists. A URL listing more than 10 NPIs does not show that a given
  clinician is reachable there; treat it as a weaker tier.
- **Hierarchies.** Vendors publish an organization hierarchy, and the endpoint
  sits on the brand-level parent. Walk `Organization.partOf` to find it. Index
  bundle entries by `fullUrl` as well as `Type/id`, because some vendors
  reference entries as `urn:uuid:`; a resolver that only reads `Type/id`
  returns zero.
- **Duplicate ids.** Some payer servers return two different resources under
  one id (one naming the payer, one naming the practice). Deduplicate on id
  plus content, not id alone.
- **SAM.gov NPIs.** The SAM exclusion extract sometimes carries an NPI that
  belongs to someone else. Confirm the name against NPPES before calling it a
  match.
- **Billing versus physical address.** Many records list the billing address
  first. Prefer the address typed physical, or used for work, when matching on
  location.

## Health systems are not affiliation components

Do not group organizations by connected components of `OrganizationAffiliation`.
The edges carry no relationship code, and the busiest hubs are retail pharmacy
chains, so components merge unrelated organizations. Group instead by the best
evidence available: NPPES subpart-to-parent links first, then a brand name
inferred from the organization name and labelled as inference. A clinical
specialty word ("Emergency", "Cardiology") is not a brand. A system has many
endpoints across its members; collect all of them with the member that carries
each, never pick the first.

## Sources

- Linacre R, Lindsay S, Manassis T, Slade Z, et al. 2022. Splink: Free software
  for probabilistic record linkage at scale. International Journal of
  Population Data Science. https://doi.org/10.23889/ijpds.v7i3.1794
- Narayan A, et al. 2022. Can Foundation Models Wrangle Your Data?
  arXiv:2205.09911. https://arxiv.org/abs/2205.09911
- Peeters R, Steiner A, Bizer C. 2023. Entity Matching using Large Language Models.
  arXiv:2310.11244. https://arxiv.org/abs/2310.11244
- Wang T, et al. 2024. Match, Compare, or Select? An Investigation of Large
  Language Models for Entity Matching. arXiv:2405.16884.
  https://arxiv.org/abs/2405.16884
- AINPI finding on vendor endpoint attribution (H51):
  https://ainpi.dev/findings
- AINPI organization-to-endpoint resolution (H53) and CMS-enrollment
  affiliation, as used in the Pennsylvania connectivity ledger:
  https://ainpi.dev/states/pa/connectivity
