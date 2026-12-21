/**
 * Questions and answers on the /npd search page.
 *
 * One array feeds both the visible list and the FAQPage structured data, so
 * the markup can never say something the page does not. Answers are plain
 * text in parts: a string is printed as written, a `{ text, href }` part is
 * printed as a link and contributes only its text to the structured data.
 *
 * Every claim here is checked against the code that does the work:
 * - NPI rules: `planSearch()` in src/lib/provider-search-params.ts.
 * - "a state or a ZIP code": the search refuses otherwise (SearchRefused).
 * - Sources: `sourcesFor()` in src/components/provider/ProviderRecordView.tsx.
 * - Free and rate limited: the anonymous tier in src/lib/rate-limit.ts.
 * Change the answer when the code changes. Never promise the service stays
 * free, and never call AINPI official.
 */

import { FIX_LINKS } from '@/lib/fix-links';

export type FaqPart = string | { text: string; href: string };
export type FaqItem = { question: string; answer: FaqPart[] };

/** The official NPI Registry, run by CMS. Checked 2026-12-20 (200). */
export const NPPES_REGISTRY_URL = 'https://npiregistry.cms.hhs.gov/';

/** Where a provider updates their own NPPES record. */
const NPPES_UPDATE_URL = FIX_LINKS.nppes.url!;

export const NPD_FAQ: FaqItem[] = [
  {
    question: 'What is an NPI?',
    answer: [
      'An NPI (National Provider Identifier) is a 10-digit number that CMS issues to health care providers in the United States. ' +
        'Individual clinicians have one, and so do organizations such as hospitals, group practices and pharmacies. ' +
        'Health plans use it on claims to identify the provider, and it stays the same when a provider moves or changes jobs.',
    ],
  },
  {
    question: 'How do I look up an NPI number?',
    answer: [
      'Type the 10 digits into the search box above and press Search. AINPI opens that provider\u2019s profile. ' +
        'A search by NPI needs no state or ZIP code. AINPI refuses a number that fails the NPI check digit and looks nothing up.',
    ],
  },
  {
    question: 'How do I find a doctor\u2019s NPI by name?',
    answer: [
      'Type the doctor\u2019s name and choose a state, or enter a ZIP code. Every search except one by NPI needs a state or a ZIP code. ' +
        'To narrow a long list, open All fields and add a specialty, a city or a distance from a ZIP code. Each result shows the NPI.',
    ],
  },
  {
    question: 'Is this the official NPI registry?',
    answer: [
      'No. AINPI is an independent research project. It is not CMS, NPPES or the NPI Registry, and CMS did not make or review it. ' +
        'The official registry is the NPPES NPI Registry at ',
      { text: 'npiregistry.cms.hhs.gov', href: NPPES_REGISTRY_URL },
      '. A provider who needs to change their own record does it in ',
      { text: 'NPPES', href: NPPES_UPDATE_URL },
      ', not here.',
    ],
  },
  {
    question: 'What sources does a provider profile check?',
    answer: [
      'The CMS National Provider Directory record, read live when CMS answers, and the live NPPES record. ' +
        'Two federal exclusion lists, the HHS Office of Inspector General list (LEIE) and the SAM.gov list, matched by NPI. ' +
        'Most entries on those lists carry no NPI, so no match does not clear a provider; the profile links a search by name on each list. ' +
        'Medicare enrollment files that CMS publishes, earlier releases of the CMS directory, and addresses for sending records electronically, from the CMS directory record and from files that software vendors publish. ' +
        'Each fact names its source and date. When a source cannot be read, the profile marks it Not checked rather than showing a clean result.',
    ],
  },
  {
    question: 'Is the provider search free?',
    answer: [
      'Yes. Searching and opening profiles costs nothing and needs no account. ' +
        'AINPI limits use per minute and per day so that the service stays within its budget. ' +
        'For programmatic access, see the ',
      { text: 'developer page', href: '/developer' },
      '.',
    ],
  },
];

/** The answer as plain text, for structured data. */
export function faqAnswerText(item: FaqItem): string {
  return item.answer.map((p) => (typeof p === 'string' ? p : p.text)).join('');
}
