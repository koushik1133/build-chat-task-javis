import { fetchWithStepUp } from "./step-up";

/** JSON request for the account security screens: confirmation when asked, server message on failure. */
export async function securityFetch<T>(url: string, method: "GET" | "POST" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<T> {
  const init: RequestInit = { method, cache: "no-store", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) };
  const res = await fetchWithStepUp(url, init);
  const data = (await res.json().catch(() => null)) as (T & { detail?: string; error?: string }) | null;
  if (!res.ok) throw new Error(data?.detail ?? "That did not work. Try again.");
  return data as T;
}
