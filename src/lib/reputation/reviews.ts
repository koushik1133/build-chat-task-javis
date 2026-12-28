import { randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { createTicket } from "@/lib/helpdesk/tickets";
import { parseCsv } from "@/lib/import/parse";
import { likeContains } from "@/lib/like";
import { logger } from "@/lib/log/logger";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { tableExists } from "@/lib/table-exists";
import { ReputationError } from "./errors";
import { average, contentKey, csvToReviews, ratingTrend, type ReplyStatus, type ReviewState, type SourceKind, type TrendBucket } from "./pure";
import { getSettings } from "./settings";

/** Unified review inbox: every review from every source is one row, once (unique `external_key`). */

export interface ReviewDTO {
  id: string;
  source_id: string;
  source_kind: SourceKind;
  source_name: string | null;
  author_name: string;
  rating: number;
  body: string | null;
  reviewed_at: string;
  state: ReviewState;
  reply_status: ReplyStatus;
  reply_draft: string | null;
  reply_text: string | null;
  reply_by_ai: boolean;
  reply_posted_at: string | null;
  reply_error: string | null;
  ticket_id: string | null;
  show_on_wall: boolean;
  created_at: string;
}
export interface ReviewRow extends Omit<ReviewDTO, "reviewed_at" | "created_at" | "reply_posted_at" | "reply_by_ai" | "source_name"> {
  user_id: string;
  external_id: string | null;
  external_key: string;
  contact_id: string | null;
  source_name: string | null;
  reply_by_ai: boolean | null;
  reply_posted_at: string | Date | null;
  reviewed_at: string | Date;
  created_at: string | Date;
  alert_state: string | null;
}
const SEL = `SELECT r.id, r.user_id, r.source_id, r.source_kind, s.name AS source_name, r.external_id, r.external_key, r.contact_id, r.author_name, r.rating, r.body, r.reviewed_at, r.state, r.reply_status, r.reply_draft, r.reply_text,
  r.reply_by_ai, r.reply_posted_at, r.reply_error, r.alert_state, r.ticket_id, r.show_on_wall, r.created_at
  FROM reputation_reviews r LEFT JOIN review_sources s ON s.id = r.source_id AND s.user_id = r.user_id`;
const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
export function toReview(r: ReviewRow): ReviewDTO {
  return {
    id: r.id, source_id: r.source_id, source_kind: r.source_kind, source_name: r.source_name, author_name: r.author_name, rating: Number(r.rating), body: r.body, reviewed_at: new Date(r.reviewed_at).toISOString(), state: r.state,
    reply_status: r.reply_status, reply_draft: r.reply_draft, reply_text: r.reply_text, reply_by_ai: Boolean(r.reply_by_ai), reply_posted_at: iso(r.reply_posted_at), reply_error: r.reply_error, ticket_id: r.ticket_id,
    show_on_wall: Boolean(r.show_on_wall), created_at: new Date(r.created_at).toISOString(),
  };
}

export async function getReviewRow(dataId: string, id: string): Promise<ReviewRow | null> {
  return queryOne<ReviewRow>(`${SEL} WHERE r.id = $1 AND r.user_id = $2`, [id, dataId]);
}
export async function getReview(dataId: string, id: string): Promise<ReviewDTO | null> {
  const r = await getReviewRow(dataId, id);
  return r ? toReview(r) : null;
}

export interface ReviewFilter { state?: ReviewState | null; rating?: number | null; maxRating?: number | null; sourceId?: string | null; unreplied?: boolean; q?: string | null; cursor?: Cursor | null; limit?: number }
export async function listReviews(dataId: string, f: ReviewFilter = {}): Promise<ReviewDTO[]> {
  const params: unknown[] = [dataId];
  let where = "r.user_id = $1";
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where += ` AND ${sql.replace("?", `$${params.length}`)}`;
  };
  if (f.state) add("r.state = ?", f.state);
  if (f.rating) add("r.rating = ?", f.rating);
  if (f.maxRating) add("r.rating <= ?", f.maxRating);
  if (f.sourceId) add("r.source_id = ?", f.sourceId);
  if (f.unreplied) where += ` AND r.reply_status <> 'posted'`;
  if (f.q) {
    params.push(likeContains(f.q));
    where += ` AND (r.author_name ILIKE $${params.length} OR COALESCE(r.body, '') ILIKE $${params.length})`;
  }
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 201);
  // The API pages by creation; the inbox shows the newest review first.
  if (f.cursor !== undefined) {
    where += keysetClause(f.cursor, params, { alias: "r." });
    params.push(limit);
    return (await query<ReviewRow>(`${SEL} WHERE ${where} ORDER BY ${keysetOrder("r.")} LIMIT $${params.length}`, params)).map(toReview);
  }
  params.push(limit);
  return (await query<ReviewRow>(`${SEL} WHERE ${where} ORDER BY r.reviewed_at DESC, r.id DESC LIMIT $${params.length}`, params)).map(toReview);
}

