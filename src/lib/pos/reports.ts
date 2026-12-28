import { query, queryOne } from "@/lib/dsql";
import { parseBreakdown } from "@/lib/money/tax";
import { expectedCash, type DrawerInputs } from "./cart";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";

/**
 * POS reporting: the drawer position of a session, X (mid-session) and Z
 * (closing) reports, and period summaries by tender, staff and hour.
 */

const n = (v: unknown): number => Number(v ?? 0) || 0;
const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

/** Statuses that count as revenue (a refunded sale still happened; its refund is reported separately). */
export const SOLD_STATUSES = ["completed", "refunded", "partially_refunded"] as const;

export interface SessionRowLite {
  id: string;
  user_id: string;
  register_id: string;
  status: string;
  opened_by: string | null;
  opened_at: string | Date;
  opening_float_minor: string | number;
  closed_by: string | null;
  closed_at: string | Date | null;
  counted_cash_minor: string | number | null;
  expected_cash_minor: string | number | null;
  variance_minor: string | number | null;
  notes: string | null;
}

/** Cash position of a session's drawer, straight from the rows. */
export async function sessionDrawer(dataId: string, session: Pick<SessionRowLite, "id" | "opening_float_minor">): Promise<DrawerInputs & { expected_cash_minor: number }> {
  const [cash, refunds, moves] = await Promise.all([
    queryOne<{ total: string | number | null }>(
      `SELECT COALESCE(SUM(p.amount_minor), 0) AS total
         FROM pos_payments p JOIN pos_sales s ON s.id = p.sale_id AND s.user_id = p.user_id
        WHERE p.user_id = $1 AND s.session_id = $2 AND p.method = 'cash' AND s.status = ANY($3)`,
      [dataId, session.id, [...SOLD_STATUSES]]
    ),
    queryOne<{ total: string | number | null }>(`SELECT COALESCE(SUM(cash_minor), 0) AS total FROM pos_refunds WHERE user_id = $1 AND session_id = $2`, [dataId, session.id]),
    query<{ kind: string; total: string | number }>(`SELECT kind, COALESCE(SUM(amount_minor), 0) AS total FROM pos_cash_movements WHERE user_id = $1 AND session_id = $2 GROUP BY kind`, [dataId, session.id]),
  ]);
  const byKind = new Map(moves.map((m) => [m.kind, n(m.total)]));
  const d: DrawerInputs = {
    opening_float_minor: n(session.opening_float_minor),
    cash_sales_minor: n(cash?.total),
    cash_refunds_minor: n(refunds?.total),
    pay_ins_minor: byKind.get("pay_in") ?? 0,
    pay_outs_minor: byKind.get("pay_out") ?? 0,
    drops_minor: byKind.get("drop") ?? 0,
  };
  return { ...d, expected_cash_minor: expectedCash(d) };
}

export interface TenderLine {
  method: string;
  count: number;
  amount_minor: number;
  refunded_minor: number;
  net_minor: number;
}

export interface SessionReport {
  kind: "x" | "z";
  generated_at: string;
  currency: string;
  session: {
    id: string;
    register_id: string;
    register_name: string;
    status: string;
    opened_at: string;
    closed_at: string | null;
    opening_float_minor: number;
    counted_cash_minor: number | null;
    expected_cash_minor: number;
    variance_minor: number | null;
    notes: string | null;
  };
  sales: { count: number; gross_minor: number; subtotal_minor: number; discount_minor: number; tax_minor: number; tip_minor: number; rounding_minor: number; voided_count: number; voided_minor: number };
  refunds: { count: number; amount_minor: number; tax_minor: number; cash_minor: number };
  net_minor: number;
  tenders: TenderLine[];
  tax: Array<{ name: string; rate_bp: number; taxable_minor: number; tax_minor: number }>;
  staff: Array<{ staff_id: string | null; name: string; count: number; total_minor: number }>;
  cash: DrawerInputs & { expected_cash_minor: number };
  movements: Array<{ id: string; kind: string; amount_minor: number; reason: string | null; created_at: string }>;
}

