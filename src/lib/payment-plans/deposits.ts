import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { logger } from "@/lib/log/logger";
import { getInvoice, recordPayment } from "@/lib/money/invoices";
import { PaymentProviderError, PaymentsNotSetUpError } from "@/lib/payments/errors";
import { rememberObject } from "@/lib/payments/objects";
import { closeRefundByHand, refundOnce, type RefundOnceResult } from "@/lib/payments/refunds";
import { isOnlineProvider, providerFor } from "@/lib/payments/resolve";
import type { PaymentEvent } from "@/lib/payments/types";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { issueShareToken } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { PayFlexError, isUniqueViolation } from "./errors";
import { sendDepositRequest, sendDepositRefunded } from "./notify";
import { cancellationOutcome, depositRemaining, type DepositStatus } from "./pure";
import type { DepositQuote } from "./rules";

/**
 * Deposits.
 *
 * A deposit is the customer's money until it is earned, so it is a liability in the ledger:
 *   received   DR cash               CR customer deposits     (deposit_movements)
 *   applied    DR customer deposits  CR receivable            (an invoice payment with provider `deposit`)
 *   refunded   DR customer deposits  CR cash                  (deposit_movements)
 *   forfeited  DR customer deposits  CR other income          (deposit_movements)
 *
 * `status = 'held'` means there is a remainder to apply, refund or forfeit. Every operation that leaves this
 * database (a provider refund) or spans two tables (applying to an invoice) first claims the row into
 * `applying` / `refunding` with the amount and a stable reference, so two workers can never move the same money.
 */

export const DEPOSIT_PROVIDER = "deposit";
export const DEPOSIT_REF_PREFIX = "deposit:";
const MANUAL_METHODS = new Set(["manual", "cash", "bank"]);

