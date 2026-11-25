/**
 * Locale-aware formatting via Intl. Client-safe.
 *
 * Money is always handled in integer minor units (paise, cents, fils…).
 * `CURRENCIES` carries the minor-digit count so JPY (0) and KWD (3) divide
 * correctly instead of assuming 100.
 */

export interface CurrencyInfo {
  code: string;
  symbol: string;
  name: string;
  /** Number of minor-unit digits (ISO 4217 exponent). */
  minorDigits: number;
}

export const CURRENCIES: readonly CurrencyInfo[] = [
  { code: "USD", symbol: "$", name: "US Dollar", minorDigits: 2 },
  { code: "EUR", symbol: "€", name: "Euro", minorDigits: 2 },
  { code: "GBP", symbol: "£", name: "British Pound", minorDigits: 2 },
  { code: "INR", symbol: "₹", name: "Indian Rupee", minorDigits: 2 },
  { code: "JPY", symbol: "¥", name: "Japanese Yen", minorDigits: 0 },
  { code: "CNY", symbol: "¥", name: "Chinese Yuan", minorDigits: 2 },
  { code: "AUD", symbol: "A$", name: "Australian Dollar", minorDigits: 2 },
  { code: "CAD", symbol: "C$", name: "Canadian Dollar", minorDigits: 2 },
  { code: "SGD", symbol: "S$", name: "Singapore Dollar", minorDigits: 2 },
  { code: "AED", symbol: "د.إ", name: "UAE Dirham", minorDigits: 2 },
  { code: "SAR", symbol: "﷼", name: "Saudi Riyal", minorDigits: 2 },
  { code: "KWD", symbol: "د.ك", name: "Kuwaiti Dinar", minorDigits: 3 },
  { code: "BHD", symbol: ".د.ب", name: "Bahraini Dinar", minorDigits: 3 },
  { code: "CHF", symbol: "CHF", name: "Swiss Franc", minorDigits: 2 },
  { code: "SEK", symbol: "kr", name: "Swedish Krona", minorDigits: 2 },
  { code: "NOK", symbol: "kr", name: "Norwegian Krone", minorDigits: 2 },
  { code: "DKK", symbol: "kr", name: "Danish Krone", minorDigits: 2 },
  { code: "PLN", symbol: "zł", name: "Polish Złoty", minorDigits: 2 },
  { code: "BRL", symbol: "R$", name: "Brazilian Real", minorDigits: 2 },
  { code: "MXN", symbol: "MX$", name: "Mexican Peso", minorDigits: 2 },
  { code: "ZAR", symbol: "R", name: "South African Rand", minorDigits: 2 },
  { code: "NGN", symbol: "₦", name: "Nigerian Naira", minorDigits: 2 },
  { code: "KES", symbol: "KSh", name: "Kenyan Shilling", minorDigits: 2 },
  { code: "KRW", symbol: "₩", name: "South Korean Won", minorDigits: 0 },
  { code: "VND", symbol: "₫", name: "Vietnamese Dong", minorDigits: 0 },
  { code: "IDR", symbol: "Rp", name: "Indonesian Rupiah", minorDigits: 2 },
  { code: "PHP", symbol: "₱", name: "Philippine Peso", minorDigits: 2 },
  { code: "THB", symbol: "฿", name: "Thai Baht", minorDigits: 2 },
  { code: "MYR", symbol: "RM", name: "Malaysian Ringgit", minorDigits: 2 },
  { code: "PKR", symbol: "₨", name: "Pakistani Rupee", minorDigits: 2 },
  { code: "BDT", symbol: "৳", name: "Bangladeshi Taka", minorDigits: 2 },
  { code: "LKR", symbol: "Rs", name: "Sri Lankan Rupee", minorDigits: 2 },
  { code: "NZD", symbol: "NZ$", name: "New Zealand Dollar", minorDigits: 2 },
  { code: "TRY", symbol: "₺", name: "Turkish Lira", minorDigits: 2 },
  { code: "ILS", symbol: "₪", name: "Israeli Shekel", minorDigits: 2 },
  { code: "EGP", symbol: "E£", name: "Egyptian Pound", minorDigits: 2 },
  { code: "HKD", symbol: "HK$", name: "Hong Kong Dollar", minorDigits: 2 },
  { code: "CZK", symbol: "Kč", name: "Czech Koruna", minorDigits: 2 },
  { code: "HUF", symbol: "Ft", name: "Hungarian Forint", minorDigits: 2 },
  { code: "CLP", symbol: "CLP$", name: "Chilean Peso", minorDigits: 0 },
  { code: "COP", symbol: "COL$", name: "Colombian Peso", minorDigits: 2 },
  { code: "ARS", symbol: "AR$", name: "Argentine Peso", minorDigits: 2 },
  { code: "OMR", symbol: "﷼", name: "Omani Rial", minorDigits: 3 },
  { code: "JOD", symbol: "د.ا", name: "Jordanian Dinar", minorDigits: 3 },
  { code: "QAR", symbol: "﷼", name: "Qatari Riyal", minorDigits: 2 },
];

