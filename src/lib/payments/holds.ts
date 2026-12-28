import { randomUUID } from "crypto";
import type { QueryResultRow } from "pg";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { tableExists } from "@/lib/table-exists";
import { creditedSql, crossedOverpayment } from "@/lib/money/credits";
import type { ChargeRow } from "./charges";
import { unsettledCharge } from "./charges";
import { notifyTeam } from "./notify";
import { refundOnce } from "./refunds";

/**
 * Money that came in twice. A customer can pay by link while the outcome of a saved card charge is still unknown,
 * or pay two open checkouts. The payment is recorded (it is real money), what is too much is held, and a person
 * refunds it or keeps it as a deposit for the customer.
 *
 *  checking: a payment came in while another charge was unsettled; not yet known whether it is too much
 *  held:     too much came in; waiting for a decision
 *  resolving / refunded / credited / cleared
 */

export interface HoldRow {
  id: string;
  user_id: string;
  invoice_id: string | null;
  payment_id: string | null;
  charge_id: string | null;
  contact_id: string | null;
  amount_minor: string | number;
  currency: string;
  status: "checking" | "held" | "resolving" | "refunded" | "credited" | "cleared";
  reason: string;
  resolution_ref: string | null;
  resolved_at: string | Date | null;
  created_at: string | Date;
}
const COLS = "id, user_id, invoice_id, payment_id, charge_id, contact_id, amount_minor, currency, status, reason, resolution_ref, resolved_at, created_at";

export class HoldError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = "HoldError";
  }
}

interface PaidRow extends QueryResultRow { id: string; provider: string; provider_ref: string | null; payment_account_id: string | null; amount_minor: string; refunded_minor: string | null; currency: string }

/** Online payments of an invoice, newest first. Only these can be given back through a provider. */
const ONLINE_SQL = `SELECT id, provider, provider_ref, payment_account_id, amount_minor, refunded_minor, currency FROM invoice_payments
      WHERE invoice_id = $1 AND status = 'succeeded' AND provider IN ('stripe', 'razorpay', 'simulated') AND (provider_ref IS NULL OR provider_ref NOT LIKE '%#returned:%') ORDER BY created_at DESC, id DESC`;

/**
 * Compare what came in with what was owed. Called after every payment and whenever an unsettled charge settles.
 * Idempotent: one hold per payment, and nothing is held while a charge is still being checked.
 */