export interface DepositDTO {
  id: string;
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  source_kind: string;
  source_id: string | null;
  invoice_id: string | null;
  label: string;
  amount_minor: number;
  applied_minor: number;
  refunded_minor: number;
  forfeited_minor: number;
  remaining_minor: number;
  currency: string;
  status: DepositStatus;
  refundable: boolean;
  cutoff_hours: number;
  expires_at: string | null;
  provider: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface DepositRow {
  id: string; user_id: string; contact_id: string | null; dedupe_key: string; source_kind: string; source_id: string | null; invoice_id: string | null; label: string;
  amount_minor: string | number; currency: string; status: DepositStatus; applied_minor: string | number; refunded_minor: string | number; forfeited_minor: string | number;
  refundable: boolean; cutoff_hours: number | string; expires_at: string | Date | null; provider: string | null; provider_ref: string | null; payment_account_id: string | null; paid_at: string | Date | null;
  op_minor: string | number | null; op_ref: string | null; op_invoice_id: string | null; op_at: string | Date | null; created_at: string | Date;
}
const COLS =
  "id, user_id, contact_id, dedupe_key, source_kind, source_id, invoice_id, label, amount_minor, currency, status, applied_minor, refunded_minor, forfeited_minor, refundable, cutoff_hours, expires_at, provider, provider_ref, payment_account_id, paid_at, op_minor, op_ref, op_invoice_id, op_at, created_at";
const PREFIXED = COLS.split(", ").map((c) => `d.${c}`).join(", ");
const REMAINING = "(amount_minor - applied_minor - refunded_minor - forfeited_minor)";

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
const nums = (r: DepositRow) => ({ amount_minor: Number(r.amount_minor), applied_minor: Number(r.applied_minor), refunded_minor: Number(r.refunded_minor), forfeited_minor: Number(r.forfeited_minor) });

function toDTO(r: DepositRow & { contact_name?: string | null; contact_email?: string | null }): DepositDTO {
  const n = nums(r);
  return {
    id: r.id, contact_id: r.contact_id, contact_name: r.contact_name ?? null, contact_email: r.contact_email ?? null, source_kind: r.source_kind, source_id: r.source_id, invoice_id: r.invoice_id,
    label: r.label, ...n, remaining_minor: r.paid_at ? depositRemaining(n) : 0, currency: r.currency, status: r.status, refundable: Boolean(r.refundable), cutoff_hours: Number(r.cutoff_hours),
    expires_at: iso(r.expires_at), provider: r.provider, paid_at: iso(r.paid_at), created_at: new Date(r.created_at).toISOString(),
  };
}

export async function getDepositRow(dataId: string, id: string): Promise<DepositRow | null> {
  return queryOne<DepositRow>(`SELECT ${COLS} FROM deposits WHERE id = $1 AND user_id = $2`, [id, dataId]);
}
export async function getDeposit(dataId: string, id: string): Promise<DepositDTO | null> {
  const r = await queryOne<DepositRow & { contact_name: string | null; contact_email: string | null }>(
    `SELECT ${PREFIXED}, c.full_name AS contact_name, c.email AS contact_email FROM deposits d LEFT JOIN crm_contacts c ON c.id = d.contact_id AND c.user_id = d.user_id WHERE d.id = $1 AND d.user_id = $2`,
    [id, dataId]
  );
  return r ? toDTO(r) : null;
}
export async function listDeposits(dataId: string, opts: { status?: string | null; contactId?: string | null; sourceKind?: string | null; sourceId?: string | null; cursor?: Cursor | null; limit?: number } = {}): Promise<DepositDTO[]> {
  const params: unknown[] = [dataId];
  let where = "d.user_id = $1";
  const eq = (col: string, v: string | null | undefined) => {
    if (!v) return;
    params.push(v);
    where += ` AND d.${col} = $${params.length}`;
  };
  eq("status", opts.status);
  eq("contact_id", opts.contactId);
  eq("source_kind", opts.sourceKind);
  eq("source_id", opts.sourceId);
  where += keysetClause(opts.cursor, params, { alias: "d." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 201));
  const rows = await query<DepositRow & { contact_name: string | null; contact_email: string | null }>(
    `SELECT ${PREFIXED}, c.full_name AS contact_name, c.email AS contact_email FROM deposits d LEFT JOIN crm_contacts c ON c.id = d.contact_id AND c.user_id = d.user_id
      WHERE ${where} ORDER BY ${keysetOrder("d.")} LIMIT $${params.length}`,
    params
  );
  return rows.map(toDTO);
}

export interface DepositMovementDTO { id: string; kind: string; amount_minor: number; currency: string; note: string | null; invoice_id: string | null; created_at: string }
export async function listMovements(dataId: string, depositId: string): Promise<DepositMovementDTO[]> {
  const rows = await query<{ id: string; kind: string; amount_minor: string; currency: string; note: string | null; invoice_id: string | null; created_at: string | Date }>(
    `SELECT id, kind, amount_minor, currency, note, invoice_id, created_at FROM deposit_movements WHERE user_id = $1 AND deposit_id = $2 ORDER BY created_at ASC, id ASC LIMIT 200`,
    [dataId, depositId]
  );
  return rows.map((r) => ({ ...r, amount_minor: Number(r.amount_minor), created_at: new Date(r.created_at).toISOString() }));
}

interface Movement { kind: "received" | "applied" | "returned" | "refunded" | "forfeited"; refKey: string; amount: number; currency: string; provider?: string | null; providerRef?: string | null; invoiceId?: string | null; note?: string | null; actor?: string | null }
async function addMovement(client: PoolClient, d: { id: string; user_id: string }, m: Movement): Promise<void> {
  await client.query(
    `INSERT INTO deposit_movements (id, user_id, deposit_id, kind, ref_key, amount_minor, currency, provider, provider_ref, invoice_id, note, actor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [randomUUID(), d.user_id, d.id, m.kind, m.refKey, m.amount, m.currency, m.provider ?? null, m.providerRef ?? null, m.invoiceId ?? null, m.note?.slice(0, 500) ?? null, m.actor ?? null]
  );
}

/** Conditional UPDATE + its movement row (and whatever `also` writes) in one transaction. Null when the condition did not hold. */
async function moveDeposit(sql: string, params: unknown[], movement: (row: DepositRow) => Movement, also?: (c: PoolClient) => Promise<void>): Promise<DepositRow | null> {
  let out: DepositRow | null = null;
  await withRetry(() =>
    transaction(async (client) => {
      out = null;
      const res = await client.query<DepositRow>(`${sql} RETURNING ${COLS}`, params);
      const row = res.rows[0];
      if (!row) return;
      await also?.(client);
      await addMovement(client, row, movement(row));
      out = row;
    })
  );
  return out;
}

/* ── request ─────────────────────────────────────────────────────────── */

export interface RequestDepositInput {
  dedupeKey: string;
  sourceKind: "booking" | "quote" | "manual";
  sourceId?: string | null;
  contactId?: string | null;
  invoiceId?: string | null;
  label: string;
  terms: DepositQuote;
  createdBy?: string | null;
  /** Send the pay link by email. */
  notify?: boolean;
  email?: string | null;
}

/** Create the one deposit for a source, or return the one that exists. */
export async function requestDeposit(dataId: string, input: RequestDepositInput, now: Date = new Date()): Promise<{ deposit: DepositDTO; created: boolean; url: string | null; path: string | null }> {
  if (!Number.isInteger(input.terms.amount_minor) || input.terms.amount_minor <= 0) throw new PayFlexError("invalid_amount", "The deposit must be more than zero");
  const id = randomUUID();
  const expires = input.sourceKind === "booking" ? new Date(now.getTime() + input.terms.hold_minutes * 60_000).toISOString() : null;
  let created = true;
  try {
    await query(
      `INSERT INTO deposits (id, user_id, contact_id, dedupe_key, source_kind, source_id, invoice_id, label, amount_minor, currency, status, applied_minor, refunded_minor, forfeited_minor, refundable, cutoff_hours, expires_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',0,0,0,$11,$12,$13,$14)`,
      [id, dataId, input.contactId ?? null, input.dedupeKey, input.sourceKind, input.sourceId ?? null, input.invoiceId ?? null, input.label.slice(0, 200), input.terms.amount_minor, input.terms.currency.toUpperCase(), input.terms.refundable, input.terms.cutoff_hours, expires, input.createdBy ?? null]
    );
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    created = false;
  }
  const row = await queryOne<{ id: string }>(`SELECT id FROM deposits WHERE user_id = $1 AND dedupe_key = $2`, [dataId, input.dedupeKey]);
  const deposit = row ? await getDeposit(dataId, row.id) : null;
  if (!deposit) throw new Error("Deposit not found after insert");
  if (!created) return { deposit, created, url: null, path: null };
  const link = await depositLink(dataId, deposit.id, input.email ?? deposit.contact_email);
  void emitEvent(dataId, { type: "deposit.requested", entity: "deposit", entityId: deposit.id, data: { amount_minor: deposit.amount_minor, currency: deposit.currency, source_kind: deposit.source_kind, source_id: deposit.source_id, contact_id: deposit.contact_id } });
  if (input.notify !== false) await sendDepositRequest(dataId, deposit, link.url, input.email ?? null).catch((e) => logger.warn("deposit request email failed", { err: e instanceof Error ? e.message : String(e) }));
  return { deposit, created, url: link.url, path: link.path };
}

export async function depositLink(dataId: string, depositId: string, recipient?: string | null): Promise<{ url: string; path: string; token: string }> {
  return issueShareToken(dataId, "deposit", depositId, 30, { recipient: recipient ?? null });
}

/** Start a hosted checkout for a pending deposit. The simulated provider pays on our own page. */
export async function depositCheckout(dataId: string, depositId: string, token: string): Promise<{ url: string | null; provider: string }> {
  const d = await getDepositRow(dataId, depositId);
  if (!d || d.status !== "pending") throw new PayFlexError("not_payable", "This deposit can no longer be paid", 409);
  if (d.expires_at && new Date(d.expires_at).getTime() < Date.now()) throw new PayFlexError("not_payable", "This deposit can no longer be paid", 409);
  let bound;
  try {
    bound = await providerFor(dataId);
  } catch (err) {
    if (err instanceof PaymentsNotSetUpError) throw new PayFlexError("not_available", "Online payment is not available", 403);
    throw err;
  }
  const { provider, accountId } = bound;
  if (!accountId) return { url: null, provider: provider.id };
  if (!provider.supports("checkout", d.currency).supported) throw new PayFlexError("not_available", "Online payment is not available in this currency", 403);
  const { appOrigin, sharePath } = await import("@/lib/share-tokens");
  const back = `${appOrigin()}${sharePath("deposit", token)}`;
  const checkout = await provider.createCheckout({
    invoiceId: `${DEPOSIT_REF_PREFIX}${d.id}`, amountMinor: Number(d.amount_minor), currency: d.currency, description: d.label, successUrl: `${back}?outcome=success`, cancelUrl: `${back}?outcome=cancel`, token,
  });
  await query(`UPDATE deposits SET provider = $3, provider_ref = $4, payment_account_id = $5, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending'`, [d.id, dataId, provider.id, checkout.providerRef, accountId]);
  return { url: checkout.url, provider: provider.id };
}

/* ── received ────────────────────────────────────────────────────────── */

/**
 * The money arrived. Only the first call for a deposit moves it. A payment for a deposit that lapsed or was
 * cancelled meanwhile is still real money, so it is held and the team is told to refund or rebook.
 */
export async function markDepositPaid(dataId: string, id: string, p: { provider: string; providerRef: string | null; accountId?: string | null; actor?: string | null }): Promise<{ deposit: DepositDTO | null; first: boolean; late: boolean }> {
  const before = await getDepositRow(dataId, id);
  if (!before) return { deposit: null, first: false, late: false };
  const row = await moveDeposit(
    `UPDATE deposits SET status = 'held', provider = $3, provider_ref = $4, payment_account_id = $5, paid_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'expired', 'cancelled') AND paid_at IS NULL`,
    [id, dataId, p.provider, p.providerRef, p.accountId ?? null],
    (r) => ({ kind: "received", refKey: "received", amount: Number(r.amount_minor), currency: r.currency, provider: p.provider, providerRef: p.providerRef, actor: p.actor })
  );
  if (!row) {
    if (p.providerRef && before.provider_ref && p.providerRef !== before.provider_ref && before.paid_at) {
      await staffNote(dataId, before, "A deposit was paid twice", `A second payment (${p.providerRef}) came in for ${before.label}. Refund it with your payment provider.`);
    }
    return { deposit: await getDeposit(dataId, id), first: false, late: false };
  }
  const late = before.status !== "pending";
  await emitEvent(dataId, { type: "deposit.paid", entity: "deposit", entityId: id, data: { amount_minor: Number(row.amount_minor), currency: row.currency, provider: p.provider, source_kind: row.source_kind, source_id: row.source_id, contact_id: row.contact_id, late } });
  if (late) await staffNote(dataId, row, "A deposit arrived late", `${row.label} was already ${before.status} when its deposit was paid. Refund the deposit or book the customer in again.`);
  // A quote deposit belongs to the invoice made at acceptance; a sent invoice shows it at once, a draft when it is sent.
  if (row.invoice_id) {
    const inv = await getInvoice(dataId, row.invoice_id);
    if (inv && inv.status !== "draft") await applyDepositsToInvoice(dataId, inv.id).catch((e) => logger.error("deposit apply failed", { deposit_id: id, err: e instanceof Error ? e.message : String(e) }));
  }
  return { deposit: await getDeposit(dataId, id), first: true, late };
}

async function staffNote(dataId: string, d: Pick<DepositRow, "id">, subject: string, body: string): Promise<void> {
  await enqueueNotification(dataId, { channel: "in_app", recipient: dataId, subject, body, data: { kind: "deposit.attention", category: "billing", deposit_id: d.id, href: "/billing?tab=plans" } }).catch(() => undefined);
}

/** Verified provider event for a deposit; null when the event is not about one. */
export async function handleDepositPaymentEvent(providerId: string, evt: PaymentEvent, scope?: { dataId: string; accountId: string | null } | { legacy: true }): Promise<{ depositId: string; status: "paid" | "failed" | "ignored"; first: boolean } | null> {
  let row: DepositRow | null = null;
  if (evt.invoiceId?.startsWith(DEPOSIT_REF_PREFIX)) row = await queryOne<DepositRow>(`SELECT ${COLS} FROM deposits WHERE id = $1`, [evt.invoiceId.slice(DEPOSIT_REF_PREFIX.length)]);
  else if (evt.providerRef && (await tableExists("deposits"))) row = await queryOne<DepositRow>(`SELECT ${COLS} FROM deposits WHERE provider = $1 AND provider_ref = $2 LIMIT 1`, [providerId, evt.providerRef]);
  if (!row) return null;
  if (scope) {
    // Only a deposit of the event's own workspace: named in the signed metadata, or opened through this account.
    const named = evt.invoiceId === `${DEPOSIT_REF_PREFIX}${row.id}`;
    if ("legacy" in scope && (row.payment_account_id || row.provider_ref !== evt.providerRef || !named)) return null;
    if ("dataId" in scope && (row.user_id !== scope.dataId || (!named && row.payment_account_id !== scope.accountId))) return null;
  }
  const accountId = scope && "dataId" in scope ? scope.accountId : null;
  if (evt.type === "payment.failed") return { depositId: row.id, status: "failed", first: false };
  if (evt.amountMinor < Number(row.amount_minor) || (evt.currency && evt.currency.toUpperCase() !== row.currency.toUpperCase())) {
    await staffNote(row.user_id, row, "A deposit payment did not match", `${row.label}: the amount or currency paid is not what was asked for. Check it with your payment provider.`);
    return { depositId: row.id, status: "ignored", first: false };
  }
  const r = await markDepositPaid(row.user_id, row.id, { provider: providerId, providerRef: evt.providerRef || null, accountId });
  if (r.first && accountId && evt.paymentId) await rememberObject(row.user_id, accountId, evt.paymentId, { kind: "deposit", id: row.id });
  return { depositId: row.id, status: "paid", first: r.first };
}

/* ── apply to an invoice ─────────────────────────────────────────────── */

/**
 * Put held deposits that belong to an invoice (or to the quote it came from) against it. Returns the amount applied.
 * Safe to call from several places at once: each deposit is claimed before its payment row is written, and the
 * payment row is unique per claim.
 */
export async function applyDepositsToInvoice(dataId: string, invoiceId: string): Promise<number> {
  if (!(await tableExists("deposits"))) return 0;
  // Most invoices have no deposit: one indexed look before anything else is read.
  const any = await query<{ id: string }>(
    `SELECT d.id FROM deposits d WHERE d.user_id = $1 AND d.status IN ('held', 'applying')
        AND (d.invoice_id = $2 OR (d.source_kind = 'quote' AND d.source_id IN (SELECT quote_id FROM invoices WHERE id = $2 AND user_id = $1))) LIMIT 1`,
    [dataId, invoiceId]
  );
  if (any.length === 0) return 0;
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv || inv.status === "void" || inv.status === "paid") return 0;
  const rows = await query<DepositRow>(
    `SELECT ${COLS} FROM deposits WHERE user_id = $1 AND status IN ('held', 'applying') AND currency = $2
        AND (invoice_id = $3 OR ($4::text IS NOT NULL AND source_kind = 'quote' AND source_id = $4)) ORDER BY created_at ASC LIMIT 20`,
    [dataId, inv.currency.toUpperCase(), invoiceId, inv.quote_id]
  );
  let total = 0;
  for (const d of rows) {
    if (d.status === "applying") {
      total += d.op_invoice_id === invoiceId ? await finishApply(d) : 0;
      continue;
    }
    const fresh = await getInvoice(dataId, invoiceId);
    const outstanding = fresh?.outstanding_minor ?? 0;
    const amount = Math.min(depositRemaining(nums(d)), outstanding);
    if (amount <= 0) continue;
    const claimed = await claimApply(dataId, d.id, invoiceId, amount);
    if (claimed) total += await finishApply(claimed);
  }
  return total;
}

