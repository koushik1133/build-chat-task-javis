import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n";
import { pdfLocale } from "@/lib/i18n/pdf";

/**
 * Locale a customer-facing PDF is rendered in (server only): the recipient
 * contact's language → org default → en, then the WinAnsi fallback
 * (ar/hi/ja/zh → en). Never looks at the request, so a staff member's browser
 * language cannot leak into a customer's document. Lookup failures render en.
 */
export async function recipientPdfLocale(dataId: string, recipient: { contactId?: string | null; email?: string | null; language?: string | null } = {}): Promise<Locale> {
  try {
    // Imported lazily: the resolver pulls in request helpers that pure callers/tests never need.
    const { getRecipientI18n } = await import("@/lib/i18n/public-server");
    return pdfLocale((await getRecipientI18n(dataId, recipient)).locale);
  } catch {
    return DEFAULT_LOCALE;
  }
}
