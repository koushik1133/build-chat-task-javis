/**
 * Offline queue for the till (client-safe: browser only, no server imports).
 *
 * When the network is gone, completed cash / external-terminal sales are kept
 * in IndexedDB with the client_uuid the server uses for idempotency, then
 * replayed in order when the connection returns. A replay of a sale the
 * server already has returns that sale, so a flaky connection can never
 * charge twice. Every IndexedDB call is wrapped: private windows and blocked
 * storage fall back to an in-memory queue for the life of the page.
 */

export const OFFLINE_DB = "kh-pos";
export const OFFLINE_STORE = "queue";
const VERSION = 1;

/** Tenders that never need the network. Card and gift card need the server and are disabled offline. */
export const OFFLINE_TENDERS = ["cash", "external"] as const;

export interface QueuedSale {
  client_uuid: string;
  /** The body POSTed to /api/pos/sales. */
  payload: Record<string, unknown>;
  queued_at: string;
  attempts: number;
  last_error: string | null;
}

export function offlineAllowed(tenders: ReadonlyArray<{ method: string }>): boolean {
  return tenders.length > 0 && tenders.every((t) => (OFFLINE_TENDERS as readonly string[]).includes(t.method));
}

/** RFC 4122 v4 uuid; prefers crypto.randomUUID. */
export function newClientUuid(): string {
  const c = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const memory = new Map<string, QueuedSale>();

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(OFFLINE_DB, VERSION);
      req.onupgradeneeded = () => {
        try {
          if (!req.result.objectStoreNames.contains(OFFLINE_STORE)) req.result.createObjectStore(OFFLINE_STORE, { keyPath: "client_uuid" });
        } catch {
          /* ignore: falls back to memory */
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | null): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(OFFLINE_STORE, mode);
      const req = fn(tx.objectStore(OFFLINE_STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(req ? (req.result as T) : null);
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
      tx.onabort = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function enqueueSale(clientUuid: string, payload: Record<string, unknown>): Promise<QueuedSale> {
  const item: QueuedSale = { client_uuid: clientUuid, payload: { ...payload, client_uuid: clientUuid, offline_at: new Date().toISOString() }, queued_at: new Date().toISOString(), attempts: 0, last_error: null };
  memory.set(clientUuid, item);
  await withStore("readwrite", (s) => s.put(item));
  return item;
}

export async function listQueued(): Promise<QueuedSale[]> {
  const stored = await withStore<QueuedSale[]>("readonly", (s) => s.getAll() as IDBRequest<QueuedSale[]>);
  const all = new Map<string, QueuedSale>(memory);
  for (const q of stored ?? []) all.set(q.client_uuid, q);
  return [...all.values()].sort((a, b) => a.queued_at.localeCompare(b.queued_at));
}

export async function pendingCount(): Promise<number> {
  return (await listQueued()).length;
}

async function removeQueued(clientUuid: string): Promise<void> {
  memory.delete(clientUuid);
  await withStore("readwrite", (s) => s.delete(clientUuid));
}

async function saveQueued(item: QueuedSale): Promise<void> {
  memory.set(item.client_uuid, item);
  await withStore("readwrite", (s) => s.put(item));
}

export interface SyncResult {
  synced: number;
  failed: number;
  remaining: number;
  /** Sales the server refused (bad data, closed session): kept with last_error so a person can look. */
  errors: Array<{ client_uuid: string; error: string }>;
}

type Poster = (payload: Record<string, unknown>) => Promise<{ ok: boolean; status: number; error?: string }>;

const defaultPoster: Poster = async (payload) => {
  const res = await fetch("/api/pos/sales", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  let error: string | undefined;
  if (!res.ok) {
    try {
      const j = (await res.json()) as { detail?: unknown; error?: unknown };
      error = typeof j.detail === "string" ? j.detail : typeof j.error === "string" ? j.error : undefined;
    } catch {
      error = undefined;
    }
  }
  return { ok: res.ok, status: res.status, error };
};

let syncing: Promise<SyncResult> | null = null;

/**
 * Replay the queue oldest first. A network failure stops the run (still
 * offline); a 4xx keeps the item with its error; 2xx removes it. Only one
 * sync runs at a time per page.
 */
export function syncQueued(post: Poster = defaultPoster): Promise<SyncResult> {
  if (syncing) return syncing;
  syncing = (async () => {
    const out: SyncResult = { synced: 0, failed: 0, remaining: 0, errors: [] };
    for (const item of await listQueued()) {
      try {
        const r = await post(item.payload);
        if (r.ok) {
          await removeQueued(item.client_uuid);
          out.synced += 1;
          continue;
        }
        out.failed += 1;
        const error = r.error ?? `HTTP ${r.status}`;
        await saveQueued({ ...item, attempts: item.attempts + 1, last_error: error });
        out.errors.push({ client_uuid: item.client_uuid, error });
        if (r.status >= 500 || r.status === 429 || r.status === 401) break;
      } catch {
        break; // still offline
      }
    }
    out.remaining = await pendingCount();
    return out;
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

/** Drop a queued sale a person decided not to keep (e.g. refused by the server). */
export async function discardQueued(clientUuid: string): Promise<void> {
  await removeQueued(clientUuid);
}
