import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { settleTenders, TENDER_METHODS, type CartTotals, type TenderInput } from "@/lib/pos/cart";
import { getRegister, PosError } from "@/lib/pos/registers";
import { completeSale, priceSale, type PosActor, type QuoteInput, type SaleDTO } from "@/lib/pos/sales";
import { currentSession } from "@/lib/pos/sessions";
import { inTx, parseList, RestaurantError } from "./db";
import { returnLeftoverDeposits } from "./deposit-returns";
import { usableDeposit } from "./deposits";
import { closeGuestLinks } from "./reservations";
import { toSaleLines, type ChosenModifier } from "./pure";
import { releaseClaims, vacateTables } from "./tables";
import { mustTab, type TabDTO } from "./tabs";

/**
 * Paying a bill. The bill id is the POS sale's client_uuid, so a bill becomes
 * exactly one sale: stock, tax, loyalty and the books are the POS's own, once.
 * The bill is claimed (open → paying) before anything else, and items on a bill
 * that is being paid cannot change.
 */

const STALE_MS = 2 * 60_000;

const Approval = z.object({ staff_id: z.string().min(1).max(100), pin: z.string().min(4).max(6) }).strict();
const Discount = z.discriminatedUnion("type", [
  z.object({ type: z.literal("percent"), value: z.number().min(0).max(100) }).strict(),
  z.object({ type: z.literal("amount"), value: z.number().int().min(0).max(1_000_000_000_000) }).strict(),
]);

const PayCore = {
  register_id: z.string().min(1).max(100).optional(),
  tip_minor: z.number().int().min(0).max(1_000_000_000).optional(),
  cart_discount: Discount.nullable().optional(),
  voucher_codes: z.array(z.string().trim().min(1).max(40)).max(5).optional(),
  loyalty_points: z.number().int().min(0).max(10_000_000).optional(),
  contact_id: z.string().max(100).nullable().optional(),
  apply_deposit: z.boolean().optional(),
};
export const BillQuoteSchema = z.object(PayCore).strict();
export const PayBillSchema = z
  .object({
    ...PayCore,
    tenders: z.array(z.object({ method: z.enum(TENDER_METHODS), amount_minor: z.number().int().positive().max(1_000_000_000_000), code: z.string().trim().max(40).optional(), reference: z.string().trim().max(120).optional() }).strict()).max(29),
    staff_token: z.string().max(300).optional(),
    approval: Approval.optional(),
  })
  .strict();
export type PayBillInput = z.infer<typeof PayBillSchema>;

interface BillLite {
  id: string;
  tab_id: string;
  status: string;
  parts: number;
  sale_id: string | null;
  currency: string;
}

async function billRow(dataId: string, id: string): Promise<BillLite> {
  const b = await queryOne<BillLite>(`SELECT id, tab_id, status, parts, sale_id, currency FROM rest_bills WHERE id = $1 AND user_id = $2`, [id, dataId]);
  if (!b || b.status === "void") throw new RestaurantError(404, "not_found", "Bill not found");
  return b;
}

async function billCart(dataId: string, bill: BillLite, tab: TabDTO, input: z.infer<typeof BillQuoteSchema>): Promise<QuoteInput> {
  const rows = await query<{ product_id: string | null; name: string; qty: number; unit_minor: string | number; modifiers: string; note: string | null }>(
    `SELECT product_id, name, qty, unit_minor, modifiers, note FROM rest_tab_items WHERE user_id = $1 AND bill_id = $2 AND status <> 'void' ORDER BY created_at ASC, id ASC`,
    [dataId, bill.id]
  );
  if (rows.length === 0) throw new RestaurantError(409, "nothing_to_pay", "There is nothing on this bill");
  const registerId = input.register_id ?? tab.register_id;
  if (!registerId) throw new RestaurantError(400, "register_required", "Choose the till this bill is paid at");
  const lines = toSaleLines(rows.map((r) => ({ product_id: r.product_id, name: r.name, qty: Number(r.qty), unit_minor: Number(r.unit_minor), modifiers: parseList<ChosenModifier>(r.modifiers), note: r.note })));
  if (lines.length > 200) throw new RestaurantError(409, "too_many_lines", "Split this bill: it has more than 200 lines");
  return { register_id: registerId, lines, cart_discount: input.cart_discount ?? null, tip_minor: input.tip_minor ?? 0, contact_id: input.contact_id === undefined ? tab.contact_id : input.contact_id, voucher_codes: input.voucher_codes, loyalty_points: input.loyalty_points, note: tab.number };
}

async function registerFor(dataId: string, cart: QuoteInput, currency: string) {
  const register = await getRegister(dataId, cart.register_id);
  if (!register || !register.active) throw new RestaurantError(404, "not_found", "Register not found");
  if (register.currency.toUpperCase() !== currency.toUpperCase()) throw new RestaurantError(409, "currency_mismatch", `This bill is in ${currency}`);
  return register;
}

