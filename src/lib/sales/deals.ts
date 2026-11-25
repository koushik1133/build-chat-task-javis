import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { recordAudit } from "@/lib/audit";
import { likeContains } from "@/lib/like";
import { getOrgSettings } from "@/lib/org-settings";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import type { LineItem } from "@/lib/money/items";
import { SalesError } from "./errors";
import { defaultPipeline, listPipelines, requirePipeline } from "./pipelines";
import { orgIdsBelong } from "./refs";
import {
  ACTIVITY_KINDS,
  DEAL_SOURCES,
  DEAL_STATUSES,
  LOST_REASONS,
  stageProbability,
  weightedMinor,
  type ActivityInput,
  type ActivityKind,
  type DealDetail,
  type DealDTO,
  type DealInput,
  type DealPatch,
  type DealSource,
  type DealStatus,
  type LostReason,
  type MoveDealInput,
  type PipelineDTO,
  type Stage,
} from "./types";

/**
 * Deals. Every stage change is a conditional UPDATE on the row version, with
 * its history row in the same transaction, so two people dragging one card
 * cannot both win and the history never disagrees with the deal.
 */

interface DealRow {
  id: string;
  title: string;
  pipeline_id: string;
  stage_id: string;
  status: string;
  contact_id: string | null;
  contact_name: string | null;
  value_minor: string | number;
  currency: string;
  expected_close: string | null;
  owner_user_id: string | null;
  lost_reason: string | null;
  probability_override: number | null;
  source: string;
  next_step: string | null;
  next_step_at: string | Date | null;
  stage_entered_at: string | Date;
  closed_at: string | Date | null;
  version: number;
  created_at: string | Date;
  updated_at: string | Date;
}

const COLS = `d.id, d.title, d.pipeline_id, d.stage_id, d.status, d.contact_id, c.full_name AS contact_name, d.value_minor, d.currency, d.expected_close::text AS expected_close,
  d.owner_user_id, d.lost_reason, d.probability_override, d.source, d.next_step, d.next_step_at, d.stage_entered_at, d.closed_at, d.version, d.created_at, d.updated_at`;
const FROM = `sales_deals d LEFT JOIN crm_contacts c ON c.id = d.contact_id AND c.user_id = d.user_id AND c.deleted_at IS NULL`;
const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());
const pick = <T extends string>(list: readonly T[], v: string | null, dflt: T): T => ((list as readonly string[]).includes(String(v)) ? (v as T) : dflt);

function toDTO(r: DealRow, stages: Map<string, Stage[]>): DealDTO {
  const stage = stages.get(r.pipeline_id)?.find((s) => s.id === r.stage_id);
  const value = Number(r.value_minor);
  const probability = stageProbability(stage, r.probability_override);
  return {
    id: r.id,
    title: r.title,
    pipeline_id: r.pipeline_id,
    stage_id: r.stage_id,
    stage_name: stage?.name ?? r.stage_id,
    status: pick(DEAL_STATUSES, r.status, "open"),
    contact_id: r.contact_id,
    contact_name: r.contact_name,
    value_minor: value,
    currency: r.currency,
    probability,
    probability_override: r.probability_override,
    weighted_minor: weightedMinor(value, probability),
    expected_close: r.expected_close,
    owner_user_id: r.owner_user_id,
    lost_reason: r.lost_reason ? pick(LOST_REASONS, r.lost_reason, "other") : null,
    source: pick(DEAL_SOURCES, r.source, "manual"),
    next_step: r.next_step,
    next_step_at: iso(r.next_step_at),
    stage_entered_at: iso(r.stage_entered_at) as string,
    closed_at: iso(r.closed_at),
    version: Number(r.version),
    created_at: iso(r.created_at) as string,
    updated_at: iso(r.updated_at) as string,
  };
}

