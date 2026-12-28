import { redactSecrets } from "@/lib/secure-store";
import { PaymentProviderError } from "./errors";

const TIMEOUT_MS = 20_000;

export interface ProviderResponse {
  status: number;
  json: Record<string, unknown>;
}

export const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
export const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.map(rec) : []);

/**
 * One HTTP call to a provider. No retries, no redirects, 20 second limit. Anything that may have reached the
 * provider without a definite answer is `unknown`. Key material never leaves this function: it is stripped from
 * every message.
 */
export async function providerFetch(url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }, opts: { secrets: string[]; name: string; messageOf: (json: Record<string, unknown>) => { code: string | null; message: string | null } }): Promise<ProviderResponse> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new PaymentProviderError("unknown", "network", `${opts.name} could not be reached`);
  }
  let json: Record<string, unknown> = {};
  let readable = true;
  try {
    json = rec(await res.json());
  } catch {
    readable = false;
  }
  if (res.ok) {
    if (!readable) throw new PaymentProviderError("unknown", "bad_response", `${opts.name} sent an unreadable answer`);
    return { status: res.status, json };
  }
  // 409: the same request is still running. 429: too many requests. 5xx: it may have happened.
  if (res.status === 409 || res.status === 429 || res.status >= 500) throw new PaymentProviderError("unknown", `http_${res.status}`, `${opts.name} did not answer (${res.status})`);
  if (res.status === 401 || res.status === 403) throw new PaymentProviderError("not_sent", "account_rejected", `${opts.name} refused the keys of this payment account. Check them in Settings, Payments.`);
  if (!readable) throw new PaymentProviderError("unknown", "bad_response", `${opts.name} sent an unreadable answer`);
  return { status: res.status, json };
}

/** A definite refusal, with the provider's own explanation when it gave one. */
export function rejection(r: ProviderResponse, opts: { secrets: string[]; name: string; messageOf: (json: Record<string, unknown>) => { code: string | null; message: string | null } }): PaymentProviderError {
  const e = opts.messageOf(r.json);
  return new PaymentProviderError("rejected", e.code ?? `http_${r.status}`, redactSecrets(e.message ?? `${opts.name} error ${r.status}`, opts.secrets).slice(0, 300));
}
