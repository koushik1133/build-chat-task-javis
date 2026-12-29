import { query } from "@/lib/dsql";
import { toCsv } from "@/lib/export/csv";
import { ISSUED_STATES } from "@/lib/inventory/invoice-stock";
import { kitDefsFor, ledgerHints } from "@/lib/manufacturing/ledger-hooks";
import { parseItems } from "@/lib/money/items";
import { minorToText } from "@/lib/money/minor";
import { parseSaleLines } from "@/lib/pos/sales";
import { zonedMidnight } from "@/lib/reports/dates";
import { tableExists } from "@/lib/table-exists";
import { workspaceTimezone, localDay } from "@/lib/tasks/repeat";
import {
  addDays, buildReport, creditDoc, documentLines, newTally, resolveRange, stockDaysLeft, tallyDoc, tillLines,
  type ProductSalesReport, type RangeResult, type ReportProduct, type Tally,
} from "./product-sales-pure";

/**
 * What sold, product by product.
 *
 * Two kinds of document count, each once: paid and fulfilled orders (the shop and the till), and issued invoices that
 * no order points at. An order with an invoice is read from the invoice, which is what the customer was charged. A till
 * order is read from its sale, which knows each line's share of the discounts and what came back.
 */

const PAGE = 1000;
/** Most orders, and most invoices, one report reads. */
const MAX_DOCS = 20_000;
const MAX_PRODUCTS = 20_000;

interface DocRow {
  id: string;
  currency: string;
  items: string | null;
  subtotal_minor: string | number;
  tax_minor: string | number;
}
interface OrderRow extends DocRow {
  channel: string | null;
  total_minor: string | number;
  shipping_minor: string | number;
  invoice_id: string | null;
  inv_items: string | null;
  inv_currency: string | null;
  inv_subtotal: string | number | null;
  inv_tax: string | number | null;
}

/** Read every row in pages by id. True when there were more than the report reads. */
async function eachPage<T extends { id: string }>(read: (after: string) => Promise<T[]>, handle: (rows: T[]) => Promise<void>): Promise<boolean> {
  let after = "";
  for (let seen = 0; seen < MAX_DOCS; seen += PAGE) {
    const rows = await read(after);
    if (rows.length > 0) await handle(rows);
    if (rows.length < PAGE) return false;
    after = rows[rows.length - 1].id;
  }
  return (await read(after)).length > 0;
}

async function tallyCredits(dataId: string, tally: Tally, invoiceIds: string[]): Promise<void> {
  if (invoiceIds.length === 0 || !(await tableExists("credit_notes"))) return;
  const rows = await query<DocRow>(
    `SELECT id, currency, items, subtotal_minor, tax_minor FROM credit_notes WHERE user_id = $1 AND status <> 'draft' AND invoice_id = ANY($2::text[])`,
    [dataId, invoiceIds]
  );
  for (const n of rows) tallyDoc(tally, creditDoc(parseItems(n.items), Number(n.subtotal_minor), Number(n.tax_minor), n.currency));
}

