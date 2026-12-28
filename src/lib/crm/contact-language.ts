import { query } from "@/lib/dsql";
import { LOCALES, LOCALE_LABELS, intlTag, toLocale, type Locale } from "@/lib/i18n/core";

/**
 * A staff- or CSV-supplied language as a supported locale code, or null.
 * Accepts codes ("fr", "pt-BR"), native names ("Français") and English names
 * ("French").
 */
export function parseContactLanguage(value: unknown): Locale | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const name = value.trim().toLowerCase();
  const english = new Intl.DisplayNames(["en"], { type: "language" });
  return (
    toLocale(name) ??
    LOCALES.find((l) => LOCALE_LABELS[l].toLowerCase() === name || english.of(l)?.toLowerCase() === name || english.of(intlTag(l))?.toLowerCase() === name) ??
    null
  );
}

/**
 * Capture a contact's preferred language from a public submission (booking,
 * checkout, web chat). Stored as a supported locale code ("fr-CA" → "fr");
 * unsupported tags are ignored. Never overwrites a language already on file,
 * so it is safe both for a contact just created and for one matched by email.
 * Best-effort: a failure never blocks the submission.
 */
export async function captureContactLanguage(dataId: string, contactId: string | null | undefined, language: string | null | undefined): Promise<void> {
  const locale = toLocale(language);
  if (!contactId || !locale) return;
  await query(`UPDATE crm_contacts SET language = $3 WHERE user_id = $1 AND id = $2 AND language IS NULL`, [dataId, contactId, locale]).catch(
    (err: unknown) => console.error("[crm] contact language capture failed:", err)
  );
}