interface SaleAgg {
  status: string;
  staff_id: string | null;
  subtotal_minor: string | number;
  discount_minor: string | number;
  tax_minor: string | number;
  tip_minor: string | number;
  rounding_minor: string | number;
  total_minor: string | number;
  tax_breakdown: string | null;
}

/** Build the X/Z report for a session. A closed session reports its stored count and variance. */
export async function buildSessionReport(dataId: string, session: SessionRowLite, kind: "x" | "z"): Promise<SessionReport> {
  const [register, sales, payments, refunds, movements, cash] = await Promise.all([
    queryOne<{ name: string; currency: string }>(`SELECT name, currency FROM pos_registers WHERE id = $1 AND user_id = $2`, [session.register_id, dataId]),
    query<SaleAgg>(
      `SELECT status, staff_id, subtotal_minor, discount_minor, tax_minor, tip_minor, rounding_minor, total_minor, tax_breakdown
         FROM pos_sales WHERE user_id = $1 AND session_id = $2 AND status <> 'parked' AND status <> 'processing' ORDER BY created_at ASC LIMIT 5000`,
      [dataId, session.id]
    ),
    query<{ method: string; cnt: string | number; total: string | number }>(
      `SELECT p.method, COUNT(*) AS cnt, COALESCE(SUM(p.amount_minor), 0) AS total
         FROM pos_payments p JOIN pos_sales s ON s.id = p.sale_id AND s.user_id = p.user_id
        WHERE p.user_id = $1 AND s.session_id = $2 AND s.status = ANY($3) GROUP BY p.method`,
      [dataId, session.id, [...SOLD_STATUSES]]
    ),
    query<{ amount_minor: string | number; tax_minor: string | number; cash_minor: string | number; tenders: string | null }>(
      `SELECT amount_minor, tax_minor, cash_minor, tenders FROM pos_refunds WHERE user_id = $1 AND session_id = $2 ORDER BY created_at ASC LIMIT 5000`,
      [dataId, session.id]
    ),
    query<{ id: string; kind: string; amount_minor: string | number; reason: string | null; created_at: string | Date }>(
      `SELECT id, kind, amount_minor, reason, created_at FROM pos_cash_movements WHERE user_id = $1 AND session_id = $2 ORDER BY created_at ASC LIMIT 1000`,
      [dataId, session.id]
    ),
    sessionDrawer(dataId, session),
  ]);

  const agg = { count: 0, gross_minor: 0, subtotal_minor: 0, discount_minor: 0, tax_minor: 0, tip_minor: 0, rounding_minor: 0, voided_count: 0, voided_minor: 0 };
  const tax = new Map<string, { name: string; rate_bp: number; taxable_minor: number; tax_minor: number }>();
  const staff = new Map<string, { staff_id: string | null; count: number; total_minor: number }>();
  for (const s of sales) {
    if (s.status === "voided") {
      agg.voided_count += 1;
      agg.voided_minor += n(s.total_minor);
      continue;
    }
    agg.count += 1;
    agg.gross_minor += n(s.total_minor);
    agg.subtotal_minor += n(s.subtotal_minor);
    agg.discount_minor += n(s.discount_minor);
    agg.tax_minor += n(s.tax_minor);
    agg.tip_minor += n(s.tip_minor);
    agg.rounding_minor += n(s.rounding_minor);
    for (const b of parseBreakdown(s.tax_breakdown)) {
      const key = `${b.name}:${b.rate_bp}`;
      const t = tax.get(key) ?? { name: b.name, rate_bp: b.rate_bp, taxable_minor: 0, tax_minor: 0 };
      t.taxable_minor += b.taxable_minor;
      t.tax_minor += b.tax_minor;
      tax.set(key, t);
    }
    const key = s.staff_id ?? "";
    const st = staff.get(key) ?? { staff_id: s.staff_id, count: 0, total_minor: 0 };
    st.count += 1;
    st.total_minor += n(s.total_minor);
    staff.set(key, st);
  }

  const refundedByMethod = new Map<string, number>();
  const refundAgg = { count: 0, amount_minor: 0, tax_minor: 0, cash_minor: 0 };
  for (const r of refunds) {
    refundAgg.count += 1;
    refundAgg.amount_minor += n(r.amount_minor);
    refundAgg.tax_minor += n(r.tax_minor);
    refundAgg.cash_minor += n(r.cash_minor);
    for (const t of parseTenders(r.tenders)) refundedByMethod.set(t.method, (refundedByMethod.get(t.method) ?? 0) + t.amount_minor);
  }
  const methods = new Set<string>([...payments.map((p) => p.method), ...refundedByMethod.keys()]);
  const tenders: TenderLine[] = [...methods].sort().map((m) => {
    const p = payments.find((x) => x.method === m);
    const amount = n(p?.total);
    const back = refundedByMethod.get(m) ?? 0;
    return { method: m, count: n(p?.cnt), amount_minor: amount, refunded_minor: back, net_minor: amount - back };
  });

  const ids = [...staff.values()].map((s) => s.staff_id).filter((x): x is string => Boolean(x));
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const rows = await query<{ id: string; display_name: string }>(`SELECT id, display_name FROM staff_profiles WHERE user_id = $1 AND id = ANY($2)`, [dataId, ids]).catch(() => []);
    for (const r of rows) names.set(r.id, r.display_name);
  }

  const closed = session.status === "closed";
  return {
    kind,
    generated_at: new Date().toISOString(),
    currency: register?.currency ?? (await getWorkspaceCurrency(dataId)),
    session: {
      id: session.id,
      register_id: session.register_id,
      register_name: register?.name ?? "Register",
      status: session.status,
      opened_at: iso(session.opened_at) ?? "",
      closed_at: iso(session.closed_at),
      opening_float_minor: n(session.opening_float_minor),
      counted_cash_minor: session.counted_cash_minor === null || session.counted_cash_minor === undefined ? null : n(session.counted_cash_minor),
      expected_cash_minor: closed && session.expected_cash_minor !== null ? n(session.expected_cash_minor) : cash.expected_cash_minor,
      variance_minor: session.variance_minor === null || session.variance_minor === undefined ? null : n(session.variance_minor),
      notes: session.notes,
    },
    sales: agg,
    refunds: refundAgg,
    net_minor: agg.gross_minor - refundAgg.amount_minor,
    tenders,
    tax: [...tax.values()].sort((a, b) => a.rate_bp - b.rate_bp || a.name.localeCompare(b.name)),
    staff: [...staff.values()].map((s) => ({ ...s, name: s.staff_id ? (names.get(s.staff_id) ?? "Staff") : "Unassigned" })).sort((a, b) => b.total_minor - a.total_minor),
    cash,
    movements: movements.map((m) => ({ id: m.id, kind: m.kind, amount_minor: n(m.amount_minor), reason: m.reason, created_at: iso(m.created_at) ?? "" })),
  };
}

