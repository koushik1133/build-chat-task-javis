"use client";

import { createContext, useCallback, useContext, useMemo } from "react";
import { DEFAULT_LOCALE, interpolate, intlTag, localeDir, pluralCategory, type Dir, type Locale, type TVars } from "@/lib/i18n/core";
import type { MessageKey, Messages, PluralKey } from "@/lib/i18n";
import { en as enCore } from "@/lib/i18n/locales/en";
import { en as enApp } from "@/lib/i18n/locales/app/en";
import {
  formatDate,
  formatMoney,
  formatNumber,
  formatRelative,
  formatTime,
  type DateOptions,
  type MoneyOptions,
  type TimeOptions,
} from "@/lib/i18n/format";

/**
 * English fallback for client components. Only English ships in the client
 * bundle; the active locale's strings arrive as the provider's `messages` prop.
 *
 * The customer-facing `public.*` catalog is deliberately not part of it (it is
 * several times the size of the rest and most screens never show it). Public
 * pages get it from `<PublicI18n>`; the app layout adds the few keys signed-in
 * screens use (`signed-in-public.ts`).
 */
const EN_CLIENT: Messages = { ...enCore, ...enApp };

interface I18nContextValue {
  locale: Locale;
  messages: Messages;
  /** Org default currency (ISO code) for money display when a record has none. */
  currency: string;
  timezone: string | undefined;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  locale: Locale;
  /** Catalog from `getMessages(locale, scope)` on the server. */
  messages: Messages;
  currency?: string;
  timezone?: string;
  children: React.ReactNode;
}

/**
 * Mount once in the app layout (server component) with messages resolved there:
 *
 *   <I18nProvider locale={locale} messages={getMessages(locale)} currency={settings.currency} timezone={settings.timezone}>
 *
 * Public layouts/pages mount it through `<PublicI18n>` with the "public" scope.
 */
export function I18nProvider({ locale, messages, currency = "USD", timezone, children }: I18nProviderProps) {
  const value = useMemo<I18nContextValue>(() => ({ locale, messages, currency, timezone }), [locale, messages, currency, timezone]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

const FALLBACK: I18nContextValue = { locale: DEFAULT_LOCALE, messages: EN_CLIENT, currency: "USD", timezone: undefined };

/** Works without a provider too (English), so shared components never crash outside the app shell. */
function useI18nContext(): I18nContextValue {
  return useContext(I18nContext) ?? FALLBACK;
}

function lookup(messages: Messages, key: string): string | undefined {
  return (messages as Record<string, string | undefined>)[key] ?? (EN_CLIENT as Record<string, string | undefined>)[key];
}

/** `const t = useT(); t("common.save")` */
export function useT() {
  const { messages } = useI18nContext();
  return useCallback((key: MessageKey, vars?: TVars) => interpolate(lookup(messages, key) ?? key, vars), [messages]);
}

/** Plural-aware: `const tn = useTn(); tn("public.shop.itemCount", 3)` → picks `.one/.few/.other` for the locale. */
export function useTn() {
  const { messages, locale } = useI18nContext();
  return useCallback(
    (key: PluralKey, count: number, vars?: TVars) => {
      const own = messages as Record<string, string | undefined>;
      const raw =
        own[`${key}.${pluralCategory(locale, count)}`] ??
        own[`${key}.other`] ??
        lookup(EN_CLIENT, `${key}.${pluralCategory("en", count)}`) ??
        lookup(EN_CLIENT, `${key}.other`) ??
        key;
      return interpolate(raw, { count, ...vars });
    },
    [messages, locale]
  );
}

export function useLocale(): Locale {
  return useI18nContext().locale;
}

/** "rtl" for Arabic — use for JS-driven positioning; prefer logical Tailwind utilities in CSS. */
export function useDir(): Dir {
  return localeDir(useI18nContext().locale);
}

/** Locale-bound formatters for client components. */
export function useFormat() {
  const { locale, currency, timezone } = useI18nContext();
  const tag = intlTag(locale);
  return useMemo(
    () => ({
      locale,
      tag,
      currency,
      timezone,
      money: (minor: number, code?: string | null, opts?: MoneyOptions) => formatMoney(minor, code ?? currency, tag, opts),
      date: (input: string | number | Date | null | undefined, opts?: DateOptions) =>
        formatDate(input, tag, { timeZone: timezone, ...opts }),
      time: (input: string | number | Date | null | undefined, opts?: TimeOptions) =>
        formatTime(input, tag, { timeZone: timezone, ...opts }),
      number: (n: number, opts?: Intl.NumberFormatOptions) => formatNumber(n, tag, opts),
      relative: (input: string | number | Date | null | undefined) => formatRelative(input, tag),
    }),
    [locale, currency, timezone, tag]
  );
}
