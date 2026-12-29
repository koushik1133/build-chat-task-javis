import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { logger } from "@/lib/log/logger";
import { tableExists } from "@/lib/table-exists";
import { PaymentProviderError, outcomeOf } from "./errors";
import { notifyTeam } from "./notify";
import { claimBeforeSend, followUpsReady, type RefundFollowUp } from "./refund-followup";
import { isOnlineProvider, providerForAccount } from "./resolve";

/**
 * Every refund has one row per key before the provider is called. A refund always goes back through the account
 * that took the payment. A lost answer keeps the claim and is checked with the provider; it is never sent twice.
 */

export type RefundSource = "invoice" | "deposit" | "donation" | "charge";

export interface RefundRow {
  id: string;
  user_id: string;
  refund_key: string;
  payment_account_id: string | null;
  provider: string;
  source_kind: RefundSource;
  source_id: string;
  invoice_id: string | null;
  provider_ref: string;
  refund_ref: string | null;
  amount_minor: string | number;
  currency: string;
  reason: string | null;
  origin: "app" | "provider";
  status: "open" | "unknown" | "pending" | "succeeded" | "failed";
  error: string | null;
  attempts: number;
  claimed_at: string | Date | null;
  created_at: string | Date;
}
const COLS = "id, user_id, refund_key, payment_account_id, provider, source_kind, source_id, invoice_id, provider_ref, refund_ref, amount_minor, currency, reason, origin, status, error, attempts, claimed_at, created_at";
const STALE_MS = 3 * 60_000;

export interface RefundOnceInput {
  dataId: string;
  /** Stable per refund: the payment and what was refunded before it. */
  key: string;
  source: { kind: RefundSource; id: string };
  invoiceId?: string | null;
  accountId: string | null;
  providerId: string;
  providerRef: string;
  amountMinor: number;
  currency: string;
  reason?: string | null;
  /**
   * Runs right after the refund's open row is written (or an earlier one is taken over) and before the provider is
   * asked, so the caller can record the amount as refunded exactly in that window: never before the row exists (the
   * books read it to know a refund is in flight), never only after the money has gone. If it throws, nothing is
   * sent: a new or previously refused row is marked failed, a row an earlier try may have sent is left for the sweep.
   */
  afterOpen?: (refundId: string) => Promise<void>;
  /** What is left to do after the money went, stored with a new row so the sweep can finish it. */
  followUp?: RefundFollowUp | null;
}

/** `unknown`: keep the claim. The sweep or the webhook finishes it. */
export type RefundOnceResult = { outcome: "succeeded" | "pending" | "unknown"; refundRef: string };

