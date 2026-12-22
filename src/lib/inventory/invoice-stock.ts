import { query, queryOne } from "@/lib/dsql";
import { ledgerHints } from "@/lib/manufacturing/ledger-hooks";
import { parseItems } from "@/lib/money/items";
import { getSystemState, setSystemState } from "@/lib/system/state";
import { tableExists } from "@/lib/table-exists";
import { netConsumed, restockSoldGoods } from "./restock";
import { consumeForInvoice, isInsufficientStock, type StockOp } from "./stock";

/**
 * Goods sold on credit leave stock when the invoice is ISSUED, not when it is
 * paid. A wholesaler who invoices on 30 day terms and delivers has no goods on
 * the shelf the same day, so the same units must not be sold twice, reorder
 * alerts must not wait a month, and cost of goods must land in the same period
 * as the sale it belongs to.
 *
 * It reuses `consumeForInvoice`, which already
 *   - works per invoice and is idempotent: a second call consumes only what has
 *     not been taken yet, so the later payment (which calls it again) takes
 *     nothing twice;
 *   - clears the reservation of the quote the invoice came from while taking the
 *     stock (the units convert from reserved to sold, they are not counted twice);
 *   - skips parts a field-service job already took off the van;
 *   - expands kits into components and draws down lots.
 * The cost-of-goods entry in the books follows the `consume` movement, so it
 * is posted when the stock leaves, matching the revenue booked on issue.
 *
 * Storefront and ticket orders keep their own flow (consumed against the
 * order's reservation when paid) and are left alone here.
 */

interface InvoiceStockRow {
  id: string;
  status: string;
  items: string | null;
  quote_id: string | null;
}

/** Invoice states in which the goods have been promised to the customer. */
export const ISSUED_STATES = ["sent", "partially_paid", "overdue", "paid"] as const;

async function belongsToOrder(dataId: string, invoiceId: string): Promise<boolean> {
  if (!(await tableExists("orders"))) return false;
  const o = await queryOne<{ id: string }>(`SELECT id FROM orders WHERE user_id = $1 AND invoice_id = $2 LIMIT 1`, [dataId, invoiceId]).catch(() => null);
  return Boolean(o);
}

/**
 * Take the invoice's tracked goods out of stock. Safe to call any number of
 * times (at issue, by the sweep, at payment). An insufficient-stock result is
 * not an error here: issuing an invoice must never be blocked by the shelf,
 * and whatever is still missing is taken on a later call or when it is paid.
 */
export async function issueStockForInvoice(dataId: string, invoiceId: string): Promise<StockOp[]> {
  const inv = await queryOne<InvoiceStockRow>(`SELECT id, status, items, quote_id FROM invoices WHERE id = $1 AND user_id = $2`, [invoiceId, dataId]);
  if (!inv || !(ISSUED_STATES as readonly string[]).includes(inv.status)) return [];
  const items = parseItems(inv.items);
  if (!items.some((i) => i.product_id)) return [];
  if (await belongsToOrder(dataId, invoiceId)) return [];
  try {
    return await consumeForInvoice(dataId, invoiceId, items, { quoteId: inv.quote_id });
  } catch (err) {
    if (isInsufficientStock(err)) {
      console.error(`[invoice-stock] ${inv.id}: not enough stock yet, the rest is taken when it is available or paid: ${err instanceof Error ? err.message : err}`);
      return [];
    }
    throw err;
  }
}

/**
 * The lines of an issued invoice were changed: stock follows them. Units no longer on the invoice go back to where
 * they left from, and added ones are taken. Safe to call any number of times.
 */