async function readSales(dataId: string, start: Date, end: Date): Promise<{ tally: Tally; truncated: boolean }> {
  const tally = newTally();
  const range = [dataId, start.toISOString(), end.toISOString()];
  const moreOrders = await eachPage<OrderRow>(
    (after) =>
      query<OrderRow>(
        `SELECT o.id, o.currency, o.items, o.subtotal_minor, o.tax_minor, o.total_minor, o.shipping_minor, o.channel, o.invoice_id,
                i.items AS inv_items, i.currency AS inv_currency, i.subtotal_minor AS inv_subtotal, i.tax_minor AS inv_tax
           FROM orders o LEFT JOIN invoices i ON i.id = o.invoice_id AND i.user_id = o.user_id
          WHERE o.user_id = $1 AND o.status IN ('paid', 'fulfilled') AND o.created_at >= $2 AND o.created_at < $3 AND o.id > $4
          ORDER BY o.id LIMIT ${PAGE}`,
        [...range, after]
      ),
    async (rows) => {
      const tillIds = rows.filter((o) => o.channel === "pos").map((o) => o.id);
      const sales = tillIds.length > 0 && (await tableExists("pos_sales")) ? await query<{ order_id: string; items: string | null }>(`SELECT order_id, items FROM pos_sales WHERE user_id = $1 AND order_id = ANY($2::text[])`, [dataId, tillIds]) : [];
      const till = new Map(sales.map((s) => [s.order_id, s.items]));
      for (const o of rows) {
        const sale = till.has(o.id) ? parseSaleLines(till.get(o.id)) : [];
        if (sale.length > 0) tallyDoc(tally, { currency: o.currency, lines: tillLines(sale) });
        else if (o.inv_items && o.inv_currency) tallyDoc(tally, { currency: o.inv_currency, lines: documentLines(parseItems(o.inv_items), Number(o.inv_subtotal), Number(o.inv_tax)) });
        else tallyDoc(tally, { currency: o.currency, lines: documentLines(parseItems(o.items), Number(o.total_minor) - Number(o.tax_minor) - Number(o.shipping_minor), Number(o.tax_minor)) });
      }
      await tallyCredits(dataId, tally, rows.flatMap((o) => (o.invoice_id ? [o.invoice_id] : [])));
    }
  );
  const moreInvoices = await eachPage<DocRow>(
    (after) =>
      query<DocRow>(
        `SELECT i.id, i.currency, i.items, i.subtotal_minor, i.tax_minor FROM invoices i
          WHERE i.user_id = $1 AND i.status = ANY($5::text[]) AND COALESCE(i.sent_at, i.created_at) >= $2 AND COALESCE(i.sent_at, i.created_at) < $3 AND i.id > $4
            AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.invoice_id = i.id AND o.user_id = i.user_id)
          ORDER BY i.id LIMIT ${PAGE}`,
        [...range, after, [...ISSUED_STATES]]
      ),
    async (rows) => {
      for (const i of rows) tallyDoc(tally, { currency: i.currency, lines: documentLines(parseItems(i.items), Number(i.subtotal_minor), Number(i.tax_minor)) });
      await tallyCredits(dataId, tally, rows.map((i) => i.id));
    }
  );
  return { tally, truncated: moreOrders || moreInvoices };
}

interface ProductRow {
  id: string; parent_id: string | null; name: string; sku: string | null; kind: string; currency: string;
  cost_minor: string | number | null; last_cost_minor: string | number | null; track_stock: boolean;
  stock_on_hand: string | number; stock_reserved: string | number; is_gift_card: boolean | null; is_kit: boolean | null;
  options: string | null; active: boolean; deleted_at: string | Date | null; created_at: string | Date;
}

async function readProducts(dataId: string): Promise<ReportProduct[]> {
  const out: ReportProduct[] = [];
  let after = "";
  while (out.length < MAX_PRODUCTS) {
    const rows = await query<ProductRow>(
      `SELECT id, parent_id, name, sku, kind, currency, cost_minor, last_cost_minor, track_stock, stock_on_hand, stock_reserved, is_gift_card, is_kit, options, active, deleted_at, created_at
         FROM products WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT ${PAGE}`,
      [dataId, after]
    );
    for (const r of rows) {
      out.push({
        id: r.id, parent_id: r.parent_id, name: r.name, sku: r.sku, kind: r.kind, currency: r.currency.toUpperCase(),
        // The cost shown on the product, else what was paid last. 0 is what the form saves when no cost was typed in.
        cost_minor: Number(r.cost_minor ?? 0) || Number(r.last_cost_minor ?? 0) || null,
        track_stock: r.track_stock === true, on_hand: Number(r.stock_on_hand), reserved: Number(r.stock_reserved),
        is_gift_card: r.is_gift_card === true, is_kit: r.is_kit === true, has_options: Boolean(r.options),
        active: r.active === true, deleted: Boolean(r.deleted_at), created_at: new Date(r.created_at).toISOString(),
      });
    }
    if (rows.length < PAGE) break;
    after = rows[rows.length - 1].id;
  }
  return out;
}