const BY_CODE = new Map(CURRENCIES.map((c) => [c.code, c]));

export const DEFAULT_CURRENCY = "USD";

export function getCurrency(code: string | null | undefined): CurrencyInfo | null {
  return code ? (BY_CODE.get(code.toUpperCase()) ?? null) : null;
}

export function isCurrencyCode(v: unknown): v is string {
  return typeof v === "string" && BY_CODE.has(v.toUpperCase());
}

/** Minor-unit digits for a code; unknown codes ask Intl, then default to 2. */
export function minorDigitsFor(currency: string): number {
  const known = getCurrency(currency);
  if (known) return known.minorDigits;
  try {
    const d = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
    return typeof d === "number" ? d : 2;
  } catch {
    return 2;
  }
}

/** Convert integer minor units to a major-unit number (12345 INR → 123.45). */
export function minorToMajor(minor: number, currency: string): number {
  return (Number(minor) || 0) / 10 ** minorDigitsFor(currency);
}

/** Convert a major-unit number to integer minor units, rounding half-up. */
export function majorToMinor(major: number, currency: string): number {
  return Math.round((Number(major) || 0) * 10 ** minorDigitsFor(currency));
}

export interface MoneyOptions {
  /** "symbol" (default), "code" or "name" — mirrors Intl currencyDisplay. */
  display?: "symbol" | "narrowSymbol" | "code" | "name";
  /** Drop ".00" when the amount is whole (default false). */
  compactWhole?: boolean;
}

/**
 * Format integer minor units as a currency string for a locale.
 *
 *   formatMoney(10_000_000, "INR", "en-IN") → "₹1,00,000.00"
 *   formatMoney(1_000, "JPY", "ja-JP")      → "￥1,000"
 *   formatMoney(1_234, "KWD", "en")         → "KWD 1.234"
 */
export function formatMoney(minor: number, currency: string, locale = "en-US", opts: MoneyOptions = {}): string {
  const code = (currency || DEFAULT_CURRENCY).toUpperCase();
  const digits = minorDigitsFor(code);
  const major = (Number(minor) || 0) / 10 ** digits;
  const whole = opts.compactWhole && Number.isInteger(major);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      currencyDisplay: opts.display ?? "symbol",
      minimumFractionDigits: whole ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(major);
  } catch {
    return `${major.toFixed(digits)} ${code}`;
  }
}

export type DateStyle = "short" | "medium" | "long" | "full";

export interface DateOptions {
  dateStyle?: DateStyle;
  /** Include a time component (default: none). */
  timeStyle?: DateStyle;
  timeZone?: string;
}

