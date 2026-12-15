/**
 * A social security number typed into a public record by mistake. CMS and NPPES
 * publish what was typed, and this site must not repeat it. The one place that
 * knows what such a number looks like; `without_ssn` in
 * analysis/provider_digest.py is the same rule, so change both together.
 * Never log a value found here.
 */

/** ###-##-####, with or without its dashes, and not part of a longer run of digits. */
const SSN = /(?<!\d)\d{3}-?\d{2}-?\d{4}(?!\d)/;
const DASHED = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/;

/**
 * A name without the words that hold one. Only for names: nine plain digits
 * elsewhere can be a ZIP code, a license number or an identifier.
 */
export const withoutSsn = (name: string): string =>
  SSN.test(name) ? name.split(/\s+/).filter((word) => word && !SSN.test(word)).join(' ') : name;

/** The text holds one written with its dashes. */
export const hasDashedSsn = (text: string): boolean => DASHED.test(text);
