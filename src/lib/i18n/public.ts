/**
 * Customer-facing i18n bundle — pure (no request, no database), so emails,
 * PDFs, route handlers and tests can build one for any locale.
 */
import {
  getMessages,
  htmlLangProps,
  intlTag,
  localeDir,
  makeT,
  makeTn,
  type CatalogScope,
  type Dir,
  type Locale,
  type MessageKey,
  type Messages,
  type PluralKey,
  type TVars,
} from "./index";
import {
  DEFAULT_CURRENCY,
  formatAddressLines,
  formatDate,
  formatMoney,
  formatNumber,
  formatPhone,
  formatRelative,
  formatTime,
  type AddressFormatOptions,
  type DateOptions,
  type MoneyOptions,
  type PostalAddress,
  type TimeOptions,
} from "./format";

export interface LocaleFormatters {
  money: (minor: number, currency?: string | null, opts?: MoneyOptions) => string;
  date: (input: string | number | Date | null | undefined, opts?: DateOptions) => string;
  /** Date + time, medium/short. */
  dateTime: (input: string | number | Date | null | undefined, opts?: DateOptions) => string;
  time: (input: string | number | Date | null | undefined, opts?: TimeOptions) => string;
  number: (n: number, opts?: Intl.NumberFormatOptions) => string;
  relative: (input: string | number | Date | null | undefined) => string;
  phone: (input: string | null | undefined) => string;
  addressLines: (address: PostalAddress | null | undefined, opts?: AddressFormatOptions) => string[];
}

export interface I18nBundle {
  locale: Locale;
  dir: Dir;
  /** Intl/BCP-47 tag used for formatting and the `lang` attribute. */
  tag: string;
  messages: Messages;
  t: (key: MessageKey, vars?: TVars) => string;
  tn: (key: PluralKey, count: number, vars?: TVars) => string;
  currency: string;
  timezone: string | undefined;
  fmt: LocaleFormatters;
  /** Spread onto a wrapper element: `<div {...i18n.langProps}>`. */
  langProps: { lang: string; dir: Dir };
}

export interface I18nBundleOptions {
  scope?: CatalogScope;
  /** Org default currency for amounts that carry none. */
  currency?: string | null;
  /** Org timezone (IANA) for dates and times. */
  timezone?: string | null;
}

export function makeFormatters(locale: Locale, currency: string, timezone: string | undefined): LocaleFormatters {
  const tag = intlTag(locale);
  return {
    money: (minor, code, opts) => formatMoney(minor, code || currency, tag, opts),
    date: (input, opts) => formatDate(input, tag, { timeZone: timezone, ...opts }),
    dateTime: (input, opts) => formatDate(input, tag, { timeZone: timezone, dateStyle: "medium", timeStyle: "short", ...opts }),
    time: (input, opts) => formatTime(input, tag, { timeZone: timezone, ...opts }),
    number: (n, opts) => formatNumber(n, tag, opts),
    relative: (input) => formatRelative(input, tag),
    phone: formatPhone,
    addressLines: (address, opts) => formatAddressLines(address, { locale: tag, ...opts }),
  };
}

/** Translator + formatters for `locale`. Default scope is the customer-facing catalog. */
export function getI18n(locale: Locale, opts: I18nBundleOptions = {}): I18nBundle {
  const messages = getMessages(locale, opts.scope ?? "public");
  const currency = (opts.currency || DEFAULT_CURRENCY).toUpperCase();
  const timezone = opts.timezone || undefined;
  return {
    locale,
    dir: localeDir(locale),
    tag: intlTag(locale),
    messages,
    t: makeT(messages),
    tn: makeTn(locale, messages),
    currency,
    timezone,
    fmt: makeFormatters(locale, currency, timezone),
    langProps: htmlLangProps(locale),
  };
}
