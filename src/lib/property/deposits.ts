import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { refundPayment } from "@/lib/money/credit-notes";
import { getInvoice, insertPaymentRow, listPayments, recordPayment } from "@/lib/money/invoices";
import { issueInvoice } from "./billing";
import { isUniqueViolation, notFound, PropertyError } from "./errors";
import { ymd, type DepositRelease } from "./pure";
import { iso, type Ts } from "./store";
import { creditedSql } from "@/lib/money/credits";

/**
 * Deposits are other people's money: the deposit invoice credits the "deposits held" liability
 * (its line is marked `ledger: "deposit"`), and every release moves out of that liability:
 *
 *   refund, bank / cash    DR deposits held   CR bank          (deposit entry posts it)
 *   refund, provider       DR deposits held   CR receivable    (a payment, provider `security_deposit`, on the deposit invoice: it offsets
 *                                                                the provider refund, which debits the receivable, so nothing is owed again)
 *   deduct                 DR deposits held   CR receivable    (a payment, provider `security_deposit`, on a charge invoice)
 *
 * `released_minor` is claimed with a conditional UPDATE before anything else, so two people releasing
 * at once can never hand back more than is held.
 */

export interface DepositDTO {
  id: string;
  ref_kind: "lease" | "hire";
  ref_id: string;
  contact_id: string | null;
  currency: string;
  required_minor: number;
  received_minor: number;
  released_minor: number;
  held_minor: number;
  invoice_id: string | null;
  created_at: string;
}
export interface DepositEntryDTO {
  id: string;
  kind: string;
  status: string;
  amount_minor: number;
  currency: string;
  method: string;
  reference: string | null;
  invoice_id: string | null;
  note: string | null;
  created_at: string;
}
interface Row { id: string; ref_kind: string; ref_id: string; contact_id: string | null; currency: string; required_minor: string; received_minor: string; released_minor: string; invoice_id: string | null; created_at: Ts }
const COLS = `id, ref_kind, ref_id, contact_id, currency, required_minor, received_minor, released_minor, invoice_id, created_at`;
const toDeposit = (r: Row): DepositDTO => ({
  id: r.id, ref_kind: r.ref_kind === "hire" ? "hire" : "lease", ref_id: r.ref_id, contact_id: r.contact_id, currency: r.currency, required_minor: Number(r.required_minor), received_minor: Number(r.received_minor), released_minor: Number(r.released_minor),
  held_minor: Math.max(0, Number(r.received_minor) - Number(r.released_minor)), invoice_id: r.invoice_id, created_at: iso(r.created_at),
});