/* ── ingest ──────────────────────────────────────────────────────────── */

export interface IngestInput { sourceId: string; sourceKind: SourceKind; externalId?: string | null; author: string; rating: number; body?: string | null; reviewedAt: string; reply?: string | null }

/** Add one review, or return the one already there. A changed provider review is updated in place. */
export async function ingestReview(dataId: string, r: IngestInput): Promise<{ id: string; created: boolean }> {
  const body = r.body?.trim().slice(0, 5000) || null;
  const key = r.externalId ? `${r.sourceId}:${r.externalId}` : contentKey({ sourceId: r.sourceId, author: r.author, rating: r.rating, body, reviewedAt: r.reviewedAt });
  const id = randomUUID();
  const rows = await query<{ id: string }>(
    `INSERT INTO reputation_reviews (id, user_id, source_id, source_kind, external_key, external_id, author_name, rating, body, reviewed_at, state, reply_status, reply_text, reply_posted_at, show_on_wall)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'new',$11,$12,$13,FALSE) ON CONFLICT (user_id, external_key) DO NOTHING RETURNING id`,
    [id, dataId, r.sourceId, r.sourceKind, key, r.externalId ?? null, r.author.trim().slice(0, 120) || "A customer", r.rating, body, r.reviewedAt, r.reply ? "posted" : "none", r.reply ?? null, r.reply ? r.reviewedAt : null]
  );
  if (rows.length === 0) {
    const cur = await queryOne<{ id: string }>(`SELECT id FROM reputation_reviews WHERE user_id = $1 AND external_key = $2`, [dataId, key]);
    if (!cur) throw new Error("review vanished");
    if (r.externalId) {
      // The customer edited the review, or the owner answered on the other site.
      await query(`UPDATE reputation_reviews SET rating = $3, body = $4, author_name = $5, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND (rating <> $3 OR COALESCE(body, '') <> COALESCE($4, '') OR author_name <> $5)`, [cur.id, dataId, r.rating, body, r.author.trim().slice(0, 120) || "A customer"]);
      if (r.reply) await query(`UPDATE reputation_reviews SET reply_status = 'posted', reply_text = $3, reply_posted_at = COALESCE(reply_posted_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND reply_status NOT IN ('posting') AND COALESCE(reply_text, '') <> $3`, [cur.id, dataId, r.reply]);
    }
    return { id: cur.id, created: false };
  }
  await emitEvent(dataId, { type: "review.received", entity: "review", entityId: id, data: { rating: r.rating, author: r.author, source_kind: r.sourceKind } });
  await alertIfLow(dataId, id);
  return { id, created: true };
}

/** A low rating opens one ticket (the conditional UPDATE is the claim) and tells the team. */
export async function alertIfLow(dataId: string, id: string): Promise<void> {
  try {
    const settings = await getSettings(dataId);
    if (!settings.alerts_enabled) return;
    const r = await queryOne<{ id: string; author_name: string; rating: number; body: string | null; contact_id: string | null; reviewed_at: string | Date }>(
      `UPDATE reputation_reviews SET alert_state = 'claimed', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND alert_state IS NULL AND rating <= $3 RETURNING id, author_name, rating, body, contact_id, reviewed_at`,
      [id, dataId, settings.low_rating_threshold]
    );
    if (!r) return;
    // History brought in by an import is not an alarm.
    if (Date.now() - new Date(r.reviewed_at).getTime() > 60 * 86_400_000) {
      await query(`UPDATE reputation_reviews SET alert_state = 'skipped' WHERE id = $1`, [id]);
      return;
    }
    const ticket = await createTicket(dataId, {
      subject: `Low review (${r.rating} of 5) from ${r.author_name}`,
      body: r.body ? `"${r.body}"` : "The review has no text.",
      priority: r.rating <= 1 ? "urgent" : "high",
      source: "manual",
      contact_id: r.contact_id,
      requester_name: r.author_name,
      tags: ["review", "low-rating"],
      author_kind: "system",
    });
    await query(`UPDATE reputation_reviews SET alert_state = 'ticketed', ticket_id = $3 WHERE id = $1 AND user_id = $2`, [id, dataId, ticket.id]);
    await emitEvent(dataId, { type: "review.low_rating", entity: "review", entityId: id, data: { rating: r.rating, author: r.author_name, ticket_id: ticket.id } });
    await enqueueNotification(dataId, { channel: "in_app", recipient: dataId, subject: `Low review: ${r.rating} of 5`, body: r.body?.slice(0, 300) ?? `${r.author_name} left a low rating.`, data: { kind: "review.low_rating", category: "customers", review_id: id, ticket_id: ticket.id, href: "/reputation" } });
  } catch (err) {
    await query(`UPDATE reputation_reviews SET alert_state = NULL WHERE id = $1 AND user_id = $2 AND alert_state = 'claimed'`, [id, dataId]).catch(() => undefined);
    logger.error("low review alert failed", { review_id: id, err: err instanceof Error ? err.message : String(err) });
  }
}

