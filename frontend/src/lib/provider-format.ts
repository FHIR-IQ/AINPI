/** How phones, ZIP codes and taxonomy codes are written on a profile. Pure. */
import { NUCC_TAXONOMY } from '@/lib/nucc-taxonomy';
import taxonomyNames from '@/data/taxonomy-names.json';

/** (305) 555-0100 when the value has exactly ten digits; anything else is left as written. */
export function fmtPhone(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/\D/g, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : v;
}

/** 71040-4916 when the value has exactly nine digits; anything else is left as written. */
export function fmtZip(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/\D/g, '');
  return d.length === 9 ? `${d.slice(0, 5)}-${d.slice(5)}` : v;
}

/** Display text for a taxonomy code: the known name when the site has one, else the bare code. */
export function taxonomyText(code: string, display?: string | null): string {
  const known =
    display ??
    NUCC_TAXONOMY.find((t) => t.code === code)?.display ??
    (taxonomyNames as Record<string, string>)[code] ??
    null;
  return known ? known : `Taxonomy code ${code}`;
}
