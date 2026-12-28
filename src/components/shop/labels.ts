/**
 * Storefront label helpers shared by the client views and the server-rendered
 * tracking page. Pure: pass the bound translator (`useT()` or `i18n.t`).
 */
import type { MessageKey } from "@/lib/i18n";
import type { TVars } from "@/lib/i18n/core";

export type Translate = (key: MessageKey, vars?: TVars) => string;

/** Translate a key built at runtime; null when the catalog has no such key. */
export function tryT(t: Translate, key: string, vars?: TVars): string | null {
  const out = t(key as MessageKey, vars);
  return out === key ? null : out;
}

/** Order or shipment status code → localized label (`public.shop.status.<code>`), raw code for unknown ones. */
export function statusLabel(t: Translate, code: string | null | undefined): string {
  if (!code) return "";
  return tryT(t, `public.shop.status.${code}`) ?? code.replace(/_/g, " ");
}

/** Voucher / points / gift card problem → localized message, falling back to the server's text. */
export function discountProblemLabel(t: Translate, problem: { code?: string | null; message?: string | null }): string {
  return (problem.code ? tryT(t, `public.shop.discount.problem.${problem.code}`) : null) ?? problem.message ?? t("public.shop.error.discount_invalid");
}

interface ErrorBody {
  error?: unknown;
  detail?: unknown;
  problems?: Array<{ code?: string; message?: string }>;
}

/**
 * Localized message for a failed /api/shop call. Known error codes map to
 * catalog strings; anything else falls back to `fallback (status)` so the
 * buyer never sees a raw English server message or an internal code.
 */
export async function readError(res: Response, t: Translate, fallback: string): Promise<string> {
  const d = (await res.json().catch(() => null)) as ErrorBody | null;
  const code = typeof d?.error === "string" ? d.error : null;
  if (res.status === 429 || code === "rate_limited") return t("public.common.tooManyRequests");
  if (code === "discount_invalid" && d?.problems?.[0]) return discountProblemLabel(t, d.problems[0]);
  if (code === "invalid_body") {
    const fields = (d?.detail as { fieldErrors?: Record<string, unknown> } | undefined)?.fieldErrors;
    if (fields && "email" in fields) return t("public.common.invalidEmail");
  }
  const known = code ? tryT(t, `public.shop.error.${code}`) : null;
  return known ?? t("public.shop.error.withStatus", { message: fallback, status: res.status });
}