export const ManualReviewSchema = z
  .object({ source_id: z.string().min(1).max(100).optional(), author: z.string().trim().min(1).max(120), rating: z.number().int().min(1).max(5), body: z.string().trim().max(5000).nullable().optional(), reviewed_at: Timestamp.optional() })
  .strict();

export async function addManualReview(dataId: string, input: z.infer<typeof ManualReviewSchema>): Promise<ReviewDTO> {
  const { ensureSource } = await import("./sources");
  const source = await ensureSource(dataId, "manual", input.source_id);
  const at = input.reviewed_at ? new Date(input.reviewed_at) : new Date();
  if (at.getTime() > Date.now() + 86_400_000) throw new ReputationError("invalid_date", "The date is in the future");
  const r = await ingestReview(dataId, { sourceId: source.id, sourceKind: source.kind, author: input.author, rating: input.rating, body: input.body ?? null, reviewedAt: at.toISOString() });
  if (!r.created) throw new ReputationError("duplicate", "This review is already in the inbox", 409);
  return (await getReview(dataId, r.id)) as ReviewDTO;
}

export async function importCsv(dataId: string, text: string, opts: { sourceId?: string; dryRun?: boolean } = {}): Promise<{ total: number; created: number; duplicates: number; errors: Array<{ row: number; error: string }> }> {
  const parsed = parseCsv(text, { maxRows: 2000 });
  const res = csvToReviews(parsed.headers, parsed.rows, new Date());
  const out = { total: parsed.rows.length, created: 0, duplicates: 0, errors: res.errors.slice(0, 50) };
  if (opts.dryRun) return out;
  const { ensureSource } = await import("./sources");
  const source = await ensureSource(dataId, "csv", opts.sourceId);
  for (const r of res.reviews) {
    const x = await ingestReview(dataId, { sourceId: source.id, sourceKind: source.kind, author: r.author, rating: r.rating, body: r.body, reviewedAt: r.reviewed_at });
    if (x.created) out.created++;
    else out.duplicates++;
  }
  return out;
}

