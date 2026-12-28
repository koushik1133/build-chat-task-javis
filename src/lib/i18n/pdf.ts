/**
 * PDF localisation.
 *
 * The dependency-free PDF writer (`src/lib/pdf/writer.ts`) uses the standard
 * Helvetica fonts with WinAnsi encoding, so it can only draw Latin-1-ish text.
 * Locales whose script it cannot encode (ar, hi, ja, zh) therefore fall back
 * to ENGLISH LABELS in PDFs; es/fr/de/pt/id render fully localised. Customer
 * data (names, notes) is unaffected by this choice — the writer already
 * replaces unencodable characters. See docs/I18N.md → "PDFs".
 */
import { DEFAULT_LOCALE, EN_ALL, getMessages, interpolate, intlTag, isLocale, type DocKey, type Locale, type TVars } from "./index";
import { formatAddressLines, formatDate, formatMoney, type AddressFormatOptions, type PostalAddress } from "./format";

/** Locales the WinAnsi PDF writer can render labels for. */
export const PDF_LOCALES: readonly Locale[] = ["en", "es", "fr", "de", "pt", "id"];

/** The locale a PDF will actually be rendered in (unsupported scripts → en). */
export function pdfLocale(locale: Locale | string | null | undefined): Locale {
  return isLocale(locale) && PDF_LOCALES.includes(locale) ? locale : DEFAULT_LOCALE;
}

export type PdfKey = Extract<DocKey, `pdf.${string}`>;

/**
 * Replace characters Intl emits that WinAnsi cannot encode: narrow/normal
 * no-break spaces (fr/de group separators) → space, bidi marks → removed.
 */
export function pdfSafe(text: string): string {
  return text.replace(/[   ]/g, " ").replace(/[‎‏⁦-⁩]/g, "");
}

export interface PdfI18n {
  /** Effective PDF locale (after the WinAnsi fallback). */
  locale: Locale;
  tag: string;
  t: (key: PdfKey, vars?: TVars) => string;
  /** Money with ISO code display ("1.234,50 EUR") — currency symbols are mostly outside WinAnsi. */
  money: (minor: number, currency: string) => string;
  date: (iso: string | Date | null | undefined, timeZone?: string) => string;
  addressLines: (address: PostalAddress | null | undefined, opts?: AddressFormatOptions) => string[];
}

/** Label translator + formatters for a PDF in `locale` (falls back to English labels for ar/hi/ja/zh). */
export function getPdfI18n(locale: Locale | string | null | undefined): PdfI18n {
  const l = pdfLocale(locale);
  const tag = intlTag(l);
  const messages = getMessages(l, "docs") as Record<string, string | undefined>;
  return {
    locale: l,
    tag,
    t: (key, vars) => pdfSafe(interpolate(messages[key] ?? (EN_ALL as Record<string, string | undefined>)[key] ?? key, vars)),
    money: (minor, currency) => pdfSafe(formatMoney(minor, currency, tag, { display: "code" })),
    date: (iso, timeZone) => pdfSafe(formatDate(iso, tag, { dateStyle: "medium", timeZone })),
    addressLines: (address, opts) => formatAddressLines(address, { locale: tag, ...opts }).map(pdfSafe),
  };
}
