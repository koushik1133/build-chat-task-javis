import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { insertInBatches } from "@/lib/db/batch";
import { escapeLike, likeContains } from "@/lib/like";
import { normaliseTracking, pickLots, type LotPick, type TrackingMode } from "./pure";

/**
 * Lot / batch / serial tracking. Optional per product (`products.tracking`).
 * Lots mirror part of a product's stock: the stock ledger stays the source of
 * truth for quantities, and lot rows say *which* units they are. Every lot
 * change appends a `stock_lot_moves` row keyed by the document that caused it
 * (purchase order, production order, invoice), which is what traceability reads.
 *
 * Imports nothing from the inventory module so the stock ledger can call in.
 */

export const LOT_MOVE_KINDS = ["receive", "produce", "issue", "consume", "adjust"] as const;
export type LotMoveKind = (typeof LOT_MOVE_KINDS)[number];

export interface LotRow {
  id: string;
  user_id: string;
  product_id: string;
  location_id: string | null;
  lot_code: string;
  expires_at: string | null;
  qty_on_hand: number | string;
  qty_initial: number | string;
  cost_minor: number | string;
  received_at: string;
  source_kind: string | null;
  source_id: string | null;
  created_at: string;
}
export interface LotDTO {
  id: string;
  product_id: string;
  product_name: string | null;
  product_sku: string | null;
  location_id: string | null;
  location_name: string | null;
  lot_code: string;
  expires_at: string | null;
  expired: boolean;
  qty_on_hand: number;
  qty_initial: number;
  cost_minor: number;
  received_at: string;
  source_kind: string | null;
  source_id: string | null;
  created_at: string;
}
type LotJoined = LotRow & { product_name?: string | null; product_sku?: string | null; location_name?: string | null };

const iso = (v: string | Date | null): string | null => (v === null || v === undefined ? null : new Date(v).toISOString());

export function toLotDTO(r: LotJoined, now = Date.now()): LotDTO {
  const expires = iso(r.expires_at);
  return {
    id: r.id,
    product_id: r.product_id,
    product_name: r.product_name ?? null,
    product_sku: r.product_sku ?? null,
    location_id: r.location_id,
    location_name: r.location_name ?? null,
    lot_code: r.lot_code,
    expires_at: expires,
    expired: Boolean(expires && new Date(expires).getTime() < now),
    qty_on_hand: Number(r.qty_on_hand),
    qty_initial: Number(r.qty_initial),
    cost_minor: Number(r.cost_minor),
    received_at: iso(r.received_at) ?? "",
    source_kind: r.source_kind,
    source_id: r.source_id,
    created_at: iso(r.created_at) ?? "",
  };
}

const LOT_SELECT = `SELECT l.*, p.name AS product_name, p.sku AS product_sku, loc.name AS location_name
  FROM stock_lots l LEFT JOIN products p ON p.id = l.product_id AND p.user_id = l.user_id LEFT JOIN locations loc ON loc.id = l.location_id AND loc.user_id = l.user_id`;

/** Tracking mode per product (only products that are lot/serial tracked appear in the map). */
export async function trackingFor(dataId: string, productIds: readonly string[]): Promise<Map<string, Exclude<TrackingMode, "none">>> {
  const ids = [...new Set(productIds.filter(Boolean))];
  const out = new Map<string, Exclude<TrackingMode, "none">>();
  if (ids.length === 0) return out;
  const rows = await query<{ id: string; tracking: string | null }>(
    `SELECT id, tracking FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND tracking IN ('lot', 'serial')`,
    [dataId, ids]
  );
  for (const r of rows) {
    const t = normaliseTracking(r.tracking);
    if (t !== "none") out.set(r.id, t);
  }
  return out;
}