/** Throws `PaymentProviderError` (rejected or not_sent) when the money definitely did not move. */
export async function refundOnce(input: RefundOnceInput): Promise<RefundOnceResult> {
  // Cash, bank, terminal and other recorded payments: the business hands the money back itself.
  if (!isOnlineProvider(input.providerId)) return { outcome: "succeeded", refundRef: `manual_${randomUUID().slice(0, 12)}` };
  const bound = await providerForAccount(input.dataId, input.accountId, input.providerId);
  if (bound.mode === "legacy") {
    // That account is shared by every workspace: the payment itself has to name the record being refunded.
    const reference = input.source.kind === "invoice" ? input.invoiceId : `${input.source.kind}:${input.source.id}`;
    if (!reference || (await bound.provider.referenceOf(input.providerRef)) !== reference) throw new PaymentProviderError("rejected", "payment_not_found", "The provider has no payment for this record");
  }

  const now = new Date();
  const id = randomUUID();
  const work = input.followUp && (await followUpsReady()) ? JSON.stringify(input.followUp) : null;
  const inserted = await withRetry(() =>
    query<RefundRow>(
      `INSERT INTO payment_refunds (id, user_id, refund_key, payment_account_id, provider, source_kind, source_id, invoice_id, provider_ref, amount_minor, currency, reason, origin, status, attempts, claimed_at${work ? ", followup, followup_tried_at, followup_tries" : ""})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'app','open',1,$13${work ? ",$14,$13,0" : ""}) ON CONFLICT (user_id, refund_key) DO NOTHING RETURNING ${COLS}`,
      [id, input.dataId, input.key, bound.accountId, bound.provider.id, input.source.kind, input.source.id, input.invoiceId ?? null, input.providerRef, input.amountMinor, input.currency.toUpperCase(), input.reason?.slice(0, 300) ?? null, now.toISOString(), ...(work ? [work] : [])]
    )
  );
  let row = inserted[0];
  let resume = false;
  if (!row) {
    const prior = await queryOne<RefundRow>(`SELECT ${COLS} FROM payment_refunds WHERE user_id = $1 AND refund_key = $2`, [input.dataId, input.key]);
    if (!prior) throw new PaymentProviderError("rejected", "busy", "This refund is already being sent");
    if (prior.status === "succeeded" || prior.status === "pending") return { outcome: prior.status, refundRef: prior.refund_ref ?? `pending_${prior.id}` };
    if (Number(prior.amount_minor) !== input.amountMinor && prior.status !== "failed") throw new PaymentProviderError("rejected", "refund_in_progress", "Another refund of this payment is still being checked. Try again later.");
    const mine = await withRetry(() =>
      queryOne<RefundRow>(
        `UPDATE payment_refunds SET attempts = attempts + 1, claimed_at = $2, status = 'unknown', amount_minor = $5, updated_at = NOW()
          WHERE id = $1 AND attempts = $3 AND status IN ('open', 'unknown', 'failed') AND (claimed_at IS NULL OR claimed_at < $4) RETURNING ${COLS}`,
        [prior.id, now.toISOString(), prior.attempts, new Date(now.getTime() - STALE_MS).toISOString(), input.amountMinor]
      )
    );
    if (!mine) throw new PaymentProviderError("rejected", "busy", "This refund is already being sent");
    row = mine;
    // A definite earlier refusal gets a key of its own; otherwise ask for the earlier one first.
    resume = prior.status !== "failed";
  }
  if (input.afterOpen) {
    try {
      await input.afterOpen(row.id);
    } catch (err) {
      if (resume) {
        // An earlier try may already have gone out: only the provider can say. Release the row for the sweep to settle.
        await query(`UPDATE payment_refunds SET claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown')`, [row.id]).catch(() => undefined);
      } else {
        // Nothing was sent and nothing will be: end the row so no sweep ever sends it.
        await query(`UPDATE payment_refunds SET status = 'failed', error = $2, claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown')`, [row.id, `refused:${refusals(row) + 1} claim`]).catch(() => undefined);
      }
      throw err;
    }
  }
  return send(row, resume);
}

const providerKey = (r: Pick<RefundRow, "id">, tries: number): string => `${r.id}:${tries}`;

/** How often this refund was definitely refused; each refusal opens a new provider key. */
function refusals(r: RefundRow): number {
  const m = /^refused:(\d+)/.exec(r.error ?? "");
  return m ? Number(m[1]) : 0;
}

async function send(row: RefundRow, resume: boolean): Promise<RefundOnceResult> {
  const { provider } = await providerForAccount(row.user_id, row.payment_account_id, row.provider);
  const tries = refusals(row);
  try {
    const res = await provider.refund({
      providerRef: row.provider_ref, amountMinor: Number(row.amount_minor), currency: row.currency, invoiceId: row.invoice_id ?? row.source_id, reason: row.reason,
      idempotencyKey: providerKey(row, tries), resume,
    });
    // The money is on its way: failing to note it must not look like a refusal. The sweep finds it again by its key.
    await query(`UPDATE payment_refunds SET status = $2, refund_ref = $3, error = NULL, claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown')`, [row.id, res.status, res.refundRef]).catch((err: unknown) =>
      logger.error("refund answer could not be stored", { refund_id: row.id, err: err instanceof Error ? err.message : String(err) })
    );
    return { outcome: res.status, refundRef: res.refundRef };
  } catch (err) {
    const outcome = outcomeOf(err);
    if (outcome === "unknown") {
      // It may have gone out: failing to note that must not look like a refusal either. The row is still open for the sweep.
      await query(`UPDATE payment_refunds SET status = 'unknown', claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown')`, [row.id]).catch((e: unknown) =>
        logger.error("refund answer could not be stored", { refund_id: row.id, err: e instanceof Error ? e.message : String(e) })
      );
      logger.warn("refund outcome unknown", { refund_id: row.id, code: err instanceof PaymentProviderError ? err.code : "error" });
      return { outcome: "unknown", refundRef: `pending_${row.id}` };
    }
    if (outcome === "not_sent" && resume) {
      // The earlier try may still have gone out; only the provider can tell, and it cannot be asked now.
      await query(`UPDATE payment_refunds SET claimed_at = NULL, updated_at = NOW() WHERE id = $1`, [row.id]);
      return { outcome: "unknown", refundRef: `pending_${row.id}` };
    }
    await query(`UPDATE payment_refunds SET status = 'failed', error = $2, claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown')`, [row.id, `refused:${tries + 1} ${err instanceof PaymentProviderError ? err.code : "error"}`]);
    throw err;
  }
}

