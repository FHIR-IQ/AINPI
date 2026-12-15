/**
 * The CMS file writes most names in capitals. This sets them in upper and
 * lower case for reading. A name that already has a lower-case letter is left
 * as written: someone chose that spelling.
 */
const ROMAN = new Set(['II', 'III', 'IV']);
const SMALL = new Set(['OF', 'THE', 'AND', 'FOR', 'AT', 'IN', 'ON', 'BY']);
const ORG_CAPS = new Set(['LLC', 'PLLC', 'LLP', 'PA', 'USA', 'US', 'UPMC', 'VA', 'DBA', 'ENT', 'OB', 'GYN', 'MRI', 'ER', 'ICU', 'EMS']);
/** Short words with no vowel that are words or abbreviations, not initials. */
const NOT_INITIALS = new Set(['ST', 'MT', 'FT', 'DR', 'JR', 'SR', 'MR', 'MRS', 'MS', 'LTD', 'CTR']);

const capital = (w: string): string => w.charAt(0) + w.slice(1).toLowerCase();

export function readableName(name: string, kind: 'individual' | 'organization' | 'place'): string {
  if (/\p{Ll}/u.test(name)) return name;
  return name.replace(/\p{Lu}+(?:['’]\p{Lu}+)*/gu, (word, at: number) => {
    if (at > 0 && /\d/.test(name[at - 1])) return word.toLowerCase();
    if (ROMAN.has(word)) return word;
    if (kind !== 'individual' && at > 0 && SMALL.has(word)) return word.toLowerCase();
    if (kind === 'organization') {
      const initials = word.length <= 3 && !/[AEIOUY]/.test(word) && !NOT_INITIALS.has(word);
      if (initials || ORG_CAPS.has(word)) return word;
    }
    // O'Brien has a capital after the apostrophe; Children's does not.
    const [first, ...rest] = word.split(/(?=['’])/);
    const tail = rest.map((r) => (first.length === 1 ? r.slice(0, 2) + r.slice(2).toLowerCase() : r.toLowerCase()));
    const head = /^MC\p{Lu}{3,}$/u.test(first) ? `Mc${capital(first.slice(2))}` : capital(first);
    return head + tail.join('');
  });
}
