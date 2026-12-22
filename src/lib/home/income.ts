import { query } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { convertMinor, type FxRateLike } from "@/lib/money/fx";

/**
 * Money that came in, for Home: revenue this and last month and today's takings.
 *
 * Three real income paths exist and they never overlap:
 *   - invoice payments (invoices, shop orders and event tickets all settle through an invoice),
 *   - till sales (`pos_sales` have no invoice; only completed sales count, net of refunds),
 *   - donations (`fund_donations` are not invoices either).
 * A till sale that was somehow also settled through an invoice is counted once, as the invoice payment.
 * Spending a gift card or store credit brings in no money (it was counted when it was bought, if it was), so that
 * part of an invoice payment or a till sale is left out.
 */

export type IncomeSource = "invoices" | "pos" | "donations";

export interface IncomeWindows {
  thisStart: Date;
  lastStart: Date;
  nextStart: Date;
  dayStart: Date;
  dayEnd: Date;
}

/** Net receipts of one source in one currency, bucketed. All amounts are minor units. */
export interface IncomeRow {
  source: IncomeSource;
  currency: string;
  thisMonth: number;
  lastMonth: number;
  today: number;
}

type Raw = { currency: string; this_m: string | number | null; last_m: string | number | null; today: string | number | null };

const toRow = (source: IncomeSource) => (r: Raw): IncomeRow => ({
  source,
  currency: (r.currency || "USD").toUpperCase(),
  thisMonth: Number(r.this_m ?? 0),
  lastMonth: Number(r.last_m ?? 0),
  today: Number(r.today ?? 0),
});

/** The three buckets over one timestamp/amount pair. $2 this month, $3 last month start, $4 next month, $5-$6 today. */
function buckets(ts: string, net: string): string {
  return `COALESCE(SUM(${net}) FILTER (WHERE ${ts} >= $2 AND ${ts} < $4), 0) AS this_m,
          COALESCE(SUM(${net}) FILTER (WHERE ${ts} >= $3 AND ${ts} < $2), 0) AS last_m,
          COALESCE(SUM(${net}) FILTER (WHERE ${ts} >= $5 AND ${ts} < $6), 0) AS today`;
}

function params(dataId: string, w: IncomeWindows): unknown[] {
  return [dataId, w.thisStart.toISOString(), w.lastStart.toISOString(), w.nextStart.toISOString(), w.dayStart.toISOString(), w.dayEnd.toISOString()];
}

async function invoiceIncome(dataId: string, w: IncomeWindows): Promise<IncomeRow[]> {
  if (!(await tableExists("invoice_payments"))) return [];
  const sql = (net: string) =>
    `SELECT p.currency, ${buckets("p.created_at", net)}
       FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
      WHERE i.user_id = $1 AND p.status = 'succeeded' AND COALESCE(p.provider, '') <> 'gift_card' AND p.created_at >= $3 AND p.created_at < $4
      GROUP BY p.currency`;
  const rows = await query<Raw>(sql("(p.amount_minor - COALESCE(p.refunded_minor, 0))"), params(dataId, w)).catch(() => query<Raw>(sql("p.amount_minor"), params(dataId, w)));
  return rows.map(toRow("invoices"));
}