export async function checkOverpayment(dataId: string, invoiceId: string): Promise<void> {
  if (!(await tableExists("payment_holds"))) return;
  const live = await queryOne<{ status: string }>(`SELECT status FROM invoices WHERE id = $1 AND user_id = $2`, [invoiceId, dataId]);
  if (!live || live.status === "void") return;
  if (await unsettledCharge(dataId, invoiceId)) return;
  let made: Array<{ id: string; payment_id: string; amount: number; currency: string; number: string; credited: boolean }> = [];
  await withRetry(() =>
    transaction(async (c) => {
      made = [];
      // One check at a time per invoice: two at once would each hold a different payment for the same extra money.
      const inv = (await c.query<{ total_minor: string; paid_minor: string; number: string; contact_id: string | null }>(`UPDATE invoices SET updated_at = updated_at WHERE id = $1 AND user_id = $2 AND status <> 'void' RETURNING total_minor, paid_minor, number, contact_id`, [invoiceId, dataId])).rows[0];
      if (!inv) return;
      const open = (await c.query<HoldRow & QueryResultRow>(`SELECT ${COLS} FROM payment_holds WHERE user_id = $1 AND invoice_id = $2 AND status IN ('checking', 'held', 'resolving')`, [dataId, invoiceId])).rows;
      // Credits count from when they were written: what came in after that is money nobody owed any more.
      const credits = (await c.query<{ total_minor: string; created_at: string | Date }>(`SELECT n.total_minor, n.created_at FROM credit_notes n JOIN invoices i ON i.id = n.invoice_id AND i.user_id = n.user_id AND i.currency = n.currency WHERE n.invoice_id = $1 AND n.user_id = $2 AND n.status <> 'draft'`, [invoiceId, dataId])).rows;
      const pays = credits.length === 0 ? [] : (await c.query<{ id: string; amount_minor: string; refunded_minor: string | null; created_at: string | Date }>(`SELECT id, amount_minor, refunded_minor, created_at FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' ORDER BY created_at DESC, id DESC`, [invoiceId])).rows;
      let excess = crossedOverpayment(
        Number(inv.total_minor),
        Number(inv.paid_minor),
        pays.map((p) => ({ id: p.id, at: new Date(p.created_at).getTime(), net_minor: Number(p.amount_minor) - Number(p.refunded_minor ?? 0) })),
        credits.map((n) => ({ at: new Date(n.created_at).getTime(), amount_minor: Number(n.total_minor) }))
      );
      excess -= open.filter((h) => h.status !== "checking").reduce((s, h) => s + Number(h.amount_minor), 0);
      if (excess <= 0) return;
      for (const p of (await c.query<PaidRow>(ONLINE_SQL, [invoiceId])).rows) {
        if (excess <= 0) break;
        if (open.some((h) => h.payment_id === p.id && h.status !== "checking")) continue;
        const amount = Math.min(excess, Number(p.amount_minor) - Number(p.refunded_minor ?? 0));
        if (amount <= 0) continue;
        const res = await c.query<{ id: string }>(
          `INSERT INTO payment_holds (id, user_id, dedupe_key, invoice_id, payment_id, contact_id, amount_minor, currency, status, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'held','overpaid')
           ON CONFLICT (user_id, dedupe_key) DO UPDATE SET status = 'held', amount_minor = $7, reason = 'overpaid', updated_at = NOW() WHERE payment_holds.status IN ('checking', 'cleared') RETURNING id`,
          [randomUUID(), dataId, `payment:${p.id}`, invoiceId, p.id, inv.contact_id, amount, p.currency]
        );
        if (!res.rows[0]) continue;
        excess -= amount;
        made.push({ id: res.rows[0].id, payment_id: p.id, amount, currency: p.currency, number: inv.number, credited: credits.length > 0 });
      }
    })
  );
  for (const m of made) {
    await emitEvent(dataId, { type: "payment.overpaid", entity: "invoice", entityId: invoiceId, data: { hold_id: m.id, payment_id: m.payment_id, amount_minor: m.amount, currency: m.currency, number: m.number } });
    await notifyTeam(dataId, m.credited ? `Invoice ${m.number}: more came in than was owed` : `Invoice ${m.number} was paid twice`, "More came in than was owed. The extra amount is held: refund it or keep it as a deposit for the customer, under Settings, Payments.", { hold_id: m.id, invoice_id: invoiceId });
  }
  // Nothing is unsettled any more: whatever was only being checked turned out fine.
  await query(`UPDATE payment_holds SET status = 'cleared', resolved_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND invoice_id = $2 AND status = 'checking'`, [dataId, invoiceId]);
}

/** A customer paid while another charge on the invoice is unsettled: mark the payment until that is known. */
export async function holdWhileUnsettled(dataId: string, invoiceId: string, paymentId: string, amountMinor: number, currency: string): Promise<boolean> {
  if (!(await tableExists("payment_holds")) || !(await unsettledCharge(dataId, invoiceId))) return false;
  const contact = await queryOne<{ contact_id: string | null; number: string }>(`SELECT contact_id, number FROM invoices WHERE id = $1 AND user_id = $2`, [invoiceId, dataId]);
  const row = await queryOne<{ id: string }>(
    `INSERT INTO payment_holds (id, user_id, dedupe_key, invoice_id, payment_id, contact_id, amount_minor, currency, status, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'checking','unsettled_charge')
     ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING id`,
    [randomUUID(), dataId, `payment:${paymentId}`, invoiceId, paymentId, contact?.contact_id ?? null, amountMinor, currency]
  );
  if (row) await notifyTeam(dataId, `Invoice ${contact?.number ?? ""}: two payments may cross`, "The customer paid by link while a card charge is still being checked. If both went through, the extra amount is held for you to refund or credit.", { hold_id: row.id, invoice_id: invoiceId });
  return Boolean(row);
}

/**
 * A payment through a real provider for an invoice that is void: recorded (the books take it either way) and held
 * for a decision. True the first time.
 */