function toDate(input: string | number | Date | null | undefined): Date | null {
  if (input == null || input === "") return null;
  const d = input instanceof Date ? input : new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Locale + timezone aware date (and optional time). Returns "—" for invalid input. */
export function formatDate(
  input: string | number | Date | null | undefined,
  locale = "en-US",
  opts: DateOptions = {}
): string {
  const d = toDate(input);
  if (!d) return "—";
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: opts.dateStyle ?? "medium",
      ...(opts.timeStyle ? { timeStyle: opts.timeStyle } : {}),
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** Plain number with locale grouping (en-IN gives lakh/crore grouping). */
export function formatNumber(value: number, locale = "en-US", opts: Intl.NumberFormatOptions = {}): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  try {
    return new Intl.NumberFormat(locale, opts).format(n);
  } catch {
    return String(n);
  }
}

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

/** "3 days ago" / "in 2 hours" in the given locale. */
export function formatRelative(
  input: string | number | Date | null | undefined,
  locale = "en-US",
  now: Date = new Date()
): string {
  const d = toDate(input);
  if (!d) return "—";
  const diffSec = Math.round((d.getTime() - now.getTime()) / 1000);
  if (Math.abs(diffSec) < 45) {
    try {
      return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "second");
    } catch {
      return "now";
    }
  }
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(diffSec) >= size || unit === "second") {
      const value = Math.round(diffSec / size);
      try {
        return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(value, unit);
      } catch {
        return `${value} ${unit}`;
      }
    }
  }
  return "—";
}

/** True when the string is an IANA timezone Intl can format with. */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ── Time, calendars ─────────────────────────────────────────────────────────

export interface TimeOptions {
  timeZone?: string;
  /** Append the short timezone name ("10:30 CET"). */
  withZone?: boolean;
  /** Force 12h/24h; default follows the locale (en-US 12h, de-DE 24h, …). */
  hour12?: boolean;
}

/** Clock time in the locale's own 12/24-hour convention. Returns "—" for invalid input. */
export function formatTime(
  input: string | number | Date | null | undefined,
  locale = "en-US",
  opts: TimeOptions = {}
): string {
  const d = toDate(input);
  if (!d) return "—";
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      ...(opts.hour12 === undefined ? {} : { hour12: opts.hour12 }),
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
      ...(opts.withZone ? { timeZoneName: "short" } : {}),
    }).format(d);
  } catch {
    return d.toISOString().slice(11, 16);
  }
}

/** True when the locale writes clock time with AM/PM by default. */
export function uses12Hour(locale = "en-US"): boolean {
  try {
    const o = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions();
    if (typeof o.hour12 === "boolean") return o.hour12;
    return o.hourCycle === "h12" || o.hourCycle === "h11";
  } catch {
    return true;
  }
}

/** Regions whose week starts on Sunday / Saturday; everywhere else Monday (ISO 8601). */
const SUNDAY_FIRST = new Set([
  "US", "CA", "MX", "BR", "JP", "IN", "ID", "IL", "KR", "TW", "HK", "PH", "TH", "ZA", "AU", "CO", "PE", "VE", "SA", "PK", "BD", "NP", "KE", "ZW", "GT", "HN", "SV", "NI", "PA", "DO", "PR", "PT", "CN",
]);
const SATURDAY_FIRST = new Set(["AE", "EG", "DZ", "BH", "IQ", "JO", "KW", "LY", "OM", "QA", "SY", "AF", "IR", "DJ", "SD"]);

/**
 * First day of the week for a locale tag: 0 = Sunday, 1 = Monday, 6 = Saturday.
 * Uses `Intl.Locale#getWeekInfo()` where the runtime has it, else a region table.
 */
export function firstDayOfWeek(locale = "en-US"): 0 | 1 | 6 {
  try {
    const loc = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay?: number };
      weekInfo?: { firstDay?: number };
    };
    const info = typeof loc.getWeekInfo === "function" ? loc.getWeekInfo() : loc.weekInfo;
    const fd = info?.firstDay;
    if (fd === 7) return 0;
    if (fd === 1 || fd === 6) return fd;
    const region = (loc.maximize().region ?? "").toUpperCase();
    if (SATURDAY_FIRST.has(region)) return 6;
    if (SUNDAY_FIRST.has(region)) return 0;
    return 1;
  } catch {
    return 0;
  }
}

/** Localised weekday names ordered from the locale's first day of the week. */
export function weekdayNames(locale = "en-US", width: "narrow" | "short" | "long" = "short"): string[] {
  const first = firstDayOfWeek(locale);
  const fmt = new Intl.DateTimeFormat(locale, { weekday: width, timeZone: "UTC" });
  // 2024-01-07 is a Sunday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2024, 0, 7 + ((first + i) % 7)))));
}

