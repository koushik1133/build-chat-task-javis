import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { logger } from "@/lib/log/logger";
import { decryptSecret, encryptSecret, isEncryptionConfigured } from "@/lib/secure-store";
import { tableExists } from "@/lib/table-exists";
import { ReputationError } from "./errors";
import { googleProvider } from "./providers/google";
import { simulatedProvider } from "./providers/simulated";
import type { ReviewAuth, ReviewLocation, ReviewProvider } from "./providers/types";
import { safeHttpsUrl, type SourceKind } from "./pure";
import { ingestReview } from "./reviews";

const SYNC_EVERY_MS = 60 * 60_000;
const LEASE_MS = 10 * 60_000;
const MAX_PAGES = 5;

const PROVIDERS: Record<"google" | "simulated", ReviewProvider> = { google: googleProvider, simulated: simulatedProvider };
export function reviewProvider(kind: string): ReviewProvider | null {
  return kind === "google" || kind === "simulated" ? PROVIDERS[kind] : null;
}

export interface SourceDTO { id: string; kind: SourceKind; name: string; status: "pending" | "active" | "paused" | "error"; location_ref: string | null; public_url: string | null; last_sync_at: string | null; last_error: string | null; created_at: string; can_reply: boolean }
interface SourceRow { id: string; user_id: string; kind: SourceKind; name: string; status: SourceDTO["status"]; account_ref: string | null; location_ref: string | null; auth: string | null; public_url: string | null; last_sync_at: string | Date | null; last_error: string | null; created_at: string | Date }
const COLS = "id, user_id, kind, name, status, account_ref, location_ref, auth, public_url, last_sync_at, last_error, created_at";
const toDTO = (r: SourceRow): SourceDTO => ({ id: r.id, kind: r.kind, name: r.name, status: r.status, location_ref: r.location_ref, public_url: r.public_url, last_sync_at: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null, last_error: r.last_error, created_at: new Date(r.created_at).toISOString(), can_reply: reviewProvider(r.kind) !== null });

export async function listSources(dataId: string): Promise<SourceDTO[]> {
  return (await query<SourceRow>(`SELECT ${COLS} FROM review_sources WHERE user_id = $1 ORDER BY created_at ASC LIMIT 100`, [dataId])).map(toDTO);
}
async function row(dataId: string, id: string): Promise<SourceRow | null> {
  return queryOne<SourceRow>(`SELECT ${COLS} FROM review_sources WHERE id = $1 AND user_id = $2`, [id, dataId]);
}
export async function getSource(dataId: string, id: string): Promise<SourceDTO | null> {
  const r = await row(dataId, id);
  return r ? toDTO(r) : null;
}

/** The named source, or the org's default one of that kind (created on first use). */
export async function ensureSource(dataId: string, kind: "manual" | "csv", id?: string): Promise<{ id: string; kind: SourceKind }> {
  if (id) {
    const r = await row(dataId, id);
    if (!r || reviewProvider(r.kind)) throw new ReputationError("not_found", "Source not found", 404);
    return { id: r.id, kind: r.kind };
  }
  const cur = await queryOne<{ id: string }>(`SELECT id FROM review_sources WHERE user_id = $1 AND kind = $2 ORDER BY created_at ASC LIMIT 1`, [dataId, kind]);
  if (cur) return { id: cur.id, kind };
  const nid = randomUUID();
  await query(`INSERT INTO review_sources (id, user_id, kind, name, status) VALUES ($1,$2,$3,$4,'active')`, [nid, dataId, kind, kind === "manual" ? "Added by hand" : "Imported"]);
  return { id: nid, kind };
}

export async function createManualSource(dataId: string, name: string, publicUrl: string | null): Promise<SourceDTO> {
  const id = randomUUID();
  if (publicUrl && !safeHttpsUrl(publicUrl)) throw new ReputationError("invalid_url", "Use a full https link");
  await query(`INSERT INTO review_sources (id, user_id, kind, name, status, public_url) VALUES ($1,$2,'manual',$3,'active',$4)`, [id, dataId, name.slice(0, 120), safeHttpsUrl(publicUrl)]);
  return (await getSource(dataId, id)) as SourceDTO;
}