export function parseTenders(raw: string | null | undefined): Array<{ payment_id: string; method: string; amount_minor: number; ref: string | null }> {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object")
      .map((x) => ({ payment_id: String(x.payment_id ?? ""), method: String(x.method ?? "cash"), amount_minor: n(x.amount_minor), ref: typeof x.ref === "string" ? x.ref : null }));
  } catch {
    return [];
  }
}

/* ── period summary ──────────────────────────────────────────────────────── */

export interface SalesSummary {
  from: string;
  to: string;
  currency: string | null;
  count: number;
  gross_minor: number;
  tax_minor: number;
  discount_minor: number;
  tip_minor: number;
  refunded_minor: number;
  net_minor: number;
  average_minor: number;
  by_tender: Array<{ method: string; count: number; amount_minor: number }>;
  by_staff: Array<{ staff_id: string | null; name: string; count: number; total_minor: number }>;
  by_hour: Array<{ hour: number; count: number; total_minor: number }>;
}

const TZ_RE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;

/** Sales in [from, to) by tender, staff and hour of day (in `timezone`, default UTC). */
export async function salesSummary(dataId: string, opts: { from: Date; to: Date; registerId?: string | null; timezone?: string | null }): Promise<SalesSummary> {
  const tz = opts.timezone && TZ_RE.test(opts.timezone) ? opts.timezone : "UTC";
  const params: unknown[] = [dataId, opts.from.toISOString(), opts.to.toISOString(), [...SOLD_STATUSES]];
  let where = `s.user_id = $1 AND s.completed_at >= $2 AND s.completed_at < $3 AND s.status = ANY($4)`;
  if (opts.registerId) {
    params.push(opts.registerId);
    where += ` AND s.register_id = $${params.length}`;
  }
  const [tot, tender, staff, hours] = await Promise.all([
    queryOne<{ cnt: string | number; gross: string | number; tax: string | number; disc: string | number; tip: string | number; refunded: string | number; currency: string | null }>(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(s.total_minor), 0) AS gross, COALESCE(SUM(s.tax_minor), 0) AS tax, COALESCE(SUM(s.discount_minor), 0) AS disc,
              COALESCE(SUM(s.tip_minor), 0) AS tip, COALESCE(SUM(s.refunded_minor), 0) AS refunded, MAX(s.currency) AS currency
         FROM pos_sales s WHERE ${where}`,
      params
    ),
    query<{ method: string; cnt: string | number; total: string | number }>(
      `SELECT p.method, COUNT(*) AS cnt, COALESCE(SUM(p.amount_minor), 0) AS total
         FROM pos_payments p JOIN pos_sales s ON s.id = p.sale_id AND s.user_id = p.user_id WHERE ${where} GROUP BY p.method ORDER BY total DESC`,
      params
    ),
    query<{ staff_id: string | null; name: string | null; cnt: string | number; total: string | number }>(
      `SELECT s.staff_id, MAX(sp.display_name) AS name, COUNT(*) AS cnt, COALESCE(SUM(s.total_minor), 0) AS total
         FROM pos_sales s LEFT JOIN staff_profiles sp ON sp.id = s.staff_id AND sp.user_id = s.user_id WHERE ${where} GROUP BY s.staff_id ORDER BY total DESC LIMIT 200`,
      params
    ),
    query<{ hour: string | number; cnt: string | number; total: string | number }>(
      `SELECT EXTRACT(HOUR FROM (s.completed_at AT TIME ZONE $${params.length + 1})) AS hour, COUNT(*) AS cnt, COALESCE(SUM(s.total_minor), 0) AS total
         FROM pos_sales s WHERE ${where} GROUP BY 1 ORDER BY 1`,
      [...params, tz]
    ),
  ]);
  const count = n(tot?.cnt);
  const gross = n(tot?.gross);
  const refunded = n(tot?.refunded);
  return {
    from: opts.from.toISOString(),
    to: opts.to.toISOString(),
    currency: tot?.currency ?? null,
    count,
    gross_minor: gross,
    tax_minor: n(tot?.tax),
    discount_minor: n(tot?.disc),
    tip_minor: n(tot?.tip),
    refunded_minor: refunded,
    net_minor: gross - refunded,
    average_minor: count > 0 ? Math.round(gross / count) : 0,
    by_tender: tender.map((t) => ({ method: t.method, count: n(t.cnt), amount_minor: n(t.total) })),
    by_staff: staff.map((s) => ({ staff_id: s.staff_id, name: s.staff_id ? (s.name ?? "Staff") : "Unassigned", count: n(s.cnt), total_minor: n(s.total) })),
    by_hour: hours.map((h) => ({ hour: n(h.hour), count: n(h.cnt), total_minor: n(h.total) })),
  };
}
