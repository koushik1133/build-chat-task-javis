"use client";

import { useMemo } from "react";
import { useDir, useFormat, useT } from "@/components/i18n/provider";
import { PublicApiError, type DocI18n } from "@/lib/billing/doc-view";

/** `DocI18n` for client components, from the nearest `<PublicI18n>` / `<I18nProvider>` (English without one). */
export function useDocI18n(): DocI18n {
  const t = useT();
  const dir = useDir();
  const { locale, tag, timezone } = useFormat();
  return useMemo(() => ({ locale, dir, tag, timezone, t }), [locale, dir, tag, timezone, t]);
}

/** Fetch a /api/p route; a non-2xx answer throws `PublicApiError(code, detail)`. */
export async function publicRequest<T = unknown>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(path, {
    cache: "no-store",
    ...rest,
    ...(json !== undefined ? { method: rest.method ?? "POST", headers: { "Content-Type": "application/json", ...rest.headers }, body: JSON.stringify(json) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string; detail?: string }) | null;
  if (!res.ok) throw new PublicApiError(data?.error ?? (res.status === 429 ? "rate_limited" : "request_failed"), data?.detail ?? null);
  return data as T;
}
