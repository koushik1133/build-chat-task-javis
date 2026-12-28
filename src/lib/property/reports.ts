import { query } from "@/lib/dsql";
import { arrears, type ArrearsRow } from "./rent";
import { addDays, daysBetween, type Ageing } from "./pure";
import { creditedSql } from "@/lib/money/credits";

/** Occupancy, arrears and revenue per unit between two days (end exclusive). */

export interface UnitReportRow {
  unit_id: string;
  unit_name: string;
  property_name: string;
  currency: string;
  nights: number;
  let_nights: number;
  stay_nights: number;
  occupancy_pct: number;
  rent_minor: number;
  stay_minor: number;
  revenue_minor: number;
}
export interface PropertyReport {
  from: string;
  to: string;
  units: UnitReportRow[];
  occupancy_pct: number;
  revenue: Array<{ currency: string; amount_minor: number }>;
  arrears: { rows: ArrearsRow[]; totals: Array<{ currency: string; ageing: Ageing; total_minor: number }> };
}

const overlap = (a: string, b: string, from: string, to: string): number => Math.max(0, daysBetween(a < from ? from : a, b > to ? to : b));

export async function propertyReport(dataId: string, from: string, to: string): Promise<PropertyReport> {
  const days = Math.max(1, daysBetween(from, to));
  const [units, leases, stays, rent, stayMoney, owed] = await Promise.all([
    query<{ id: string; name: string; property_name: string; currency: string }>(`SELECT u.id, u.name, p.name AS property_name, u.currency FROM prop_units u JOIN prop_properties p ON p.id = u.property_id AND p.user_id = u.user_id WHERE u.user_id = $1 AND u.status = 'active' AND p.status = 'active' ORDER BY p.name, u.name LIMIT 2000`, [dataId]),
    query<{ unit_id: string; s: string; e: string | null }>(`SELECT unit_id, start_date::text AS s, end_date::text AS e FROM prop_leases WHERE user_id = $1 AND status IN ('active', 'notice', 'ended') AND start_date < $3::date AND (end_date IS NULL OR end_date >= $2::date)`, [dataId, from, to]),
    query<{ unit_id: string; n: string }>(`SELECT n.unit_id, COUNT(*) AS n FROM prop_stay_nights n JOIN prop_stays s ON s.id = n.stay_id AND s.user_id = n.user_id WHERE n.user_id = $1 AND n.night >= $2::date AND n.night < $3::date AND s.status IN ('confirmed', 'checked_in', 'checked_out') GROUP BY n.unit_id`, [dataId, from, to]),
    query<{ unit_id: string; currency: string; amount: string }>(
      `SELECT ch.unit_id, ch.currency, SUM(i.total_minor - ${creditedSql("i")}) AS amount FROM prop_charges ch JOIN invoices i ON i.id = ch.invoice_id AND i.user_id = ch.user_id WHERE ch.user_id = $1 AND ch.due_date >= $2::date AND ch.due_date < $3::date AND ch.status = 'invoiced' AND i.status <> 'void' AND ch.kind IN ('rent', 'late_fee', 'utility', 'other') GROUP BY ch.unit_id, ch.currency`,
      [dataId, from, to]
    ),
    query<{ unit_id: string; currency: string; amount: string }>(
      `SELECT s.unit_id, s.currency, SUM(i.subtotal_minor - GREATEST(s.refund_minor, COALESCE((SELECT SUM(n.subtotal_minor) FROM credit_notes n WHERE n.invoice_id = i.id AND n.user_id = i.user_id AND n.status <> 'draft'), 0))) AS amount FROM prop_stays s JOIN invoices i ON i.id = s.invoice_id AND i.user_id = s.user_id WHERE s.user_id = $1 AND s.check_in >= $2::date AND s.check_in < $3::date AND s.status IN ('confirmed', 'checked_in', 'checked_out', 'no_show') AND i.status <> 'void' GROUP BY s.unit_id, s.currency`,
      [dataId, from, to]
    ),
    arrears(dataId),
  ]);
  const rows = units.map((u): UnitReportRow => {
    // Days let, counted once even where an old and a new lease touch.
    const letDays = new Set<string>();
    for (const l of leases) {
      if (l.unit_id !== u.id) continue;
      const start = l.s < from ? from : l.s;
      for (let i = 0, n = overlap(l.s, l.e ? addDays(l.e, 1) : to, from, to); i < n; i++) letDays.add(addDays(start, i));
    }
    const let_nights = letDays.size;
    const stay_nights = Number(stays.find((s) => s.unit_id === u.id)?.n ?? 0);
    const rent_minor = Number(rent.find((r) => r.unit_id === u.id && r.currency === u.currency)?.amount ?? 0);
    const stay_minor = Number(stayMoney.find((r) => r.unit_id === u.id && r.currency === u.currency)?.amount ?? 0);
    return { unit_id: u.id, unit_name: u.name, property_name: u.property_name, currency: u.currency, nights: days, let_nights, stay_nights, occupancy_pct: Math.round((Math.min(days, let_nights + stay_nights) / days) * 1000) / 10, rent_minor, stay_minor, revenue_minor: rent_minor + stay_minor };
  });
  const revenue = new Map<string, number>();
  for (const r of rows) revenue.set(r.currency, (revenue.get(r.currency) ?? 0) + r.revenue_minor);
  const used = rows.reduce((a, r) => a + Math.min(days, r.let_nights + r.stay_nights), 0);
  return { from, to, units: rows, occupancy_pct: rows.length ? Math.round((used / (rows.length * days)) * 1000) / 10 : 0, revenue: [...revenue].filter(([, a]) => a !== 0).map(([currency, amount_minor]) => ({ currency, amount_minor })), arrears: owed };
}