function packAuth(auth: ReviewAuth, kind: string): string | null {
  if (kind === "simulated") return null;
  if (!isEncryptionConfigured()) throw new ReputationError("encryption_missing", "Set CREDENTIAL_ENCRYPTION_KEY first: tokens are stored encrypted.", 501);
  return encryptSecret(JSON.stringify(auth));
}
function unpackAuth(r: Pick<SourceRow, "auth" | "kind">): ReviewAuth {
  if (!r.auth) return {};
  const plain = decryptSecret(r.auth);
  if (!plain) throw new ReputationError("reconnect", "The saved connection could not be read. Connect again.", 409);
  return JSON.parse(plain) as ReviewAuth;
}
async function saveAuth(id: string, kind: string, auth: ReviewAuth | undefined): Promise<void> {
  if (auth) await query(`UPDATE review_sources SET auth = $2, updated_at = NOW() WHERE id = $1`, [id, packAuth(auth, kind)]);
}

/** Connect the built-in sample source. */
export async function connectSimulated(dataId: string): Promise<SourceDTO> {
  const cur = await queryOne<{ id: string }>(`SELECT id FROM review_sources WHERE user_id = $1 AND kind = 'simulated' LIMIT 1`, [dataId]);
  const id = cur?.id ?? randomUUID();
  if (!cur) await query(`INSERT INTO review_sources (id, user_id, kind, name, status, account_ref, location_ref, next_sync_at) VALUES ($1,$2,'simulated','Sample location','active','sim',$3,NOW())`, [id, dataId, `sim-${id.slice(0, 8)}`]);
  return (await getSource(dataId, id)) as SourceDTO;
}

/** OAuth finished: keep the tokens on a pending source until a location is chosen. */
export async function storeConnection(dataId: string, kind: "google", auth: ReviewAuth): Promise<string> {
  const pending = await queryOne<{ id: string }>(`SELECT id FROM review_sources WHERE user_id = $1 AND kind = $2 AND status = 'pending' LIMIT 1`, [dataId, kind]);
  const packed = packAuth(auth, kind);
  if (pending) {
    await query(`UPDATE review_sources SET auth = $2, last_error = NULL, updated_at = NOW() WHERE id = $1`, [pending.id, packed]);
    return pending.id;
  }
  const id = randomUUID();
  await query(`INSERT INTO review_sources (id, user_id, kind, name, status, auth) VALUES ($1,$2,$3,$4,'pending',$5)`, [id, dataId, kind, PROVIDERS[kind].label, packed]);
  return id;
}

export async function sourceLocations(dataId: string, id: string): Promise<ReviewLocation[]> {
  const r = await row(dataId, id);
  const p = r ? reviewProvider(r.kind) : null;
  if (!r || !p) throw new ReputationError("not_found", "Source not found", 404);
  const res = await p.listLocations(unpackAuth(r));
  await saveAuth(id, r.kind, res.auth);
  return res.locations;
}

