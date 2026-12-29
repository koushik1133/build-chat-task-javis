import { randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { isUndefinedColumn, query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import { recordAudit } from "@/lib/audit";
import { adjustStock, isInsufficientStock, receiveOnce, resolveLocation } from "@/lib/inventory/stock";
import { getProductsByIds, type ProductDTO } from "@/lib/inventory/products";
import { getLocation } from "@/lib/inventory/locations";
import { ledgerHints } from "@/lib/manufacturing/ledger-hooks";
import { consumeLots } from "@/lib/manufacturing/lots";
import { listTaxRates } from "@/lib/money/tax-rates";
import { getBillingSettings } from "@/lib/money/settings";
import type { LineItem } from "@/lib/money/items";
import { parseBreakdown, type TaxBreakdownRow, type TaxRateLike } from "@/lib/money/tax";
import { getProvider } from "@/lib/payments";
import { capabilities } from "@/lib/payments/resolve";
import { notifyTeam } from "@/lib/payments/notify";
import type { ReplacementCard } from "@/lib/engagement/giftcards";
import { insertOrder } from "@/lib/storefront/orders";
import { deleteIssuedCard, issueTillGiftCards, mailTillGiftCards, planGiftCards, type TillGiftCard } from "./giftcards";
import { tableExists } from "@/lib/table-exists";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import {
  allocateRefund,
  approvalsNeeded,
  priceCart,
  refundAmounts,
  settleTenders,
  TENDER_METHODS,
  type ApprovalReason,
  type CartLine,
  type CartTotals,
  type ExtraDiscount,
  type PricedLine,
  type SettledPayment,
} from "./cart";
import { PinError, requireManager, resolveStaffToken, type PosStaff } from "./pins";
import { getRegister, PosError, posAvailable, type RegisterDTO } from "./registers";
import { currentSession } from "./sessions";

/**
 * POS sales.
 *
 * A completed sale is one `pos_sales` row linked to an `orders` row with
 * channel 'pos' (already fulfilled), its tenders in `pos_payments`, and the
 * stock consumed at the register's location. Completion is idempotent on
 * `client_uuid` (unique per workspace): the row is claimed in `processing`
 * first, every side effect is undone if a later step fails, and a replay of
 * the same uuid returns the stored sale.
 */

export type SaleStatus = "parked" | "processing" | "completed" | "voided" | "refunded" | "partially_refunded";
export const SALE_STATUSES = ["parked", "completed", "voided", "refunded", "partially_refunded"] as const;

export interface SaleLine extends PricedLine {
  /** Units actually taken out of stock (less than qty when an oversell was allowed). */
  stock_consumed: number;
  location_id: string | null;
  refunded_qty: number;
  /** A gift card line: selling it issued a card (see giftcards.ts). Such a sale cannot be voided or refunded here. */
  gift_card?: boolean;
  /** Kit lines: the component units taken out of stock for the whole line (the kit itself holds no stock). */
  kit?: Array<{ product_id: string; qty: number }>;
}

export interface SaleDiscounts {
  cart_discount: { type: "percent" | "amount"; value: number } | null;
  vouchers: Array<{ code: string; amount_minor: number }>;
  points: { points: number; value_minor: number } | null;
  earned_points: number;
  /** What the points were earned against (the total less gift cards), so a refund takes back its true share. */
  earn_base_minor?: number;
  approved_by: string | null;
}

export interface PaymentDTO {
  id: string;
  method: string;
  amount_minor: number;
  tendered_minor: number | null;
  change_minor: number;
  refunded_minor: number;
  provider: string | null;
  provider_ref: string | null;
  status: string;
  created_at: string;
}

export interface RefundDTO {
  id: string;
  amount_minor: number;
  tax_minor: number;
  cash_minor: number;
  restock: boolean;
  reason: string | null;
  items: Array<{ line: number; qty: number; amount_minor: number; restocked: number }>;
  /** `returned` is false when the app has not managed to put the money back on the gift card or card (see refundSale). */
  tenders: Array<{ payment_id: string; method: string; amount_minor: number; ref: string | null; returned: boolean }>;
  created_at: string;
}

/** A refund line as stored. `stock` is what still has to go back on the shelf; it is taken off when that is done. */
type StoredRefundItem = RefundDTO["items"][number] & { stock?: { units: number; moves: Array<{ product_id: string; qty: number; location_id: string | null }> } };
const withoutStock = ({ line, qty, amount_minor, restocked }: StoredRefundItem): RefundDTO["items"][number] => ({ line, qty, amount_minor, restocked });
type StoredTender = Omit<RefundDTO["tenders"][number], "returned">;

/** Money the app gives back by itself, which leaves a reference. Cash and the external terminal are done by the cashier. */
const RETURNED_BY_APP: ReadonlySet<string> = new Set(["gift_card", "store_credit", "card"]);
const isReturned = (t: StoredTender): boolean => !RETURNED_BY_APP.has(t.method) || t.ref !== null;

export interface SaleDTO {
  id: string;
  register_id: string;
  session_id: string | null;
  number: string | null;
  order_id: string | null;
  contact_id: string | null;
  staff_id: string | null;
  status: SaleStatus;
  items: SaleLine[];
  discounts: SaleDiscounts | null;
  tax_breakdown: TaxBreakdownRow[];
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  tip_minor: number;
  rounding_minor: number;
  total_minor: number;
  refunded_minor: number;
  change_minor: number;
  currency: string;
  client_uuid: string;
  note: string | null;
  created_at: string;
  completed_at: string | null;
  voided_at: string | null;
  payments: PaymentDTO[];
  refunds: RefundDTO[];
}

interface SaleRow {
  id: string;
  user_id: string;
  register_id: string;
  session_id: string | null;
  number: string | null;
  order_id: string | null;
  contact_id: string | null;
  staff_id: string | null;
  status: SaleStatus;
  items: string | null;
  cart: string | null;
  discounts: string | null;
  tax_breakdown: string | null;
  subtotal_minor: string | number;
  discount_minor: string | number;
  tax_minor: string | number;
  tip_minor: string | number;
  rounding_minor: string | number;
  total_minor: string | number;
  refunded_minor: string | number;
  currency: string;
  client_uuid: string;
  note: string | null;
  created_by: string | null;
  created_at: string | Date;
  completed_at: string | Date | null;
  voided_at: string | Date | null;
}

const COLS =
  "id, user_id, register_id, session_id, number, order_id, contact_id, staff_id, status, items, cart, discounts, tax_breakdown, subtotal_minor, discount_minor, tax_minor, tip_minor, rounding_minor, total_minor, refunded_minor, currency, client_uuid, note, created_by, created_at, completed_at, voided_at";

const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseSaleLines(raw: string | null | undefined): SaleLine[] {
  const v = parseJson<unknown>(raw, []);
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object")
    .map((x) => ({
      product_id: typeof x.product_id === "string" ? x.product_id : null,
      name: String(x.name ?? "Item"),
      qty: Number(x.qty ?? 0),
      unit_minor: Number(x.unit_minor ?? 0),
      list_unit_minor: Number(x.list_unit_minor ?? x.unit_minor ?? 0),
      overridden: x.overridden === true,
      gross_minor: Number(x.gross_minor ?? 0),
      line_discount_minor: Number(x.line_discount_minor ?? 0),
      cart_discount_minor: Number(x.cart_discount_minor ?? 0),
      extra_discount_minor: Number(x.extra_discount_minor ?? 0),
      net_minor: Number(x.net_minor ?? 0),
      tax_minor: Number(x.tax_minor ?? 0),
      total_minor: Number(x.total_minor ?? 0),
      tax_rate_bp: Number(x.tax_rate_bp ?? 0),
      tax_rate_id: typeof x.tax_rate_id === "string" ? x.tax_rate_id : null,
      tax_rate_ids: Array.isArray(x.tax_rate_ids) ? x.tax_rate_ids.filter((t): t is string => typeof t === "string") : null,
      note: typeof x.note === "string" ? x.note : null,
      stock_consumed: Number(x.stock_consumed ?? 0),
      location_id: typeof x.location_id === "string" ? x.location_id : null,
      refunded_qty: Number(x.refunded_qty ?? 0),
      ...(x.gift_card === true ? { gift_card: true } : {}),
      ...(Array.isArray(x.kit)
        ? { kit: x.kit.filter((k): k is { product_id: string; qty: number } => Boolean(k) && typeof k === "object" && typeof (k as { product_id?: unknown }).product_id === "string" && Number((k as { qty?: unknown }).qty) > 0) }
        : {}),
    }));
}

function toSaleDTO(r: SaleRow, payments: PaymentDTO[] = [], refunds: RefundDTO[] = []): SaleDTO {
  return {
    id: r.id,
    register_id: r.register_id,
    session_id: r.session_id,
    number: r.number,
    order_id: r.order_id,
    contact_id: r.contact_id,
    staff_id: r.staff_id,
    status: r.status,
    items: parseSaleLines(r.items),
    discounts: parseJson<SaleDiscounts | null>(r.discounts, null),
    tax_breakdown: parseBreakdown(r.tax_breakdown),
    subtotal_minor: Number(r.subtotal_minor),
    discount_minor: Number(r.discount_minor),
    tax_minor: Number(r.tax_minor),
    tip_minor: Number(r.tip_minor),
    rounding_minor: Number(r.rounding_minor),
    total_minor: Number(r.total_minor),
    refunded_minor: Number(r.refunded_minor),
    change_minor: payments.reduce((s, p) => s + p.change_minor, 0),
    currency: r.currency,
    client_uuid: r.client_uuid,
    note: r.note,
    created_at: iso(r.created_at) ?? "",
    completed_at: iso(r.completed_at),
    voided_at: iso(r.voided_at),
    payments,
    refunds,
  };
}

/* ── input ───────────────────────────────────────────────────────────────── */

const DiscountSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("percent"), value: z.number().min(0).max(100) }).strict(),
  z.object({ type: z.literal("amount"), value: z.number().int().min(0).max(1_000_000_000_000) }).strict(),
]);