export interface BillQuote {
  totals: CartTotals;
  approvals: string[];
  deposit_minor: number;
  due_minor: number;
  parts: number;
  session_open: boolean;
}

/** What the bill comes to: nothing is written. */
export async function quoteBill(dataId: string, billId: string, input: z.infer<typeof BillQuoteSchema>): Promise<BillQuote> {
  const bill = await billRow(dataId, billId);
  const tab = await mustTab(dataId, bill.tab_id);
  const cart = await billCart(dataId, bill, tab, input);
  const register = await registerFor(dataId, cart, bill.currency);
  const [priced, session, deposit] = await Promise.all([priceSale(dataId, register, cart), currentSession(dataId, register.id), input.apply_deposit === false ? null : usableDeposit(dataId, tab.reservation_id)]);
  const used = Math.min(deposit?.balance_minor ?? 0, priced.totals.total_minor);
  return { totals: priced.totals, approvals: priced.approvals.filter((a) => a !== "price_override"), deposit_minor: used, due_minor: priced.totals.total_minor - used, parts: Number(bill.parts), session_open: Boolean(session) };
}

export interface PayResult {
  sale: SaleDTO;
  tab: TabDTO;
  duplicate: boolean;
}

export async function payBill(dataId: string, actor: PosActor, billId: string, input: PayBillInput): Promise<PayResult> {
  const bill = await billRow(dataId, billId);
  if (bill.status === "paid") return settled(dataId, bill, true);
  // Claim: one payment at a time. A claim left behind by a request that died can be taken over; the sale itself is idempotent.
  const claimed = await withRetry(() =>
    query<{ id: string }>(`UPDATE rest_bills SET status = 'paying', paying_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND (status = 'open' OR (status = 'paying' AND paying_at < $3)) RETURNING id`, [billId, dataId, new Date(Date.now() - STALE_MS).toISOString()])
  );
  if (claimed.length === 0) {
    const now = await billRow(dataId, billId);
    if (now.status === "paid") return settled(dataId, now, true);
    throw new RestaurantError(409, "bill_locked", "This bill is already being paid");
  }
  let result: Awaited<ReturnType<typeof completeSale>>;
  try {
    const tab = await mustTab(dataId, bill.tab_id);
    if (tab.status !== "open") throw new RestaurantError(409, "tab_closed", "This tab is no longer open");
    const cart = await billCart(dataId, bill, tab, input);
    const register = await registerFor(dataId, cart, bill.currency);
    const deposit = input.apply_deposit === false ? null : await usableDeposit(dataId, tab.reservation_id);
    const tenders: TenderInput[] = [...input.tenders];
    if (deposit) {
      const { totals } = await priceSale(dataId, register, cart);
      const use = Math.min(deposit.balance_minor, totals.total_minor);
      if (use > 0) tenders.unshift({ method: "store_credit", amount_minor: use, code: `card:${deposit.cardId}` });
      const check = settleTenders(totals.total_minor, tenders, register.settings.rounding);
      if (!check.ok) throw new PosError(400, check.code, check.message, { remaining_minor: check.remaining_minor, total_minor: totals.total_minor, deposit_minor: use });
    }
    result = await completeSale(
      dataId,
      actor,
      { ...cart, client_uuid: billId, tenders: tenders.map((t) => ({ method: t.method, amount_minor: t.amount_minor, ...(t.code ? { code: t.code } : {}), ...(t.reference ? { reference: t.reference } : {}) })), ...(input.staff_token ? { staff_token: input.staff_token } : {}), ...(input.approval ? { approval: input.approval } : {}) },
      { menuPriced: true, cardIds: deposit ? [deposit.cardId] : [] }
    );
    if (deposit) await query(`UPDATE rest_reservations SET deposit_status = 'applied', updated_at = NOW() WHERE user_id = $1 AND deposit_card_id = $2 AND deposit_status = 'paid'`, [dataId, deposit.cardId]);
  } catch (err) {
    // Another request may hold the sale; leave the claim so the bill cannot change under it.
    if (!(err instanceof PosError && err.code === "in_progress")) await query(`UPDATE rest_bills SET status = 'open', paying_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'paying'`, [billId, dataId]).catch(() => undefined);
    throw err;
  }
  const { sale, duplicate } = result;
  await withRetry(() => query(`UPDATE rest_bills SET status = 'paid', sale_id = $3, total_minor = $4, tip_minor = $5, paid_at = COALESCE(paid_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('paying', 'open')`, [billId, dataId, sale.id, sale.total_minor, sale.tip_minor]));
  void recordAudit({ dataId, userId: actor.userId }, { action: "restaurant.bill.paid", entity: "rest_tab", entityId: bill.tab_id, after: { bill_id: billId, sale_id: sale.id, total_minor: sale.total_minor } });
  await closeIfSettled(dataId, bill.tab_id);
  return { sale, tab: await mustTab(dataId, bill.tab_id), duplicate };
}