/** Does this key belong to a refund we sent? The provider echoes it back in webhooks. */
export async function refundByProviderKey(dataId: string, key: string): Promise<RefundRow | null> {
  const id = key.split(":", 1)[0];
  return queryOne<RefundRow>(`SELECT ${COLS} FROM payment_refunds WHERE id = $1 AND user_id = $2`, [id, dataId]);
}

/**
 * A person looked at the provider and says what happened. Ends a refund without an answer, so that it is never sent
 * again. False while it is being sent, or when the provider already said that it went out.
 */
export async function closeRefundByHand(dataId: string, key: string, refunded: boolean): Promise<boolean> {
  const row = await queryOne<RefundRow>(`SELECT ${COLS} FROM payment_refunds WHERE user_id = $1 AND refund_key = $2`, [dataId, key]);
  if (!row) return true;
  if (row.status === "failed") return true;
  if (row.status === "succeeded" || row.status === "pending") return refunded;
  const done = await withRetry(() =>
    query<{ id: string }>(`UPDATE payment_refunds SET status = $2, error = $3, claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown') AND (claimed_at IS NULL OR claimed_at < $4) RETURNING id`, [row.id, refunded ? "succeeded" : "failed", refunded ? "closed_by_hand" : `refused:${refusals(row) + 1} closed_by_hand`, new Date(Date.now() - STALE_MS).toISOString()])
  );
  return done.length > 0;
}

/* ── outcome reached later ───────────────────────────────────────────── */

async function markSettled(row: RefundRow, refundRef: string | null): Promise<void> {
  const won = await query<{ id: string }>(`UPDATE payment_refunds SET status = 'succeeded', refund_ref = COALESCE($2, refund_ref), error = NULL, claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown', 'pending') RETURNING id`, [row.id, refundRef]);
  if (won.length === 0) return;
  if (row.source_kind === "invoice" && refundRef) await query(`UPDATE invoice_payments SET refund_ref = $2 WHERE id = $1 AND refund_ref = $3`, [row.source_id, refundRef, `pending_${row.id}`]);
  if (row.status === "unknown" || row.status === "open") {
    if (row.source_kind === "deposit") await (await import("@/lib/payment-plans/deposits")).finishDepositRefund(row.user_id, row.source_id, row.refund_key, true, refundRef);
    if (row.source_kind === "donation") await (await import("@/lib/fundraising/donations")).finishDonationRefund(row.user_id, row.source_id, true, refundRef);
  }
}

/**
 * The refund did not reach the customer after all. The claim already lowered what the customer had paid (and the
 * books may already show it), so the money coming back is recorded as its own payment, exactly once.
 */
