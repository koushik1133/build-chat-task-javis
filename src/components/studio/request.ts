/** One way to call the Studio routes, with errors an owner can read. */

export class StudioError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "StudioError";
  }
}

const BY_STATUS: Record<number, string> = {
  401: "You are signed out. Sign in again, then retry.",
  403: "You do not have permission to change sites in this workspace.",
  404: "This site could not be found. It may have been deleted.",
  413: "That is too large to send.",
  429: "Too many requests. Wait a minute and try again.",
  504: "That took too long. Try again.",
};

export async function requestJson<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  let res: Response;
  try {
    res = await fetch(url, json === undefined ? rest : { ...rest, headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new StudioError("No connection. Check your network and try again.", 0);
  }
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (!res.ok || !body) {
    // Server messages are written for people; raw pages and stack traces are not, so they are never shown.
    const message = typeof body?.error === "string" ? body.error : BY_STATUS[res.status] ?? `Something went wrong (${res.status}). Try again.`;
    throw new StudioError(message, res.status, typeof body?.code === "string" ? body.code : undefined);
  }
  return body as T;
}