async function posIncome(dataId: string, w: IncomeWindows): Promise<IncomeRow[]> {
  if (!(await tableExists("pos_sales"))) return [];
  const ts = "COALESCE(s.completed_at, s.created_at)";
  const select = `SELECT s.currency, ${buckets(ts, "GREATEST(0, s.total_minor - COALESCE(s.refunded_minor, 0) - COALESCE(g.stored_minor, 0))")}
       FROM pos_sales s
       LEFT JOIN (
         SELECT sale_id, SUM(amount_minor - COALESCE(refunded_minor, 0)) AS stored_minor
           FROM pos_payments
          WHERE user_id = $1 AND method IN ('gift_card', 'store_credit') AND status <> 'voided'
          GROUP BY sale_id
       ) g ON g.sale_id = s.id
      WHERE s.user_id = $1 AND s.status IN ('completed', 'partially_refunded', 'refunded') AND ${ts} >= $3 AND ${ts} < $4`;
  const rows = await query<Raw>(
    `${select}
        AND NOT EXISTS (
          SELECT 1 FROM orders o JOIN invoice_payments ip ON ip.invoice_id = o.invoice_id AND ip.status = 'succeeded'
           WHERE o.id = s.order_id AND o.user_id = s.user_id AND o.invoice_id IS NOT NULL
        )
      GROUP BY s.currency`,
    params(dataId, w)
  ).catch(async () => {
    // A workspace without the orders/invoice_payments tables still has till sales to show.
    return query<Raw>(`${select} GROUP BY s.currency`, params(dataId, w));
  });
  return rows.map(toRow("pos"));
}

async function donationIncome(dataId: string, w: IncomeWindows): Promise<IncomeRow[]> {
  if (!(await tableExists("fund_donations"))) return [];
  const ts = "COALESCE(d.received_at, d.created_at)";
  const rows = await query<Raw>(
    `SELECT d.currency, ${buckets(ts, "d.total_minor")}
       FROM fund_donations d WHERE d.user_id = $1 AND d.status = 'succeeded' AND d.refunded_at IS NULL AND ${ts} >= $3 AND ${ts} < $4
      GROUP BY d.currency`,
    params(dataId, w)
  );
  return rows.map(toRow("donations"));
}

/** Net income per source and currency. A source that fails to load is skipped, never the whole tile. */
export async function loadIncome(dataId: string, w: IncomeWindows, sources: ReadonlyArray<IncomeSource>): Promise<IncomeRow[]> {
  const jobs: Array<Promise<IncomeRow[]>> = [];
  const guard = (label: string, p: Promise<IncomeRow[]>) => p.catch((err) => {
    console.warn(`[home/income] ${label} failed:`, err instanceof Error ? err.message : err);
    return [] as IncomeRow[];
  });
  if (sources.includes("invoices")) jobs.push(guard("invoices", invoiceIncome(dataId, w)));
  if (sources.includes("pos")) jobs.push(guard("pos", posIncome(dataId, w)));
  if (sources.includes("donations")) jobs.push(guard("donations", donationIncome(dataId, w)));
  return (await Promise.all(jobs)).flat();
}

export interface IncomeTotals {
  thisMonth: number;
  lastMonth: number;
  today: number;
  /** Rows left out because no exchange rate links their currency to the reporting currency. */
  unconverted: number;
  /** Per-source totals in the reporting currency, for a hint such as "of which till sales". */
  bySource: Record<IncomeSource, number>;
}

/** Fold rows into the reporting currency. Pure: the caller supplies the FX rates. */
export function foldIncome(rows: ReadonlyArray<IncomeRow>, reporting: string, rates: ReadonlyArray<FxRateLike>): IncomeTotals {
  const out: IncomeTotals = { thisMonth: 0, lastMonth: 0, today: 0, unconverted: 0, bySource: { invoices: 0, pos: 0, donations: 0 } };
  const to = reporting.toUpperCase();
  for (const r of rows) {
    const t = convertMinor(r.thisMonth, r.currency, to, rates);
    const l = convertMinor(r.lastMonth, r.currency, to, rates);
    const d = convertMinor(r.today, r.currency, to, rates);
    if (t === null || l === null || d === null) {
      out.unconverted++;
      continue;
    }
    out.thisMonth += t;
    out.lastMonth += l;
    out.today += d;
    out.bySource[r.source] += t;
  }
  return out;
}

/** Which income sources a role may see on Home. Money tiles stay behind the money areas. */
export function incomeSourcesFor(can: (area: "billing" | "pos") => boolean): IncomeSource[] {
  const out: IncomeSource[] = [];
  if (can("billing")) out.push("invoices", "donations");
  if (can("billing") || can("pos")) out.push("pos");
  return out;
}
