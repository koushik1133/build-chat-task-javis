export type Notice = { tone: "success" | "error"; text: string };
export type Notify = (n: Notice) => void;

/** JSON fetch with the API's `{error, detail}` envelope turned into an Error message. */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = (await res.json().catch(() => null)) as (Record<string, unknown> & { detail?: unknown; error?: unknown }) | null;
  if (!res.ok) {
    const d = data?.detail;
    const fieldErrors = d && typeof d === "object" && "fieldErrors" in d ? Object.entries((d as { fieldErrors: Record<string, string[]> }).fieldErrors).map(([k, v]) => `${k}: ${v.join(", ")}`)[0] : null;
    const formErrors = d && typeof d === "object" && "formErrors" in d ? (d as { formErrors: string[] }).formErrors[0] : null;
    throw new Error((typeof d === "string" ? d : null) ?? formErrors ?? fieldErrors ?? (typeof data?.error === "string" ? data.error : null) ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export function fmtDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(iso));
}
