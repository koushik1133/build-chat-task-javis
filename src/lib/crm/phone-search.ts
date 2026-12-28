/**
 * Helpers for finding a contact by what someone types into a search box.
 */

/**
 * The digits of a search that is a phone number: only digits and the usual number punctuation, at least 3 digits.
 * A name with a number in it ("Room 12") or a single digit finds names, not every phone. null = not a phone search.
 */
export function phoneDigitsOf(q: string): string | null {
  if (!/^[\d\s()+\-.]+$/.test(q.trim())) return null;
  const digits = q.replace(/\D/g, "");
  return digits.length >= 3 && digits.length <= 20 ? digits : null;
}

/** A `%…%` pattern for ILIKE that matches the typed text literally (the percent sign and underscore are not wildcards). */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
