import { isCurrencyCode } from "./format";

/**
 * Which currency a business in a country most likely trades in. Client-safe.
 * Onboarding uses it to preselect the workspace currency from the chosen
 * country; the owner can still change it (Settings, organisation).
 *
 * Keys are lower-case English country names and ISO 3166-1 alpha-2 codes.
 */
const BY_COUNTRY: Readonly<Record<string, string>> = {
  us: "USD", "united states": "USD", usa: "USD",
  gb: "GBP", uk: "GBP", "united kingdom": "GBP",
  ca: "CAD", canada: "CAD",
  au: "AUD", australia: "AUD",
  nz: "NZD", "new zealand": "NZD",
  in: "INR", india: "INR",
  de: "EUR", germany: "EUR",
  fr: "EUR", france: "EUR",
  es: "EUR", spain: "EUR",
  it: "EUR", italy: "EUR",
  nl: "EUR", netherlands: "EUR",
  ie: "EUR", ireland: "EUR",
  pt: "EUR", portugal: "EUR",
  be: "EUR", belgium: "EUR",
  at: "EUR", austria: "EUR",
  fi: "EUR", finland: "EUR",
  gr: "EUR", greece: "EUR",
  mx: "MXN", mexico: "MXN",
  br: "BRL", brazil: "BRL",
  ar: "ARS", argentina: "ARS",
  cl: "CLP", chile: "CLP",
  co: "COP", colombia: "COP",
  sg: "SGD", singapore: "SGD",
  ae: "AED", "united arab emirates": "AED",
  sa: "SAR", "saudi arabia": "SAR",
  qa: "QAR", qatar: "QAR",
  om: "OMR", oman: "OMR",
  jo: "JOD", jordan: "JOD",
  jp: "JPY", japan: "JPY",
  cn: "CNY", china: "CNY",
  hk: "HKD", "hong kong": "HKD",
  kr: "KRW", "south korea": "KRW",
  ch: "CHF", switzerland: "CHF",
  se: "SEK", sweden: "SEK",
  no: "NOK", norway: "NOK",
  dk: "DKK", denmark: "DKK",
  pl: "PLN", poland: "PLN",
  cz: "CZK", "czech republic": "CZK", czechia: "CZK",
  hu: "HUF", hungary: "HUF",
  za: "ZAR", "south africa": "ZAR",
};

/** Currency code for a country name or ISO alpha-2 code; null when unknown or not a supported currency. */
export function currencyForCountry(country: string | null | undefined): string | null {
  const key = (country ?? "").trim().toLowerCase();
  if (!key) return null;
  const code = BY_COUNTRY[key];
  return code && isCurrencyCode(code) ? code : null;
}