export async function reconcileStockForEditedInvoice(dataId: string, invoiceId: string): Promise<void> {
  const inv = await queryOne<InvoiceStockRow>(`SELECT id, status, items, quote_id FROM invoices WHERE id = $1 AND user_id = $2`, [invoiceId, dataId]);
  if (!inv || !(ISSUED_STATES as readonly string[]).includes(inv.status)) return;
  if (await belongsToOrder(dataId, invoiceId)) return;
  const moved = await query<{ product_id: string; location_id: string | null; kind: string; qty: number | string }>(
    `SELECT product_id, location_id, kind, qty FROM stock_movements WHERE user_id = $1 AND ref_id = $2 AND ((ref_kind = 'invoice' AND kind = 'consume') OR (ref_kind = 'return' AND kind = 'receive'))`,
    [dataId, invoiceId]
  );
  const taken = netConsumed(moved);
  if (taken.length > 0) {
    // What the lines now ask for, a kit counted as its components, less what a field job took off the van for it.
    const excess = new Map<string, number>();
    for (const t of taken) excess.set(t.product_id, (excess.get(t.product_id) ?? 0) + t.qty);
    for (const it of (await ledgerHints(dataId, parseItems(inv.items))).items) {
      if (it.product_id && excess.has(it.product_id)) excess.set(it.product_id, (excess.get(it.product_id) as number) - Math.max(0, Math.ceil(Number(it.qty) || 0)));
    }
    const onJob = await query<{ product_id: string; qty: number | string }>(
      `SELECT product_id, qty FROM stock_movements WHERE user_id = $1 AND ref_kind = 'service_job' AND kind = 'consume' AND ref_id IN (SELECT id FROM service_jobs WHERE user_id = $1 AND invoice_id = $2)`,
      [dataId, invoiceId]
    ).catch(() => [] as Array<{ product_id: string; qty: number | string }>);
    for (const r of onJob) if (excess.has(r.product_id)) excess.set(r.product_id, (excess.get(r.product_id) as number) + Number(r.qty));
    const lines = [...taken.reduce((m, t) => m.set(t.product_id, 0), new Map<string, number>()).keys()]
      .map((product_id) => ({ product_id, qty: Math.min(excess.get(product_id) ?? 0, taken.filter((t) => t.product_id === product_id).reduce((s, t) => s + t.qty, 0)) }))
      .filter((l) => l.qty > 0);
    if (lines.length > 0) await restockSoldGoods(dataId, { invoiceId, lines, ref: { kind: "return", id: invoiceId }, note: "Invoice edited: goods returned to stock" });
  }
  await issueStockForInvoice(dataId, invoiceId);
}

/**
 * A voided invoice gives back the goods it had taken: what its `consume`
 * movements removed, less anything already returned, at the places it left from.
 */
export async function returnStockForVoidedInvoice(dataId: string, invoiceId: string, actorId?: string | null): Promise<number> {
  const inv = await queryOne<{ status: string }>(`SELECT status FROM invoices WHERE id = $1 AND user_id = $2`, [invoiceId, dataId]);
  if (!inv || inv.status !== "void") return 0;
  const out = await restockSoldGoods(dataId, { invoiceId, ref: { kind: "return", id: invoiceId }, actorId: actorId ?? null, note: "Invoice voided: goods returned to stock" });
  return out.restocked.reduce((s, r) => s + r.qty, 0);
}

const SWEEP_KEY = "cron:inventory:invoice_stock";

export interface InvoiceStockSweepResult {
  scanned: number;
  issued: number;
}

/**
 * Catch-up for invoices that became sent through a path that does not call
 * `issueStockForInvoice` (a pay link, a status edit): recently issued invoices
 * with product lines and no stock taken yet. Bounded by a time window and a
 * row cap, so it never walks the whole history.
 */
export async function sweepInvoiceStock(opts: { windowHours?: number; limit?: number; everyMs?: number } = {}): Promise<InvoiceStockSweepResult> {
  const out: InvoiceStockSweepResult = { scanned: 0, issued: 0 };
  if (!(await tableExists("invoices")) || !(await tableExists("stock_movements"))) return out;
  // Every few minutes is plenty: the direct hook does the work when an invoice is sent, this only catches the odd path.
  const every = opts.everyMs ?? 5 * 60_000;
  if (every > 0) {
    try {
      const prev = await getSystemState<{ at?: string }>(SWEEP_KEY);
      const at = prev?.value?.at ? Date.parse(prev.value.at) : Number.NaN;
      if (Number.isFinite(at) && Date.now() - at < every) return out;
      await setSystemState(SWEEP_KEY, { at: new Date().toISOString() });
    } catch {
      /* no gate available: run */
    }
  }
  const since = new Date(Date.now() - Math.min(Math.max(opts.windowHours ?? 6, 1), 72) * 3_600_000).toISOString();
  // Not the last two minutes: an online shop or ticket checkout marks its invoice sent a moment BEFORE it links the
  // order to it, and the sweep must not take that order's goods off the shelf as a credit sale (its reservation
  // would then never be released).
  const settled = new Date(Date.now() - 2 * 60_000).toISOString();
  const rows = await query<{ id: string; user_id: string }>(
    `SELECT i.id, i.user_id FROM invoices i
      WHERE i.status IN ('sent', 'partially_paid', 'overdue') AND i.sent_at IS NOT NULL AND i.sent_at > $1 AND i.sent_at < $3 AND i.items LIKE '%"product_id"%'
        AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.user_id = i.user_id AND m.ref_kind = 'invoice' AND m.ref_id = i.id AND m.kind = 'consume')
        AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = i.user_id AND o.invoice_id = i.id)
      ORDER BY i.sent_at DESC LIMIT $2`,
    [since, Math.min(Math.max(opts.limit ?? 200, 1), 500), settled]
  );
  for (const r of rows) {
    out.scanned += 1;
    try {
      const done = await issueStockForInvoice(r.user_id, r.id);
      if (done.length > 0) out.issued += 1;
    } catch (err) {
      console.error(`[invoice-stock] sweep failed for ${r.id}:`, err);
    }
  }
  return out;
}
