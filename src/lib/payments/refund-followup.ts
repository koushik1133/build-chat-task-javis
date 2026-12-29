import type { PoolClient } from "pg";
import { columnsOfVia } from "@/lib/db/catalog";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import type { LineItem } from "@/lib/money/items";

/**
 * What an invoice refund still has to do once the money has moved: the credit note, the invoice status and the order.
 * It is kept on the refund's own row (`payment_refunds.followup`) until all of it is done, so a refund that was cut off
 * half way is finished by the payments sweep. The work itself is in money/credit-notes (`finishSentRefunds`).
 */
export interface RefundFollowUp {
  /** The amount is recorded on the payment. While this is false nothing has been sent. */
  claimed: boolean;
  /** Credit the refund on the invoice, */
  credit: boolean;
  /** and at most this much: what the refund itself left owing. Later refunds must not raise it. */
  credit_minor: number;
  /** The id that credit note gets, so a second run finds the first one's note. */
  note_id: string;
  /** The credit note the person picked for this refund instead. */
  credit_note_id: string | null;
  returned?: LineItem[];
  /** The order this refund was for, when it is to be closed once everything on it went back. */
  order?: OrderFollowUp;
}

export interface OrderFollowUp {
  id: string;
  keep_tickets?: boolean;
  /** The refund was part of cancelling the order: the cancellation is finished too. */
  cancel?: { reason: string | null; restock: boolean; actor: string | null };
}

const MISS_TTL_MS = 5_000;
let ready = false;
let missedAt = 0;

/** Are the columns there yet? Without them refunds work, but a cut off one is not finished by itself. */
export async function followUpsReady(): Promise<boolean> {
  if (ready) return true;
  if (Date.now() - missedAt < MISS_TTL_MS) return false;
  const cols = await columnsOfVia((sql, params) => query(sql, params ?? []), ["payment_refunds"]).catch(() => null);
  const have = cols?.get("payment_refunds") ?? [];
  ready = ["followup", "followup_tried_at", "followup_tries"].every((c) => have.includes(c));
  if (!ready) missedAt = Date.now();
  return ready;
}

export interface RefundClaim {
  paymentId: string;
  amountMinor: number;
  /** What was refunded on the payment before this one. */
  before: number;
}

/** Record the amount on the payment, only if nothing else was refunded meanwhile. Runs inside the caller's transaction. */
export async function takeClaim(c: PoolClient, r: RefundClaim): Promise<boolean> {
  const claimed = await c.query<{ id: string }>(
    `UPDATE invoice_payments SET refunded_minor = COALESCE(refunded_minor, 0) + $2, refunded_at = NOW()
      WHERE id = $1 AND COALESCE(refunded_minor, 0) = $3 RETURNING id`,
    [r.paymentId, r.amountMinor, r.before]
  );
  return claimed.rows.length > 0;
}

/** Give the amount back to the payment (only our own increment): the refund definitely did not happen. */
export async function releaseClaim(r: RefundClaim, refundId: string | null, work: RefundFollowUp): Promise<void> {
  await withRetry(() =>
    transaction(async (c) => {
      const freed = await c.query<{ id: string }>(
        `UPDATE invoice_payments SET refunded_minor = COALESCE(refunded_minor, 0) - $2, refunded_at = CASE WHEN COALESCE(refunded_minor, 0) - $2 > 0 THEN refunded_at ELSE NULL END
          WHERE id = $1 AND COALESCE(refunded_minor, 0) = $3 RETURNING id`,
        [r.paymentId, r.amountMinor, r.before + r.amountMinor]
      );
      if (refundId && freed.rows.length > 0) await saveFollowUp(c, refundId, { ...work, claimed: false });
    })
  );
}

export async function saveFollowUp(c: PoolClient, refundId: string, work: RefundFollowUp): Promise<void> {
  await c.query(`UPDATE payment_refunds SET followup = $2, followup_tried_at = NOW(), followup_tries = 0 WHERE id = $1`, [refundId, JSON.stringify(work)]);
}

/** Money that went back to a gift card or a deposit has no provider to ask, so its row only carries the work and is removed after it. */
const INTERNAL = ["gift_card", "deposit"];

export async function openInternalFollowUp(
  c: PoolClient,
  r: { id: string; dataId: string; key: string; provider: string; paymentId: string; invoiceId: string; providerRef: string; refundRef: string; amountMinor: number; currency: string; reason: string | null },
  work: RefundFollowUp
): Promise<void> {
  await c.query(
    `INSERT INTO payment_refunds (id, user_id, refund_key, provider, source_kind, source_id, invoice_id, provider_ref, refund_ref, amount_minor, currency, reason, origin, status, attempts, followup, followup_tried_at, followup_tries)
     VALUES ($1,$2,$3,$4,'invoice',$5,$6,$7,$8,$9,$10,$11,'app','succeeded',1,$12,NOW(),0)`,
    [r.id, r.dataId, r.key, r.provider, r.paymentId, r.invoiceId, r.providerRef, r.refundRef, r.amountMinor, r.currency.toUpperCase(), r.reason?.slice(0, 300) ?? null, JSON.stringify(work)]
  );
}

/** Everything is done. True for the one caller that ended it. */
export async function endFollowUp(refundId: string): Promise<boolean> {
  const gone = await withRetry(() => query<{ id: string }>(`DELETE FROM payment_refunds WHERE id = $1 AND followup IS NOT NULL AND provider = ANY($2::text[]) RETURNING id`, [refundId, INTERNAL]));
  if (gone.length > 0) return true;
  const done = await withRetry(() => query<{ id: string }>(`UPDATE payment_refunds SET followup = NULL, followup_tried_at = NULL WHERE id = $1 AND followup IS NOT NULL RETURNING id`, [refundId]));
  return done.length > 0;
}

/** `payment:<payment id>:<refunded before>` */
export const refundKeyFor = (paymentId: string, before: number): string => `payment:${paymentId}:${before}`;
export const refundedBefore = (key: string): number => Number(key.slice(key.lastIndexOf(":") + 1));

/**
 * The request may have died after its refund row was written and before the amount was recorded on the payment. Record
 * it now, before anything is sent. False when the payment was refunded another way meanwhile: this one never went out
 * and must not.
 */
export async function claimBeforeSend(row: { id: string; source_kind: string; source_id: string; refund_key: string; amount_minor: string | number }): Promise<boolean> {
  if (row.source_kind !== "invoice" || !row.refund_key.startsWith("payment:") || !(await followUpsReady())) return true;
  const kept = await queryOne<{ followup: string | null }>(`SELECT followup FROM payment_refunds WHERE id = $1`, [row.id]);
  if (!kept?.followup) return true;
  const work = JSON.parse(kept.followup) as RefundFollowUp;
  if (work.claimed) return true;
  let ok = false;
  await withRetry(() =>
    transaction(async (c) => {
      ok = await takeClaim(c, { paymentId: row.source_id, amountMinor: Number(row.amount_minor), before: refundedBefore(row.refund_key) });
      if (ok) await saveFollowUp(c, row.id, { ...work, claimed: true });
    })
  );
  return ok;
}
