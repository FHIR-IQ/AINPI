/**
 * One list of a person's credentials from sources that punctuate them
 * differently ("M.D.", "MD", "m. d."). Pure.
 *
 * CMS writes a credential two ways: as a code with its full name, or, on many
 * records, as plain text with no code at all ("FNP", "PAC"). The same plain-text
 * entries also hold phrases run together without spaces, so text without a code
 * counts when it is a credential known here or is as short as one.
 */

export interface Credential {
  /** Letters as people write them: MD, PhD, PA-C. */
  label: string;
  /** "Doctor of Medicine", only when a record gives it. */
  full: string | null;
}

type Res = Record<string, unknown>;
const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Res[] => (Array.isArray(v) ? v.filter(isRes) : isRes(v) ? [v] : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Credentials by their letters alone. The spelling here is the one shown. */
const KNOWN = new Map(
  (
    'MD DO DDS DMD DPM DC OD ND MBBS MPH MHA MBA MS MA MSW PhD PsyD EdD PharmD RPh DNP NP NP-C FNP FNP-C FNP-BC ANP ACNP AGNP AGACNP WHNP ' +
    'PNP CPNP PMHNP PMHNP-BC APRN ARNP CNS CRNA CNM RN LPN LVN BSN MSN PA PA-C LCSW LICSW LMSW LISW LSW LPC LPCC LCPC LMHC LMFT MFT BCBA ' +
    'PT DPT PTA OT OTR OTR/L OTD COTA SLP CCC-SLP AuD RD RDN LD LDN CNP CP LP FACS FACP CSW LMT ATC CRNP LCADC'
  )
    .split(' ')
    .map((label) => [key(label), label]),
);

/**
 * Letters that are two different credentials, told apart only by case: LAC is a
 * counselor and LAc an acupuncturist (MAC, DAC, CAC and RAC likewise), DPH and
 * CPH are public health and DPh and CPh pharmacy. These keep the spelling of
 * the source, and one is never merged with the other.
 */
const AMBIGUOUS = new Set(['LAC', 'MAC', 'DAC', 'CAC', 'RAC', 'DPH', 'CPH']);

/** Words for a credential that CMS runs together without spaces. */
const WORDS: Record<string, string> = {
  MEDICALDOCTOR: 'MD', DOCTOROFMEDICINE: 'MD', DOCTOROFOSTEOPATHY: 'DO', DOCTOROFOSTEOPATHICMEDICINE: 'DO', PHYSICIANASSISTANT: 'PA',
  NURSEPRACTITIONER: 'NP', FAMILYNURSEPRACTITIONER: 'FNP', REGISTEREDNURSE: 'RN', DOCTOROFCHIROPRACTIC: 'DC', DOCTOROFOPTOMETRY: 'OD',
  DOCTOROFDENTALSURGERY: 'DDS', PHYSICALTHERAPIST: 'PT', OCCUPATIONALTHERAPIST: 'OT',
};

function key(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const known = (s: string): string | undefined => KNOWN.get(key(WORDS[key(s)] ?? s));
const isKnown = (s: string): boolean => !!known(s) || AMBIGUOUS.has(key(s));
/** What makes two entries the same credential. */
const identity = (s: string): string => (AMBIGUOUS.has(key(s)) ? s.replace(/[^A-Za-z]/g, '') : key(s));

/** Written where a credential would be when there is none. Never shown. */
const PLACEHOLDERS = new Set(['NON', 'NONE', 'NA', 'SELF', 'OTHER', 'UNKNOWN']);

/** Letters like a credential's: few, and in one word. An ordinary short word in capitals passes too. */
const looksLikeOne = (s: string): boolean =>
  /^[A-Za-z][A-Za-z./-]*$/.test(s) && key(s).length >= 2 && key(s).length <= 8 && /[A-Z].*[A-Z]/.test(s) && !PLACEHOLDERS.has(key(s));

/** "MD, PhD" and "MD PhD" are two credentials; "Licensed Midwife" is one. */
function split(value: string): string[] {
  return value.split(/[,;]+/).flatMap((part) => {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (words.length > 1 && !known(part) && words.every(isKnown)) return words;
    return words.length ? [words.join(' ')] : [];
  });
}

/** The credentials in a CMS record's qualifications. Without `unlisted`, only those CMS codes and those known here. */
export function recordCredentials(resource: Res, unlisted = true): Credential[] {
  const out: Credential[] = [];
  for (const q of list(resource.qualification)) {
    const code = isRes(q.code) ? q.code : {};
    const codings = list(code.coding);
    for (const c of codings) {
      if (!text(c.system)?.toLowerCase().includes('credential')) continue;
      const label = text(c.code);
      const full = text(c.display);
      if (label) out.push({ label, full: full && key(full) !== key(label) ? full : null });
    }
    const plain = codings.length ? null : text(code.text);
    for (const part of plain ? split(plain) : []) if (isKnown(part) || (unlisted && looksLikeOne(part))) out.push({ label: part, full: null });
  }
  return out;
}

/** One entry per credential, in the order first seen, with a full name from whichever source gives one. */
export function mergeCredentials(...sources: (string | Credential | null | undefined)[]): Credential[] {
  const out = new Map<string, Credential>();
  for (const s of sources) {
    const entries = !s ? [] : typeof s === 'string' ? split(s).map((label) => ({ label, full: null })) : [s];
    for (const e of entries) {
      const label = known(e.label) ?? e.label;
      const k = identity(label);
      if (!k || PLACEHOLDERS.has(key(label))) continue;
      const seen = out.get(k);
      if (!seen) out.set(k, { label, full: e.full });
      else seen.full ??= e.full;
    }
  }
  return [...out.values()];
}

/**
 * The credentials to print beside the name: from the text a person registered,
 * or, when that has none, those CMS codes. Both also hold words such as
 * "STUDENT", so only a known one counts, even when it stands beside others.
 */
export function headingCredentials(registered: string | null | undefined, resource: Res | null, archived: string[]): Credential[] {
  const chosen = mergeCredentials(registered).flatMap(({ label }) => {
    if (isKnown(label)) return [label];
    if (/student|retired|intern|candidate|trainee|former/i.test(label)) return [];
    return label.split(/\s+/).filter((w) => isKnown(w) && /[A-Z].*[A-Z]/.test(w));
  });
  if (chosen.length) return mergeCredentials(...chosen);
  return mergeCredentials(...(resource ? recordCredentials(resource, false) : []), ...archived.filter(isKnown));
}