/** Choose the location. It must be one the connected account really has. */
export async function chooseLocation(dataId: string, id: string, locationRef: string): Promise<SourceDTO> {
  const loc = (await sourceLocations(dataId, id)).find((l) => l.location_ref === locationRef);
  if (!loc) throw new ReputationError("not_found", "Location not found", 404);
  await query(`UPDATE review_sources SET account_ref = $3, location_ref = $4, name = $5, public_url = $6, status = 'active', next_sync_at = NOW(), last_error = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, loc.account_ref, loc.location_ref, loc.name.slice(0, 120), safeHttpsUrl(loc.public_url)]);
  return (await getSource(dataId, id)) as SourceDTO;
}

/** Disconnect: credentials are erased, reviews already collected stay. */
export async function disconnectSource(dataId: string, id: string): Promise<SourceDTO> {
  const r = await query<{ id: string }>(`UPDATE review_sources SET status = 'paused', auth = NULL, next_sync_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING id`, [id, dataId]);
  if (r.length === 0) throw new ReputationError("not_found", "Source not found", 404);
  return (await getSource(dataId, id)) as SourceDTO;
}

export interface SyncOutcome { created: number; seen: number; error: string | null }

/** Pull new reviews. Stops at the first page that brings nothing new. The caller holds the lease. */
async function pull(r: SourceRow): Promise<SyncOutcome> {
  const p = reviewProvider(r.kind);
  const out: SyncOutcome = { created: 0, seen: 0, error: null };
  if (!p || !r.location_ref) return out;
  try {
    let auth = unpackAuth(r);
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await p.listReviews(auth, { account_ref: r.account_ref ?? "", location_ref: r.location_ref }, cursor);
      if (res.auth) {
        auth = res.auth;
        await saveAuth(r.id, r.kind, res.auth);
      }
      let fresh = 0;
      for (const v of res.reviews) {
        out.seen++;
        const x = await ingestReview(r.user_id, { sourceId: r.id, sourceKind: r.kind, externalId: v.external_id, author: v.author, rating: v.rating, body: v.body, reviewedAt: v.reviewed_at, reply: v.reply });
        if (x.created) fresh++;
      }
      out.created += fresh;
      cursor = res.next_cursor;
      if (!cursor || fresh === 0) break;
    }
    await query(`UPDATE review_sources SET status = 'active', last_sync_at = NOW(), last_error = NULL, next_sync_at = $2, updated_at = NOW() WHERE id = $1 AND status <> 'paused'`, [r.id, new Date(Date.now() + SYNC_EVERY_MS).toISOString()]);
  } catch (err) {
    out.error = err instanceof Error ? err.message.slice(0, 300) : "sync failed";
    await query(`UPDATE review_sources SET status = 'error', last_error = $2, next_sync_at = $3, updated_at = NOW() WHERE id = $1 AND status <> 'paused'`, [r.id, out.error, new Date(Date.now() + 3 * SYNC_EVERY_MS).toISOString()]);
    logger.warn("review sync failed", { source_id: r.id, err: out.error });
  }
  return out;
}

export async function syncSource(dataId: string, id: string): Promise<SyncOutcome> {
  const r = await row(dataId, id);
  if (!r || !reviewProvider(r.kind)) throw new ReputationError("not_found", "Source not found", 404);
  if (!r.location_ref) throw new ReputationError("choose_location", "Choose a location first", 409);
  if (r.status === "paused") throw new ReputationError("disconnected", "Connect this source again first", 409);
  return pull(r);
}

/** Cron: sync sources that are due (conditional lease, so two ticks never pull the same one). */
export async function syncDueSources(limit = 20, now: Date = new Date()): Promise<{ synced: number; created: number; errors: number }> {
  const out = { synced: 0, created: 0, errors: 0 };
  if (!(await tableExists("review_sources"))) return out;
  const due = await query<{ id: string }>(`SELECT id FROM review_sources WHERE status IN ('active', 'error') AND next_sync_at IS NOT NULL AND next_sync_at <= $1 ORDER BY next_sync_at ASC LIMIT $2`, [now.toISOString(), limit]);
  for (const d of due) {
    const r = await queryOne<SourceRow>(`UPDATE review_sources SET next_sync_at = $2 WHERE id = $1 AND next_sync_at <= $3 AND status IN ('active', 'error') RETURNING ${COLS}`, [d.id, new Date(now.getTime() + LEASE_MS).toISOString(), now.toISOString()]);
    if (!r) continue;
    const res = await pull(r);
    out.synced++;
    out.created += res.created;
    if (res.error) out.errors++;
  }
  return out;
}

/** Send an approved reply to the source it belongs to. */
export async function sendReply(dataId: string, sourceId: string, externalId: string, text: string): Promise<void> {
  const r = await row(dataId, sourceId);
  const p = r ? reviewProvider(r.kind) : null;
  if (!r || !p || !r.location_ref || r.status === "paused") throw new ReputationError("disconnected", "This source is not connected", 409);
  const res = await p.postReply(unpackAuth(r), { account_ref: r.account_ref ?? "", location_ref: r.location_ref }, externalId, text);
  await saveAuth(r.id, r.kind, res.auth);
}
