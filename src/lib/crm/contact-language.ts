import { query } from "@/lib/dsql";
import { toLocale } from "@/lib/i18n/core";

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
