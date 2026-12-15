/**
 * One list of a person's credentials from sources that punctuate them
 * differently ("M.D.", "MD", "m. d."). Pure.
 *
 * CMS writes a credential two ways: as a code with its full name, or, on many
 * records, as plain text with no code at all ("FNP", "PAC"). The same plain-text
 * entries also hold squashed phrases that are not credentials, so text without a
 * code counts only when it is one of the credentials known here.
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
    'PT DPT PTA OT OTR OTR/L OTD COTA SLP CCC-SLP AuD RD RDN LD LDN LAc CNP CP LP FACS FACP'
  )
    .split(' ')
    .map((label) => [key(label), label]),
);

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

/** "MD, PhD" and "MD PhD" are two credentials; "Licensed Midwife" is one. */
function split(value: string): string[] {
  return value.split(/[,;]+/).flatMap((part) => {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (words.length > 1 && !known(part) && words.every((w) => known(w))) return words;
    return words.length ? [words.join(' ')] : [];
  });
}

/** The credentials in a CMS record's qualifications. */
export function recordCredentials(resource: Res): Credential[] {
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
    for (const part of plain ? split(plain) : []) if (known(part)) out.push({ label: part, full: null });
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
      const k = key(label);
      if (!k) continue;
      const seen = out.get(k);
      if (!seen) out.set(k, { label, full: e.full });
      else seen.full ??= e.full;
    }
  }
  return [...out.values()];
}