/** Stages by pipeline, archived pipelines included (their closed deals still need names). */
async function stageMap(dataId: string, rows: ReadonlyArray<{ pipeline_id: string }>): Promise<Map<string, Stage[]>> {
  const out = new Map<string, Stage[]>();
  for (const id of new Set(rows.map((r) => r.pipeline_id))) {
    const p = await requirePipeline(dataId, id).catch(() => null);
    if (p) out.set(id, p.stages);
  }
  return out;
}

export interface ListDealsOptions {
  pipeline_id?: string | null;
  stage_id?: string | null;
  status?: DealStatus | null;
  owner_user_id?: string | null;
  contact_id?: string | null;
  q?: string | null;
  /** Closed deals only since this ISO time (board view). Open deals are always included. */
  closedSince?: string | null;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listDeals(dataId: string, opts: ListDealsOptions = {}): Promise<DealDTO[]> {
  const params: unknown[] = [dataId];
  const where = ["d.user_id = $1", "d.deleted_at IS NULL"];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replaceAll("?", `$${params.length}`));
  };
  if (opts.pipeline_id) add("d.pipeline_id = ?", opts.pipeline_id);
  if (opts.stage_id) add("d.stage_id = ?", opts.stage_id);
  if (opts.status) add("d.status = ?", opts.status);
  if (opts.owner_user_id) add("d.owner_user_id = ?", opts.owner_user_id);
  if (opts.contact_id) add("d.contact_id = ?", opts.contact_id);
  if (opts.closedSince) add("(d.status = 'open' OR d.closed_at >= ?)", opts.closedSince);
  if (opts.q?.trim()) add("(d.title ILIKE ? OR c.full_name ILIKE ?)", likeContains(opts.q.trim().slice(0, 200)));
  const keyset = keysetClause(opts.cursor ?? null, params, { alias: "d." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 1001));
  const rows = await query<DealRow>(`SELECT ${COLS} FROM ${FROM} WHERE ${where.join(" AND ")}${keyset} ORDER BY ${keysetOrder("d.")} LIMIT $${params.length}`, params);
  const stages = await stageMap(dataId, rows);
  return rows.map((r) => toDTO(r, stages));
}

export async function getDeal(dataId: string, id: string): Promise<DealDTO | null> {
  const r = await queryOne<DealRow>(`SELECT ${COLS} FROM ${FROM} WHERE d.user_id = $1 AND d.id = $2 AND d.deleted_at IS NULL`, [dataId, id]);
  return r ? toDTO(r, await stageMap(dataId, [r])) : null;
}

export async function requireDeal(dataId: string, id: string): Promise<DealDTO> {
  const d = await getDeal(dataId, id);
  if (!d) throw new SalesError(404, "Deal not found");
  return d;
}

export async function getDealDetail(dataId: string, id: string): Promise<DealDetail> {
  const deal = await requireDeal(dataId, id);
  const [history, activities, links] = await Promise.all([
    query<{ id: string; from_stage: string | null; to_stage: string; from_status: string | null; to_status: string; seconds_in_stage: string | null; actor_id: string | null; note: string | null; created_at: string | Date }>(
      `SELECT id, from_stage, to_stage, from_status, to_status, seconds_in_stage, actor_id, note, created_at FROM sales_deal_history WHERE user_id = $1 AND deal_id = $2 ORDER BY created_at DESC, id DESC LIMIT 200`,
      [dataId, id]
    ),
    query<{ id: string; kind: string; title: string; body: string | null; due_at: string | Date | null; done_at: string | Date | null; actor_id: string | null; created_at: string | Date }>(
      `SELECT id, kind, title, body, due_at, done_at, actor_id, created_at FROM sales_deal_activities WHERE user_id = $1 AND deal_id = $2 ORDER BY created_at DESC, id DESC LIMIT 200`,
      [dataId, id]
    ),
    query<{ kind: "quote" | "invoice"; ref_id: string; number: string | null; status: string | null; total_minor: string | null; currency: string | null }>(
      `SELECT l.kind, l.ref_id, COALESCE(q.number, i.number) AS number, COALESCE(q.status, i.status) AS status, COALESCE(q.total_minor, i.total_minor) AS total_minor, COALESCE(q.currency, i.currency) AS currency
         FROM sales_deal_links l
         LEFT JOIN quotes q ON l.kind = 'quote' AND q.id = l.ref_id AND q.user_id = l.user_id
         LEFT JOIN invoices i ON l.kind = 'invoice' AND i.id = l.ref_id AND i.user_id = l.user_id
        WHERE l.user_id = $1 AND l.deal_id = $2 ORDER BY l.created_at DESC LIMIT 100`,
      [dataId, id]
    ),
  ]);
  return {
    ...deal,
    history: history.map((h) => ({ id: h.id, from_stage: h.from_stage, to_stage: h.to_stage, from_status: h.from_status, to_status: h.to_status, days_in_stage: h.seconds_in_stage === null ? null : Math.round(Number(h.seconds_in_stage) / 8640) / 10, actor_id: h.actor_id, note: h.note, created_at: iso(h.created_at) as string })),
    activities: activities.map((a) => ({ id: a.id, kind: pick<ActivityKind>(ACTIVITY_KINDS, a.kind, "note"), title: a.title, body: a.body, due_at: iso(a.due_at), done_at: iso(a.done_at), actor_id: a.actor_id, created_at: iso(a.created_at) as string })),
    links: links.map((l) => ({ ...l, total_minor: l.total_minor === null ? null : Number(l.total_minor) })),
  };
}