export const ReviewPatchSchema = z.object({ state: z.enum(["new", "seen", "archived"]).optional(), show_on_wall: z.boolean().optional(), contact_id: z.string().min(1).max(100).nullable().optional() }).strict();
export async function updateReview(dataId: string, id: string, patch: z.infer<typeof ReviewPatchSchema>): Promise<ReviewDTO> {
  const cur = await getReviewRow(dataId, id);
  if (!cur) throw new ReputationError("not_found", "Review not found", 404);
  if (patch.contact_id && !(await queryOne(`SELECT id FROM crm_contacts WHERE id = $1 AND user_id = $2`, [patch.contact_id, dataId]))) throw new ReputationError("not_found", "Contact not found", 404);
  await query(`UPDATE reputation_reviews SET state = $3, show_on_wall = $4, contact_id = $5, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, patch.state ?? cur.state, patch.show_on_wall ?? cur.show_on_wall, patch.contact_id === undefined ? cur.contact_id : patch.contact_id]);
  return (await getReview(dataId, id)) as ReviewDTO;
}

/* ── summary + wall ──────────────────────────────────────────────────── */

export interface ReputationSummary {
  total: number;
  average: number | null;
  last_30_days: { count: number; average: number | null };
  distribution: Record<"1" | "2" | "3" | "4" | "5", number>;
  unreplied: number;
  low_open: number;
  trend: TrendBucket[];
  by_source: Array<{ source_id: string; name: string; kind: string; count: number; average: number | null }>;
}

export async function reputationSummary(dataId: string, now: Date = new Date()): Promise<ReputationSummary> {
  const rows = await query<{ rating: number; reviewed_at: string | Date; source_id: string; source_kind: string; name: string | null; reply_status: string; state: string }>(
    `SELECT r.rating, r.reviewed_at, r.source_id, r.source_kind, s.name, r.reply_status, r.state FROM reputation_reviews r LEFT JOIN review_sources s ON s.id = r.source_id AND s.user_id = r.user_id WHERE r.user_id = $1 ORDER BY r.reviewed_at DESC LIMIT 20000`,
    [dataId]
  );
  const pts = rows.map((r) => ({ rating: Number(r.rating), reviewed_at: new Date(r.reviewed_at).toISOString() }));
  const cut = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const recent = pts.filter((p) => p.reviewed_at >= cut).map((p) => p.rating);
  const distribution = { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 };
  for (const p of pts) distribution[String(p.rating) as keyof typeof distribution] += 1;
  const bySource = new Map<string, { source_id: string; name: string; kind: string; ratings: number[] }>();
  rows.forEach((r, i) => {
    const s = bySource.get(r.source_id) ?? { source_id: r.source_id, name: r.name ?? r.source_kind, kind: r.source_kind, ratings: [] };
    s.ratings.push(pts[i].rating);
    bySource.set(r.source_id, s);
  });
  return {
    total: pts.length,
    average: average(pts.map((p) => p.rating)),
    last_30_days: { count: recent.length, average: average(recent) },
    distribution,
    unreplied: rows.filter((r) => r.reply_status !== "posted" && r.state !== "archived").length,
    low_open: rows.filter((r) => Number(r.rating) <= 2 && r.reply_status !== "posted" && r.state !== "archived").length,
    trend: ratingTrend(pts, 12, now),
    by_source: [...bySource.values()].map((s) => ({ source_id: s.source_id, name: s.name, kind: s.kind, count: s.ratings.length, average: average(s.ratings) })),
  };
}

export interface WallItem { author_name: string; rating: number; body: string | null; reviewed_at: string; source: string; reply: string | null }
export interface Wall { items: WallItem[]; average: number | null; count: number }

/**
 * Public review wall. The average and count cover every review, not only the ones picked for the page, so a
 * selection can never make the business look better than it is rated. Sample reviews never leave the app.
 */
export async function publicWall(dataId: string): Promise<Wall | null> {
  if (!(await tableExists("reputation_reviews"))) return null;
  if (!(await getSettings(dataId)).wall_enabled) return null;
  const [items, agg] = await Promise.all([
    query<{ author_name: string; rating: number; body: string | null; reviewed_at: string | Date; source_name: string | null; source_kind: string; reply_text: string | null; reply_status: string }>(
      `SELECT r.author_name, r.rating, r.body, r.reviewed_at, s.name AS source_name, r.source_kind, r.reply_text, r.reply_status FROM reputation_reviews r LEFT JOIN review_sources s ON s.id = r.source_id AND s.user_id = r.user_id
        WHERE r.user_id = $1 AND r.show_on_wall = TRUE AND r.state <> 'archived' AND r.source_kind <> 'simulated' ORDER BY r.reviewed_at DESC LIMIT 60`,
      [dataId]
    ),
    queryOne<{ n: string; a: string | null }>(`SELECT COUNT(*) AS n, AVG(rating) AS a FROM reputation_reviews WHERE user_id = $1 AND source_kind <> 'simulated'`, [dataId]),
  ]);
  const { publicAuthorName } = await import("@/lib/engagement/reviews");
  const n = Number(agg?.n ?? 0);
  return {
    items: items.map((r) => ({ author_name: publicAuthorName(r.author_name), rating: Number(r.rating), body: r.body, reviewed_at: new Date(r.reviewed_at).toISOString(), source: r.source_kind === "google" ? "Google" : "", reply: r.reply_status === "posted" ? r.reply_text : null })),
    average: n > 0 && agg?.a ? Math.round(Number(agg.a) * 10) / 10 : null,
    count: n,
  };
}