async function claimApply(dataId: string, id: string, invoiceId: string, amount: number): Promise<DepositRow | null> {
  return withRetry(() =>
    queryOne<DepositRow>(
      `UPDATE deposits SET status = 'applying', op_minor = $3, op_ref = 'dep_' || id || '_' || $4::text, op_invoice_id = $5, invoice_id = COALESCE(invoice_id, $5), op_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND status = 'held' AND ${REMAINING} >= $3 RETURNING ${COLS}`,
      [id, dataId, amount, randomUUID().slice(0, 8), invoiceId]
    )
  );
}

async function finishApply(d: DepositRow): Promise<number> {
  const amount = Number(d.op_minor ?? 0);
  if (!d.op_ref || !d.op_invoice_id || amount <= 0) return 0;
  try {
    await recordPayment({ invoiceId: d.op_invoice_id, provider: DEPOSIT_PROVIDER, providerRef: d.op_ref, amountMinor: amount, currency: d.currency });
  } catch (err) {
    // The invoice cannot take it (voided meanwhile): give the claim back. Anything else stays claimed for the sweep.
    if (err instanceof Error && /void|not found|mismatch/i.test(err.message)) {
      await query(`UPDATE deposits SET status = 'held', op_minor = NULL, op_ref = NULL, op_invoice_id = NULL, op_at = NULL, updated_at = NOW() WHERE id = $1 AND status = 'applying' AND op_ref = $2`, [d.id, d.op_ref]);
      return 0;
    }
    throw err;
  }
  const ref = d.op_ref;
  const invoiceId = d.op_invoice_id;
  const row = await moveDeposit(
    `UPDATE deposits SET applied_minor = applied_minor + op_minor, status = CASE WHEN ${REMAINING} - op_minor > 0 THEN 'held' ELSE 'applied' END,
            op_minor = NULL, op_ref = NULL, op_invoice_id = NULL, op_at = NULL, updated_at = NOW()
      WHERE id = $1 AND status = 'applying' AND op_ref = $2`,
    [d.id, ref],
    () => ({ kind: "applied", refKey: `applied:${ref}`, amount, currency: d.currency, provider: DEPOSIT_PROVIDER, providerRef: ref, invoiceId })
  );
  if (!row) return 0;
  await emitEvent(d.user_id, { type: "deposit.applied", entity: "deposit", entityId: d.id, data: { invoice_id: invoiceId, amount_minor: amount, currency: d.currency } });
  return amount;
}

