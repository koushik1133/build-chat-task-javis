import type { Locale, TVars } from "@/lib/i18n/core";
import type { MessageKey } from "@/lib/i18n";
import { PAYMENT_ERROR_KEYS } from "@/lib/payments/reason-keys";

/** JSON error envelope of the public routes: `{ error: code, detail?: text }`. */
export interface PublicErrorBody {
  error?: string;
  detail?: unknown;
}

/** An error whose message is already in the visitor's language. */
export class LocalizedError extends Error {}

/**
 * Text for a failed public API call. The API's `detail` is English prose, so it
 * is only shown to English visitors; other locales get the message mapped from
 * the stable `error` code, or the fallback.
 */
export function publicErrorText(
  t: (key: MessageKey, vars?: TVars) => string,
  locale: Locale,
  status: number,
  body: PublicErrorBody | null,
  map: Partial<Record<string, MessageKey>>,
  fallback: MessageKey
): string {
  if (status === 429 || body?.error === "rate_limited") return t("public.common.tooManyRequests");
  if (locale === "en" && typeof body?.detail === "string" && body.detail) return body.detail;
  const key = body?.error ? (map[body.error] ?? PAYMENT_ERROR_KEYS[body.error]) : undefined;
  return t(key ?? fallback);
}

/** A caught error's message when we localised it ourselves; otherwise the (localised) fallback. */
export function localizedMessage(err: unknown, fallback: string): string {
  return err instanceof LocalizedError ? err.message : fallback;
}