export const SaleLineInputSchema = z
  .object({
    /** Catalogue line: price and tax come from the product. */
    product_id: z.string().min(1).max(100).optional(),
    /** Open (custom) line: needs a name and a price. */
    name: z.string().trim().min(1).max(200).optional(),
    unit_minor: z.number().int().min(0).max(1_000_000_000_000).optional(),
    tax_rate_bp: z.number().int().min(0).max(10_000).optional(),
    qty: z.number().int().min(1).max(100_000),
    /** Price override for a catalogue line (needs a manager). */
    override_minor: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
    discount: DiscountSchema.nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const ApprovalSchema = z.object({ staff_id: z.string().min(1).max(100), pin: z.string().min(4).max(6) }).strict();

const TenderSchema = z
  .object({
    method: z.enum(TENDER_METHODS),
    amount_minor: z.number().int().positive().max(1_000_000_000_000),
    code: z.string().trim().max(40).optional(),
    reference: z.string().trim().max(120).optional(),
  })
  .strict();

const CartFields = {
  register_id: z.string().min(1).max(100),
  lines: z.array(SaleLineInputSchema).min(1).max(200),
  cart_discount: DiscountSchema.nullable().optional(),
  tip_minor: z.number().int().min(0).max(1_000_000_000_000).optional(),
  contact_id: z.string().max(100).nullable().optional(),
  voucher_codes: z.array(z.string().trim().min(1).max(40)).max(5).optional(),
  loyalty_points: z.number().int().min(0).max(10_000_000).optional(),
  note: z.string().trim().max(1000).nullable().optional(),
};

export const QuoteSchema = z.object(CartFields).strict();
export type QuoteInput = z.infer<typeof QuoteSchema>;

export const CompleteSaleSchema = z
  .object({
    ...CartFields,
    client_uuid: z.guid(),
    parked_sale_id: z.string().max(100).optional(),
    tenders: z.array(TenderSchema).max(30),
    staff_token: z.string().max(300).optional(),
    approval: ApprovalSchema.optional(),
    /** When the sale was rung up on the device (offline queue); ignored when implausible. */
    offline_at: Timestamp.optional(),
    /** Where to email the code of a gift card sold on this sale (default: the attached customer's email). */
    gift_card_email: z.string().trim().toLowerCase().email().max(320).optional(),
  })
  .strict();
export type CompleteSaleInput = z.infer<typeof CompleteSaleSchema>;

export const ParkSaleSchema = z.object({ ...CartFields, client_uuid: z.guid().optional(), staff_token: z.string().max(300).optional(), label: z.string().trim().max(120).optional() }).strict();
export type ParkSaleInput = z.infer<typeof ParkSaleSchema>;

export const VoidSaleSchema = z.object({ reason: z.string().trim().max(500).optional(), staff_token: z.string().max(300).optional(), approval: ApprovalSchema.optional() }).strict();
export const RefundSaleSchema = z
  .object({
    /** Made by the client, one per refund: sent again (lost answer, money that could not be returned) it continues the same refund. */
    refund_id: z.guid().optional(),
    /** Lines to refund; omit to refund everything still refundable. */
    lines: z.array(z.object({ line: z.number().int().min(0).max(199), qty: z.number().int().min(1).max(100_000) }).strict()).min(1).max(200).optional(),
    restock: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
    staff_token: z.string().max(300).optional(),
    approval: ApprovalSchema.optional(),
  })
  .strict();

export interface PosActor {
  userId: string | null;
  role?: string | null;
  /** Trusted client ip, for the gift-card brute-force limiter. */
  ip?: string | null;
}

/* ── pricing ─────────────────────────────────────────────────────────────── */

interface ContactLite {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
}

async function loadContact(dataId: string, id: string | null | undefined): Promise<ContactLite | null> {
  if (!id) return null;
  const c = await queryOne<ContactLite>(`SELECT id, full_name, email, phone FROM crm_contacts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [id, dataId]);
  if (!c) throw new PosError(400, "invalid_contact", "Customer not found");
  return c;
}

type DiscountResult = Awaited<ReturnType<typeof import("@/lib/engagement/discounts").applyDiscounts>>;

export interface PricedSale {
  totals: CartTotals;
  products: Map<string, ProductDTO>;
  discount: DiscountResult | null;
  approvals: ApprovalReason[];
  contact: ContactLite | null;
}

/** Catalogue tax context: rates, rounding preference and (when the org has a tax profile) regime rates at the register's location. */
async function taxContext(dataId: string, register: RegisterDTO, lines: CartLine[], contactId: string | null): Promise<{ lines: CartLine[]; rates: TaxRateLike[]; rounding: "per_line" | "per_total" }> {
  const [catalogue, settings] = await Promise.all([listTaxRates(dataId, { includeInactive: true }).catch(() => [] as TaxRateLike[]), getBillingSettings(dataId).catch(() => null)]);
  const rounding = settings?.tax_rounding === "per_total" ? "per_total" : "per_line";
  if (await tableExists("tax_profiles")) {
    try {
      const { resolveDocumentTax } = await import("@/lib/tax-compliance/document");
      const loc = register.location_id ? await getLocation(dataId, register.location_id).catch(() => null) : null;
      const addr = (loc?.address ?? null) as { country?: string | null; region?: string | null; postal_code?: string | null } | null;
      const items: LineItem[] = lines.map((l) => ({ description: l.name, qty: l.qty, unit_minor: l.override_minor ?? l.unit_minor, tax_rate_bp: l.tax_rate_bp ?? 0, ...(l.product_id ? { product_id: l.product_id } : {}) }));
      const r = await resolveDocumentTax(dataId, items, { contactId, shipTo: addr ? { country: addr.country ?? null, state: addr.region ?? null, postal_code: addr.postal_code ?? null } : null });
      if (r && r.items.length === lines.length) {
        return { lines: lines.map((l, i) => ({ ...l, tax_rate_bp: r.items[i].tax_rate_bp ?? l.tax_rate_bp ?? 0, tax_rate_id: r.items[i].tax_rate_id ?? null, tax_rate_ids: r.items[i].tax_rate_ids ?? null })), rates: r.rates, rounding };
      }
    } catch {
      /* compliance is best-effort: fall through to the plain engine */
    }
  }
  return { lines, rates: catalogue, rounding };
}

/**
 * Price a cart on the server: catalogue prices and tax, manual discounts,
 * vouchers and loyalty points through the engagement libs, then the shared
 * tax engine. Nothing is written.
 */
export async function priceSale(dataId: string, register: RegisterDTO, input: QuoteInput): Promise<PricedSale> {
  const ids = [...new Set(input.lines.map((l) => l.product_id).filter((x): x is string => Boolean(x)))];
  const products = ids.length > 0 ? await getProductsByIds(dataId, ids) : new Map<string, ProductDTO>();
  const raw: CartLine[] = input.lines.map((l, i) => {
    if (l.product_id) {
      const p = products.get(l.product_id);
      if (!p || !p.active) throw new PosError(409, "unavailable", `Line ${i + 1}: this product is no longer available`, { product_id: l.product_id });
      if (p.options) throw new PosError(409, "choose_option", `Line ${i + 1}: "${p.name}" comes in options. Remove it and choose which one.`, { product_id: p.id });
      if (p.currency.toUpperCase() !== register.currency.toUpperCase()) throw new PosError(400, "currency_mismatch", `"${p.name}" is priced in ${p.currency}, this register sells in ${register.currency}`, { product_id: p.id });
      return { product_id: p.id, name: p.name, qty: l.qty, unit_minor: p.unit_price_minor, override_minor: l.override_minor ?? null, discount: l.discount ?? null, tax_rate_bp: p.tax_rate_bp, note: l.note ?? null };
    }
    if (!l.name || l.unit_minor === undefined) throw new PosError(400, "invalid_line", `Line ${i + 1}: a custom item needs a name and a price`);
    return { product_id: null, name: l.name, qty: l.qty, unit_minor: l.unit_minor, override_minor: null, discount: l.discount ?? null, tax_rate_bp: l.tax_rate_bp ?? 0, note: l.note ?? null };
  });
  const contact = await loadContact(dataId, input.contact_id);
  const tax = await taxContext(dataId, register, raw, contact?.id ?? null);
  const opts = { inclusive: register.default_tax_inclusive, rounding: tax.rounding, rates: tax.rates };
  const cart = { lines: tax.lines, cart_discount: input.cart_discount ?? null, tip_minor: input.tip_minor ?? 0 };

  let discount: DiscountResult | null = null;
  const extra: ExtraDiscount[] = [];
  const wantsCodes = (input.voucher_codes?.length ?? 0) > 0;
  const wantsPoints = (input.loyalty_points ?? 0) > 0;
  if (wantsCodes || wantsPoints) {
    if (!(await tableExists("vouchers"))) throw new PosError(400, "discount_invalid", "Vouchers and loyalty are not set up for this workspace");
    const base = priceCart(cart, opts);
    // What is left of each line after the cashier's own discounts is what a voucher or points can reduce.
    const goods: LineItem[] = base.lines.map((l) => ({ description: l.name, qty: 1, unit_minor: l.gross_minor - l.line_discount_minor - l.cart_discount_minor, tax_rate_bp: l.tax_rate_bp, ...(l.product_id ? { product_id: l.product_id } : {}) }));
    const { applyDiscounts } = await import("@/lib/engagement/discounts");
    discount = await applyDiscounts(dataId, { currency: register.currency, items: goods, contactId: contact?.id ?? null, voucherCodes: input.voucher_codes, loyaltyPoints: input.loyalty_points });
    if (discount.problems.length > 0) throw new PosError(400, "discount_invalid", discount.problems[0].message, { problems: discount.problems });
    for (const v of discount.vouchers) if (v.discountMinor > 0) extra.push({ label: v.voucher.code_upper, amount_minor: v.discountMinor });
    if (discount.points && discount.points.valueMinor > 0) extra.push({ label: `Loyalty points (${discount.points.points})`, amount_minor: discount.points.valueMinor });
  }
  const totals = priceCart({ ...cart, extra_discounts: extra }, opts);
  return { totals, products, discount, approvals: approvalsNeeded(totals, register.settings), contact };
}

/* ── reads ───────────────────────────────────────────────────────────────── */

async function saleRow(dataId: string, id: string): Promise<SaleRow | null> {
  return queryOne<SaleRow>(`SELECT ${COLS} FROM pos_sales WHERE id = $1 AND user_id = $2`, [id, dataId]);
}

interface PaymentRow {
  id: string;
  method: string;
  amount_minor: string | number;
  tendered_minor: string | number | null;
  change_minor: string | number;
  refunded_minor: string | number;
  provider: string | null;
  provider_ref: string | null;
  status: string;
  created_at: string | Date;
}

async function loadPayments(dataId: string, saleId: string): Promise<PaymentDTO[]> {
  const rows = await query<PaymentRow>(
    `SELECT id, method, amount_minor, tendered_minor, change_minor, refunded_minor, provider, provider_ref, status, created_at FROM pos_payments WHERE user_id = $1 AND sale_id = $2 ORDER BY created_at ASC, id ASC`,
    [dataId, saleId]
  );
  return rows.map((p) => ({
    id: p.id,
    method: p.method,
    amount_minor: Number(p.amount_minor),
    tendered_minor: p.tendered_minor === null ? null : Number(p.tendered_minor),
    change_minor: Number(p.change_minor),
    refunded_minor: Number(p.refunded_minor),
    provider: p.provider,
    provider_ref: p.provider_ref,
    status: p.status,
    created_at: iso(p.created_at) ?? "",
  }));
}

async function loadRefunds(dataId: string, saleId: string): Promise<RefundDTO[]> {
  const rows = await query<{ id: string; amount_minor: string | number; tax_minor: string | number; cash_minor: string | number; restock: boolean; reason: string | null; items: string | null; tenders: string | null; created_at: string | Date }>(
    `SELECT id, amount_minor, tax_minor, cash_minor, restock, reason, items, tenders, created_at FROM pos_refunds WHERE user_id = $1 AND sale_id = $2 ORDER BY created_at ASC`,
    [dataId, saleId]
  );
  return rows.map((r) => ({
    id: r.id,
    amount_minor: Number(r.amount_minor),
    tax_minor: Number(r.tax_minor),
    cash_minor: Number(r.cash_minor),
    restock: Boolean(r.restock),
    reason: r.reason,
    items: parseJson<StoredRefundItem[]>(r.items, []).map(withoutStock),
    tenders: parseJson<StoredTender[]>(r.tenders, []).map((t) => ({ ...t, returned: isReturned(t) })),
    created_at: iso(r.created_at) ?? "",
  }));
}

export async function getSale(dataId: string, id: string): Promise<SaleDTO | null> {
  const r = await saleRow(dataId, id);
  if (!r || r.status === "processing") return null;
  const [payments, refunds] = await Promise.all([loadPayments(dataId, id), loadRefunds(dataId, id)]);
  return toSaleDTO(r, payments, refunds);
}

export interface ListSalesOpts {
  status?: (typeof SALE_STATUSES)[number] | null;
  registerId?: string | null;
  sessionId?: string | null;
  q?: string | null;
  limit?: number;
  cursor?: Cursor | null;
}

/** Newest first. Payments and refunds are not loaded (use getSale). */
export async function listSales(dataId: string, opts: ListSalesOpts = {}): Promise<SaleDTO[]> {
  if (!(await posAvailable())) return [];
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM pos_sales WHERE user_id = $1 AND status <> 'processing'`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND status = $${params.length}`;
  } else sql += ` AND status <> 'parked'`;
  if (opts.registerId) {
    params.push(opts.registerId);
    sql += ` AND register_id = $${params.length}`;
  }
  if (opts.sessionId) {
    params.push(opts.sessionId);
    sql += ` AND session_id = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(`%${opts.q.trim().toLowerCase().replace(/[%_\\]/g, "\\$&").slice(0, 60)}%`);
    sql += ` AND lower(COALESCE(number, '')) LIKE $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  return (await query<SaleRow>(sql, params)).map((r) => toSaleDTO(r));
}

/* ── park / resume ───────────────────────────────────────────────────────── */

export interface ParkedSale {
  id: string;
  register_id: string;
  label: string | null;
  contact_id: string | null;
  staff_id: string | null;
  total_minor: number;
  currency: string;
  lines: number;
  cart: Omit<ParkSaleInput, "staff_token" | "client_uuid" | "label"> | null;
  created_at: string;
}

function toParked(r: SaleRow): ParkedSale {
  const cart = parseJson<ParkedSale["cart"]>(r.cart, null);
  return { id: r.id, register_id: r.register_id, label: r.note, contact_id: r.contact_id, staff_id: r.staff_id, total_minor: Number(r.total_minor), currency: r.currency, lines: cart?.lines.length ?? 0, cart, created_at: iso(r.created_at) ?? "" };
}

/** Put a cart aside (no stock moves, no payment). Returns the parked sale. */
export async function parkSale(dataId: string, actor: PosActor, input: ParkSaleInput): Promise<ParkedSale> {
  const register = await getRegister(dataId, input.register_id);
  if (!register || !register.active) throw new PosError(404, "not_found", "Register not found");
  const { staff_token, client_uuid, label, ...cart } = input;
  const staff = await resolveStaffToken(dataId, staff_token);
  // Priced without vouchers/points: those are validated again when the sale is completed.
  const priced = await priceSale(dataId, register, { ...cart, voucher_codes: undefined, loyalty_points: undefined });
  const session = await currentSession(dataId, register.id);
  const id = randomUUID();
  const rows = await query<{ id: string }>(
    `INSERT INTO pos_sales (id, user_id, register_id, session_id, contact_id, staff_id, status, items, cart, subtotal_minor, discount_minor, tax_minor, tip_minor, total_minor, currency, client_uuid, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, 'parked', '[]', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT (user_id, client_uuid) DO NOTHING RETURNING id`,
    [id, dataId, register.id, session?.id ?? null, priced.contact?.id ?? null, staff?.id ?? null, JSON.stringify(cart), priced.totals.subtotal_minor, priced.totals.discount_minor, priced.totals.tax_minor, priced.totals.tip_minor, priced.totals.total_minor, register.currency, client_uuid ?? randomUUID(), label ?? input.note ?? null, actor.userId]
  );
  const r = rows.length > 0 ? await saleRow(dataId, id) : client_uuid ? await queryOne<SaleRow>(`SELECT ${COLS} FROM pos_sales WHERE user_id = $1 AND client_uuid = $2`, [dataId, client_uuid]) : null;
  if (!r) throw new Error("Parked sale vanished after insert");
  if (r.status !== "parked") throw new PosError(409, "already_completed", "This sale has already been completed");
  return toParked(r);
}

export async function listParkedSales(dataId: string, registerId?: string | null): Promise<ParkedSale[]> {
  if (!(await posAvailable())) return [];
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM pos_sales WHERE user_id = $1 AND status = 'parked'`;
  if (registerId) {
    params.push(registerId);
    sql += ` AND register_id = $${params.length}`;
  }
  sql += ` ORDER BY created_at DESC LIMIT 100`;
  return (await query<SaleRow>(sql, params)).map(toParked);
}

/** The parked cart, ready to load back into the till. The row stays parked until it is completed or discarded. */
export async function resumeSale(dataId: string, id: string): Promise<ParkedSale> {
  const r = await saleRow(dataId, id);
  if (!r) throw new PosError(404, "not_found", "Parked sale not found");
  if (r.status !== "parked") throw new PosError(409, "not_parked", "This sale is no longer parked");
  return toParked(r);
}

export async function discardParkedSale(dataId: string, id: string): Promise<boolean> {
  const rows = await query<{ id: string }>(`DELETE FROM pos_sales WHERE id = $1 AND user_id = $2 AND status = 'parked' RETURNING id`, [id, dataId]);
  return rows.length > 0;
}

/* ── complete ────────────────────────────────────────────────────────────── */

function approvalError(err: unknown, reasons: string[]): never {
  if (err instanceof PinError) {
    if (err.code === "not_manager") throw new PosError(403, "approval_required", "A manager needs to approve this", { reasons });
    throw new PosError(err.code === "locked" || err.code === "rate_limited" ? 429 : 403, err.code, err.message, { reasons, retry_after: err.retryAfterSec });
  }
  throw err;
}

async function staffFromToken(dataId: string, token: string | undefined): Promise<PosStaff | null> {
  if (!token) return null;
  const staff = await resolveStaffToken(dataId, token);
  if (!staff) throw new PosError(401, "staff_token_invalid", "Cashier sign-in has expired. Enter your PIN again.");
  return staff;
}

interface GiftTender {
  payment: SettledPayment;
  cardId: string;
}

/** Order lines for the unified `orders` row: goods at the charged price, one discount line, the tip. */
function orderItems(totals: CartTotals): LineItem[] {
  const out: LineItem[] = totals.lines.map((l) => ({ description: l.name, qty: l.qty, unit_minor: l.unit_minor, tax_rate_bp: l.tax_rate_bp, ...(l.tax_rate_id ? { tax_rate_id: l.tax_rate_id } : {}), ...(l.tax_rate_ids ? { tax_rate_ids: l.tax_rate_ids } : {}), ...(l.product_id ? { product_id: l.product_id } : {}) }));
  if (totals.discount_minor > 0) out.push({ description: "Discount", qty: 1, unit_minor: -totals.discount_minor, tax_rate_bp: 0 });
  if (totals.tip_minor > 0) out.push({ description: "Tip", qty: 1, unit_minor: totals.tip_minor, tax_rate_bp: 0 });
  return out;
}

function plausibleOfflineAt(raw: string | undefined, now = new Date()): string | null {
  if (!raw) return null;
  const t = new Date(raw).getTime();
  if (!Number.isFinite(t)) return null;
  if (t > now.getTime() + 5 * 60_000 || t < now.getTime() - 14 * 86_400_000) return null;
  return new Date(t).toISOString();
}

export interface CompleteResult {
  sale: SaleDTO;
  /** True when this client_uuid had already been completed and the stored sale is returned. */
  duplicate: boolean;
  /** Gift cards this sale issued, with their codes (shown once; never returned for a replay). */
  gift_cards?: TillGiftCard[];
}

/** Set by server modules that price a sale themselves (never from a request body). */
export interface TrustedSaleOptions {
  /** Line prices come from the server's own menu: a price different from the catalogue is not a cashier override. */
  menuPriced?: boolean;
  /** Cards the server may spend by id: a store credit tender whose code is `card:<id>` uses them. */
  cardIds?: readonly string[];
}

export async function completeSale(dataId: string, actor: PosActor, input: CompleteSaleInput, trusted: TrustedSaleOptions = {}): Promise<CompleteResult> {
  // 1. Idempotency: a uuid that already produced a sale returns it untouched.
  const prior = await queryOne<SaleRow>(`SELECT ${COLS} FROM pos_sales WHERE user_id = $1 AND client_uuid = $2`, [dataId, input.client_uuid]);
  if (prior && prior.status === "processing") {
    // The request that claimed it died: undo what it did and ring the sale up again.
    if (await recoverStaleSale(dataId, prior.id)) return completeSale(dataId, actor, input, trusted);
    throw new PosError(409, "in_progress", "This sale is still being completed. Try again in a moment.");
  }
  if (prior && prior.status !== "parked") {
    const sale = await getSale(dataId, prior.id);
    if (!sale) throw new Error("Sale vanished");
    return { sale, duplicate: true };
  }
  const parkedId = prior?.id ?? input.parked_sale_id ?? null;

  const register = await getRegister(dataId, input.register_id);
  if (!register || !register.active) throw new PosError(404, "not_found", "Register not found");
  const session = await currentSession(dataId, register.id);
  if (!session) throw new PosError(409, "no_session", "Open a session on this register before selling");
  const staff = await staffFromToken(dataId, input.staff_token);

  // 2. Price everything on the server and check what needs a manager.
  const { tenders, client_uuid, parked_sale_id: _parked, staff_token: _token, approval, offline_at, gift_card_email, ...cartInput } = input;
  void _parked;
  void _token;
  const priced = await priceSale(dataId, register, cartInput);
  const { totals, products, discount, contact } = priced;
  // Gift card lines are checked before anything moves: no discount, no tax, whole units, a price.
  const giftPlan = planGiftCards(totals.lines, (pid) => Boolean(pid && products.get(pid)?.is_gift_card));
  if (!giftPlan.ok) throw new PosError(400, giftPlan.code, giftPlan.message);
  // The code is returned once, in this response. A sale replayed from an offline queue has nobody to show it to.
  if (offline_at && giftPlan.units.length > 0) throw new PosError(400, "gift_card_offline", "A gift card can only be sold while online, so its code can be shown");
  let approvedBy: string | null = null;
  const approvals = trusted.menuPriced ? priced.approvals.filter((a) => a !== "price_override") : priced.approvals;
  if (approvals.length > 0) {
    try {
      approvedBy = (await requireManager(dataId, { userId: actor.userId, role: actor.role, staff }, approval)).by;
    } catch (err) {
      approvalError(err, approvals);
    }
  }

  // 3. Tenders: split validation, cash rounding and change.
  const settled = settleTenders(totals.total_minor, tenders, register.settings.rounding);
  if (!settled.ok) throw new PosError(400, settled.code, settled.message, { remaining_minor: settled.remaining_minor, total_minor: totals.total_minor });
  const cardProvider = "simulated";
  if (settled.payments.some((p) => p.method === "card")) {
    const pay = await capabilities(dataId);
    if (pay.ready && !pay.simulated) throw new PosError(400, "card_unavailable", "Card-present payments are taken on your terminal: record them as an external terminal payment");
    if (!pay.simulated) throw new PosError(400, "card_unavailable", "Simulated card payments are disabled in production. Use the external terminal tender.");
  }
  const giftTenders: GiftTender[] = [];
  const giftPayments = settled.payments.filter((p) => p.method === "gift_card" || p.method === "store_credit");
  if (giftPayments.length > 0) {
    const gc = await import("@/lib/engagement/giftcards");
    const heldCard = (code: string | null): string | null => trusted.cardIds?.find((id) => code === `card:${id}`) ?? null;
    if (giftPayments.some((p) => !heldCard(p.code)) && !(await gc.giftCardAttemptAllowed(`pos:${dataId}:${actor.ip ?? actor.userId ?? "device"}`))) throw new PosError(429, "rate_limited", "Too many gift card attempts. Wait a minute and try again.");
    for (const p of giftPayments) {
      const held = heldCard(p.code);
      const card = held ? await gc.getGiftCard(dataId, held).then((c) => (c?.status === "active" ? c : null)) : p.code ? await gc.findUsableCard(dataId, p.code) : null;
      if (!card || card.currency.toUpperCase() !== register.currency.toUpperCase()) throw new PosError(400, "gift_card_invalid", "That gift card could not be used");
      if (giftTenders.some((g) => g.cardId === card.id)) throw new PosError(400, "gift_card_invalid", "The same gift card was entered twice");
      if (card.balance_minor < p.amount_minor) throw new PosError(400, "gift_card_balance", `That card only has ${card.balance_minor} left`, { balance_minor: card.balance_minor });
      giftTenders.push({ payment: p, cardId: card.id });
    }
  }

  // 4. Claim the row. From here on every step registers how to undo itself.
  const at = plausibleOfflineAt(offline_at) ?? new Date().toISOString();
  let saleId: string;
  if (parkedId) {
    const claimed = await withRetry(() =>
      query<{ id: string }>(`UPDATE pos_sales SET status = 'processing', client_uuid = $3, session_id = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'parked' RETURNING id`, [parkedId, dataId, client_uuid, session.id])
    ).catch((err: unknown) => {
      if ((err as { code?: string }).code === "23505") return [] as Array<{ id: string }>;
      throw err;
    });
    if (claimed.length === 0) return replay(dataId, client_uuid);
    saleId = parkedId;
  } else {
    saleId = randomUUID();
    const claimed = await withRetry(() =>
      query<{ id: string }>(
        `INSERT INTO pos_sales (id, user_id, register_id, session_id, status, currency, client_uuid, created_by, created_at) VALUES ($1, $2, $3, $4, 'processing', $5, $6, $7, $8)
         ON CONFLICT (user_id, client_uuid) DO NOTHING RETURNING id`,
        [saleId, dataId, register.id, session.id, register.currency, client_uuid, actor.userId, at]
      )
    );
    if (claimed.length === 0) return replay(dataId, client_uuid);
  }

  const undo: Array<() => Promise<unknown>> = [];
  let issuedCards: TillGiftCard[] = [];
  try {
    // 5. Stock at the register's location. Conditional updates; the oversell policy decides what a shortage means.
    const loc = await resolveLocation(dataId, register.location_id);
    const lines: SaleLine[] = totals.lines.map((l) => ({ ...l, stock_consumed: 0, location_id: loc, refunded_qty: 0, ...(l.product_id && products.get(l.product_id)?.is_gift_card ? { gift_card: true } : {}) }));
    const lotPicks: Array<{ product_id: string; qty: number }> = [];
    const stockItems = lines.filter((l) => l.product_id).map((l) => ({ product_id: l.product_id, qty: l.qty }));
    const hints = await ledgerHints(dataId, stockItems);
    const hasKits = hints.items !== stockItems;
    for (const line of lines) {
      const p = line.product_id ? products.get(line.product_id) : null;
      if (!p) continue;
      // A kit is sold as its components (same rule as invoices and the shop); everything else is the product itself.
      const parts = hasKits ? (await ledgerHints(dataId, [{ product_id: p.id, qty: line.qty }])).items : [];
      const isKit = parts.length > 0 && (parts.length > 1 || parts[0].product_id !== p.id);
      const wanted = new Map<string, number>();
      if (isKit) for (const part of parts) if (part.product_id) wanted.set(part.product_id, (wanted.get(part.product_id) ?? 0) + part.qty);
      const componentInfo = isKit ? await getProductsByIds(dataId, [...wanted.keys()]) : null;
      const targets = isKit
        ? [...wanted].map(([id, qty]) => ({ product: componentInfo?.get(id) ?? null, qty: Math.ceil(qty - 1e-9) }))
        : [{ product: p as ProductDTO | null, qty: line.qty }];
      if (isKit) line.kit = [];
      for (const t of targets) {
        const target = t.product;
        if (!target || !target.track_stock || t.qty <= 0) continue;
        const take = async (qty: number): Promise<void> => {
          await adjustStock(dataId, target.id, { kind: "consume", qty, ref_kind: "pos_sale", ref_id: saleId, note: isKit ? `POS sale (${p.name})` : "POS sale", location_id: loc }, actor.userId);
          if (isKit) line.kit?.push({ product_id: target.id, qty });
          else line.stock_consumed += qty;
          if (hints.lotTracked.has(target.id)) lotPicks.push({ product_id: target.id, qty });
          undo.push(() => adjustStock(dataId, target.id, { kind: "receive", qty, ref_kind: "pos_sale", ref_id: saleId, note: "POS sale rolled back", location_id: loc }, actor.userId));
        };
        try {
          await take(t.qty);
        } catch (err) {
          if (!isInsufficientStock(err)) throw err;
          if (register.settings.oversell === "block") throw new PosError(409, "insufficient_stock", `Only ${Math.max(0, err.available)} of "${target.name}" left at this location`, { product_id: target.id, available: Math.max(0, err.available) });
          // Oversell allowed: take what the shelf has; the shortfall stays visible on the line (qty − stock_consumed).
          const have = Math.min(t.qty, Math.max(0, Math.trunc(err.available)));
          if (have > 0) await take(have).catch((e) => { if (!isInsufficientStock(e)) throw e; });
        }
      }
    }

    // 6. The unified order (channel 'pos', paid and fulfilled on the spot).
    const total = settled.total_minor;
    const order = await insertOrder(dataId, {
      customer_name: contact?.full_name?.trim() || "Walk-in customer",
      customer_email: contact?.email?.trim() || "",
      customer_phone: contact?.phone ?? null,
      shipping_address: null,
      items: orderItems(totals),
      subtotal_minor: totals.net_minor,
      tax_minor: totals.tax_minor,
      shipping_minor: 0,
      total_minor: total,
      currency: register.currency,
      tax_breakdown: totals.breakdown,
      contact_id: contact?.id ?? null,
      cart_id: null,
      consent_marketing: false,
      notes: input.note ?? `Point of sale: ${register.name}`,
    });
    undo.push(() => query(`DELETE FROM orders WHERE id = $1 AND user_id = $2 AND channel = 'pos'`, [order.id, dataId]));
    await query(`UPDATE orders SET channel = 'pos', status = 'fulfilled', paid_at = $3, fulfilled_at = $3, payment_ref = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [order.id, dataId, at, `pos:${saleId}`]);

    // 7. Vouchers and loyalty points through the engagement libs (idempotent per order).
    if (discount && (discount.vouchers.length > 0 || discount.points)) {
      const eng = await import("@/lib/engagement/discounts");
      undo.push(() => eng.rollbackDiscounts(dataId, { kind: "order", id: order.id }, contact?.id ?? null, discount.points?.points ?? 0));
      await eng.commitDiscounts(dataId, discount, { kind: "order", id: order.id }, contact?.id ?? null);
    }

    // 8. Tenders. The gift card ref is per attempt: a parked sale retried after a rollback must debit the card again.
    const attempt = randomUUID();
    const paymentRows: Array<{ id: string; p: SettledPayment; provider: string | null; ref: string | null }> = [];
    for (const [i, p] of settled.payments.entries()) {
      let provider: string | null = null;
      let ref: string | null = null;
      if (p.method === "card") {
        // Simulated provider: no money moves; the reference lets a refund go back through the same provider.
        provider = cardProvider;
        ref = `simpos_${saleId.replace(/-/g, "").slice(0, 16)}_${i}`;
      } else if (p.method === "external") {
        provider = "external";
        ref = p.reference;
      } else if (p.method === "gift_card" || p.method === "store_credit") {
        const g = giftTenders.find((x) => x.payment === p);
        if (!g) throw new Error("Gift card tender lost");
        const gc = await import("@/lib/engagement/giftcards");
        const res = await gc.redeemGiftCard(dataId, g.cardId, p.amount_minor, { refKind: "pos_sale", refId: `${saleId}:${g.cardId}:${attempt}` });
        undo.push(() => gc.refundToGiftCard(dataId, g.cardId, res.applied, { refKind: "pos_sale_rollback", refId: `${saleId}:${g.cardId}:${attempt}` }));
        if (res.applied !== p.amount_minor) throw new PosError(409, "gift_card_balance", "The gift card balance changed. Check the balance and try again.");
        provider = "gift_card";
        ref = g.cardId;
      }
      paymentRows.push({ id: randomUUID(), p, provider, ref });
    }
    undo.push(() => query(`DELETE FROM pos_payments WHERE user_id = $1 AND sale_id = $2`, [dataId, saleId]));
    for (const [i, r] of paymentRows.entries()) {
      // One millisecond apart so tenders always list in the order they were taken.
      const takenAt = new Date(Date.parse(at) + i).toISOString();
      await query(
        `INSERT INTO pos_payments (id, user_id, sale_id, session_id, method, amount_minor, tendered_minor, change_minor, provider, provider_ref, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'succeeded', $11)`,
        [r.id, dataId, saleId, session.id, r.p.method, r.p.amount_minor, r.p.tendered_minor, r.p.change_minor, r.provider, r.ref, takenAt]
      );
    }

    // 8b. Gift cards sold on this sale. Inside the rollback scope: a sale that fails afterwards removes its cards again.
    issuedCards = await issueTillGiftCards(dataId, { saleId, attempt, orderId: order.id, currency: register.currency, units: giftPlan.units, contact: contact ? { id: contact.id, email: contact.email } : null, email: gift_card_email ?? null, undo });

    // 9. Finalise. The number is taken last so a failed sale does not leave a gap.
    const number = await nextDocNumber(dataId, "pos_sale");
    const discounts: SaleDiscounts = {
      cart_discount: input.cart_discount ?? null,
      vouchers: (discount?.vouchers ?? []).map((v) => ({ code: v.voucher.code_upper, amount_minor: v.discountMinor })),
      points: discount?.points ? { points: discount.points.points, value_minor: discount.points.valueMinor } : null,
      earned_points: 0,
      approved_by: approvedBy,
    };
    const done = await withRetry(() =>
      query<{ id: string }>(
        `UPDATE pos_sales SET status = 'completed', number = $3, order_id = $4, contact_id = $5, staff_id = $6, items = $7, cart = NULL, discounts = $8, tax_breakdown = $9,
                subtotal_minor = $10, discount_minor = $11, tax_minor = $12, tip_minor = $13, rounding_minor = $14, total_minor = $15, note = $16, completed_at = $17, updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND status = 'processing' RETURNING id`,
        [saleId, dataId, number, order.id, contact?.id ?? null, staff?.id ?? null, JSON.stringify(lines), JSON.stringify(discounts), JSON.stringify(totals.breakdown), totals.subtotal_minor, totals.discount_minor, totals.tax_minor, totals.tip_minor, settled.rounding_minor, total, input.note ?? null, at]
      )
    );
    if (done.length === 0) throw new Error("Sale was changed while completing");
    // The sale stands: now the codes may be emailed (never fails the sale).
    if (issuedCards.length > 0) await mailTillGiftCards(dataId, order.id, issuedCards);

    // 10. After the fact (never fails the sale): lot picks (FEFO), loyalty earn, events, audit.
    for (const l of lotPicks) await consumeLots(dataId, l.product_id, loc, l.qty, { kind: "pos_sale", id: saleId }).catch((err) => console.error(`[pos] lot pick failed for ${l.product_id}:`, err));
    let earned = 0;
    // A gift card is money changing form, not a purchase: points come when it is spent.
    const giftNet = giftPlan.units.reduce((sum, u) => sum + totals.lines[u.line].net_minor, 0);
    if (contact && totals.net_minor - giftNet > 0 && (await tableExists("loyalty_accounts"))) {
      try {
        const { earnPoints } = await import("@/lib/engagement/loyalty");
        earned = (await earnPoints(dataId, contact.id, { amountMinor: totals.net_minor - giftNet, refKind: "pos_sale", refId: saleId, note: `POS sale ${number}` }))?.points ?? 0;
        if (earned > 0) await query(`UPDATE pos_sales SET discounts = $3 WHERE id = $1 AND user_id = $2`, [saleId, dataId, JSON.stringify({ ...discounts, earned_points: earned, earn_base_minor: totals.total_minor - giftNet })]);
      } catch (err) {
        console.error("[pos] loyalty earn failed:", err);
      }
    }
    const data = { number, order_number: order.number, order_id: order.id, sale_id: saleId, channel: "pos", register_id: register.id, session_id: session.id, staff_id: staff?.id ?? null, total_minor: total, tax_minor: totals.tax_minor, currency: register.currency, contact_id: contact?.id ?? null, customer_email: contact?.email ?? null, lines: lines.length };
    void emitEvent(dataId, { type: "order.created", entity: "order", entityId: order.id, data: { ...data, number: order.number } });
    void emitEvent(dataId, { type: "order.paid", entity: "order", entityId: order.id, data: { ...data, number: order.number, tenders: settled.payments.map((p) => ({ method: p.method, amount_minor: p.amount_minor })) } });
    void emitEvent(dataId, { type: "order.fulfilled", entity: "order", entityId: order.id, data: { number: order.number, channel: "pos", customer_email: contact?.email ?? null, contact_id: contact?.id ?? null, actor: actor.userId } });
    void emitEvent(dataId, { type: "pos.sale_completed", entity: "pos_sale", entityId: saleId, data: { ...data, discount_minor: totals.discount_minor, tip_minor: totals.tip_minor, earned_points: earned, tenders: settled.payments.map((p) => ({ method: p.method, amount_minor: p.amount_minor })) } });
    void recordAudit({ dataId, userId: actor.userId }, { action: "pos.sale.completed", entity: "pos_sale", entityId: saleId, after: { number, total_minor: total, order_id: order.id, staff_id: staff?.id ?? null, approved_by: approvedBy } });
  } catch (err) {
    for (const u of undo.reverse()) await u().catch((e) => console.error("[pos] rollback step failed:", e));
    if (parkedId) await query(`UPDATE pos_sales SET status = 'parked', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'processing'`, [saleId, dataId]).catch(() => undefined);
    else await query(`DELETE FROM pos_sales WHERE id = $1 AND user_id = $2 AND status = 'processing'`, [saleId, dataId]).catch(() => undefined);
    throw err;
  }
  const sale = await getSale(dataId, saleId);
  if (!sale) throw new Error("Sale vanished after completion");
  return { sale, duplicate: false, ...(issuedCards.length > 0 ? { gift_cards: issuedCards } : {}) };
}

/**
 * A sale left in `processing` by a request that died (crash, platform timeout):
 * after ten minutes whoever trips over it gives back the stock, gift card
 * balances, vouchers and points it took, and removes it (a parked sale goes
 * back to parked). Without this the uuid could never be replayed and the
 * session could never be closed. Claimed, so one caller does it.
 */
export async function recoverStaleSale(dataId: string, saleId: string): Promise<boolean> {
  const claimed = await withRetry(() =>
    query<{ cart: string | null }>(`UPDATE pos_sales SET updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'processing' AND updated_at < NOW() - INTERVAL '10 minutes' RETURNING cart`, [saleId, dataId])
  );
  if (claimed.length === 0) return false;
  const moves = await query<{ product_id: string; location_id: string | null; net: string | number }>(
    `SELECT product_id, location_id, SUM(CASE WHEN kind = 'consume' THEN qty WHEN kind = 'receive' THEN -qty ELSE 0 END) AS net
       FROM stock_movements WHERE user_id = $1 AND ref_kind = 'pos_sale' AND ref_id = $2 GROUP BY product_id, location_id`,
    [dataId, saleId]
  );
  for (const m of moves) {
    if (Number(m.net) > 0) await adjustStock(dataId, m.product_id, { kind: "receive", qty: Number(m.net), ref_kind: "pos_sale", ref_id: saleId, note: "Interrupted POS sale rolled back", location_id: m.location_id }, null);
  }
  const orders = await query<{ id: string; contact_id: string | null }>(`SELECT id, contact_id FROM orders WHERE user_id = $1 AND channel = 'pos' AND payment_ref = $2`, [dataId, `pos:${saleId}`]);
  for (const o of orders) {
    await import("@/lib/engagement/discounts").then((m) => m.releaseOrderDiscounts(dataId, o.id, o.contact_id)).catch(() => undefined);
    await query(`DELETE FROM orders WHERE id = $1 AND user_id = $2 AND channel = 'pos'`, [o.id, dataId]);
  }
  const cards = await query<{ gift_card_id: string; amount_minor: string | number; ref_id: string }>(`SELECT gift_card_id, amount_minor, ref_id FROM gift_card_ledger WHERE user_id = $1 AND kind = 'redeem' AND ref_kind = 'pos_sale' AND ref_id LIKE $2`, [dataId, `${saleId}:%`]).catch(() => []);
  for (const c of cards) {
    const { refundToGiftCard } = await import("@/lib/engagement/giftcards");
    await refundToGiftCard(dataId, c.gift_card_id, Math.abs(Number(c.amount_minor)), { refKind: "pos_sale_rollback", refId: c.ref_id });
  }
  // Gift cards it had already issued never reached anyone (the code is only in the reply that was lost).
  const issued = await query<{ gift_card_id: string }>(`SELECT DISTINCT gift_card_id FROM gift_card_ledger WHERE user_id = $1 AND kind = 'issue' AND ref_kind = 'issue' AND ref_id LIKE $2`, [dataId, `pos:${saleId}:%`]).catch(() => []);
  for (const c of issued) await deleteIssuedCard(dataId, c.gift_card_id);
  await query(`DELETE FROM pos_payments WHERE user_id = $1 AND sale_id = $2`, [dataId, saleId]);
  if (claimed[0].cart) await query(`UPDATE pos_sales SET status = 'parked', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'processing'`, [saleId, dataId]);
  else await query(`DELETE FROM pos_sales WHERE id = $1 AND user_id = $2 AND status = 'processing'`, [saleId, dataId]);
  return true;
}

/** The sale another request created for this uuid (lost race or replay). */
async function replay(dataId: string, clientUuid: string): Promise<CompleteResult> {
  const r = await queryOne<SaleRow>(`SELECT ${COLS} FROM pos_sales WHERE user_id = $1 AND client_uuid = $2`, [dataId, clientUuid]);
  if (!r) throw new PosError(409, "not_parked", "This sale is no longer parked");
  if (r.status === "processing" || r.status === "parked") throw new PosError(409, "in_progress", "This sale is still being completed. Try again in a moment.");
  const sale = await getSale(dataId, r.id);
  if (!sale) throw new Error("Sale vanished");
  return { sale, duplicate: true };
}

/* ── void ────────────────────────────────────────────────────────────────── */

/** Give one tender back. `cards` collects a new gift card that had to stand in for one that no longer works. */
async function returnTender(dataId: string, sale: SaleDTO, p: PaymentDTO, amount: number, tag: string, cards: ReplacementCard[]): Promise<string | null> {
  if (amount <= 0) return null;
  if ((p.method === "gift_card" || p.method === "store_credit") && p.provider_ref) {
    const gc = await import("@/lib/engagement/giftcards");
    const back = await gc.returnToCard(dataId, p.provider_ref, amount, { refKind: "pos_refund", refId: `${sale.id}:${p.id}:${tag}` }, { contactId: sale.contact_id, orderId: sale.order_id });
    if (back.replacement) cards.push(back.replacement);
    return back.ledgerId;
  }
  if (p.method === "card" && p.provider_ref && p.provider === "simulated") {
    return (await getProvider("simulated").refund({ providerRef: p.provider_ref, amountMinor: amount, currency: sale.currency, invoiceId: sale.id, reason: "POS refund" })).refundRef;
  }
  if (RETURNED_BY_APP.has(p.method)) throw new Error(`No way to return money to this ${p.method} payment`);
  // cash: out of the drawer. external: the cashier reverses it on the terminal; we only record it.
  return null;
}

async function clawbackPoints(dataId: string, contactId: string | null, points: number, note: string, actorId: string | null): Promise<void> {
  if (!contactId || points <= 0) return;
  try {
    const { adjustPoints } = await import("@/lib/engagement/loyalty");
    await adjustPoints(dataId, contactId, -points, note, actorId ?? "pos");
  } catch (err) {
    console.error("[pos] loyalty clawback failed:", err);
  }
}

/** Give back every tender of a voided sale that has not gone back yet. One that fails keeps its status, so it is tried again. */
async function returnVoidedTenders(dataId: string, sale: SaleDTO, cards: ReplacementCard[]): Promise<boolean> {
  let all = true;
  for (const p of sale.payments) {
    if (p.status === "voided") continue;
    try {
      await returnTender(dataId, sale, p, p.amount_minor - p.refunded_minor, "void", cards);
    } catch (err) {
      console.error(`[pos] void tender reversal failed for ${sale.id}:`, err);
      all = false;
      continue;
    }
    await query(`UPDATE pos_payments SET status = 'voided' WHERE id = $1 AND user_id = $2`, [p.id, dataId]);
  }
  return all;
}

/** What a voided sale still has to do, kept on the sale (`void_work`) until every part of it is done. */
interface VoidWork {
  actor: string | null;
  reason: string | null;
}

/** Null when nothing is left, and for sales voided before the work was kept on the sale. */
async function voidWork(dataId: string, saleId: string): Promise<VoidWork | null> {
  const r = await queryOne<{ void_work: string | null }>(`SELECT void_work FROM pos_sales WHERE id = $1 AND user_id = $2 AND status = 'voided'`, [saleId, dataId]).catch((err) => {
    if (isUndefinedColumn(err)) return null;
    throw err;
  });
  return r?.void_work ? { actor: null, reason: null, ...parseJson<Partial<VoidWork>>(r.void_work, {}) } : null;
}

/**
 * Everything that follows a sale being marked voided: stock, tenders, vouchers and points, the order. Every step takes
 * effect once however often or at once it runs, so a void that was cut off is simply run again. One step failing does
 * not stop the others. Returns whether all of it is done; only then is the work taken off the sale.
 */
async function finishVoid(dataId: string, sale: SaleDTO, work: VoidWork, cards: ReplacementCard[]): Promise<boolean> {
  let done = true;
  const step = async (what: string, run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
    } catch (err) {
      done = false;
      console.error(`[pos] void of ${sale.id}: ${what} failed:`, err);
    }
  };
  const note = `POS sale ${sale.number ?? ""} voided`;
  for (const [n, line] of sale.items.entries()) {
    const back = [...(line.kit ?? []).map((k, i) => ({ key: `k${i}`, product_id: k.product_id, qty: k.qty })), ...(line.product_id && line.stock_consumed > 0 ? [{ key: "p", product_id: line.product_id, qty: line.stock_consumed }] : [])];
    for (const b of back) await step("restock", () => receiveOnce(dataId, `pos_void:${sale.id}:${n}:${b.key}`, b.product_id, b.qty, line.location_id, { kind: "pos_sale", id: sale.id, note, actorId: work.actor }));
  }
  await step("tenders", async () => {
    if (!(await returnVoidedTenders(dataId, sale, cards))) done = false;
  });
  if (sale.order_id) {
    const orderId = sale.order_id;
    await step("vouchers and points spent", () => import("@/lib/engagement/discounts").then((m) => m.returnOrderDiscounts(dataId, orderId, sale.contact_id)));
    await step("order", async () => {
      const cancelled = await query<{ id: string }>(`UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND channel = 'pos' AND status <> 'cancelled' RETURNING id`, [orderId, dataId]);
      if (cancelled.length > 0) void emitEvent(dataId, { type: "order.cancelled", entity: "order", entityId: orderId, data: { channel: "pos", sale_id: sale.id, previous_status: "fulfilled", refunded_minor: sale.total_minor, reason: work.reason ?? "POS sale voided", contact_id: sale.contact_id } });
    });
  }
  const earned = sale.discounts?.earned_points ?? 0;
  if (sale.contact_id && earned > 0) {
    const contactId = sale.contact_id;
    await step("points earned", () => import("@/lib/engagement/loyalty").then((m) => m.takeBackPoints(dataId, contactId, earned, { refKind: "pos_void", refId: sale.id }, note)));
  }
  return done;
}

/** Nothing left to do on a voided sale: the sweep stops looking at it. */
async function clearVoidWork(dataId: string, saleId: string): Promise<void> {
  await query(`UPDATE pos_sales SET void_work = NULL, void_tried_at = NULL WHERE id = $1 AND user_id = $2 AND status = 'voided'`, [saleId, dataId]);
}

/* An unfinished void or refund is tried again after 3 minutes, then 6, 12 and so on: ten times in about two days. */
const MAX_TRIES = 10;
/** The team is told once, at this try (about an hour and a half in). */
const TELL_TEAM_AT = 5;
const isDue = (since: string, tries: string) => `${since} < NOW() - INTERVAL '3 minutes' * POWER(2, COALESCE(${tries}, 0)) AND COALESCE(${tries}, 0) < ${MAX_TRIES}`;
/** The columns arrive with a migration: until then there is nothing to pick up. */
const notYet = (err: unknown): [] => {
  if (isUndefinedColumn(err) || (err as { code?: string })?.code === "42P01") return [];
  throw err;
};

/** Cron: finish voids whose request died, or where a step failed. Returns how many are now complete. */
export async function recoverStaleVoids(limit = 25): Promise<number> {
  const due = `void_work IS NOT NULL AND ${isDue("void_tried_at", "void_tries")}`;
  const rows = await query<{ id: string; user_id: string }>(`SELECT id, user_id FROM pos_sales WHERE void_tried_at < NOW() - INTERVAL '3 minutes' AND ${due} ORDER BY void_tried_at ASC LIMIT $1`, [limit]).catch(notYet);
  let finished = 0;
  for (const r of rows) {
    try {
      const mine = await withRetry(() => queryOne<{ void_tries: number }>(`UPDATE pos_sales SET void_tried_at = NOW(), void_tries = COALESCE(void_tries, 0) + 1 WHERE id = $1 AND user_id = $2 AND ${due} RETURNING void_tries`, [r.id, r.user_id]));
      const sale = mine ? await getSale(r.user_id, r.id) : null;
      const work = sale ? await voidWork(r.user_id, r.id) : null;
      if (!mine || !sale || !work) continue;
      if (await finishVoid(r.user_id, sale, work, [])) {
        await clearVoidWork(r.user_id, r.id);
        finished++;
      } else if (Number(mine.void_tries) === TELL_TEAM_AT) {
        await notifyTeam(r.user_id, "A voided sale needs checking", `Sale ${sale.number ?? ""} was voided, but some of it could not be undone. Check that its items are back in stock and that the customer has their money and points back.`, { href: "/pos", sale_id: r.id });
      }
    } catch (err) {
      console.error(`[pos] could not finish the void of ${r.id}:`, err);
    }
  }
  return finished;
}

/**
 * Void a completed sale while its session is still open: stock goes back to
 * the location it came from, every tender is reversed, vouchers and points
 * are released and the order is cancelled. After the session closes a sale
 * can only be refunded. Voiding a voided sale again only does what could not be
 * done the first time (the sweep does the same, see `recoverStaleVoids`).
 */
export async function voidSale(dataId: string, actor: PosActor, id: string, input: z.infer<typeof VoidSaleSchema> = {}): Promise<SaleDTO> {
  return (await voidSaleWithCards(dataId, actor, id, input)).sale;
}

export interface VoidResult {
  sale: SaleDTO;
  /** New gift cards given instead of ones that no longer work, with their codes (shown once). */
  gift_cards?: ReplacementCard[];
}

export async function voidSaleWithCards(dataId: string, actor: PosActor, id: string, input: z.infer<typeof VoidSaleSchema> = {}): Promise<VoidResult> {
  const cards: ReplacementCard[] = [];
  const answer = async (fallback: SaleDTO): Promise<VoidResult> => ({ sale: (await getSale(dataId, id)) ?? fallback, ...(cards.length > 0 ? { gift_cards: cards } : {}) });
  const sale = await getSale(dataId, id);
  if (!sale) throw new PosError(404, "not_found", "Sale not found");
  if (sale.status === "voided") {
    const left = await voidWork(dataId, id);
    if (left) {
      // The answer may hold a new gift card's code, which is shown only once: tidying up must not lose it.
      if (await finishVoid(dataId, sale, left, cards)) await clearVoidWork(dataId, id).catch((err) => console.error(`[pos] void of ${id} not marked as finished:`, err));
    } else if (sale.payments.every((p) => p.status === "voided")) return { sale };
    else await returnVoidedTenders(dataId, sale, cards);
    return answer(sale);
  }
  if (sale.status !== "completed") throw new PosError(409, "not_voidable", sale.status === "parked" ? "A parked sale is discarded, not voided" : "A refunded sale cannot be voided");
  if (sale.items.some((l) => l.gift_card)) throw new PosError(409, "gift_card_sale", "This sale includes a gift card. Void the card under Engagement, gift cards, then deal with the money there.");
  const session = sale.session_id ? await queryOne<{ status: string }>(`SELECT status FROM pos_sessions WHERE id = $1 AND user_id = $2`, [sale.session_id, dataId]) : null;
  if (!session || session.status !== "open") throw new PosError(409, "session_closed", "The session for this sale is closed. Refund it instead.");
  const register = await getRegister(dataId, sale.register_id);
  const staff = await staffFromToken(dataId, input.staff_token);
  let approvedBy: string | null = null;
  if (sale.total_minor > (register?.settings.void_approval_minor ?? 0)) {
    try {
      approvedBy = (await requireManager(dataId, { userId: actor.userId, role: actor.role, staff }, input.approval)).by;
    } catch (err) {
      approvalError(err, ["void_over_threshold"]);
    }
  }
  // What has to follow is written down with the claim, so a void cut off after this line is finished by the sweep.
  const work: VoidWork = { actor: actor.userId, reason: input.reason ?? null };
  const claim = (extra: string, params: unknown[]) =>
    withRetry(() => query<{ id: string }>(`UPDATE pos_sales SET status = 'voided', voided_at = NOW(), updated_at = NOW()${extra} WHERE id = $1 AND user_id = $2 AND status = 'completed' AND refunded_minor = 0 RETURNING id`, [id, dataId, ...params]));
  let kept = true;
  const claimed = await claim(", void_work = $3, void_tried_at = NOW(), void_tries = 0", [JSON.stringify(work)]).catch((err: unknown) => {
    if (!isUndefinedColumn(err)) throw err;
    kept = false;
    return claim("", []);
  });
  if (claimed.length === 0) throw new PosError(409, "conflict", "This sale changed. Reload and try again.");
  void recordAudit({ dataId, userId: actor.userId }, { action: "pos.sale.voided", entity: "pos_sale", entityId: id, after: { number: sale.number, total_minor: sale.total_minor, reason: input.reason ?? null, approved_by: approvedBy, staff_id: staff?.id ?? null } });

  if ((await finishVoid(dataId, sale, work, cards)) && kept) await clearVoidWork(dataId, id).catch((err) => console.error(`[pos] void of ${id} not marked as finished:`, err));
  return answer(sale);
}

/* ── refund ──────────────────────────────────────────────────────────────── */

export interface RefundResult {
  sale: SaleDTO;
  refund: RefundDTO;
  /** True when this refund_id had already been recorded: nothing was refunded again. */
  duplicate: boolean;
  /** New gift cards given instead of ones that no longer work, with their codes (shown once). */
  gift_cards?: ReplacementCard[];
}

type RefundInput = z.infer<typeof RefundSaleSchema>;

/**
 * Refund all or some lines. Money goes back to the original tenders (non-cash
 * first, cash last, which comes out of the open drawer on this register);
 * `restock` puts the units back at the location they were sold from.
 *
 * The refund is recorded in one step, then the money and stock move. Money that
 * could not go back to a gift card or card is reported (`returned: false`) and
 * stays owed on the refund: the same `refund_id` sent again tries only that part,
 * and so does the sweep (`settleOpenRefunds`), which also finishes the stock.
 */
export async function refundSale(dataId: string, actor: PosActor, id: string, input: RefundInput = {}): Promise<RefundResult> {
  const known = input.refund_id;
  if (known && (await isRecorded(dataId, id, known, input.lines))) return continueRefund(dataId, actor, id, known);
  try {
    return await newRefund(dataId, actor, id, input);
  } catch (err) {
    // The same refund sent twice at once: the other request recorded it after we looked.
    if (known && err instanceof PosError && (await isRecorded(dataId, id, known, input.lines))) return continueRefund(dataId, actor, id, known);
    throw err;
  }
}

/** Has this refund been recorded on this sale? The id stands for one refund, so other items under it are refused. */
async function isRecorded(dataId: string, saleId: string, refundId: string, lines: RefundInput["lines"]): Promise<boolean> {
  const r = await queryOne<{ items: string | null }>(`SELECT items FROM pos_refunds WHERE id = $1 AND user_id = $2 AND sale_id = $3`, [refundId, dataId, saleId]);
  if (!r) return false;
  const left = new Map<number, number>();
  for (const i of parseJson<StoredRefundItem[]>(r.items, [])) left.set(i.line, i.qty);
  for (const l of lines ?? []) left.set(l.line, (left.get(l.line) ?? 0) - l.qty);
  if (lines && [...left.values()].some((n) => n !== 0)) throw new PosError(409, "refund_id_used", "This refund was already recorded for other items. Reload the sale and try again.");
  return true;
}

async function continueRefund(dataId: string, actor: PosActor, id: string, refundId: string): Promise<RefundResult> {
  const sale = await getSale(dataId, id);
  if (!sale) throw new PosError(404, "not_found", "Sale not found");
  const { gift_cards } = await settleRefund(dataId, actor.userId, sale, refundId);
  return { ...(await refundResult(dataId, id, refundId)), duplicate: true, ...(gift_cards.length > 0 ? { gift_cards } : {}) };
}

async function refundResult(dataId: string, id: string, refundId: string): Promise<{ sale: SaleDTO; refund: RefundDTO }> {
  const sale = await getSale(dataId, id);
  const refund = sale?.refunds.find((r) => r.id === refundId);
  if (!sale || !refund) throw new Error("Refund vanished after insert");
  return { sale, refund };
}

/**
 * Move what a recorded refund still owes: money first, then stock. Safe to run again, and by two requests at once: the
 * gift card ledger and the stock ledger each take a move once under its own reference. Work stays on the refund until
 * it is done. `done` says whether nothing is left.
 */
async function settleRefund(dataId: string, actorId: string | null, sale: SaleDTO, refundId: string): Promise<{ done: boolean; gift_cards: ReplacementCard[] }> {
  const stored = async () => {
    const r = await queryOne<{ items: string; tenders: string }>(`SELECT items, tenders FROM pos_refunds WHERE id = $1 AND user_id = $2`, [refundId, dataId]);
    if (!r) throw new Error("Refund vanished after insert");
    return r;
  };
  const refund = await stored();
  const gift_cards: ReplacementCard[] = [];

  const refs = new Map<string, string>();
  for (const t of parseJson<StoredTender[]>(refund.tenders, [])) {
    if (isReturned(t)) continue;
    const p = sale.payments.find((x) => x.id === t.payment_id);
    try {
      const ref = p ? await returnTender(dataId, sale, p, t.amount_minor, refundId, gift_cards) : null;
      if (ref) refs.set(t.payment_id, ref);
    } catch (err) {
      console.error(`[pos] refund tender failed for ${sale.id}:`, err);
    }
  }

  // Units back on the shelf, per item whose moves are all dealt with (0 when its product was deleted since).
  const restocked = new Map<number, number>();
  for (const [n, item] of parseJson<StoredRefundItem[]>(refund.items, []).entries()) {
    if (!item.stock) continue;
    let all = true;
    let some = false;
    for (const [i, move] of item.stock.moves.entries()) {
      try {
        const r = await receiveOnce(dataId, `pos_refund:${refundId}:${n}:${i}`, move.product_id, move.qty, move.location_id, { kind: "pos_refund", id: refundId, note: `POS refund ${sale.number ?? ""}`, actorId });
        if (r !== "gone") some = true;
      } catch (err) {
        all = false;
        console.error(`[pos] refund restock failed for ${sale.id}:`, err);
      }
    }
    if (all) restocked.set(n, some ? item.stock.units : 0);
  }

  // Added to what is stored now, so another request settling the same refund is never undone.
  for (let attempt = 0; ; attempt++) {
    const now = await stored();
    const tenders = parseJson<StoredTender[]>(now.tenders, []).map((t) => (t.ref === null ? { ...t, ref: refs.get(t.payment_id) ?? null } : t));
    const items = parseJson<StoredRefundItem[]>(now.items, []).map((item, n) => (item.stock && restocked.has(n) ? { ...withoutStock(item), restocked: restocked.get(n) ?? 0 } : item));
    const next = { tenders: JSON.stringify(tenders), items: JSON.stringify(items) };
    const done = tenders.every(isReturned) && !items.some((i) => i.stock);
    if (next.tenders === now.tenders && next.items === now.items) return { done, gift_cards };
    const saved = await withRetry(() => query<{ id: string }>(`UPDATE pos_refunds SET tenders = $3, items = $4 WHERE id = $1 AND user_id = $2 AND tenders = $5 AND items = $6 RETURNING id`, [refundId, dataId, next.tenders, next.items, now.tenders, now.items]));
    if (saved.length > 0) return { done, gift_cards };
    if (attempt >= 4) throw new Error("Refund kept changing while it was being settled");
  }
}

/**
 * Cron: finish refunds of the last week that still owe stock, or money on a gift card or card. Cash and the external
 * terminal never carry a reference, so they are not looked for. Returns how many are now complete.
 */
export async function settleOpenRefunds(limit = 25): Promise<number> {
  const due = isDue("COALESCE(settle_tried_at, created_at)", "settle_tries");
  const rows = await query<{ id: string; user_id: string; sale_id: string }>(
    `SELECT id, user_id, sale_id FROM pos_refunds
      WHERE created_at > NOW() - INTERVAL '7 days' AND ${due}
        AND (items LIKE '%"stock":%' OR tenders ~ '"method":"(gift_card|store_credit|card)"[^}]*"ref":null')
      ORDER BY COALESCE(settle_tried_at, created_at) ASC LIMIT $1`,
    [limit]
  ).catch(notYet);
  let finished = 0;
  for (const r of rows) {
    try {
      const mine = await withRetry(() => queryOne<{ settle_tries: number }>(`UPDATE pos_refunds SET settle_tried_at = NOW(), settle_tries = COALESCE(settle_tries, 0) + 1 WHERE id = $1 AND user_id = $2 AND ${due} RETURNING settle_tries`, [r.id, r.user_id]));
      const sale = mine ? await getSale(r.user_id, r.sale_id) : null;
      if (!mine || !sale) continue;
      if ((await settleRefund(r.user_id, null, sale, r.id)).done) finished++;
      else if (Number(mine.settle_tries) === TELL_TEAM_AT) {
        await notifyTeam(r.user_id, "A till refund needs checking", `A refund on sale ${sale.number ?? ""} could not be finished. Check that the customer has their money back and that the returned items are back in stock.`, { href: "/pos", sale_id: sale.id, refund_id: r.id });
      }
    } catch (err) {
      console.error(`[pos] could not finish refund ${r.id}:`, err);
    }
  }
  return finished;
}

async function newRefund(dataId: string, actor: PosActor, id: string, input: RefundInput): Promise<RefundResult> {
  // Read before the sale: the claim below only wins while the lines are still exactly these.
  const before = await saleRow(dataId, id);
  const sale = await getSale(dataId, id);
  if (!sale) throw new PosError(404, "not_found", "Sale not found");
  if (sale.status !== "completed" && sale.status !== "partially_refunded") throw new PosError(409, "not_refundable", `This sale is ${sale.status.replace("_", " ")} and cannot be refunded`);
  const refundedQty = sale.items.map((l) => l.refunded_qty);
  const requests = input.lines ?? sale.items.map((l, i) => ({ line: i, qty: l.qty - l.refunded_qty })).filter((r) => r.qty > 0);
  if (requests.length === 0) throw new PosError(409, "not_refundable", "Nothing is left to refund on this sale");
  let parts;
  try {
    parts = refundAmounts(sale.items, requests, refundedQty);
  } catch (err) {
    throw new PosError(400, "invalid_refund", err instanceof Error ? err.message : "Invalid refund");
  }
  if (parts.some((p) => sale.items[p.line]?.gift_card)) throw new PosError(409, "gift_card_sale", "A gift card cannot be refunded here. Void the card under Engagement, gift cards, then deal with the money there.");
  const items = sale.items.map((l) => ({ ...l }));
  for (const p of parts) items[p.line].refunded_qty += p.qty;
  const full = items.every((l) => l.refunded_qty >= l.qty);
  // A full refund also returns the tip and any cash rounding, so the sale nets to exactly zero.
  const amount = full ? sale.total_minor - sale.refunded_minor : Math.min(parts.reduce((s, p) => s + p.amount_minor, 0), sale.total_minor - sale.refunded_minor);
  const tax = parts.reduce((s, p) => s + p.tax_minor, 0);
  if (amount < 0) throw new PosError(409, "not_refundable", "Nothing is left to refund on this sale");

  const register = await getRegister(dataId, sale.register_id);
  const staff = await staffFromToken(dataId, input.staff_token);
  let approvedBy: string | null = null;
  // Judged on everything refunded from this sale so far, so a large refund cannot be split into small unapproved ones.
  if (amount > 0 && sale.refunded_minor + amount > (register?.settings.void_approval_minor ?? 0)) {
    try {
      approvedBy = (await requireManager(dataId, { userId: actor.userId, role: actor.role, staff }, input.approval)).by;
    } catch (err) {
      approvalError(err, ["refund_over_threshold"]);
    }
  }
  let plan;
  try {
    plan = allocateRefund(amount, sale.payments);
  } catch (err) {
    throw new PosError(409, "not_refundable", err instanceof Error ? err.message : "Refund is more than was paid");
  }
  const cash = plan.filter((t) => t.method === "cash").reduce((s, t) => s + t.amount_minor, 0);
  const session = await currentSession(dataId, sale.register_id);
  if (cash > 0 && !session) throw new PosError(409, "no_session", "Open a session on this register to refund cash from the drawer");

  const refundId = input.refund_id ?? randomUUID();
  const refundItems = parts.map((part): StoredRefundItem => {
    const line = sale.items[part.line];
    const item = { line: part.line, qty: part.qty, amount_minor: part.amount_minor, restocked: 0 };
    if (!input.restock) return item;
    if (line.kit?.length) {
      const moves = line.kit.flatMap((k) => {
        // Share of the component units these kits used; the last kits of the line take the remainder.
        const share = (n: number): number => Math.floor((k.qty * Math.min(n, line.qty)) / line.qty);
        const qty = share(line.refunded_qty + part.qty) - share(line.refunded_qty);
        return qty > 0 ? [{ product_id: k.product_id, qty, location_id: line.location_id }] : [];
      });
      return moves.length > 0 ? { ...item, stock: { units: part.qty, moves } } : item;
    }
    // Only units that actually left stock can come back (an allowed oversell consumed fewer than were sold).
    const alreadyBack = Math.min(line.refunded_qty, line.stock_consumed);
    const qty = Math.max(0, Math.min(part.qty, line.stock_consumed - alreadyBack));
    return line.product_id && qty > 0 ? { ...item, stock: { units: qty, moves: [{ product_id: line.product_id, qty, location_id: line.location_id }] } } : item;
  });
  const tenders: StoredTender[] = plan.map((t) => ({ ...t, ref: null }));

  // The claim and the refund are written together: a crash leaves both or neither. The sale only moves from the
  // lines and total we read, so two refunds can never both win; the refund id is the key, so one is recorded once.
  const status: SaleStatus = full ? "refunded" : "partially_refunded";
  await withRetry(() =>
    transaction(async (c) => {
      const recorded = await c.query(
        `INSERT INTO pos_refunds (id, user_id, sale_id, session_id, items, tenders, amount_minor, tax_minor, cash_minor, restock, reason, staff_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [refundId, dataId, id, session?.id ?? null, JSON.stringify(refundItems), JSON.stringify(tenders), amount, tax, cash, input.restock === true, input.reason ?? null, staff?.id ?? null, actor.userId]
      );
      const claimed = recorded.rows.length === 0 ? recorded : await c.query(
        `UPDATE pos_sales SET refunded_minor = refunded_minor + $3, items = $4, status = $5, updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND refunded_minor = $6 AND status = ANY($7) AND items = $8 RETURNING id`,
        [id, dataId, amount, JSON.stringify(items), status, sale.refunded_minor, ["completed", "partially_refunded"], before?.items]
      );
      if (claimed.rows.length === 0) throw new PosError(409, "conflict", "This sale changed. Reload and try again.");
      for (const t of tenders) {
        await c.query(
          `UPDATE pos_payments SET refunded_minor = refunded_minor + $3, status = CASE WHEN refunded_minor + $3 >= amount_minor THEN 'refunded' ELSE 'partially_refunded' END WHERE id = $1 AND user_id = $2`,
          [t.payment_id, dataId, t.amount_minor]
        );
      }
      if (full && sale.order_id) await c.query(`UPDATE orders SET status = 'refunded', cancelled_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND channel = 'pos'`, [sale.order_id, dataId]);
    })
  );

  const earned = sale.discounts?.earned_points ?? 0;
  const earnBase = sale.discounts?.earn_base_minor ?? sale.total_minor;
  if (earned > 0 && earnBase > 0) await clawbackPoints(dataId, sale.contact_id, full ? Math.max(0, earned - Math.floor((earned * sale.refunded_minor) / earnBase)) : Math.min(earned, Math.floor((earned * amount) / earnBase)), `POS refund ${sale.number ?? ""}`, actor.userId);
  if (full && sale.order_id) {
    void emitEvent(dataId, { type: "order.cancelled", entity: "order", entityId: sale.order_id, data: { channel: "pos", sale_id: id, previous_status: "fulfilled", refunded_minor: sale.refunded_minor + amount, reason: input.reason ?? "POS refund", contact_id: sale.contact_id } });
  }
  void recordAudit({ dataId, userId: actor.userId }, { action: "pos.sale.refunded", entity: "pos_sale", entityId: id, after: { number: sale.number, refund_id: refundId, amount_minor: amount, cash_minor: cash, restock: input.restock === true, reason: input.reason ?? null, approved_by: approvedBy, staff_id: staff?.id ?? null } });

  // Last: this is what sending the same refund again can finish. The steps above happen only here.
  const { gift_cards } = await settleRefund(dataId, actor.userId, sale, refundId);
  return { ...(await refundResult(dataId, id, refundId)), duplicate: false, ...(gift_cards.length > 0 ? { gift_cards } : {}) };
}