/** Staff: link a held deposit to an invoice of the same customer and apply it. */
export async function applyDepositTo(dataId: string, id: string, invoiceId: string): Promise<DepositDTO> {
  const d = await getDepositRow(dataId, id);
  if (!d) throw new PayFlexError("not_found", "Deposit not found", 404);
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) throw new PayFlexError("not_found", "Invoice not found", 404);
  if (inv.currency.toUpperCase() !== d.currency) throw new PayFlexError("currency_mismatch", "The invoice uses another currency");
  if (d.contact_id && inv.contact_id && d.contact_id !== inv.contact_id) throw new PayFlexError("wrong_customer", "That invoice belongs to another customer");
  if (d.status !== "held") throw new PayFlexError("not_held", "This deposit has nothing left to apply", 409);
  const moved = await query<{ id: string }>(`UPDATE deposits SET invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'held' RETURNING id`, [id, dataId, invoiceId]);
  if (moved.length === 0) throw new PayFlexError("not_held", "This deposit has nothing left to apply", 409);
  await applyDepositsToInvoice(dataId, invoiceId);
  return (await getDeposit(dataId, id)) as DepositDTO;
}

/**
 * An invoice payment made from a deposit was reversed: the money goes back to being held. Returns a reference. `claim`
 * records the refund on the payment in the same transaction; when it throws, the deposit is left as it was.
 */