async function settled(dataId: string, bill: BillLite, duplicate: boolean): Promise<PayResult> {
  const { getSale } = await import("@/lib/pos/sales");
  const sale = bill.sale_id ? await getSale(dataId, bill.sale_id) : null;
  if (!sale) throw new Error("Paid bill without a sale");
  await closeIfSettled(dataId, bill.tab_id);
  return { sale, tab: await mustTab(dataId, bill.tab_id), duplicate };
}

/** Close a tab once everything on it is paid. Guarded by the tab version: an item added meanwhile keeps it open. */
export async function closeIfSettled(dataId: string, tabId: string): Promise<boolean> {
  const t = await queryOne<{ version: number; table_ids: string; reservation_id: string | null; status: string; covers: number; kind: string; currency: string; opened_at: string | Date }>(`SELECT version, table_ids, reservation_id, status, covers, kind, currency, opened_at FROM rest_tabs WHERE id = $1 AND user_id = $2`, [tabId, dataId]);
  if (!t || t.status !== "open") return false;
  const open = await queryOne<{ n: string }>(
    `SELECT COUNT(*) AS n FROM rest_tab_items i LEFT JOIN rest_bills b ON b.id = i.bill_id AND b.user_id = i.user_id WHERE i.user_id = $1 AND i.tab_id = $2 AND i.status <> 'void' AND (b.id IS NULL OR b.status <> 'paid')`,
    [dataId, tabId]
  );
  if (Number(open?.n ?? 0) > 0) return false;
  const closed = await inTx(async (tx) => {
    const row = await tx.one(`UPDATE rest_tabs SET status = 'closed', closed_at = NOW(), version = version + 1, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'open' AND version = $3 RETURNING id`, [tabId, dataId, Number(t.version)]);
    if (!row) return false;
    await tx.rows(`UPDATE rest_bills SET status = 'void', updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status = 'open'`, [dataId, tabId]);
    await tx.rows(`UPDATE rest_tab_items SET status = 'served', updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status = 'ready'`, [dataId, tabId]);
    await vacateTables(tx, dataId, tabId, "cleaning");
    await releaseClaims(tx, dataId, [tabId]);
    await tx.rows(`UPDATE rest_reservations SET status = 'completed', updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status = 'seated'`, [dataId, tabId]);
    return true;
  });
  if (!closed) return false;
  const sum = await queryOne<{ total: string | null; tips: string | null }>(`SELECT SUM(total_minor) AS total, SUM(tip_minor) AS tips FROM rest_bills WHERE user_id = $1 AND tab_id = $2 AND status = 'paid'`, [dataId, tabId]);
  void emitEvent(dataId, { type: "restaurant.tab_closed", entity: "rest_tab", entityId: tabId, data: { kind: t.kind, covers: Number(t.covers), total_minor: Number(sum?.total ?? 0), tip_minor: Number(sum?.tips ?? 0), currency: t.currency, minutes: Math.round((Date.now() - new Date(t.opened_at).getTime()) / 60_000) } });
  if (t.reservation_id) await closeGuestLinks(t.reservation_id);
  await returnLeftoverDeposits(dataId, tabId);
  return true;
}

/** Bills left in `paying` by a request that died: finish the ones whose sale went through, reopen the rest. */
export async function recoverBills(now: Date, limit = 50): Promise<number> {
  const rows = await query<{ id: string; user_id: string; tab_id: string; sale_id: string | null; total_minor: string | null; tip_minor: string | null }>(
    `SELECT b.id, b.user_id, b.tab_id, s.id AS sale_id, s.total_minor, s.tip_minor FROM rest_bills b LEFT JOIN pos_sales s ON s.user_id = b.user_id AND s.client_uuid = b.id
      WHERE b.status = 'paying' AND b.paying_at < $1 AND COALESCE(s.status, '') <> 'processing' ORDER BY b.paying_at ASC LIMIT $2`,
    [new Date(now.getTime() - 5 * 60_000).toISOString(), limit]
  );
  let n = 0;
  for (const r of rows) {
    const done = r.sale_id
      ? await query(`UPDATE rest_bills SET status = 'paid', sale_id = $3, total_minor = $4, tip_minor = $5, paid_at = COALESCE(paid_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'paying' RETURNING id`, [r.id, r.user_id, r.sale_id, Number(r.total_minor ?? 0), Number(r.tip_minor ?? 0)])
      : await query(`UPDATE rest_bills SET status = 'open', paying_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'paying' RETURNING id`, [r.id, r.user_id]);
    if (done.length === 0) continue;
    n++;
    if (r.sale_id) await closeIfSettled(r.user_id, r.tab_id);
  }
  return n;
}