async function logMove(dataId: string, lotId: string, productId: string, kind: LotMoveKind, qty: number, ref: { kind: string; id: string } | null): Promise<void> {
  await query(
    `INSERT INTO stock_lot_moves (id, user_id, lot_id, product_id, kind, qty, ref_kind, ref_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [randomUUID(), dataId, lotId, productId, kind, qty, ref?.kind ?? null, ref?.id ?? null]
  );
}

export interface AddLotInput {
  product_id: string;
  location_id: string | null;
  qty: number;
  /** Unit cost (minor units). */
  cost_minor: number;
  lot_code?: string | null;
  expires_at?: string | null;
  received_at?: string | null;
  source: { kind: string; id: string } | null;
  move: Extract<LotMoveKind, "receive" | "produce" | "adjust">;
  /** Used to build an automatic lot code / serial prefix when none is given. */
  codeHint?: string | null;
}

const MAX_SERIALS_PER_RECEIPT = 1000;

function autoCode(hint: string | null | undefined, when: Date): string {
  const d = when.toISOString().slice(0, 10).replace(/-/g, "");
  const base = (hint ?? "LOT").replace(/[^A-Za-z0-9-]/g, "").slice(0, 24) || "LOT";
  return `${base}-${d}`;
}

/**
 * Put `qty` units into lots. `tracking = lot`: one lot row. `tracking = serial`:
 * one row per unit (`<code>-0001`…), capped at 1000 units per call (beyond
 * that the remainder goes into a single overflow lot). Returns the lot ids.
 */
export async function addLots(dataId: string, tracking: Exclude<TrackingMode, "none">, input: AddLotInput): Promise<string[]> {
  const qty = Math.trunc(input.qty);
  if (qty <= 0) return [];
  const when = input.received_at ? new Date(input.received_at) : new Date();
  const code = (input.lot_code ?? "").trim().slice(0, 80) || autoCode(input.codeHint, when);
  const base = [dataId, input.product_id, input.location_id ?? null] as const;
  const tail = [input.expires_at ?? null, Math.max(Math.round(input.cost_minor), 0), when.toISOString(), input.source?.kind ?? null, input.source?.id ?? null] as const;
  const cols = ["id", "user_id", "product_id", "location_id", "lot_code", "expires_at", "qty_on_hand", "qty_initial", "cost_minor", "received_at", "source_kind", "source_id"];
  const lots: unknown[][] = [];
  if (tracking === "serial") {
    const units = Math.min(qty, MAX_SERIALS_PER_RECEIPT);
    const offset = Number((await queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM stock_lots WHERE user_id = $1 AND product_id = $2 AND lot_code LIKE $3`, [dataId, input.product_id, `${escapeLike(code)}-%`]))?.n ?? 0);
    for (let n = 1; n <= units; n++) lots.push([randomUUID(), ...base, `${code}-${String(offset + n).padStart(4, "0")}`, tail[0], 1, 1, tail[1], tail[2], tail[3], tail[4]]);
    if (qty > units) lots.push([randomUUID(), ...base, `${code}-BULK`, tail[0], qty - units, qty - units, tail[1], tail[2], tail[3], tail[4]]);
  } else {
    lots.push([randomUUID(), ...base, code, tail[0], qty, qty, tail[1], tail[2], tail[3], tail[4]]);
  }
  await insertInBatches("stock_lots", cols, lots, 200);
  await insertInBatches(
    "stock_lot_moves",
    ["id", "user_id", "lot_id", "product_id", "kind", "qty", "ref_kind", "ref_id"],
    lots.map((l) => [randomUUID(), dataId, l[0], input.product_id, input.move, l[6], input.source?.kind ?? null, input.source?.id ?? null]),
    200
  );
  return lots.map((l) => String(l[0]));
}

/** Receipt/production hook: creates lots only when the product is lot/serial tracked. */
export async function addLotsIfTracked(dataId: string, input: AddLotInput): Promise<string[]> {
  const tracking = (await trackingFor(dataId, [input.product_id])).get(input.product_id);
  return tracking ? addLots(dataId, tracking, input) : [];
}

class LotRace extends Error {
  code = "40001";
  constructor() {
    super("lot changed while picking (OC000)");
  }
}

export interface ConsumeLotsResult {
  picks: LotPick[];
  /** Units that no lot could cover (stock that predates lot tracking). */
  untraced: number;
}

/**
 * Take `qty` units out of a tracked product's lots at a location, FEFO when
 * the lots carry expiry dates, FIFO otherwise. Each decrement is a
 * conditional UPDATE; a lost race re-reads and re-picks. Stock that predates
 * tracking has no lot: the remainder is reported as `untraced`, never an error.
 */