export async function returnDepositPayment(dataId: string, providerRef: string, amountMinor: number, cumulativeMinor: number, claim: (c: PoolClient, ref: string) => Promise<void>): Promise<string> {
  const m = await queryOne<{ deposit_id: string }>(`SELECT deposit_id FROM deposit_movements WHERE user_id = $1 AND kind = 'applied' AND provider_ref = $2`, [dataId, providerRef]);
  if (!m) throw new Error("Deposit payment not found");
  const ref = `returned:${providerRef}:${cumulativeMinor}`;
  const row = await moveDeposit(
    `UPDATE deposits SET applied_minor = applied_minor - $3, status = 'held', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND applied_minor >= $3 AND status IN ('held', 'applied', 'refunded', 'forfeited')`,
    [m.deposit_id, dataId, amountMinor],
    (r) => ({ kind: "returned", refKey: ref, amount: amountMinor, currency: r.currency, provider: DEPOSIT_PROVIDER, providerRef }),
    (c) => claim(c, ref)
  );
  if (!row) throw new Error("The deposit is busy; try again in a moment");
  return ref;
}

/** A voided invoice gives its deposits back. Called from voidInvoice. */
export async function returnDepositsFromInvoice(dataId: string, invoiceId: string): Promise<number> {
  const pays = await query<{ id: string; amount_minor: string; refunded_minor: string | null }>(
    `SELECT id, amount_minor, refunded_minor FROM invoice_payments WHERE invoice_id = $1 AND provider = '${DEPOSIT_PROVIDER}' AND status = 'succeeded'`,
    [invoiceId]
  );
  // No early return: a deposit linked to this invoice but not applied yet must be freed too, or the invoice that
  // replaces this one never credits it.
  const { refundPayment } = await import("@/lib/money/credit-notes");
  let n = 0;
  for (const p of pays) {
    const left = Number(p.amount_minor) - Number(p.refunded_minor ?? 0);
    if (left <= 0) continue;
    await refundPayment(dataId, invoiceId, { paymentId: p.id, amount_minor: left, reason: "Invoice voided" });
    n++;
  }
  await query(`UPDATE deposits SET invoice_id = NULL, updated_at = NOW() WHERE user_id = $1 AND invoice_id = $2 AND status = 'held'`, [dataId, invoiceId]);
  return n;
}

/* ── refund, forfeit, cancel ─────────────────────────────────────────── */

