import { query } from "@/lib/dsql";
import { parseBreakdown, type TaxBreakdownRow } from "@/lib/money/tax";
import { indiaStateCode } from "./place-of-supply";
import { normalizeCountry, type TaxProfile } from "./regimes";
import type { RDoc } from "./reports";
import { gstinState } from "./validators";

/**
 * Till sales as tax documents. A POS sale has no invoice, so each completed sale is an outward document of its own
 * and each till refund a credit note dated when the money went back. A voided sale never happened (like a void invoice).
 */

export interface PosTaxLine {
  product_id: string | null;
  name: string;
  qty: number;
  net_minor: number;
  tax_minor: number;
  tax_rate_bp: number;
  rate_ids: string[];
}
export interface PosRefundPart { line: number; qty: number; amount_minor: number }

const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = (v: string | Date): string => (v instanceof Date ? v.toISOString() : String(v));

function parseArray(raw: string | null): Array<Record<string, unknown>> {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object") : [];
  } catch {
    return [];
  }
}

export function parsePosTaxLines(raw: string | null): PosTaxLine[] {
  return parseArray(raw).map((x) => ({
    product_id: typeof x.product_id === "string" ? x.product_id : null,
    name: String(x.name ?? "Item"),
    qty: num(x.qty),
    net_minor: num(x.net_minor),
    tax_minor: num(x.tax_minor),
    tax_rate_bp: num(x.tax_rate_bp),
    rate_ids: [typeof x.tax_rate_id === "string" ? x.tax_rate_id : null, ...(Array.isArray(x.tax_rate_ids) ? x.tax_rate_ids : [])].filter((t): t is string => typeof t === "string"),
  }));
}

export function parsePosRefundParts(raw: string | null): PosRefundPart[] {
  return parseArray(raw).map((x) => ({ line: num(x.line), qty: num(x.qty), amount_minor: num(x.amount_minor) }));
}

/** The sale's breakdown rows that apply to one line (by catalogue rate, else by its basis points, a split GST rate counting as two halves). */
function rowsFor(line: PosTaxLine | undefined, rows: readonly TaxBreakdownRow[]): TaxBreakdownRow[] {
  if (!line) return [...rows];
  if (line.tax_minor === 0) return [];
  const byId = rows.filter((r) => r.rate_id !== null && line.rate_ids.includes(r.rate_id));
  if (byId.length > 0) return byId;
  const byRate = rows.filter((r) => r.rate_bp === line.tax_rate_bp || r.rate_bp * 2 === line.tax_rate_bp);
  return byRate.length > 0 ? byRate : [...rows];
}

/**
 * Pure: the tax breakdown of a refund. Each refunded line's tax is shared over the rates that line carried, in
 * proportion to their rates; the last rate takes the rounding so the rows always sum to `taxMinor`.
 */
export function refundBreakdown(rows: readonly TaxBreakdownRow[], lines: readonly PosTaxLine[], parts: readonly PosRefundPart[], taxMinor: number): TaxBreakdownRow[] {
  const out = new Map<TaxBreakdownRow, { taxable: number; tax: number }>();
  const weight = parts.reduce((s, p) => s + p.amount_minor * ratio(lines[p.line]), 0);
  let left = taxMinor;
  const live = parts.filter((p) => ratio(lines[p.line]) > 0);
  live.forEach((p, i) => {
    const share = i === live.length - 1 ? left : weight > 0 ? Math.round((taxMinor * p.amount_minor * ratio(lines[p.line])) / weight) : 0;
    left -= share;
    const apply = rowsFor(lines[p.line], rows);
    const rates = apply.reduce((s, r) => s + r.rate_bp, 0);
    let rest = share;
    apply.forEach((r, j) => {
      const t = j === apply.length - 1 ? rest : rates > 0 ? Math.round((share * r.rate_bp) / rates) : 0;
      rest -= t;
      const cur = out.get(r) ?? { taxable: 0, tax: 0 };
      cur.taxable += p.amount_minor - share;
      cur.tax += t;
      out.set(r, cur);
    });
  });
  return [...out].map(([r, v]) => ({ ...r, taxable_minor: v.taxable, tax_minor: v.tax }));
}

/** Tax share of a line's total (0 for untaxed lines; 1 when the line is unknown, so its tax is never dropped). */
function ratio(line: PosTaxLine | undefined): number {
  if (!line) return 1;
  const total = line.net_minor + line.tax_minor;
  return total > 0 ? line.tax_minor / total : 0;
}

interface SaleRow {
  id: string; number: string | null; at: string | Date; currency: string; tax_minor: string | number; total_minor: string | number; tip_minor: string | number; rounding_minor: string | number;
  tax_breakdown: string | null; items: string | null; c_id: string | null; c_name: string | null; c_tax: string | null; c_type: string | null;
}
interface RefundRow extends SaleRow { r_id: string; r_at: string | Date; r_amount: string | number; r_tax: string | number; r_items: string | null }