async function markFailed(row: RefundRow, error: string | null): Promise<void> {
  const won = await query<{ id: string }>(`UPDATE payment_refunds SET status = 'failed', error = $2, claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown', 'pending', 'succeeded') RETURNING id`, [row.id, `refused:${refusals(row) + 1} ${error ?? "failed"}`.slice(0, 300)]);
  if (won.length === 0) return;
  if (row.source_kind === "invoice" && row.invoice_id) {
    const { insertPaymentRow, recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    await insertPaymentRow({ invoiceId: row.invoice_id, provider: row.provider, providerRef: `${row.provider_ref.split("#", 1)[0]}#returned:${row.id}`, amountMinor: Number(row.amount_minor), currency: row.currency, status: "succeeded", accountId: row.payment_account_id }).catch((err: unknown) => {
      const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
      if (code !== "23505") throw err;
    });
    await recomputeInvoiceStatus(row.invoice_id);
    if (row.refund_key.startsWith("depositreturn:")) await (await import("@/lib/restaurant/deposit-returns")).onReturnFailed(row.user_id, row.refund_key.slice("depositreturn:".length));
  } else if (row.status === "unknown" || row.status === "open") {
    if (row.source_kind === "deposit") await (await import("@/lib/payment-plans/deposits")).finishDepositRefund(row.user_id, row.source_id, row.refund_key, false, null);
    if (row.source_kind === "donation") await (await import("@/lib/fundraising/donations")).finishDonationRefund(row.user_id, row.source_id, false, null);
  } else if (row.source_kind === "deposit" && row.origin === "app") {
    await (await import("@/lib/payment-plans/deposits")).depositRefundReturned(row.user_id, row.source_id, row.id, Number(row.amount_minor));
  }
  const { emitEvent } = await import("@/lib/events/bus");
  await emitEvent(row.user_id, { type: "payment.refund_failed", entity: row.source_kind === "invoice" ? "invoice" : "payment_refund", entityId: row.invoice_id ?? row.id, data: { refund_id: row.id, amount_minor: Number(row.amount_minor), currency: row.currency, error } });
  await notifyTeam(row.user_id, "A refund did not arrive", "The payment provider could not deliver a refund. The money is back in your payment account; refund the customer another way or try again.", { refund_id: row.id });
}

export async function settleRefund(row: RefundRow, res: { status: "succeeded" | "pending" | "failed"; refundRef: string | null; error?: string | null }): Promise<void> {
  // Being sent right now: whoever sends it records the answer.
  if ((row.status === "open" || row.status === "unknown") && row.claimed_at && Date.now() - new Date(row.claimed_at).getTime() < STALE_MS) return;
  if (res.status === "failed") return markFailed(row, res.error ?? null);
  if (res.status === "succeeded") return markSettled(row, res.refundRef);
  await query(`UPDATE payment_refunds SET refund_ref = COALESCE(refund_ref, $2), updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown')`, [row.id, res.refundRef]);
}

/** A refund made in the provider's own dashboard. Recorded once; an invoice payment is lowered by it. */
export async function recordProviderRefund(dataId: string, accountId: string, provider: string, r: { refundRef: string; amountMinor: number; currency: string; status: "succeeded" | "pending" | "failed" }, target: { kind: "invoice" | "deposit" | "donation"; id: string; invoiceId: string | null; providerRef: string }): Promise<boolean> {
  const key = `provider:${accountId}:${r.refundRef}`;
  if (r.status === "failed") return providerRefundFailed(dataId, key);
  const id = randomUUID();
  const onInvoice = target.kind === "invoice" && target.invoiceId !== null;
  let first = false;
  let lowered = false;
  // The record and the payment it lowers are written together: a crash leaves both or neither.
  await withRetry(() =>
    transaction(async (c) => {
      first = false;
      lowered = false;
      const ins = await c.query<{ id: string }>(
        `INSERT INTO payment_refunds (id, user_id, refund_key, payment_account_id, provider, source_kind, source_id, invoice_id, provider_ref, refund_ref, amount_minor, currency, origin, status, attempts)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'provider',$13,1) ON CONFLICT (user_id, refund_key) DO NOTHING RETURNING id`,
        [id, dataId, key, accountId, provider, target.kind, target.id, target.invoiceId, target.providerRef, r.refundRef, r.amountMinor, r.currency.toUpperCase(), r.status]
      );
      if (ins.rows.length === 0) return;
      first = true;
      if (!onInvoice) return;
      const low = await c.query<{ id: string }>(`UPDATE invoice_payments SET refunded_minor = COALESCE(refunded_minor, 0) + $2, refunded_at = NOW(), refund_ref = $3 WHERE id = $1 AND currency = $4 AND COALESCE(refunded_minor, 0) + $2 <= amount_minor RETURNING id`, [target.id, r.amountMinor, r.refundRef, r.currency.toUpperCase()]);
      lowered = low.rows.length > 0;
      if (!lowered) await c.query(`UPDATE payment_refunds SET error = 'not_applied' WHERE id = $1`, [id]);
    })
  );
  if (!first) {
    if (r.status === "succeeded") await query(`UPDATE payment_refunds SET status = 'succeeded', updated_at = NOW() WHERE user_id = $1 AND refund_key = $2 AND origin = 'provider' AND status = 'pending'`, [dataId, key]);
    // A first delivery may have died before this.
    if (onInvoice) await (await import("@/lib/money/invoices")).recomputeInvoiceStatus(target.invoiceId as string);
    return false;
  }
  if (lowered) {
    const { recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    await recomputeInvoiceStatus(target.invoiceId as string);
    const { emitEvent } = await import("@/lib/events/bus");
    await emitEvent(dataId, { type: "payment.refunded", entity: "invoice", entityId: target.invoiceId as string, data: { payment_id: target.id, provider, refund_ref: r.refundRef, amount_minor: r.amountMinor, currency: r.currency, origin: "provider" } });
    return true;
  }
  await notifyTeam(dataId, "A refund was made with your payment provider", `A refund of ${r.amountMinor} (smallest unit) ${r.currency} was made outside this workspace for a ${target.kind}. It is listed under Payments; adjust the ${target.kind} here if it should change.`, { refund_id: id });
  return true;
}

/** A refund made in the provider's dashboard did not arrive after all: the payment it lowered counts again, once. */
async function providerRefundFailed(dataId: string, key: string): Promise<boolean> {
  const row = await queryOne<RefundRow>(`SELECT ${COLS} FROM payment_refunds WHERE user_id = $1 AND refund_key = $2 AND origin = 'provider'`, [dataId, key]);
  if (!row || row.status === "failed") return false;
  if (row.error === "not_applied") await query(`UPDATE payment_refunds SET status = 'failed', updated_at = NOW() WHERE id = $1`, [row.id]);
  else await markFailed(row, "failed");
  return true;
}

/** Cron: finish refunds whose outcome is not known. Bounded; one worker per row; the same key is used again. */
export async function settleUnknownRefunds(limit = 50, now: Date = new Date()): Promise<{ checked: number; settled: number }> {
  const out = { checked: 0, settled: 0 };
  if (!(await tableExists("payment_refunds"))) return out;
  const rows = await query<RefundRow>(`SELECT ${COLS} FROM payment_refunds WHERE status IN ('open', 'unknown') AND updated_at < $1 ORDER BY updated_at ASC LIMIT $2`, [new Date(now.getTime() - 10 * 60_000).toISOString(), Math.min(limit, 200)]);
  for (const r of rows) {
    const mine = await withRetry(() =>
      queryOne<RefundRow>(
        `UPDATE payment_refunds SET attempts = attempts + 1, claimed_at = $2, updated_at = NOW() WHERE id = $1 AND attempts = $3 AND status IN ('open', 'unknown') AND (claimed_at IS NULL OR claimed_at < $4) RETURNING ${COLS}`,
        [r.id, now.toISOString(), r.attempts, new Date(now.getTime() - STALE_MS).toISOString()]
      )
    );
    if (!mine) continue;
    out.checked++;
    try {
      if (!(await claimBeforeSend(mine))) {
        await query(`UPDATE payment_refunds SET status = 'failed', error = $2, claimed_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown')`, [mine.id, `refused:${refusals(mine) + 1} claim`]);
        await notifyTeam(mine.user_id, "A refund was not sent", "A refund was interrupted before it was sent, and the payment was refunded another way since. Check the payment, and refund it again if the customer is still owed money.", { refund_id: mine.id, ...(mine.invoice_id ? { invoice_id: mine.invoice_id, href: `/billing?invoice=${encodeURIComponent(mine.invoice_id)}` } : {}) });
        out.settled++;
        continue;
      }
    } catch (err) {
      // Nothing is sent before the amount is recorded; the next run tries again.
      logger.error("refund could not be recorded before sending", { refund_id: mine.id, err: err instanceof Error ? err.message : String(err) });
      continue;
    }
    try {
      // `send` stores the new status itself; only what hangs off it is left to do.
      const res = await send(mine, true);
      if (res.outcome === "unknown") continue;
      await afterSend(mine, res.refundRef);
      out.settled++;
    } catch (err) {
      if (outcomeOf(err) === "unknown") continue;
      await query(`UPDATE payment_refunds SET status = 'unknown' WHERE id = $1 AND status = 'failed'`, [mine.id]);
      await markFailed(mine, err instanceof PaymentProviderError ? err.code : "failed");
      out.settled++;
    }
  }
  return out;
}

async function afterSend(row: RefundRow, refundRef: string): Promise<void> {
  if (row.source_kind === "invoice") await query(`UPDATE invoice_payments SET refund_ref = $2 WHERE id = $1 AND refund_ref = $3`, [row.source_id, refundRef, `pending_${row.id}`]);
  if (row.source_kind === "deposit") await (await import("@/lib/payment-plans/deposits")).finishDepositRefund(row.user_id, row.source_id, row.refund_key, true, refundRef);
  if (row.source_kind === "donation") await (await import("@/lib/fundraising/donations")).finishDonationRefund(row.user_id, row.source_id, true, refundRef);
}

export async function listRefunds(dataId: string, limit = 50): Promise<Array<Omit<RefundRow, "user_id" | "refund_key" | "provider_ref" | "claimed_at"> & { amount_minor: number }>> {
  if (!(await tableExists("payment_refunds"))) return [];
  const rows = await query<RefundRow>(`SELECT ${COLS} FROM payment_refunds WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`, [dataId, Math.min(Math.max(limit, 1), 100)]);
  return rows.map((r) => ({
    id: r.id, payment_account_id: r.payment_account_id, provider: r.provider, source_kind: r.source_kind, source_id: r.source_id, invoice_id: r.invoice_id, refund_ref: r.refund_ref, amount_minor: Number(r.amount_minor),
    currency: r.currency, reason: r.reason, origin: r.origin, status: r.status, error: r.error, attempts: r.attempts, created_at: r.created_at,
  }));
}