export async function refundDeposit(dataId: string, id: string, opts: { amountMinor?: number; reason?: string | null; actor?: string | null; onSent?: () => void } = {}): Promise<DepositDTO> {
  const d = await getDepositRow(dataId, id);
  if (!d) throw new PayFlexError("not_found", "Deposit not found", 404);
  if (d.status !== "held") throw new PayFlexError("not_held", "This deposit has nothing left to refund", 409);
  const amount = opts.amountMinor ?? depositRemaining(nums(d));
  if (!Number.isInteger(amount) || amount <= 0 || amount > depositRemaining(nums(d))) throw new PayFlexError("invalid_amount", "The refund is more than what is left of the deposit");
  const ref = `ref_${randomUUID().slice(0, 12)}`;
  // Claim the amount before any provider is called, so two refunds can never both go out.
  const claimed = await withRetry(() =>
    queryOne<DepositRow>(
      `UPDATE deposits SET status = 'refunding', op_minor = $3, op_ref = $4, op_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'held' AND ${REMAINING} >= $3 RETURNING ${COLS}`,
      [id, dataId, amount, ref]
    )
  );
  if (!claimed) throw new PayFlexError("not_held", "This deposit has nothing left to refund", 409);
  let res: RefundOnceResult = { outcome: "succeeded", refundRef: `manual_${ref}` };
  if (isOnlineProvider(claimed.provider)) {
    try {
      res = await refundOnce({
        dataId, key: `deposit:${id}:${ref}`, source: { kind: "deposit", id }, accountId: claimed.payment_account_id, providerId: claimed.provider, providerRef: claimed.provider_ref ?? claimed.id,
        amountMinor: amount, currency: claimed.currency, reason: opts.reason ?? null,
      });
    } catch (err) {
      await query(`UPDATE deposits SET status = 'held', op_minor = NULL, op_ref = NULL, op_at = NULL, updated_at = NOW() WHERE id = $1 AND status = 'refunding' AND op_ref = $2`, [id, ref]);
      logger.warn("deposit refund failed", { deposit_id: id, err: err instanceof Error ? err.message : String(err) });
      throw new PayFlexError("refund_failed", err instanceof PaymentProviderError ? err.message : "The refund failed", 502);
    }
    // Not confirmed: the claim stays and the sweep finishes it. It is never sent a second time.
    if (res.outcome === "unknown") {
      opts.onSent?.();
      throw new PayFlexError("outcome_unknown", "The refund was sent but is not confirmed yet. It is checked again automatically.", 502);
    }
  }
  opts.onSent?.();
  await completeRefund(dataId, id, ref, amount, res.refundRef, opts);
  return (await getDeposit(dataId, id)) as DepositDTO;
}

/** refunding to refunded (or held, when something is left). Only the first caller for this operation moves it. */
async function completeRefund(dataId: string, id: string, ref: string, amount: number, refundRef: string | null, opts: { reason?: string | null; actor?: string | null }): Promise<boolean> {
  const row = await moveDeposit(
    `UPDATE deposits SET refunded_minor = refunded_minor + op_minor, status = CASE WHEN ${REMAINING} - op_minor > 0 THEN 'held' ELSE 'refunded' END, op_minor = NULL, op_ref = NULL, op_at = NULL, updated_at = NOW()
      WHERE id = $1 AND status = 'refunding' AND op_ref = $2`,
    [id, ref],
    (r) => ({ kind: "refunded", refKey: `refunded:${ref}`, amount, currency: r.currency, provider: r.provider, providerRef: refundRef, note: opts.reason, actor: opts.actor })
  );
  if (!row) return false;
  await emitEvent(dataId, { type: "deposit.refunded", entity: "deposit", entityId: id, data: { amount_minor: amount, currency: row.currency, reason: opts.reason ?? null, source_kind: row.source_kind, source_id: row.source_id } });
  const dto = (await getDeposit(dataId, id)) as DepositDTO;
  await sendDepositRefunded(dataId, dto, amount).catch(() => undefined);
  return true;
}

/** The outcome of an unconfirmed refund is known now (sweep or webhook). Idempotent. */
export async function finishDepositRefund(dataId: string, id: string, refundKey: string, done: boolean, refundRef: string | null): Promise<void> {
  const d = await getDepositRow(dataId, id);
  if (!d || d.status !== "refunding" || !d.op_ref || refundKey !== `deposit:${id}:${d.op_ref}`) return;
  if (done) {
    await completeRefund(dataId, id, d.op_ref, Number(d.op_minor ?? 0), refundRef, {});
    return;
  }
  await query(`UPDATE deposits SET status = 'held', op_minor = NULL, op_ref = NULL, op_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'refunding' AND op_ref = $3`, [id, dataId, d.op_ref]);
}

/** A refund that was complete came back from the bank: the money is held for the customer again, once. */
export async function depositRefundReturned(dataId: string, id: string, refundId: string, amountMinor: number): Promise<void> {
  const refKey = `refund_returned:${refundId}`;
  if (await queryOne<{ id: string }>(`SELECT id FROM deposit_movements WHERE user_id = $1 AND deposit_id = $2 AND ref_key = $3`, [dataId, id, refKey])) return;
  await moveDeposit(
    `UPDATE deposits SET refunded_minor = refunded_minor - $3, status = 'held', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND refunded_minor >= $3 AND status IN ('held', 'refunded', 'applied', 'forfeited')`,
    [id, dataId, amountMinor],
    (r) => ({ kind: "received", refKey, amount: amountMinor, currency: r.currency, provider: r.provider, providerRef: r.provider_ref, note: "A refund came back" })
  ).catch((err: unknown) => {
    if (!isUniqueViolation(err)) throw err;
  });
}