export async function consumeLots(
  dataId: string,
  productId: string,
  locationId: string | null,
  qty: number,
  ref: { kind: string; id: string },
  kind: Extract<LotMoveKind, "issue" | "consume"> = "consume"
): Promise<ConsumeLotsResult> {
  let need = Math.trunc(qty);
  const done: LotPick[] = [];
  if (need <= 0) return { picks: done, untraced: 0 };
  await withRetry(async () => {
    const lots = await query<LotRow>(
      `SELECT * FROM stock_lots WHERE user_id = $1 AND product_id = $2 AND qty_on_hand > 0 AND ($3::text IS NULL OR location_id = $3 OR location_id IS NULL)`,
      [dataId, productId, locationId]
    );
    const plan = pickLots(lots.map((l) => ({ id: l.id, qty_on_hand: Number(l.qty_on_hand), expires_at: iso(l.expires_at), received_at: iso(l.received_at) ?? "" })), need);
    for (const p of plan.picks) {
      const rows = await query<{ id: string }>(
        `UPDATE stock_lots SET qty_on_hand = qty_on_hand - $3 WHERE id = $1 AND user_id = $2 AND qty_on_hand >= $3 RETURNING id`,
        [p.lot_id, dataId, p.qty]
      );
      if (rows.length === 0) throw new LotRace();
      await logMove(dataId, p.lot_id, productId, kind, p.qty, ref);
      done.push(p);
      need -= p.qty;
    }
  }, 5);
  return { picks: done, untraced: Math.max(need, 0) };
}

export interface ListLotsOpts {
  productId?: string | null;
  locationId?: string | null;
  q?: string | null;
  /** Only lots that still hold stock. */
  inStock?: boolean;
  /** Only lots expiring within this many days (or already expired). */
  expiringDays?: number | null;
  limit?: number;
}

export async function listLots(dataId: string, opts: ListLotsOpts = {}): Promise<LotDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${LOT_SELECT} WHERE l.user_id = $1`;
  if (opts.productId) {
    params.push(opts.productId);
    sql += ` AND l.product_id = $${params.length}`;
  }
  if (opts.locationId) {
    params.push(opts.locationId);
    sql += ` AND l.location_id = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim()));
    sql += ` AND (l.lot_code ILIKE $${params.length} OR p.name ILIKE $${params.length} OR COALESCE(p.sku, '') ILIKE $${params.length})`;
  }
  if (opts.inStock) sql += ` AND l.qty_on_hand > 0`;
  if (opts.expiringDays !== null && opts.expiringDays !== undefined) {
    params.push(Math.min(Math.max(Math.trunc(opts.expiringDays), 0), 3650));
    sql += ` AND l.expires_at IS NOT NULL AND l.qty_on_hand > 0 AND l.expires_at <= NOW() + ($${params.length}::int * INTERVAL '1 day')`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  sql += ` ORDER BY (l.qty_on_hand > 0) DESC, l.expires_at ASC NULLS LAST, l.received_at DESC LIMIT $${params.length}`;
  return (await query<LotJoined>(sql, params)).map((r) => toLotDTO(r));
}

export async function getLot(dataId: string, id: string): Promise<LotDTO | null> {
  const r = await queryOne<LotJoined>(`${LOT_SELECT} WHERE l.user_id = $1 AND l.id = $2`, [dataId, id]);
  return r ? toLotDTO(r) : null;
}

export async function findLotsByCode(dataId: string, code: string): Promise<LotDTO[]> {
  return (await query<LotJoined>(`${LOT_SELECT} WHERE l.user_id = $1 AND l.lot_code = $2 ORDER BY l.received_at DESC LIMIT 50`, [dataId, code.trim()])).map((r) => toLotDTO(r));
}

/* ── traceability ───────────────────────────────────────────────────────── */

export interface TraceLotRef {
  lot_id: string;
  lot_code: string;
  product_id: string;
  product_name: string | null;
  qty: number;
}
export interface TraceProductionRef {
  production_order_id: string;
  number: string | null;
  product_id: string | null;
  product_name: string | null;
  qty: number;
  /** Lots this production order produced (where-used) or consumed (where-from). */
  lots: TraceLotRef[];
}
export interface TraceSaleRef {
  invoice_id: string;
  invoice_number: string | null;
  order_id: string | null;
  order_number: string | null;
  customer_name: string | null;
  customer_email: string | null;
  contact_id: string | null;
  qty: number;
  /** Lot the customer actually received units from (the traced lot or a downstream one). */
  via_lot_code: string;
  at: string | null;
}
export interface LotTrace {
  lot: LotDTO;
  where_from: {
    source_kind: string | null;
    source_id: string | null;
    source_label: string | null;
    supplier_name: string | null;
    /** Component lots consumed by the production order that made this lot. */
    inputs: TraceLotRef[];
  };
  where_used: {
    production_orders: TraceProductionRef[];
    sales: TraceSaleRef[];
  };
  /** De-duplicated customers to contact in a recall (direct and through downstream lots). */
  recall: Array<{ customer_name: string | null; customer_email: string | null; contact_id: string | null; qty: number; documents: string[] }>;
  truncated: boolean;
}