export async function recordOnClosedInvoice(invoiceId: string, p: { provider: string; providerRef: string; amountMinor: number; currency: string; accountId: string | null }): Promise<boolean> {
  const owner = await queryOne<{ user_id: string; number: string; contact_id: string | null }>(`SELECT user_id, number, contact_id FROM invoices WHERE id = $1`, [invoiceId]);
  if (!owner) return false;
  const { insertPaymentRow, recomputeInvoiceStatus } = await import("@/lib/money/invoices");
  const find = () => queryOne<{ id: string; status: string }>(`SELECT id, status FROM invoice_payments WHERE invoice_id = $1 AND provider = $2 AND provider_ref = $3 LIMIT 1`, [invoiceId, p.provider, p.providerRef]);
  const before = await find();
  if (before && before.status !== "succeeded") await query(`UPDATE invoice_payments SET status = 'succeeded', amount_minor = $2, currency = $3, created_at = NOW() WHERE id = $1 AND status <> 'succeeded'`, [before.id, p.amountMinor, p.currency]);
  else if (!before) {
    await insertPaymentRow({ invoiceId, provider: p.provider, providerRef: p.providerRef, amountMinor: p.amountMinor, currency: p.currency, status: "succeeded", accountId: p.accountId }).catch((err: unknown) => {
      const code = (err as { code?: unknown }).code ?? (err as { cause?: { code?: unknown } }).cause?.code;
      if (code !== "23505") throw err;
    });
  }
  const row = await find();
  if (!row) return false;
  await recomputeInvoiceStatus(invoiceId);
  if (!(await tableExists("payment_holds"))) return before?.status !== "succeeded";
  const made = await queryOne<{ id: string }>(
    `INSERT INTO payment_holds (id, user_id, dedupe_key, invoice_id, payment_id, contact_id, amount_minor, currency, status, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'held','unplaced') ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING id`,
    [randomUUID(), owner.user_id, `payment:${row.id}`, invoiceId, row.id, owner.contact_id, p.amountMinor, p.currency]
  );
  if (made) await notifyTeam(owner.user_id, `A payment came in for closed invoice ${owner.number}`, "The invoice is void. Refund the payment or keep it as a deposit for the customer, under Settings, Payments.", { hold_id: made.id, invoice_id: invoiceId });
  return Boolean(made);
}

/** A charge that succeeded late and that could not be recorded on its invoice at all. */
export async function holdUnplacedCharge(c: ChargeRow, why: string): Promise<void> {
  if (!(await tableExists("payment_holds"))) return;
  const row = await queryOne<{ id: string }>(
    `INSERT INTO payment_holds (id, user_id, dedupe_key, invoice_id, charge_id, amount_minor, currency, status, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,'held','unplaced') ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING id`,
    [randomUUID(), c.user_id, `charge:${c.id}`, c.invoice_id, c.id, Number(c.amount_minor), c.currency]
  );
  if (row) await notifyTeam(c.user_id, "A card was charged for a closed invoice", `The charge could not be put on its invoice (${why.slice(0, 120)}). Refund it under Settings, Payments.`, { hold_id: row.id, invoice_id: c.invoice_id });
}

export interface HoldDTO {
  id: string;
  invoice_id: string | null;
  invoice_number: string | null;
  contact_id: string | null;
  contact_name: string | null;
  amount_minor: number;
  currency: string;
  status: HoldRow["status"];
  reason: string;
  can_credit: boolean;
  created_at: string;
}

export async function listHolds(dataId: string, opts: { open?: boolean; limit?: number } = {}): Promise<HoldDTO[]> {
  if (!(await tableExists("payment_holds"))) return [];
  const rows = await query<HoldRow & { invoice_number: string | null; contact_name: string | null }>(
    `SELECT ${COLS.split(", ").map((c) => `h.${c}`).join(", ")}, i.number AS invoice_number, c.full_name AS contact_name FROM payment_holds h
       LEFT JOIN invoices i ON i.id = h.invoice_id AND i.user_id = h.user_id LEFT JOIN crm_contacts c ON c.id = h.contact_id AND c.user_id = h.user_id
      WHERE h.user_id = $1 ${opts.open === false ? "" : "AND h.status IN ('checking', 'held', 'resolving')"} ORDER BY h.created_at DESC LIMIT $2`,
    [dataId, Math.min(Math.max(opts.limit ?? 50, 1), 200)]
  );
  return rows.map((r) => ({
    id: r.id, invoice_id: r.invoice_id, invoice_number: r.invoice_number, contact_id: r.contact_id, contact_name: r.contact_name, amount_minor: Number(r.amount_minor), currency: r.currency, status: r.status, reason: r.reason,
    can_credit: Boolean(r.payment_id), created_at: new Date(r.created_at).toISOString(),
  }));
}

/** Money on an invoice that is held for a decision. */
export async function openHoldTotal(dataId: string, invoiceId: string): Promise<number> {
  if (!(await tableExists("payment_holds"))) return 0;
  const r = await queryOne<{ s: string | null }>(`SELECT SUM(amount_minor) AS s FROM payment_holds WHERE user_id = $1 AND invoice_id = $2 AND status IN ('held', 'resolving')`, [dataId, invoiceId]);
  return Number(r?.s ?? 0);
}