/** Keep what is left of the deposit: it stops being a liability and becomes income. */
export async function forfeitDeposit(dataId: string, id: string, opts: { reason?: string | null; actor?: string | null } = {}): Promise<DepositDTO> {
  const d = await getDepositRow(dataId, id);
  if (!d) throw new PayFlexError("not_found", "Deposit not found", 404);
  const left = depositRemaining(nums(d));
  if (d.status !== "held" || left <= 0) throw new PayFlexError("not_held", "This deposit has nothing left to keep", 409);
  const row = await moveDeposit(
    `UPDATE deposits SET forfeited_minor = forfeited_minor + $3, status = 'forfeited', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'held' AND ${REMAINING} = $3`,
    [id, dataId, left],
    (r) => ({ kind: "forfeited", refKey: `forfeited:${randomUUID().slice(0, 12)}`, amount: left, currency: r.currency, note: opts.reason, actor: opts.actor })
  );
  if (!row) throw new PayFlexError("busy", "The deposit changed; reload and try again", 409);
  await emitEvent(dataId, { type: "deposit.forfeited", entity: "deposit", entityId: id, data: { amount_minor: left, currency: row.currency, reason: opts.reason ?? null, source_kind: row.source_kind, source_id: row.source_id } });
  return (await getDeposit(dataId, id)) as DepositDTO;
}

export async function cancelPendingDeposit(dataId: string, id: string): Promise<boolean> {
  const r = await query<{ id: string }>(`UPDATE deposits SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING id`, [id, dataId]);
  return r.length > 0;
}

export async function recordManualDeposit(dataId: string, id: string, method: "cash" | "bank" | "manual", actor?: string | null): Promise<DepositDTO> {
  if (!MANUAL_METHODS.has(method)) throw new PayFlexError("invalid_method", "Unknown payment method");
  const r = await markDepositPaid(dataId, id, { provider: method, providerRef: null, actor });
  if (!r.deposit) throw new PayFlexError("not_found", "Deposit not found", 404);
  if (!r.first) throw new PayFlexError("already_paid", "This deposit was already paid", 409);
  return r.deposit;
}

/* ── booking hooks ───────────────────────────────────────────────────── */