async function orgCurrency(dataId: string): Promise<string> {
  const s = await getOrgSettings(dataId).catch(() => null);
  return s?.currency ?? "USD";
}

export async function createDeal(dataId: string, input: DealInput, ctx: { actorId: string | null; source?: DealSource; sourceId?: string | null }): Promise<DealDTO> {
  const problem = await orgIdsBelong(dataId, { contactId: input.contact_id, memberId: input.owner_user_id });
  if (problem) throw new SalesError(400, problem);
  let pipeline: PipelineDTO;
  if (input.pipeline_id) {
    const found = (await listPipelines(dataId)).find((p) => p.id === input.pipeline_id);
    if (!found) throw new SalesError(400, "Pipeline not found");
    pipeline = found;
  } else pipeline = await defaultPipeline(dataId);
  const stage = input.stage_id ? pipeline.stages.find((s) => s.id === input.stage_id) : pipeline.stages.find((s) => s.kind === "open");
  if (!stage) throw new SalesError(400, "Stage not found");
  if (stage.kind !== "open") throw new SalesError(400, "A new deal starts in an open stage");
  const id = randomUUID();
  const currency = input.currency ?? (await orgCurrency(dataId));
  await withRetry(() =>
    transaction(async (c) => {
      await c.query(
        `INSERT INTO sales_deals (id, user_id, pipeline_id, stage_id, title, contact_id, value_minor, currency, expected_close, owner_user_id, source, source_id, next_step, next_step_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [id, dataId, pipeline.id, stage.id, input.title, input.contact_id ?? null, input.value_minor, currency, input.expected_close ?? null, input.owner_user_id ?? null, ctx.source ?? "manual", ctx.sourceId ?? null, input.next_step ?? null, input.next_step_at ?? null, ctx.actorId]
      );
      await c.query(`INSERT INTO sales_deal_history (id, user_id, deal_id, from_stage, to_stage, from_status, to_status, actor_id) VALUES ($1, $2, $3, NULL, $4, NULL, 'open', $5)`, [randomUUID(), dataId, id, stage.id, ctx.actorId]);
    })
  );
  void emitEvent(dataId, { type: "deal.created", entity: "deal", entityId: id, data: { title: input.title, contact_id: input.contact_id ?? null, pipeline_id: pipeline.id, stage_id: stage.id, value_minor: input.value_minor, currency, source: ctx.source ?? "manual" } });
  return requireDeal(dataId, id);
}

export async function updateDeal(dataId: string, id: string, patch: DealPatch): Promise<DealDTO> {
  const problem = await orgIdsBelong(dataId, { contactId: patch.contact_id, memberId: patch.owner_user_id });
  if (problem) throw new SalesError(400, problem);
  const sets = ["updated_at = NOW()", "version = version + 1"];
  const params: unknown[] = [dataId, id];
  const push = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  for (const col of ["title", "contact_id", "value_minor", "currency", "expected_close", "owner_user_id", "probability_override", "next_step", "next_step_at"] as const) if (patch[col] !== undefined) push(col, patch[col]);
  let guard = "";
  if (patch.version !== undefined) {
    params.push(patch.version);
    guard = ` AND version = $${params.length}`;
  }
  const row = await withRetry(() => queryOne<{ id: string }>(`UPDATE sales_deals SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL${guard} RETURNING id`, params));
  if (!row) {
    await requireDeal(dataId, id);
    throw new SalesError(409, "This deal was changed by someone else. Reload and try again.");
  }
  return requireDeal(dataId, id);
}

export async function deleteDeal(dataId: string, id: string): Promise<void> {
  const paid = await queryOne<{ id: string }>(`SELECT id FROM sales_commission_entries WHERE user_id = $1 AND deal_id = $2 LIMIT 1`, [dataId, id]);
  if (paid) throw new SalesError(409, "Commission was earned on this deal, so it cannot be deleted");
  const row = await queryOne<{ id: string }>(`UPDATE sales_deals SET deleted_at = NOW(), updated_at = NOW(), version = version + 1 WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`, [dataId, id]);
  if (!row) throw new SalesError(404, "Deal not found");
  await query(`DELETE FROM sales_deal_links WHERE user_id = $1 AND deal_id = $2 AND credited_user_id IS NULL`, [dataId, id]);
}

/** Conditional stage change + history in one transaction. Returns false when the version moved on. */
async function writeMove(dataId: string, deal: DealDTO, stage: Stage, opts: { lostReason: LostReason | null; note: string | null; actorId: string | null; value?: { minor: number; currency: string } }): Promise<boolean> {
  const status: DealStatus = stage.kind === "open" ? "open" : stage.kind;
  let moved = false;
  await withRetry(() =>
    transaction(async (c) => {
      moved = false;
      const res = await c.query<{ id: string }>(
        `UPDATE sales_deals SET stage_id = $4, status = $5, lost_reason = $6, stage_entered_at = NOW(), updated_at = NOW(), version = version + 1,
                closed_at = CASE WHEN $5 = 'open' THEN NULL WHEN status = $5 THEN closed_at ELSE NOW() END,
                probability_override = CASE WHEN $5 = 'open' THEN probability_override ELSE NULL END,
                value_minor = COALESCE($7::bigint, value_minor), currency = COALESCE($8::text, currency)
          WHERE user_id = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL RETURNING id`,
        [dataId, deal.id, deal.version, stage.id, status, status === "lost" ? opts.lostReason : null, opts.value?.minor ?? null, opts.value?.currency ?? null]
      );
      if (res.rows.length === 0) return;
      await c.query(
        `INSERT INTO sales_deal_history (id, user_id, deal_id, from_stage, to_stage, from_status, to_status, seconds_in_stage, actor_id, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [randomUUID(), dataId, deal.id, deal.stage_id, stage.id, deal.status, status, Math.max(0, Math.round((Date.now() - Date.parse(deal.stage_entered_at)) / 1000)), opts.actorId, opts.note]
      );
      moved = true;
    })
  );
  if (!moved) return false;
  const data = { title: deal.title, contact_id: deal.contact_id, owner_user_id: deal.owner_user_id, pipeline_id: deal.pipeline_id, from: deal.stage_id, to: stage.id, value_minor: opts.value?.minor ?? deal.value_minor, currency: opts.value?.currency ?? deal.currency };
  void emitEvent(dataId, { type: "deal.stage_changed", entity: "deal", entityId: deal.id, data });
  if (status !== deal.status && status === "won") void emitEvent(dataId, { type: "deal.won", entity: "deal", entityId: deal.id, data });
  if (status !== deal.status && status === "lost") void emitEvent(dataId, { type: "deal.lost", entity: "deal", entityId: deal.id, data: { ...data, lost_reason: opts.lostReason } });
  return true;
}

export async function moveDeal(dataId: string, id: string, input: MoveDealInput, actorId: string | null): Promise<DealDTO> {
  const deal = await requireDeal(dataId, id);
  if (input.version !== undefined && input.version !== deal.version) throw new SalesError(409, "This deal was changed by someone else. Reload and try again.");
  const pipeline = await requirePipeline(dataId, deal.pipeline_id);
  const stage = pipeline.stages.find((s) => s.id === input.stage_id);
  if (!stage) throw new SalesError(400, "That stage is not in this deal's pipeline");
  if (stage.id === deal.stage_id) return deal;
  if (stage.kind === "lost" && !input.lost_reason) throw new SalesError(400, "Choose why the deal was lost");
  if (!(await writeMove(dataId, deal, stage, { lostReason: input.lost_reason ?? null, note: input.note ?? null, actorId }))) throw new SalesError(409, "This deal was changed by someone else. Reload and try again.");
  void recordAudit({ dataId, userId: actorId }, { action: "deal.moved", entity: "deal", entityId: id, before: { stage: deal.stage_id, status: deal.status }, after: { stage: stage.id, lost_reason: input.lost_reason ?? null } });
  return requireDeal(dataId, id);
}

/* ---------- activities ---------- */

export async function addActivity(dataId: string, dealId: string, input: ActivityInput, actorId: string | null): Promise<DealDetail> {
  await requireDeal(dataId, dealId);
  await query(`INSERT INTO sales_deal_activities (id, user_id, deal_id, kind, title, body, due_at, actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [randomUUID(), dataId, dealId, input.kind, input.title, input.body ?? null, input.due_at ?? null, actorId]);
  return getDealDetail(dataId, dealId);
}

export async function setActivityDone(dataId: string, dealId: string, activityId: string, done: boolean): Promise<DealDetail> {
  const row = await queryOne<{ id: string }>(`UPDATE sales_deal_activities SET done_at = CASE WHEN $4 THEN COALESCE(done_at, NOW()) ELSE NULL END WHERE user_id = $1 AND deal_id = $2 AND id = $3 RETURNING id`, [dataId, dealId, activityId, done]);
  if (!row) throw new SalesError(404, "Activity not found");
  return getDealDetail(dataId, dealId);
}

/* ---------- quotes and invoices ---------- */

async function linkDoc(dataId: string, dealId: string, kind: "quote" | "invoice", refId: string): Promise<boolean> {
  const row = await queryOne<{ id: string }>(`INSERT INTO sales_deal_links (id, user_id, deal_id, kind, ref_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, kind, ref_id) DO NOTHING RETURNING id`, [randomUUID(), dataId, dealId, kind, refId]);
  return Boolean(row);
}

/** Attach an existing quote or invoice. One document belongs to one deal. */
export async function attachDocument(dataId: string, dealId: string, kind: "quote" | "invoice", refId: string): Promise<DealDetail> {
  await requireDeal(dataId, dealId);
  const doc = await queryOne<{ id: string; status: string }>(`SELECT id, status FROM ${kind === "quote" ? "quotes" : "invoices"} WHERE user_id = $1 AND id = $2`, [dataId, refId]);
  if (!doc) throw new SalesError(404, `${kind === "quote" ? "Quote" : "Invoice"} not found`);
  if (!(await linkDoc(dataId, dealId, kind, refId))) {
    const other = await queryOne<{ deal_id: string }>(`SELECT deal_id FROM sales_deal_links WHERE user_id = $1 AND kind = $2 AND ref_id = $3`, [dataId, kind, refId]);
    if (other?.deal_id !== dealId) throw new SalesError(409, "That document already belongs to another deal");
  }
  if (kind === "quote" && doc.status === "accepted") await onQuoteAccepted(dataId, refId);
  return getDealDetail(dataId, dealId);
}

/**
 * Draft quote for the deal: the lines given, or one line worth the deal. The
 * claim stops a double click from drafting two.
 */
export async function createQuoteFromDeal(dataId: string, dealId: string, opts: { items?: LineItem[] } = {}): Promise<{ quote_id: string; number: string }> {
  const deal = await requireDeal(dataId, dealId);
  if (deal.status !== "open") throw new SalesError(409, "Only an open deal can be quoted");
  const items: LineItem[] = opts.items?.length ? opts.items : [{ description: deal.title, qty: 1, unit_minor: deal.value_minor, tax_rate_bp: 0 }];
  if (!opts.items?.length && deal.value_minor <= 0) throw new SalesError(400, "Give the deal a value before quoting it");
  const claim = await withRetry(() =>
    queryOne<{ id: string }>(`UPDATE sales_deals SET quote_claim_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'open' AND deleted_at IS NULL AND (quote_claim_at IS NULL OR quote_claim_at < NOW() - INTERVAL '10 seconds') RETURNING id`, [dataId, dealId])
  );
  if (!claim) throw new SalesError(409, "A quote is already being made for this deal");
  try {
    const { createQuote } = await import("@/lib/money/quotes");
    const quote = await createQuote(dataId, { contact_id: deal.contact_id, currency: deal.currency, items });
    await linkDoc(dataId, dealId, "quote", quote.id);
    return { quote_id: quote.id, number: quote.number };
  } catch (err) {
    await query(`UPDATE sales_deals SET quote_claim_at = NULL WHERE user_id = $1 AND id = $2`, [dataId, dealId]).catch(() => undefined);
    throw err;
  }
}

/**
 * Accepted quote → its deal is won, at the quote's value before tax. Safe to
 * call any number of times: a deal that is already won is left alone, so a
 * second accepted quote never changes it.
 */
export async function onQuoteAccepted(dataId: string, quoteId: string): Promise<boolean> {
  const link = await queryOne<{ deal_id: string }>(`SELECT deal_id FROM sales_deal_links WHERE user_id = $1 AND kind = 'quote' AND ref_id = $2`, [dataId, quoteId]);
  if (!link) return false;
  const quote = await queryOne<{ status: string; subtotal_minor: string; currency: string; number: string }>(`SELECT status, subtotal_minor, currency, number FROM quotes WHERE user_id = $1 AND id = $2`, [dataId, quoteId]);
  if (quote?.status !== "accepted") return false;
  for (let i = 0; i < 4; i++) {
    const deal = await getDeal(dataId, link.deal_id);
    if (!deal || deal.status === "won") return false;
    const won = (await requirePipeline(dataId, deal.pipeline_id)).stages.find((s) => s.kind === "won");
    if (!won) return false;
    if (await writeMove(dataId, deal, won, { lostReason: null, note: `Quote ${quote.number} accepted`, actorId: null, value: { minor: Number(quote.subtotal_minor), currency: quote.currency } })) return true;
  }
  throw new SalesError(409, "The deal kept changing; it will be retried");
}

/** Background: deals whose quote was accepted while the hook could not run. */
export async function reconcileAcceptedQuotes(limit = 100): Promise<number> {
  const rows = await query<{ user_id: string; ref_id: string }>(
    `SELECT l.user_id, l.ref_id FROM sales_deal_links l
       JOIN quotes q ON q.id = l.ref_id AND q.user_id = l.user_id AND q.status = 'accepted'
       JOIN sales_deals d ON d.id = l.deal_id AND d.user_id = l.user_id AND d.deleted_at IS NULL
      WHERE l.kind = 'quote' AND d.status = 'open' AND q.accepted_at > d.stage_entered_at LIMIT $1`,
    [Math.min(Math.max(limit, 1), 500)]
  );
  let n = 0;
  for (const r of rows) if (await onQuoteAccepted(r.user_id, r.ref_id).catch(() => false)) n++;
  return n;
}