/** Where a till supply takes place: the seller's own state (goods change hands over the counter). */
export function posPlaceOfSupply(profile: TaxProfile | null): string | null {
  const raw = profile?.state_province?.trim() ?? "";
  if (profile?.regime === "india_gst") return gstinState(profile.registration_number) ?? indiaStateCode(raw);
  return raw.toUpperCase().replace(/^US-/, "") || null;
}

export async function loadPosDocs(dataId: string, start: string, end: string, profile: TaxProfile | null): Promise<{ sales: RDoc[]; refunds: RDoc[] }> {
  const cols = `s.id, s.number, s.currency, s.tax_minor, s.total_minor, s.tip_minor, s.rounding_minor, s.tax_breakdown, s.items, COALESCE(s.completed_at, s.created_at) AS at,
    c.id AS c_id, c.full_name AS c_name, c.tax_number AS c_tax, c.tax_registration_type AS c_type`;
  const join = `LEFT JOIN crm_contacts c ON c.id = s.contact_id AND c.user_id = s.user_id`;
  const sales = await query<SaleRow>(
    `SELECT ${cols} FROM pos_sales s ${join} WHERE s.user_id = $1 AND s.status IN ('completed', 'refunded', 'partially_refunded') AND COALESCE(s.completed_at, s.created_at) BETWEEN $2 AND $3
      ORDER BY COALESCE(s.completed_at, s.created_at) ASC, s.id ASC LIMIT 20000`,
    [dataId, start, end]
  );
  const refunds = await query<RefundRow>(
    `SELECT ${cols}, r.id AS r_id, r.created_at AS r_at, r.amount_minor AS r_amount, r.tax_minor AS r_tax, r.items AS r_items
       FROM pos_refunds r JOIN pos_sales s ON s.id = r.sale_id AND s.user_id = r.user_id ${join} WHERE r.user_id = $1 AND s.status <> 'voided' AND r.created_at BETWEEN $2 AND $3 ORDER BY r.created_at ASC, r.id ASC LIMIT 20000`,
    [dataId, start, end]
  );
  const linesOf = new Map<string, PosTaxLine[]>();
  for (const r of [...sales, ...refunds]) if (!linesOf.has(r.id)) linesOf.set(r.id, parsePosTaxLines(r.items));
  const ids = new Set([...linesOf.values()].flat().map((l) => l.product_id).filter((x): x is string => Boolean(x)));
  const hsn = new Map<string, string>();
  if (ids.size > 0) {
    const rows = await query<{ id: string; hsn_sac_code: string | null }>(`SELECT id, hsn_sac_code FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND hsn_sac_code IS NOT NULL`, [dataId, [...ids].slice(0, 5000)]).catch(() => []);
    for (const r of rows) if (r.hsn_sac_code) hsn.set(r.id, r.hsn_sac_code);
  }
  const place = posPlaceOfSupply(profile);
  const country = normalizeCountry(profile?.country);
  const base = (r: SaleRow) => ({
    currency: r.currency, place_of_supply: place, reverse_charge: false,
    contact: { id: r.c_id, name: r.c_name, tax_number: r.c_tax, type: r.c_type, country, state: place },
  });
  return {
    sales: sales.map((r): RDoc => {
      // Tips and cash rounding are not part of the taxable supply.
      const total = num(r.total_minor) - num(r.tip_minor) - num(r.rounding_minor);
      const tax = num(r.tax_minor);
      return {
        ...base(r), id: r.id, number: r.number ?? r.id.slice(0, 8), kind: "invoice", date: iso(r.at), subtotal_minor: total - tax, tax_minor: tax, total_minor: total, breakdown: parseBreakdown(r.tax_breakdown),
        items: (linesOf.get(r.id) ?? []).map((l) => ({ description: l.name, qty: l.qty, net_minor: l.net_minor, hsn_sac: l.product_id ? hsn.get(l.product_id) ?? null : null })),
      };
    }),
    refunds: refunds.map((r): RDoc => {
      const tax = num(r.r_tax);
      const lines = linesOf.get(r.id) ?? [];
      const parts = parsePosRefundParts(r.r_items);
      // A full refund also hands back the tip and cash rounding, which were never a supply.
      const amount = parts.length > 0 ? parts.reduce((s, p) => s + p.amount_minor, 0) : num(r.r_amount);
      return {
        ...base(r), id: r.r_id, number: `${r.number ?? r.id.slice(0, 8)}-R`, kind: "credit_note", date: iso(r.r_at), subtotal_minor: amount - tax, tax_minor: tax, total_minor: amount,
        breakdown: refundBreakdown(parseBreakdown(r.tax_breakdown), lines, parts, tax),
        items: parts.map((p) => {
          const l = lines[p.line];
          return { description: l?.name ?? "Refund", qty: p.qty, net_minor: Math.round(p.amount_minor * (1 - ratio(l))), hsn_sac: l?.product_id ? hsn.get(l.product_id) ?? null : null };
        }),
      };
    }),
  };
}