/** A booking ended early: pending deposits are dropped, held ones follow the terms the customer agreed to. Never throws. */
export async function onBookingEnded(dataId: string, booking: { id: string; starts_at: string | Date }, by: "customer" | "business" | "no_show", now: Date = new Date()): Promise<void> {
  try {
    if (!(await tableExists("deposits"))) return;
    const rows = await query<DepositRow>(`SELECT ${COLS} FROM deposits WHERE user_id = $1 AND source_kind = 'booking' AND source_id = $2`, [dataId, booking.id]);
    for (const d of rows) {
      if (d.status === "pending") {
        await cancelPendingDeposit(dataId, d.id);
        continue;
      }
      if (d.status !== "held") continue;
      const outcome = cancellationOutcome({ refundable: Boolean(d.refundable), cutoff_hours: Number(d.cutoff_hours) }, by, new Date(booking.starts_at), now);
      const reason = by === "no_show" ? "No show" : by === "customer" ? "Cancelled by the customer" : "Cancelled by the business";
      if (outcome === "forfeit") await forfeitDeposit(dataId, d.id, { reason });
      else {
        await refundDeposit(dataId, d.id, { reason }).catch(async (err) => {
          await staffNote(dataId, d, "A deposit refund needs you", `${d.label}: the automatic refund failed (${err instanceof Error ? err.message : "error"}). Refund it from Billing.`);
        });
      }
    }
  } catch (err) {
    logger.error("deposit booking hook failed", { booking_id: booking.id, err: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * A booking took place: draft the invoice its deposit belongs to. The deposit shows on it as already paid when it
 * is sent. One invoice per deposit (the conditional link is the claim).
 */
export async function invoiceForBookingDeposit(dataId: string, bookingId: string): Promise<string | null> {
  if (!(await tableExists("deposits"))) return null;
  const d = await queryOne<DepositRow>(`SELECT ${COLS} FROM deposits WHERE user_id = $1 AND source_kind = 'booking' AND source_id = $2 AND status = 'held' AND invoice_id IS NULL LIMIT 1`, [dataId, bookingId]);
  if (!d) return null;
  const b = await queryOne<{ price_minor: string | number | null; currency: string | null; name: string | null; starts_at: string | Date }>(
    `SELECT t.price_minor, t.currency, t.name, b.starts_at FROM bookings b LEFT JOIN booking_types t ON t.id = b.booking_type_id AND t.user_id = b.user_id WHERE b.id = $1 AND b.user_id = $2`,
    [bookingId, dataId]
  );
  // A price in another currency than the deposit cannot be drafted from the deposit: staff invoice the appointment.
  if (Number(b?.price_minor ?? 0) > 0 && b?.currency && b.currency.toUpperCase() !== d.currency.toUpperCase()) return null;
  const marker = `claim:${randomUUID()}`;
  const claimed = await query<{ id: string }>(`UPDATE deposits SET invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND invoice_id IS NULL AND status = 'held' RETURNING id`, [d.id, dataId, marker]);
  if (claimed.length === 0) return null;
  try {
    const { createInvoice } = await import("@/lib/money/invoices");
    // Taxed like any other appointment invoice (with a tax profile the invoice engine re-points the line).
    const { defaultLabourTax } = await import("@/lib/money/job-invoice");
    const tax = await defaultLabourTax(dataId);
    const price = Number(b?.price_minor ?? 0) || Number(d.amount_minor);
    const inv = await createInvoice(dataId, {
      contact_id: d.contact_id, currency: d.currency,
      items: [{ description: `${b?.name ?? d.label}${b ? ` on ${new Date(b.starts_at).toISOString().slice(0, 10)}` : ""}`, qty: 1, unit_minor: price, tax_rate_bp: tax.tax_rate_bp, ...(tax.tax_rate_id ? { tax_rate_id: tax.tax_rate_id } : {}) }],
    });
    await query(`UPDATE deposits SET invoice_id = $3, updated_at = NOW() WHERE id = $1 AND invoice_id = $2`, [d.id, marker, inv.id]);
    return inv.id;
  } catch (err) {
    await query(`UPDATE deposits SET invoice_id = NULL WHERE id = $1 AND invoice_id = $2`, [d.id, marker]).catch(() => undefined);
    throw err;
  }
}

/* ── sweep ───────────────────────────────────────────────────────────── */

/** Cron: release bookings whose deposit never came and finish applications a crash interrupted. */
export async function sweepDeposits(limit = 100, now: Date = new Date()): Promise<{ expired: number; resumed: number; stuck_refunds: number }> {
  const out = { expired: 0, resumed: 0, stuck_refunds: 0 };
  if (!(await tableExists("deposits"))) return out;
  const due = await query<DepositRow>(`SELECT ${COLS} FROM deposits WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at < $1 ORDER BY expires_at ASC LIMIT $2`, [now.toISOString(), limit]);
  for (const d of due) {
    const flipped = await query<{ id: string }>(`UPDATE deposits SET status = 'expired', updated_at = NOW() WHERE id = $1 AND status = 'pending' RETURNING id`, [d.id]);
    if (flipped.length === 0) continue;
    out.expired++;
    if (d.source_kind === "booking" && d.source_id) {
      const { cancelBooking } = await import("@/lib/calendar/booking");
      await cancelBooking(d.user_id, d.source_id, "The deposit was not paid in time").catch((e) => logger.error("booking release failed", { booking_id: d.source_id, err: e instanceof Error ? e.message : String(e) }));
    }
  }
  const stale = new Date(now.getTime() - 5 * 60_000).toISOString();
  const open = await query<DepositRow>(`SELECT ${COLS} FROM deposits WHERE status = 'applying' AND op_at < $1 ORDER BY op_at ASC LIMIT $2`, [stale, limit]);
  for (const d of open) {
    try {
      if ((await finishApply(d)) > 0) out.resumed++;
    } catch (err) {
      logger.error("deposit apply resume failed", { deposit_id: d.id, err: err instanceof Error ? err.message : String(err) });
      await query(`UPDATE deposits SET op_at = NOW() WHERE id = $1 AND status = 'applying' AND op_ref = $2`, [d.id, d.op_ref]).catch(() => undefined);
    }
  }
  await query(`UPDATE deposits SET invoice_id = NULL WHERE invoice_id LIKE 'claim:%' AND updated_at < $1`, [stale]);
  // A refund whose outcome is unknown is never sent again automatically: a person checks the provider first.
  const stuck = await query<DepositRow>(
    `UPDATE deposits SET op_at = NULL WHERE status = 'refunding' AND op_at < $1 RETURNING ${COLS}`,
    [new Date(now.getTime() - 30 * 60_000).toISOString()]
  );
  for (const d of stuck) {
    out.stuck_refunds++;
    await staffNote(d.user_id, d, "Check a deposit refund", `${d.label}: the refund was interrupted. Check your payment provider, then mark it refunded or try again in Billing.`);
  }
  return out;
}

/** Staff: settle a refund whose outcome was unknown, after checking with the provider. */
export async function resolveStuckRefund(dataId: string, id: string, outcome: "refunded" | "not_refunded", actor?: string | null): Promise<DepositDTO> {
  const d = await getDepositRow(dataId, id);
  if (!d) throw new PayFlexError("not_found", "Deposit not found", 404);
  if (d.status !== "refunding" || !d.op_ref || (d.op_at && Date.now() - new Date(d.op_at).getTime() < 15 * 60_000)) throw new PayFlexError("not_stuck", "No refund is waiting to be checked", 409);
  const ref = d.op_ref;
  const amount = Number(d.op_minor ?? 0);
  // The sweep would send this refund again: a person's answer ends it first. Being sent at this moment: wait.
  if (!(await closeRefundByHand(dataId, `deposit:${id}:${ref}`, outcome === "refunded"))) throw new PayFlexError("busy", "The refund is being checked right now. Try again in a few minutes.", 409);
  if (outcome === "not_refunded") {
    await query(`UPDATE deposits SET status = 'held', op_minor = NULL, op_ref = NULL, op_at = NULL, updated_at = NOW() WHERE id = $1 AND status = 'refunding' AND op_ref = $2`, [id, ref]);
  } else {
    await moveDeposit(
      `UPDATE deposits SET refunded_minor = refunded_minor + op_minor, status = CASE WHEN ${REMAINING} - op_minor > 0 THEN 'held' ELSE 'refunded' END, op_minor = NULL, op_ref = NULL, op_at = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'refunding' AND op_ref = $2`,
      [id, ref],
      (r) => ({ kind: "refunded", refKey: `refunded:${ref}`, amount, currency: r.currency, provider: r.provider, note: "Confirmed by staff", actor })
    );
  }
  return (await getDeposit(dataId, id)) as DepositDTO;
}

