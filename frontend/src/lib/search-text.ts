/**
 * How the provider search reads typed text. Shared by the API and the form on
 * the page, so it must stay safe in the browser: no server code here.
 */
import { SEARCH_STATE_NAMES } from '@/data/states';

/** Upper case, letters only; null when nothing is left. Twin of norm_letters in analysis/provider_digest.py. */
export function normLetters(value: string | null | undefined): string | null {
  return (value ?? '').toUpperCase().replace(/[^A-Z]/g, '') || null;
}

/**
 * What a person typed, in the index's form. Accents are folded first (Peña to
 * PENA) because the CMS file writes names without them; `normLetters` alone
 * would drop the letter.
 */
export function typedLetters(value: string | null | undefined): string | null {
  return normLetters((value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, ''));
}

const STATE_BY_WORDS = new Map<string, string>(
  Object.entries(SEARCH_STATE_NAMES).map(([code, name]) => [name.toUpperCase(), code]),
);

function wordsKey(words: string[]): string {
  return words.map((w) => typedLetters(w) ?? '').join(' ');
}

/** A two-letter code or a full name, to the code. */
export function stateCode(value: string): string | null {
  const words = value.trim().split(/\s+/);
  const code = typedLetters(value);
  if (words.length === 1 && code && code.length === 2 && SEARCH_STATE_NAMES[code]) return code;
  return STATE_BY_WORDS.get(wordsKey(words)) ?? null;
}