// ── Postal addresses ────────────────────────────────────────────────────────

export interface PostalAddress {
  name?: string | null;
  company?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  /** State / province / prefecture / emirate. */
  region?: string | null;
  postalCode?: string | null;
  /** ISO 3166-1 alpha-2 (preferred) or a country name. */
  country?: string | null;
}

type AddressToken = "name" | "company" | "line1" | "line2" | "city" | "region" | "postalCode";
/** Each inner array is one printed line; strings that are not tokens are literal separators. */
type AddressLayout = Array<Array<AddressToken | string>>;

const STREET: AddressLayout = [["name"], ["company"], ["line1"], ["line2"]];

const ADDRESS_LAYOUTS: Record<string, AddressLayout> = {
  // City, ST 12345
  US: [...STREET, ["city", ", ", "region", " ", "postalCode"]],
  CA: [...STREET, ["city", " ", "region", " ", "postalCode"]],
  AU: [...STREET, ["city", " ", "region", " ", "postalCode"]],
  // City on its own line, postcode last
  GB: [...STREET, ["city"], ["region"], ["postalCode"]],
  IE: [...STREET, ["city"], ["region"], ["postalCode"]],
  // City 560001 / State
  IN: [...STREET, ["city", " ", "postalCode"], ["region"]],
  // 12345 City (postcode first, no region)
  DE: [...STREET, ["postalCode", " ", "city"]],
  FR: [...STREET, ["postalCode", " ", "city"]],
  ES: [...STREET, ["postalCode", " ", "city"], ["region"]],
  IT: [...STREET, ["postalCode", " ", "city", " ", "region"]],
  NL: [...STREET, ["postalCode", " ", "city"]],
  CH: [...STREET, ["postalCode", " ", "city"]],
  AT: [...STREET, ["postalCode", " ", "city"]],
  BE: [...STREET, ["postalCode", " ", "city"]],
  SE: [...STREET, ["postalCode", " ", "city"]],
  NO: [...STREET, ["postalCode", " ", "city"]],
  DK: [...STREET, ["postalCode", " ", "city"]],
  FI: [...STREET, ["postalCode", " ", "city"]],
  PL: [...STREET, ["postalCode", " ", "city"]],
  PT: [...STREET, ["postalCode", " ", "city"]],
  TR: [...STREET, ["postalCode", " ", "city", "/", "region"]],
  // City - ST / 01310-100
  BR: [...STREET, ["city", " - ", "region"], ["postalCode"]],
  MX: [...STREET, ["postalCode", " ", "city", ", ", "region"]],
  // 〒100-0001 / Prefecture City / street / name (largest unit first)
  JP: [["〒", "postalCode"], ["region", " ", "city"], ["line1"], ["line2"], ["company"], ["name"]],
  CN: [["postalCode"], ["region", " ", "city"], ["line1"], ["line2"], ["company"], ["name"]],
  KR: [...STREET, ["city", " ", "region"], ["postalCode"]],
  ID: [...STREET, ["city", " ", "postalCode"], ["region"]],
  SG: [...STREET, ["city", " ", "postalCode"]],
  // No postal codes in common use: PO box lives in line2; city then emirate.
  AE: [...STREET, ["city"], ["region"]],
  SA: [...STREET, ["city", " ", "postalCode"], ["region"]],
  ZA: [...STREET, ["city"], ["region"], ["postalCode"]],
  NG: [...STREET, ["city", " ", "postalCode"], ["region"]],
};

const DEFAULT_LAYOUT: AddressLayout = [...STREET, ["city", ", ", "region", " ", "postalCode"]];

const TOKENS = new Set<string>(["name", "company", "line1", "line2", "city", "region", "postalCode"]);

function countryCode(country: string | null | undefined): string | null {
  const c = (country ?? "").trim();
  return /^[A-Za-z]{2}$/.test(c) ? c.toUpperCase() : null;
}