export async function getDeposit(dataId: string, id: string): Promise<DepositDTO | null> {
  const r = await queryOne<Row>(`SELECT ${COLS} FROM prop_deposits WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return r ? toDeposit(r) : null;
}
export async function depositFor(dataId: string, kind: "lease" | "hire", refId: string): Promise<DepositDTO | null> {
  const r = await queryOne<Row>(`SELECT ${COLS} FROM prop_deposits WHERE user_id = $1 AND ref_kind = $2 AND ref_id = $3`, [dataId, kind, refId]);
  return r ? syncDeposit(dataId, toDeposit(r)) : null;
}
export async function listDeposits(dataId: string): Promise<Array<DepositDTO & { label: string; contact_name: string | null }>> {
  const rows = await query<Row & { label: string | null; contact_name: string | null }>(
    `SELECT d.id, d.ref_kind, d.ref_id, d.contact_id, d.currency, d.required_minor, d.received_minor, d.released_minor, d.invoice_id, d.created_at, COALESCE(l.number, h.number) AS label, c.full_name AS contact_name
       FROM prop_deposits d LEFT JOIN prop_leases l ON l.id = d.ref_id AND l.user_id = d.user_id AND d.ref_kind = 'lease' LEFT JOIN hire_bookings h ON h.id = d.ref_id AND h.user_id = d.user_id AND d.ref_kind = 'hire'
       LEFT JOIN crm_contacts c ON c.id = d.contact_id AND c.user_id = d.user_id WHERE d.user_id = $1 ORDER BY d.created_at DESC LIMIT 500`,
    [dataId]
  );
  return rows.map((r) => ({ ...toDeposit(r), label: r.label ?? "", contact_name: r.contact_name }));
}
export async function listDepositEntries(dataId: string, depositId: string): Promise<DepositEntryDTO[]> {
  const rows = await query<Omit<DepositEntryDTO, "amount_minor" | "created_at"> & { amount_minor: string; created_at: Ts }>(
    `SELECT id, kind, status, amount_minor, currency, method, reference, invoice_id, note, created_at FROM prop_deposit_entries WHERE user_id = $1 AND deposit_id = $2 ORDER BY created_at ASC, id ASC`,
    [dataId, depositId]
  );
  return rows.map((r) => ({ ...r, amount_minor: Number(r.amount_minor), created_at: iso(r.created_at) }));
}

/** Refresh what has been received from the deposit invoice's payments (part payments included). */
export async function syncDeposit(dataId: string, d: DepositDTO): Promise<DepositDTO> {
  if (!d.invoice_id) return d;
  // A refund made on the invoice itself (not through a release) is money that is not held any more, so it cannot be handed back again.
  const sum = await queryOne<{ s: string | null; back: string | null; released: string | null }>(
    `SELECT (SELECT SUM(amount_minor) FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' AND provider <> 'security_deposit') AS s,
            (SELECT SUM(COALESCE(refunded_minor, 0)) FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded') AS back,
            (SELECT SUM(amount_minor) FROM prop_deposit_entries WHERE user_id = $2 AND deposit_id = $3 AND kind = 'refund' AND method = 'provider' AND status <> 'failed') AS released`,
    [d.invoice_id, dataId, d.id]
  );
  const elsewhere = Math.max(0, Number(sum?.back ?? 0) - Number(sum?.released ?? 0));
  const received = Math.max(0, Math.min(Number(sum?.s ?? 0) - elsewhere, d.required_minor));
  if (received === d.received_minor) return d;
  const r = await withRetry(() => queryOne<Row>(`UPDATE prop_deposits SET received_minor = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING ${COLS}`, [d.id, dataId, received]));
  return r ? toDeposit(r) : d;
}

export async function syncDepositForInvoice(dataId: string, invoiceId: string): Promise<void> {
  const r = await queryOne<Row>(`SELECT ${COLS} FROM prop_deposits WHERE user_id = $1 AND invoice_id = $2`, [dataId, invoiceId]);
  if (r) await syncDeposit(dataId, toDeposit(r));
}

/** One deposit per lease or hire booking, with its invoice. Safe to call again. */
export async function ensureDeposit(dataId: string, o: { refKind: "lease" | "hire"; refId: string; contactId: string | null; currency: string; amountMinor: number; dueDate: string; label: string; send: boolean }): Promise<DepositDTO | null> {
  if (o.amountMinor <= 0) return null;
  await query(
    `INSERT INTO prop_deposits (id, user_id, ref_kind, ref_id, contact_id, currency, required_minor) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (user_id, ref_kind, ref_id) DO NOTHING`,
    [randomUUID(), dataId, o.refKind, o.refId, o.contactId, o.currency, o.amountMinor]
  );
  const d = await depositFor(dataId, o.refKind, o.refId);
  if (!d || d.invoice_id) return d;
  const inv = await issueInvoice(dataId, {
    marker: `prop-deposit:${d.id}`, contactId: d.contact_id, currency: d.currency, dueDate: o.dueDate, send: o.send, notes: "Refundable deposit",
    items: [{ description: o.label.slice(0, 500), qty: 1, unit_minor: d.required_minor, tax_rate_bp: 0, ledger: "deposit" }],
  });
  const set = await withRetry(() => query(`UPDATE prop_deposits SET invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND invoice_id IS NULL RETURNING id`, [d.id, dataId, inv.id]));
  if (set.length === 0) {
    // Another request issued it first; a second copy must not be left in receivables.
    const kept = await getDeposit(dataId, d.id);
    if (kept?.invoice_id && kept.invoice_id !== inv.id) await query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND paid_minor = 0`, [inv.id, dataId]);
  }
  return getDeposit(dataId, d.id);
}

export async function ensureLeaseDeposit(dataId: string, leaseId: string): Promise<DepositDTO | null> {
  const l = await queryOne<{ id: string; number: string; contact_id: string; currency: string; deposit_minor: string; start_date: string; auto_send: boolean; unit_name: string; status: string }>(
    `SELECT l.id, l.number, l.contact_id, l.currency, l.deposit_minor, l.start_date::text AS start_date, l.auto_send, l.status, u.name AS unit_name FROM prop_leases l JOIN prop_units u ON u.id = l.unit_id AND u.user_id = l.user_id WHERE l.user_id = $1 AND l.id = $2`,
    [dataId, leaseId]
  );
  if (!l) throw notFound("Lease");
  if (!["signed", "active", "notice"].includes(l.status)) throw new PropertyError("conflict", "Ask for the deposit once the lease is signed", 409);
  const today = ymd(new Date());
  return ensureDeposit(dataId, { refKind: "lease", refId: l.id, contactId: l.contact_id, currency: l.currency, amountMinor: Number(l.deposit_minor), dueDate: l.start_date > today ? l.start_date : today, label: `Deposit, lease ${l.number} (${l.unit_name})`, send: l.auto_send });
}

/** A renewal carries the deposit over. Nothing moves when the new lease already has one. */
export async function moveDeposit(dataId: string, fromLeaseId: string, toLeaseId: string): Promise<void> {
  const taken = await queryOne(`SELECT id FROM prop_deposits WHERE user_id = $1 AND ref_kind = 'lease' AND ref_id = $2`, [dataId, toLeaseId]);
  if (!taken) await query(`UPDATE prop_deposits SET ref_id = $3, updated_at = NOW() WHERE user_id = $1 AND ref_kind = 'lease' AND ref_id = $2`, [dataId, fromLeaseId, toLeaseId]);
}

async function finishEntry(dataId: string, id: string, status: "done" | "failed", reference?: string | null): Promise<void> {
  await withRetry(() => query(`UPDATE prop_deposit_entries SET status = $3, reference = COALESCE($4, reference), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING id`, [id, dataId, status, reference ?? null]));
}

/** Give some of the deposit back, or use it to settle a charge invoice. The amount is claimed first. */
export async function releaseDeposit(dataId: string, depositId: string, input: z.infer<typeof DepositRelease>, actor: string, opts: { onSent?: () => void } = {}): Promise<{ deposit: DepositDTO; entry_id: string }> {
  const found = await getDeposit(dataId, depositId);
  if (!found) throw notFound("Deposit");
  const d = await syncDeposit(dataId, found);
  const method = input.kind === "deduct" ? "deduct" : input.method ?? "bank";
  let invoiceId: string | null = null;
  let amount = input.amount_minor;
  if (input.kind === "deduct") {
    if (!input.invoice_id) throw new PropertyError("invoice_required", "Choose the invoice the deposit pays");
    const inv = await getInvoice(dataId, input.invoice_id);
    if (!inv || inv.contact_id !== d.contact_id || inv.id === d.invoice_id) throw notFound("Invoice");
    if (inv.currency !== d.currency) throw new PropertyError("currency", "The invoice is in a different currency", 409);
    const open = inv.outstanding_minor;
    if (["draft", "void", "paid"].includes(inv.status) || open <= 0) throw new PropertyError("nothing_due", "Nothing is due on that invoice", 409);
    amount = Math.min(amount, open);
    invoiceId = inv.id;
  }
  const entryId = randomUUID();
  let ok = false;
  await withRetry(() =>
    transaction(async (c) => {
      const r = await c.query(`UPDATE prop_deposits SET released_minor = released_minor + $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND released_minor + $3 <= received_minor RETURNING id`, [depositId, dataId, amount]);
      ok = (r.rowCount ?? 0) > 0;
      if (ok) await c.query(`INSERT INTO prop_deposit_entries (id, user_id, deposit_id, kind, status, amount_minor, currency, method, reference, invoice_id, note, created_by) VALUES ($1,$2,$3,$4,'pending',$5,$6,$7,$8,$9,$10,$11)`, [entryId, dataId, depositId, input.kind, amount, d.currency, method, input.reference ?? null, invoiceId, input.note, actor]);
    })
  );
  if (!ok) throw new PropertyError("not_enough_held", "That is more than is held", 409, { held_minor: d.held_minor });
  let returned = 0;
  try {
    if (input.kind === "deduct" && invoiceId) {
      const done = await recordPayment({ invoiceId, provider: "security_deposit", providerRef: `dep_${entryId}`, amountMinor: amount, currency: d.currency });
      returned = amount;
      opts.onSent?.();
      if (done.duplicate) console.warn(`[property] deposit entry ${entryId} was already recorded`);
      await finishEntry(dataId, entryId, "done");
    } else if (method === "provider") {
      returned = await refundThroughProvider(dataId, d, amount, input.note, opts.onSent);
      if (returned === 0) throw new PropertyError("not_refundable", "No online payment of this deposit is left to refund. Refund it by bank or cash.", 409);
      if (returned < amount) await giveBackClaim(dataId, depositId, entryId, amount - returned, returned);
      await settleReturned(dataId, d.invoice_id, entryId, returned, d.currency);
      await finishEntry(dataId, entryId, "done");
    } else {
      await finishEntry(dataId, entryId, "done");
      // Cash and bank are handed back by a person: recording it is the release.
      opts.onSent?.();
    }
  } catch (err) {
    // A payment row written before the failure means the money did move: keep the claim.
    const landed = input.kind === "deduct" && invoiceId ? await queryOne(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider = 'security_deposit' AND provider_ref = $2`, [invoiceId, `dep_${entryId}`]) : null;
    if (landed) await finishEntry(dataId, entryId, "done").catch(() => undefined);
    else if (returned === 0) {
      await withRetry(() => query(`UPDATE prop_deposits SET released_minor = released_minor - $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [depositId, dataId, amount])).catch((e) => console.error("[property] could not release a deposit claim:", e));
      await finishEntry(dataId, entryId, "failed").catch(() => undefined);
    }
    throw err;
  }
  void emitEvent(dataId, { type: "deposit.released", entity: "prop_deposit_entry", entityId: entryId, data: { deposit_id: depositId, kind: input.kind, amount_minor: returned || amount, currency: d.currency } });
  const out = await getDeposit(dataId, depositId);
  return { deposit: out ?? d, entry_id: entryId };
}