/** Units that left the shelf, with kits opened into their parts the way the stock ledger does it. */
async function movement(dataId: string, tally: Tally): Promise<Map<string, number>> {
  const moved = new Map(tally.parts);
  const lines = [...tally.unopened].map(([product_id, qty]) => ({ product_id, qty })).filter((l) => l.qty > 0);
  for (const l of (await ledgerHints(dataId, lines)).items) moved.set(l.product_id, (moved.get(l.product_id) ?? 0) + l.qty);
  return moved;
}

async function kitCosts(dataId: string, products: readonly ReportProduct[], tally: Tally): Promise<Map<string, { cost_minor: number; currency: string }>> {
  const byId = new Map(products.map((p) => [p.id, p]));
  const sold = new Set([...tally.sold.values()].map((s) => s.product_id));
  const need = products.filter((p) => p.is_kit && !p.cost_minor && sold.has(p.id)).map((p) => p.id);
  const out = new Map<string, { cost_minor: number; currency: string }>();
  if (need.length === 0) return out;
  const defs = await kitDefsFor(dataId, need).catch(() => null);
  for (const [id, def] of defs ?? []) {
    const parts = def.lines.map((l) => ({ p: byId.get(l.component_product_id), qty: l.qty }));
    const currency = parts[0]?.p?.currency;
    if (!currency || parts.some((x) => !x.p?.cost_minor || x.p.currency !== currency)) continue;
    out.set(id, { currency, cost_minor: parts.reduce((n, x) => n + x.qty * x.p!.cost_minor!, 0) / (def.output_qty || 1) });
  }
  return out;
}

const at = (day: string, timezone: string): Date => {
  const [y, m, d] = day.split("-").map(Number);
  return zonedMidnight(y, m - 1, d, timezone);
};
const earlier = (a: Date, b: Date) => (a < b ? a : b);

export type ProductSalesResult = { ok: true; report: ProductSalesReport } | Extract<RangeResult, { ok: false }>;

/** Sales from `from` to `to`, both days included, on the workspace's calendar. */
export async function productSales(dataId: string, input: { from?: string | null; to?: string | null } = {}, now = new Date()): Promise<ProductSalesResult> {
  const timezone = await workspaceTimezone(dataId);
  const r = resolveRange(input.from ?? null, input.to ?? null, localDay(now, timezone));
  if (!r.ok) return r;
  const start = at(r.from, timezone);
  const until = at(addDays(r.to, 1), timezone);
  const [{ tally, truncated }, products] = await Promise.all([readSales(dataId, start, until), readProducts(dataId)]);
  const [moved, costs] = await Promise.all([movement(dataId, tally), kitCosts(dataId, products, tally)]);
  return {
    ok: true,
    report: buildReport({ from: r.from, to: r.to, days: r.days, timezone, truncated, start, end: earlier(until, now), tally, moved, products, kitCosts: costs }),
  };
}

/** Days of stock left by product id, from the last 30 days of sales. Empty when there is too much to read for a true pace. */
export async function reorderPace(dataId: string, now = new Date()): Promise<Record<string, number>> {
  const days = 30;
  const [{ tally, truncated }, products] = await Promise.all([readSales(dataId, new Date(now.getTime() - days * 86_400_000), now), readProducts(dataId)]);
  return truncated ? {} : stockDaysLeft(products, await movement(dataId, tally), days, now);
}

/** Names go through the formula-safe writer; amounts are in major units so they add up in a spreadsheet. */
export function productSalesCsv(report: ProductSalesReport): string {
  return toCsv(
    report.rows.map((r) => ({
      ...r, net: minorToText(r.net_minor, r.currency), profit: r.profit_minor === null ? "" : minorToText(r.profit_minor, r.currency),
    })),
    [
      { key: "name", label: "Product" }, { key: "sku", label: "SKU" }, { key: "currency", label: "Currency" }, { key: "units", label: "Units sold" },
      { key: "net", label: "Sales without tax" }, { key: "profit", label: "Estimated profit at today's cost" }, { key: "units_per_day", label: "Units per day" },
      { key: "available", label: "Available stock" }, { key: "days_left", label: "Days of stock left" },
    ],
    { bom: true }
  );
}