/** Refund the extra, or keep it as a deposit the customer can use or get back later. Claimed first, so two clicks do it once. */
export async function resolveHold(dataId: string, id: string, action: "refund" | "credit", actor: string): Promise<HoldDTO> {
  if (!(await tableExists("payment_holds"))) throw new HoldError("not_found", "Not found", 404);
  const h = await withRetry(() => queryOne<HoldRow>(`UPDATE payment_holds SET status = 'resolving', resolved_by = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'held' RETURNING ${COLS}`, [id, dataId, actor]));
  if (!h) {
    const cur = await queryOne<{ status: string }>(`SELECT status FROM payment_holds WHERE id = $1 AND user_id = $2`, [id, dataId]);
    if (!cur) throw new HoldError("not_found", "Not found", 404);
    throw new HoldError("not_held", cur.status === "checking" ? "The other payment is still being checked. Try again later." : "This was already decided.", 409);
  }
  const back = (): Promise<unknown> => query(`UPDATE payment_holds SET status = 'held', resolved_by = NULL, updated_at = NOW() WHERE id = $1 AND status = 'resolving'`, [id]);
  const amount = Number(h.amount_minor);
  // Refunded on the invoice in the meantime: the extra is not there any more, and giving it back again would be the customer's money twice.
  const now = h.reason === "overpaid" && h.invoice_id ? await queryOne<{ extra: string; free: string | null }>(`SELECT paid_minor + ${creditedSql()} - total_minor AS extra, (SELECT p.amount_minor - COALESCE(p.refunded_minor, 0) FROM invoice_payments p WHERE p.id = $3 AND p.invoice_id = invoices.id) AS free FROM invoices WHERE id = $1 AND user_id = $2`, [h.invoice_id, dataId, h.payment_id]) : null;
  if (now && (Number(now.extra) < amount || (now.free !== null && Number(now.free) < amount))) {
    await query(`UPDATE payment_holds SET status = 'cleared', resolved_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'resolving'`, [id]);
    throw new HoldError("not_overpaid", "The extra money has already gone back.", 409);
  }
  let ref: string;
  try {
    if (action === "refund") ref = await refundHold(dataId, h, amount);
    else {
      if (!h.payment_id || !h.invoice_id) throw new HoldError("not_creditable", "This can only be refunded.", 409);
      ref = await creditHold(dataId, h, amount, actor);
    }
  } catch (err) {
    await back();
    throw err;
  }
  await query(`UPDATE payment_holds SET status = $2, resolution_ref = $3, resolved_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'resolving'`, [id, action === "refund" ? "refunded" : "credited", ref]);
  const inv = h.invoice_id ? await queryOne<{ number: string; contact_name: string | null }>(`SELECT i.number, c.full_name AS contact_name FROM invoices i LEFT JOIN crm_contacts c ON c.id = i.contact_id AND c.user_id = i.user_id WHERE i.id = $1 AND i.user_id = $2`, [h.invoice_id, dataId]) : null;
  return { id: h.id, invoice_id: h.invoice_id, invoice_number: inv?.number ?? null, contact_id: h.contact_id, contact_name: inv?.contact_name ?? null, amount_minor: amount, currency: h.currency, status: action === "refund" ? "refunded" : "credited", reason: h.reason, can_credit: Boolean(h.payment_id), created_at: new Date(h.created_at).toISOString() };
}

async function refundHold(dataId: string, h: HoldRow, amount: number): Promise<string> {
  if (h.payment_id && h.invoice_id) {
    const { refundPayment } = await import("@/lib/money/credit-notes");
    return (await refundPayment(dataId, h.invoice_id, { paymentId: h.payment_id, amount_minor: amount, reason: "Paid twice" })).refund_ref;
  }
  const c = h.charge_id ? await queryOne<ChargeRow>(`SELECT id, payment_account_id, provider, provider_ref, currency FROM payment_charges WHERE id = $1 AND user_id = $2`, [h.charge_id, dataId]) : null;
  if (!c?.provider_ref) throw new HoldError("not_refundable", "There is no payment to refund.", 409);
  return (await refundOnce({ dataId, key: `hold:${h.id}`, source: { kind: "charge", id: c.id }, accountId: c.payment_account_id, providerId: c.provider, providerRef: c.provider_ref, amountMinor: amount, currency: c.currency, reason: "Paid twice" })).refundRef;
}