/**
 * What went back through the provider is settled on the deposit invoice from the deposit itself, so the invoice does
 * not look unpaid. Written directly: no receipt is sent for it, and a second run finds the row.
 */
async function settleReturned(dataId: string, invoiceId: string | null, entryId: string, amount: number, currency: string): Promise<void> {
  if (!invoiceId || amount <= 0) return;
  try {
    await insertPaymentRow({ invoiceId, provider: "security_deposit", providerRef: `dep_${entryId}`, amountMinor: amount, currency, status: "succeeded", accountId: null });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return;
  }
  const paid = `(SELECT COALESCE(SUM(p.amount_minor - COALESCE(p.refunded_minor, 0)), 0) FROM invoice_payments p WHERE p.invoice_id = invoices.id AND p.status = 'succeeded')`;
  await withRetry(() => query(`UPDATE invoices SET paid_minor = ${paid}, status = CASE WHEN ${paid} + ${creditedSql()} >= total_minor THEN 'paid' ELSE status END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'void'`, [invoiceId, dataId]));
}

async function giveBackClaim(dataId: string, depositId: string, entryId: string, unused: number, used: number): Promise<void> {
  await withRetry(() =>
    transaction(async (c) => {
      await c.query(`UPDATE prop_deposits SET released_minor = released_minor - $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [depositId, dataId, unused]);
      await c.query(`UPDATE prop_deposit_entries SET amount_minor = $3 WHERE id = $1 AND user_id = $2`, [entryId, dataId, used]);
    })
  );
}

/** Refund the deposit invoice's online payments, oldest first; returns what actually went back. */
async function refundThroughProvider(dataId: string, d: DepositDTO, amount: number, reason: string, onSent?: () => void): Promise<number> {
  if (!d.invoice_id) return 0;
  let left = amount;
  for (const p of await listPayments(d.invoice_id)) {
    if (left <= 0) break;
    const free = Number(p.amount_minor) - Number(p.refunded_minor ?? 0);
    if (p.status !== "succeeded" || free <= 0 || !["stripe", "razorpay", "simulated"].includes(p.provider)) continue;
    const part = Math.min(free, left);
    try {
      await refundPayment(dataId, d.invoice_id, { paymentId: p.id, amount_minor: part, reason }, { onSent });
      left -= part;
    } catch (err) {
      if (left === amount) throw err;
      console.error(`[property] deposit refund stopped after ${amount - left}:`, err);
      break;
    }
  }
  // The deposit was handed back, so the invoice must not be chased again.
  if (left < amount) await query(`UPDATE invoices SET due_at = NULL, status = CASE WHEN status = 'overdue' THEN 'sent' ELSE status END, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [d.invoice_id, dataId]);
  return amount - left;
}

/**
 * Cron: a release interrupted between its claim and its end. A deduction is done when its payment exists, bank and
 * cash are done (a person handed the money over), and a provider refund is judged by what really went back.
 */
export async function resumeDepositReleases(now: Date = new Date(), limit = 50): Promise<number> {
  const rows = await query<{ id: string; user_id: string; deposit_id: string; kind: string; method: string; amount_minor: string; currency: string; invoice_id: string | null; deposit_invoice: string | null }>(
    `SELECT e.id, e.user_id, e.deposit_id, e.kind, e.method, e.amount_minor, e.currency, e.invoice_id, d.invoice_id AS deposit_invoice FROM prop_deposit_entries e JOIN prop_deposits d ON d.id = e.deposit_id AND d.user_id = e.user_id
      WHERE e.status = 'pending' AND e.updated_at < $1 ORDER BY e.updated_at ASC LIMIT $2`,
    [new Date(now.getTime() - 30 * 60_000).toISOString(), limit]
  );
  let n = 0;
  for (const r of rows) {
    const amount = Number(r.amount_minor);
    let moved = amount;
    if (r.kind === "deduct") moved = (await queryOne(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider = 'security_deposit' AND provider_ref = $2`, [r.invoice_id, `dep_${r.id}`])) ? amount : 0;
    else if (r.method === "provider") {
      const sum = await queryOne<{ back: string; noted: string }>(
        `SELECT COALESCE((SELECT SUM(COALESCE(refunded_minor, 0)) FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded'), 0) AS back,
                COALESCE((SELECT SUM(amount_minor) FROM prop_deposit_entries WHERE user_id = $2 AND deposit_id = $3 AND kind = 'refund' AND method = 'provider' AND status = 'done'), 0) AS noted`,
        [r.deposit_invoice, r.user_id, r.deposit_id]
      );
      moved = Math.max(0, Math.min(amount, Number(sum?.back ?? 0) - Number(sum?.noted ?? 0)));
    }
    // Settled before it is marked done: the books read the entry once it is.
    if (moved > 0 && r.kind === "refund" && r.method === "provider") await settleReturned(r.user_id, r.deposit_invoice, r.id, moved, r.currency);
    const done = await withRetry(() => query(`UPDATE prop_deposit_entries SET status = $3, amount_minor = CASE WHEN $4::bigint > 0 THEN $4::bigint ELSE amount_minor END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING id`, [r.id, r.user_id, moved > 0 ? "done" : "failed", moved]));
    if (done.length === 0) continue;
    n++;
    if (moved < amount) await withRetry(() => query(`UPDATE prop_deposits SET released_minor = released_minor - $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND released_minor >= $3`, [r.deposit_id, r.user_id, amount - moved]));
    if (moved > 0) void emitEvent(r.user_id, { type: "deposit.released", entity: "prop_deposit_entry", entityId: r.id, data: { deposit_id: r.deposit_id, kind: r.kind, amount_minor: moved, resumed: true } });
  }
  return n;
}
