"use client";

/** Tiny fetch helpers + shared client types for the POS screens (client-safe). */

export class PosApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly body: Record<string, unknown>
  ) {
    super(message);
    this.name = "PosApiError";
  }
}

/** True when the request never reached the server (offline, DNS, aborted). */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof Error && /network|fetch/i.test(err.message) && !(err instanceof PosApiError));
}

export async function posFetch<T>(path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.json !== undefined ? "POST" : "GET"),
    headers: init.json !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
    cache: "no-store",
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (!res.ok) {
    const detail = typeof body.detail === "string" ? body.detail : typeof body.error === "string" ? body.error : `Request failed (${res.status})`;
    throw new PosApiError(res.status, typeof body.error === "string" ? body.error : "error", detail, body);
  }
  return body as T;
}

export const METHOD_LABEL: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  gift_card: "Gift card",
  store_credit: "Store credit",
  voucher: "Voucher",
  loyalty: "Loyalty",
  external: "Card terminal",
  split: "Split",
};

export function safeStorage(kind: "local" | "session"): Storage | null {
  try {
    const s = kind === "local" ? window.localStorage : window.sessionStorage;
    const k = "__kh_pos_probe";
    s.setItem(k, "1");
    s.removeItem(k);
    return s;
  } catch {
    return null;
  }
}

/** Minor units from a user-typed amount ("12.5" → 1250). Null when not a number. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