/**
 * Move the extra from the invoice to a held deposit: the payment is lowered as a refund would lower it (the books
 * take it off the customer's account) and the deposit is received (the books carry it as money owed to them).
 */
async function creditHold(dataId: string, h: HoldRow, amount: number, actor: string): Promise<string> {
  const p = await queryOne<PaidRow>(`SELECT id, provider, provider_ref, payment_account_id, amount_minor, refunded_minor, currency FROM invoice_payments WHERE id = $1 AND invoice_id = $2 AND status = 'succeeded'`, [h.payment_id, h.invoice_id]);
  if (!p) throw new HoldError("not_creditable", "The payment is not there any more.", 409);
  const already = Number(p.refunded_minor ?? 0);
  if (amount > Number(p.amount_minor) - already) throw new HoldError("not_creditable", "Part of this was refunded meanwhile.", 409);
  const depositId = randomUUID();
  await withRetry(() =>
    transaction(async (c) => {
      const moved = await c.query(`UPDATE invoice_payments SET refunded_minor = COALESCE(refunded_minor, 0) + $2, refunded_at = NOW(), refund_ref = $4 WHERE id = $1 AND COALESCE(refunded_minor, 0) = $3 RETURNING id`, [p.id, amount, already, `deposit:${depositId}`]);
      if (moved.rows.length === 0) throw new HoldError("busy", "The payment changed. Try again.", 409);
      await c.query(
        `INSERT INTO deposits (id, user_id, contact_id, dedupe_key, source_kind, source_id, invoice_id, label, amount_minor, currency, status, applied_minor, refunded_minor, forfeited_minor, refundable, cutoff_hours, provider, provider_ref, payment_account_id, paid_at, created_by)
         VALUES ($1,$2,$3,$4,'manual',NULL,NULL,$5,$6,$7,'held',0,0,0,TRUE,0,$8,$9,$10,NOW(),$11)`,
        [depositId, dataId, h.contact_id, `hold:${h.id}`, "Paid in addition", amount, p.currency, p.provider, p.provider_ref, p.payment_account_id, actor]
      );
      await c.query(
        `INSERT INTO deposit_movements (id, user_id, deposit_id, kind, ref_key, amount_minor, currency, provider, provider_ref, note, actor) VALUES ($1,$2,$3,'received','received',$4,$5,$6,$7,$8,$9)`,
        [randomUUID(), dataId, depositId, amount, p.currency, p.provider, p.provider_ref, "Moved from an overpaid invoice", actor]
      );
    })
  );
  const { recomputeInvoiceStatus } = await import("@/lib/money/invoices");
  await recomputeInvoiceStatus(h.invoice_id as string);
  return `deposit:${depositId}`;
}

/** Cron: a decision interrupted half way is finished or opened again, from what actually happened. */
export async function resumeHolds(limit = 50, now: Date = new Date()): Promise<{ resumed: number }> {
  if (!(await tableExists("payment_holds"))) return { resumed: 0 };
  const rows = await query<HoldRow & { updated_at: string | Date }>(`SELECT ${COLS}, updated_at FROM payment_holds WHERE status = 'resolving' AND updated_at < $1 ORDER BY updated_at ASC LIMIT $2`, [new Date(now.getTime() - 30 * 60_000).toISOString(), limit]);
  for (const h of rows) {
    const deposit = await queryOne<{ id: string }>(`SELECT id FROM deposits WHERE user_id = $1 AND dedupe_key = $2`, [h.user_id, `hold:${h.id}`]);
    const refund = deposit ? null : await queryOne<{ id: string; refund_ref: string | null }>(`SELECT id, refund_ref FROM payment_refunds WHERE user_id = $1 AND source_id = $2 AND amount_minor = $3 AND created_at >= $4 AND status <> 'failed' LIMIT 1`, [h.user_id, h.payment_id ?? h.charge_id, Number(h.amount_minor), h.updated_at]);
    const status = deposit ? "credited" : refund ? "refunded" : "held";
    await query(`UPDATE payment_holds SET status = $2, resolution_ref = $3, resolved_at = CASE WHEN $2 = 'held' THEN NULL ELSE NOW() END, updated_at = NOW() WHERE id = $1 AND status = 'resolving'`, [h.id, status, deposit ? `deposit:${deposit.id}` : (refund?.refund_ref ?? null)]);
  }
  return { resumed: rows.length };
}
