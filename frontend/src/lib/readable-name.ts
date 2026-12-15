/**
 * The CMS file writes most names in capitals. This sets them in upper and
 * lower case for reading. A name that already has a lower-case letter is left
 * as written: someone chose that spelling.
 */
const ROMAN = new Set(['II', 'III', 'IV']);
const SMALL = new Set(['OF', 'THE', 'AND', 'FOR', 'AT', 'IN', 'ON', 'BY']);
const ORG_CAPS = new Set(['LLC', 'PLLC', 'LLP', 'PA', 'USA', 'US', 'UPMC', 'VA', 'DBA', 'ENT', 'OB', 'GYN', 'MRI', 'ER', 'ICU', 'EMS']);
/** Organizations and services known by initials that have a vowel, so the rule below cannot tell them from words. */
const ACRONYMS = new Set([
  'HCA', 'NYU', 'NYC', 'UC', 'UCLA', 'UCSF', 'UCSD', 'USC', 'UAB', 'UNC', 'UVA', 'UMC', 'LSU', 'OSU', 'OHSU', 'MUSC',
  'SUNY', 'YMCA', 'AHN', 'IHS', 'UHS', 'ABA', 'HIV', 'IVF', 'EKG', 'EEG', 'NPI', 'PAC',
]);
/** Short words with no vowel that are words or abbreviations, not initials. */
const NOT_INITIALS = new Set(['ST', 'MT', 'FT', 'DR', 'JR', 'SR', 'MR', 'MRS', 'MS', 'LTD', 'CTR']);

/** Parts of a street address that are written in capitals. */
const ADDRESS_CAPS = new Set(['NE', 'NW', 'SE', 'SW', 'PO', 'US', 'RR', 'HC', 'PMB', 'FM', 'MSC', 'II', 'III', 'IV']);

const RUN = /\p{Lu}+(?:['’]\p{Lu}+)*/gu;
/** The same, with AT&T and A&E taken whole: one or two letters on each side of the sign. */
const ORG_RUN = new RegExp(`\\p{Lu}{1,2}(?:&\\p{Lu}{1,2})+(?!\\p{L})|${RUN.source}`, 'gu');

const capital = (w: string): string => w.charAt(0) + w.slice(1).toLowerCase();

export function readableName(name: string, kind: 'individual' | 'organization' | 'place' | 'address'): string {
  if (/\p{Ll}/u.test(name)) return name;
  return name.replace(kind === 'organization' ? ORG_RUN : RUN, (word, at: number) => {
    if (word.includes('&')) return word;
    const afterDigit = at > 0 && /\d/.test(name[at - 1]);
    if (kind === 'address') {
      // 22nd Floor, but Suite 4B.
      if (afterDigit) return /^(ST|ND|RD|TH)$/.test(word) ? word.toLowerCase() : word;
      if (ADDRESS_CAPS.has(word)) return word;
    }
    if (afterDigit) return word.toLowerCase();
    // A short word alone in brackets is an abbreviation: Nurse Anesthetist (CRNA).
    if (kind === 'place' && word.length <= 5 && name[at - 1] === '(' && name[at + word.length] === ')') return word;
    if (ROMAN.has(word)) return word;
    if (kind !== 'individual' && at > 0 && SMALL.has(word)) return word.toLowerCase();
    if (kind === 'organization') {
      const initials = word.length <= 3 && !/[AEIOUY]/.test(word) && !NOT_INITIALS.has(word);
      if (initials || ORG_CAPS.has(word) || ACRONYMS.has(word)) return word;
    }
    // O'Brien has a capital after the apostrophe; Children's does not.
    const [first, ...rest] = word.split(/(?=['’])/);
    const tail = rest.map((r) => (first.length === 1 ? r.slice(0, 2) + r.slice(2).toLowerCase() : r.toLowerCase()));
    const head = /^MC\p{Lu}{3,}$/u.test(first) ? `Mc${capital(first.slice(2))}` : capital(first);
    return head + tail.join('');
  });
}

/** "1 MAIN ST, TESTVILLE, PA 19000" in upper and lower case, with the state as it is. */
export function readableWithState(text: string, kind: 'organization' | 'address'): string {
  const [, body, tail] = /^(.*?)((?:, [A-Z]{2})?(?: \d{5}[\d-]*)?)$/s.exec(text)!;
  return readableName(body, kind) + tail;
}