interface MoveJoined {
  lot_id: string;
  lot_code: string;
  product_id: string;
  product_name: string | null;
  kind: string;
  qty: number | string;
  ref_kind: string | null;
  ref_id: string | null;
  created_at: string;
}

const MOVE_SELECT = `SELECT m.lot_id, l.lot_code, m.product_id, p.name AS product_name, m.kind, m.qty, m.ref_kind, m.ref_id, m.created_at
  FROM stock_lot_moves m JOIN stock_lots l ON l.id = m.lot_id AND l.user_id = m.user_id LEFT JOIN products p ON p.id = m.product_id AND p.user_id = m.user_id`;

const MAX_TRACE_DEPTH = 5;
const MAX_TRACE_LOTS = 200;

/**
 * Where-from / where-used for one lot.
 *   where-from: the receipt (purchase order + supplier) or the production order
 *     that created it, and the component lots that order consumed.
 *   where-used: production orders that issued it (and the lots they produced,
 *     followed downstream up to 5 levels) and the invoices/orders it shipped on.
 * The recall list is every customer who received the lot or anything made from it.
 */
export async function traceLot(dataId: string, lotId: string): Promise<LotTrace | null> {
  const lot = await getLot(dataId, lotId);
  if (!lot) return null;

  // where-from
  let sourceLabel: string | null = null;
  let supplierName: string | null = null;
  let inputs: TraceLotRef[] = [];
  if (lot.source_kind === "production_order" && lot.source_id) {
    const po = await queryOne<{ number: string }>(`SELECT number FROM production_orders WHERE user_id = $1 AND id = $2`, [dataId, lot.source_id]);
    sourceLabel = po?.number ?? null;
    const moves = await query<MoveJoined>(`${MOVE_SELECT} WHERE m.user_id = $1 AND m.ref_kind = 'production_order' AND m.ref_id = $2 AND m.kind = 'issue' ORDER BY m.created_at ASC LIMIT 500`, [dataId, lot.source_id]);
    inputs = moves.map((m) => ({ lot_id: m.lot_id, lot_code: m.lot_code, product_id: m.product_id, product_name: m.product_name, qty: Number(m.qty) }));
  } else if (lot.source_kind === "purchase_order" && lot.source_id) {
    const po = await queryOne<{ number: string; supplier_name: string | null }>(
      `SELECT po.number, s.name AS supplier_name FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id AND s.user_id = po.user_id WHERE po.user_id = $1 AND po.id = $2`,
      [dataId, lot.source_id]
    ).catch(() => null);
    sourceLabel = po?.number ?? null;
    supplierName = po?.supplier_name ?? null;
  }

  // where-used: breadth-first over lots made from this one.
  const production = new Map<string, TraceProductionRef>();
  const sales: TraceSaleRef[] = [];
  const visited = new Set<string>([lot.id]);
  let frontier: Array<{ id: string; code: string }> = [{ id: lot.id, code: lot.lot_code }];
  let truncated = false;
  for (let depth = 0; depth < MAX_TRACE_DEPTH && frontier.length > 0; depth++) {
    const codeById = new Map(frontier.map((f) => [f.id, f.code]));
    const moves = await query<MoveJoined>(
      `${MOVE_SELECT} WHERE m.user_id = $1 AND m.lot_id = ANY($2::text[]) AND m.kind IN ('issue', 'consume') ORDER BY m.created_at ASC LIMIT 2000`,
      [dataId, frontier.map((f) => f.id)]
    );
    const prodIds = [...new Set(moves.filter((m) => m.ref_kind === "production_order" && m.ref_id).map((m) => String(m.ref_id)))];
    const invoiceQty = new Map<string, { qty: number; via: string; at: string }>();
    for (const m of moves) {
      if (m.ref_kind !== "invoice" || !m.ref_id) continue;
      const key = `${m.ref_id}|${m.lot_id}`;
      const cur = invoiceQty.get(key) ?? { qty: 0, via: codeById.get(m.lot_id) ?? m.lot_code, at: m.created_at };
      cur.qty += Number(m.qty);
      invoiceQty.set(key, cur);
    }
    const next: Array<{ id: string; code: string }> = [];
    if (prodIds.length > 0) {
      const orders = await query<{ id: string; number: string; product_id: string; product_name: string | null }>(
        `SELECT o.id, o.number, o.product_id, p.name AS product_name FROM production_orders o LEFT JOIN products p ON p.id = o.product_id AND p.user_id = o.user_id WHERE o.user_id = $1 AND o.id = ANY($2::text[])`,
        [dataId, prodIds]
      );
      const produced = await query<LotJoined>(`${LOT_SELECT} WHERE l.user_id = $1 AND l.source_kind = 'production_order' AND l.source_id = ANY($2::text[]) LIMIT 1000`, [dataId, prodIds]);
      for (const o of orders) {
        const qty = moves.filter((m) => m.ref_kind === "production_order" && m.ref_id === o.id).reduce((s, m) => s + Number(m.qty), 0);
        const cur = production.get(o.id);
        if (cur) cur.qty += qty;
        else {
          production.set(o.id, {
            production_order_id: o.id,
            number: o.number,
            product_id: o.product_id,
            product_name: o.product_name,
            qty,
            lots: produced.filter((l) => l.source_id === o.id).map((l) => ({ lot_id: l.id, lot_code: l.lot_code, product_id: l.product_id, product_name: l.product_name ?? null, qty: Number(l.qty_initial) })),
          });
        }
      }
      for (const l of produced) {
        if (visited.has(l.id)) continue;
        if (visited.size >= MAX_TRACE_LOTS) {
          truncated = true;
          break;
        }
        visited.add(l.id);
        next.push({ id: l.id, code: l.lot_code });
      }
    }
    if (invoiceQty.size > 0) {
      const invoiceIds = [...new Set([...invoiceQty.keys()].map((k) => k.split("|")[0]))];
      const rows = await query<{ invoice_id: string; invoice_number: string | null; contact_id: string | null; contact_name: string | null; contact_email: string | null; order_id: string | null; order_number: string | null; customer_name: string | null; customer_email: string | null }>(
        `SELECT i.id AS invoice_id, i.number AS invoice_number, i.contact_id, c.full_name AS contact_name, c.email AS contact_email,
                o.id AS order_id, o.number AS order_number, o.customer_name, o.customer_email
           FROM invoices i
           LEFT JOIN orders o ON o.invoice_id = i.id AND o.user_id = i.user_id
           LEFT JOIN crm_contacts c ON c.id = i.contact_id AND c.user_id = i.user_id
          WHERE i.user_id = $1 AND i.id = ANY($2::text[])`,
        [dataId, invoiceIds]
      ).catch(() => []);
      const byInvoice = new Map(rows.map((r) => [r.invoice_id, r]));
      for (const [key, v] of invoiceQty) {
        const invoiceId = key.split("|")[0];
        const r = byInvoice.get(invoiceId);
        sales.push({
          invoice_id: invoiceId,
          invoice_number: r?.invoice_number ?? null,
          order_id: r?.order_id ?? null,
          order_number: r?.order_number ?? null,
          customer_name: r?.customer_name ?? r?.contact_name ?? null,
          customer_email: r?.customer_email ?? r?.contact_email ?? null,
          contact_id: r?.contact_id ?? null,
          qty: v.qty,
          via_lot_code: v.via,
          at: iso(v.at),
        });
      }
    }
    frontier = next;
    if (depth === MAX_TRACE_DEPTH - 1 && frontier.length > 0) truncated = true;
  }

  const recall = new Map<string, LotTrace["recall"][number]>();
  for (const s of sales) {
    const key = (s.customer_email ?? s.contact_id ?? s.invoice_id).toLowerCase();
    const cur = recall.get(key) ?? { customer_name: s.customer_name, customer_email: s.customer_email, contact_id: s.contact_id, qty: 0, documents: [] };
    cur.qty += s.qty;
    const doc = s.order_number ?? s.invoice_number ?? s.invoice_id;
    if (!cur.documents.includes(doc)) cur.documents.push(doc);
    recall.set(key, cur);
  }
  return {
    lot,
    where_from: { source_kind: lot.source_kind, source_id: lot.source_id, source_label: sourceLabel, supplier_name: supplierName, inputs },
    where_used: { production_orders: [...production.values()], sales },
    recall: [...recall.values()],
    truncated,
  };
}