/** Country display name in the reader's language ("DE" → "Allemagne" for fr). */
export function countryName(country: string | null | undefined, locale = "en-US"): string {
  const code = countryCode(country);
  if (!code) return (country ?? "").trim();
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export interface AddressFormatOptions {
  /** Language for the country line (default en-US). */
  locale?: string;
  /** Append the country as the last line (default true; pass false for domestic mail). */
  includeCountry?: boolean;
}

/**
 * Postal address as printable lines in the destination country's own order
 * (postcode before or after the city, region placement, largest-unit-first in
 * JP/CN). Empty parts and dangling separators are dropped.
 */
export function formatAddressLines(address: PostalAddress | null | undefined, opts: AddressFormatOptions = {}): string[] {
  if (!address) return [];
  const code = countryCode(address.country);
  const layout = (code && ADDRESS_LAYOUTS[code]) || DEFAULT_LAYOUT;
  const lines: string[] = [];
  for (const row of layout) {
    let line = "";
    let pendingSep = "";
    let prefix = "";
    for (const part of row) {
      if (TOKENS.has(part)) {
        const value = String(address[part as AddressToken] ?? "").trim();
        if (!value) {
          // A missing value swallows the separator that led up to it.
          pendingSep = "";
          continue;
        }
        line += (line ? pendingSep : prefix) + value;
        pendingSep = "";
        prefix = "";
      } else if (line) {
        pendingSep = part;
      } else {
        // Literal before any value on the line (e.g. "〒") only prints if a value follows.
        prefix = part;
      }
    }
    if (line.trim()) lines.push(line.trim());
  }
  if (opts.includeCountry !== false) {
    const name = countryName(address.country, opts.locale ?? "en-US");
    if (name) lines.push(name);
  }
  return lines;
}

/** Single-string variant: lines joined by `separator` (default newline). */
export function formatAddress(address: PostalAddress | null | undefined, opts: AddressFormatOptions & { separator?: string } = {}): string {
  return formatAddressLines(address, opts).join(opts.separator ?? "\n");
}

// ── Phone numbers ───────────────────────────────────────────────────────────

/** [calling code, national-number digit groups] for the countries we group natively. */
const PHONE_GROUPS: Array<[string, number[]]> = [
  ["1", [3, 3, 4]],
  ["44", [4, 6]],
  ["91", [5, 5]],
  ["49", [3, 8]],
  ["33", [1, 2, 2, 2, 2]],
  ["34", [3, 3, 3]],
  ["55", [2, 5, 4]],
  ["81", [2, 4, 4]],
  ["86", [3, 4, 4]],
  ["62", [3, 4, 4]],
  ["971", [2, 3, 4]],
  ["966", [2, 3, 4]],
  ["61", [3, 3, 3]],
  ["52", [2, 4, 4]],
  ["65", [4, 4]],
  ["27", [2, 3, 4]],
  ["234", [3, 3, 4]],
];

/**
 * Display a phone number in international format with readable grouping:
 * "+14155550123" → "+1 415 555 0123", "+919876543210" → "+91 98765 43210".
 * Numbers without a leading "+" (national format, extensions) are returned
 * trimmed but otherwise untouched — we never guess a country code.
 * The result is wrapped in LTR isolates by the caller when placed in RTL text
 * (see `ltrIsolate`).
 */
export function formatPhone(input: string | null | undefined): string {
  const raw = (input ?? "").trim();
  if (!raw) return "";
  if (!raw.startsWith("+")) return raw;
  const digits = raw.slice(1).replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return raw;
  const match = PHONE_GROUPS.filter(([cc]) => digits.startsWith(cc)).sort((a, b) => b[0].length - a[0].length)[0];
  if (!match) return `+${digits}`;
  const [cc, groups] = match;
  const national = digits.slice(cc.length);
  if (national.length !== groups.reduce((a, b) => a + b, 0)) return `+${cc} ${national}`;
  const parts: string[] = [];
  let i = 0;
  for (const g of groups) {
    parts.push(national.slice(i, i + g));
    i += g;
  }
  return `+${cc} ${parts.join(" ")}`;
}

/** Wrap a left-to-right run (phone, order number, amount) so it keeps its order inside RTL text. */
export function ltrIsolate(text: string): string {
  return text ? `⁦${text}⁩` : text;
}
