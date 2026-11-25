import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { logger } from "@/lib/log/logger";
import { PaymentProviderError } from "@/lib/payments/errors";
import { refundOnce } from "@/lib/payments/refunds";
import { tableExists } from "@/lib/table-exists";
import { inTx } from "./db";
import { notifyOwner } from "./deposits";

/**
 * A deposit larger than the bill. When the tab closes, what is left on the deposit's store credit goes back through
 * the payment it came from. One row per return, worked through step by step; every step can be repeated.
 *
 *   claimed    the value is taken off the card and paid onto the deposit's own invoice (provider `gift_card`)
 *   held       the same amount is claimed as a refund on the payment it came from
 *   refunding  the provider is asked, under a key of its own
 *   returned   done
 *   restoring  the provider could not: the value goes back onto the card
 *   credit     the guest is emailed a new code for that card and staff are told
 *   credited   done; `closed`: nothing was left after all
 *
 * Books: the refund debits the receivable and credits clearing; the payment from the card debits the gift card
 * liability and credits the receivable. The liability falls by exactly what went back and no revenue moves. The
 * invoice stays paid throughout, because the payment from the card is written before the refund.
 */

const ONLINE = ["stripe", "razorpay", "simulated"];
const LEASE_MS = 5 * 60_000;
export const RETURN_KEY = "depositreturn:";

type Status = "claimed" | "held" | "refunding" | "returned" | "restoring" | "credit" | "credited" | "closed";
interface Row {
  id: string;
  user_id: string;
  reservation_id: string;
  invoice_id: string;
  card_id: string;
  payment_id: string | null;
  amount_minor: string | number;
  currency: string;
  status: Status;
  gift_ref: string | null;
}
const COLS = "id, user_id, reservation_id, invoice_id, card_id, payment_id, amount_minor, currency, status, gift_ref";

interface Leftover { id: string; user_id: string; deposit_invoice_id: string; deposit_card_id: string; balance: string; currency: string }
const LEFTOVER = `SELECT r.id, r.user_id, r.deposit_invoice_id, r.deposit_card_id, g.balance_minor AS balance, g.currency FROM rest_reservations r
   JOIN rest_tabs t ON t.id = r.tab_id AND t.user_id = r.user_id AND t.status IN ('closed', 'void')
   JOIN gift_cards g ON g.id = r.deposit_card_id AND g.user_id = r.user_id AND g.status = 'active' AND g.balance_minor > 0
  WHERE r.deposit_status IN ('paid', 'applied') AND r.deposit_invoice_id IS NOT NULL`;

/** What was given back on the deposit's invoice outside of this module: that value is gone, whatever the card still says. */
export async function refundedElsewhere(dataId: string, invoiceId: string, depositMinor: number): Promise<number> {
  const paid = await queryOne<{ n: string | null }>(`SELECT SUM(amount_minor - COALESCE(refunded_minor, 0)) AS n FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' AND provider <> 'gift_card'`, [invoiceId]);
  const ours = (await tableExists("rest_deposit_returns")) ? await queryOne<{ n: string | null }>(`SELECT SUM(amount_minor) AS n FROM rest_deposit_returns WHERE user_id = $1 AND invoice_id = $2 AND status IN ('refunding', 'returned')`, [dataId, invoiceId]) : null;
  return Math.max(0, depositMinor - Number(paid?.n ?? 0) - Number(ours?.n ?? 0));
}

/** A tab closed: give back what its deposits did not cover. Never throws; the sweep takes over what is left. */
export async function returnLeftoverDeposits(dataId: string, tabId: string): Promise<void> {
  try {
    if (!(await tableExists("rest_deposit_returns"))) return;
    for (const r of await query<Leftover>(`${LEFTOVER} AND r.user_id = $1 AND r.tab_id = $2 LIMIT 20`, [dataId, tabId])) await start(r);
  } catch (err) {
    logger.error("deposit return failed", { tab_id: tabId, err: err instanceof Error ? err.message : String(err) });
  }
}

/** Cron: returns interrupted half way, and value that came back onto a deposit's card after its tab closed (a refunded dish, a voided sale). */
export async function sweepDepositReturns(limit = 50, now: Date = new Date()): Promise<number> {
  if (!(await tableExists("rest_deposit_returns"))) return 0;
  let n = 0;
  const open = await query<Row>(`SELECT ${COLS} FROM rest_deposit_returns WHERE status IN ('claimed', 'held', 'refunding', 'restoring', 'credit') AND (claimed_at IS NULL OR claimed_at < $1) ORDER BY updated_at ASC LIMIT $2`, [new Date(now.getTime() - LEASE_MS).toISOString(), limit]);
  for (const r of open) {
    const mine = await withRetry(() => queryOne<Row>(`UPDATE rest_deposit_returns SET claimed_at = $2, attempts = attempts + 1, updated_at = NOW() WHERE id = $1 AND status = $3 AND (claimed_at IS NULL OR claimed_at < $4) RETURNING ${COLS}`, [r.id, now.toISOString(), r.status, new Date(now.getTime() - LEASE_MS).toISOString()]));
    if (!mine) continue;
    await drive(mine).catch((err: unknown) => logger.error("deposit return failed", { id: r.id, err: err instanceof Error ? err.message : String(err) }));
    n++;
  }
  // A minute's grace: the request that closed the tab is normally still at it.
  const missed = await query<Leftover>(`${LEFTOVER} AND t.closed_at < $1 AND g.updated_at > $2 ORDER BY g.updated_at ASC LIMIT $3`, [new Date(now.getTime() - 60_000).toISOString(), new Date(now.getTime() - 7 * 86_400_000).toISOString(), limit]);
  for (const r of missed) if (await start(r).catch(() => false)) n++;
  return n;
}

async function start(r: Leftover): Promise<boolean> {
  const dep = await queryOne<{ deposit_minor: string }>(`SELECT deposit_minor FROM rest_reservations WHERE id = $1 AND user_id = $2`, [r.id, r.user_id]);
  const amount = Number(r.balance) - (await refundedElsewhere(r.user_id, r.deposit_invoice_id, Number(dep?.deposit_minor ?? 0)));
  if (amount <= 0) return false;
  const id = randomUUID();
  // One open return per reservation: the unique key is the claim.
  const row = await withRetry(() =>
    queryOne<Row>(
      `INSERT INTO rest_deposit_returns (id, user_id, reservation_id, open_key, invoice_id, card_id, amount_minor, currency, status, attempts, claimed_at) VALUES ($1,$2,$3,$3,$4,$5,$6,$7,'claimed',1,NOW()) ON CONFLICT (user_id, open_key) DO NOTHING RETURNING ${COLS}`,
      [id, r.user_id, r.id, r.deposit_invoice_id, r.deposit_card_id, amount, r.currency]
    )
  );
  if (!row) return false;
  await drive(row);
  return true;
}

/** Work a claimed row to its end. */
async function drive(first: Row): Promise<void> {
  let row: Row | null = first;
  for (let i = 0; row && i < 8; i++) {
    if (row.status === "claimed") row = await takeOffCard(row);
    else if (row.status === "held") row = await claimRefund(row);
    else if (row.status === "refunding") row = await sendRefund(row);
    else if (row.status === "restoring") row = await restore(row);
    else if (row.status === "credit") row = await giveCode(row);
    else return;
  }
}

/** Move on from the status that was read. Null when somebody else did. */
async function to(row: Row, status: Status, set: { gift_ref?: string; amount?: number; refund_ref?: string; error?: string | null } = {}): Promise<Row | null> {
  const ended = status === "returned" || status === "credited" || status === "closed";
  return withRetry(() =>
    queryOne<Row>(
      `UPDATE rest_deposit_returns SET status = $3, gift_ref = COALESCE($4, gift_ref), amount_minor = COALESCE($5::bigint, amount_minor), refund_ref = COALESCE($6, refund_ref), error = COALESCE($7, error), open_key = CASE WHEN $8::boolean THEN id ELSE open_key END, updated_at = NOW()
        WHERE id = $1 AND status = $2 RETURNING ${COLS}`,
      [row.id, row.status, status, set.gift_ref ?? null, set.amount ?? null, set.refund_ref ?? null, set.error?.slice(0, 200) ?? null, ended]
    )
  );
}

async function takeOffCard(row: Row): Promise<Row | null> {
  const led = () => queryOne<{ id: string; amount_minor: string }>(`SELECT id, amount_minor FROM gift_card_ledger WHERE user_id = $1 AND kind = 'redeem' AND ref_kind = 'deposit_return' AND ref_id = $2`, [row.user_id, row.id]);
  let taken = await led();
  if (!taken) {
    const { redeemGiftCard } = await import("@/lib/engagement/giftcards");
    try {
      await redeemGiftCard(row.user_id, row.card_id, Number(row.amount_minor), { refKind: "deposit_return", refId: row.id });
    } catch (err) {
      if (err instanceof Error && /not usable|expired|Nothing to redeem/.test(err.message)) return to(row, "closed", { error: "nothing_left" });
      throw err;
    }
    taken = await led();
    if (!taken) throw new Error("card entry missing");
  }
  const amount = Math.abs(Number(taken.amount_minor));
  const { recordPayment } = await import("@/lib/money/invoices");
  try {
    await recordPayment({ invoiceId: row.invoice_id, provider: "gift_card", providerRef: taken.id, amountMinor: amount, currency: row.currency });
  } catch (err) {
    if (!(err instanceof Error) || !/void|not found|mismatch/i.test(err.message)) throw err;
    return to(row, "restoring", { gift_ref: taken.id, amount, error: "invoice_closed" });
  }
  return to(row, "held", { gift_ref: taken.id, amount });
}

async function claimRefund(row: Row): Promise<Row | null> {
  const amount = Number(row.amount_minor);
  const p = await queryOne<{ id: string }>(
    `SELECT id FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' AND provider = ANY($2::text[]) AND amount_minor - COALESCE(refunded_minor, 0) >= $3 ORDER BY created_at ASC, id ASC LIMIT 1`,
    [row.invoice_id, ONLINE, amount]
  );
  // Paid in cash, by transfer, or in parts: no provider can give this back in one go.
  if (!p) return to(row, "restoring", { error: "no_online_payment" });
  return inTx(async (tx) => {
    const mine = await tx.one<Row>(`UPDATE rest_deposit_returns SET status = 'refunding', payment_id = $2, updated_at = NOW() WHERE id = $1 AND status = 'held' RETURNING ${COLS}`, [row.id, p.id]);
    if (!mine) return null;
    const low = await tx.one(`UPDATE invoice_payments SET refunded_minor = COALESCE(refunded_minor, 0) + $2, refunded_at = NOW() WHERE id = $1 AND amount_minor - COALESCE(refunded_minor, 0) >= $2 RETURNING id`, [p.id, amount]);
    if (low) return mine;
    return tx.one<Row>(`UPDATE rest_deposit_returns SET status = 'restoring', payment_id = NULL, error = 'refunded_meanwhile', updated_at = NOW() WHERE id = $1 RETURNING ${COLS}`, [row.id]);
  });
}

const refundRow = (row: Row) => queryOne<{ id: string; status: string }>(`SELECT id, status FROM payment_refunds WHERE user_id = $1 AND refund_key = $2`, [row.user_id, `${RETURN_KEY}${row.id}`]);

async function sendRefund(row: Row): Promise<Row | null> {
  const amount = Number(row.amount_minor);
  const p = await queryOne<{ id: string; provider: string; provider_ref: string | null; payment_account_id: string | null; currency: string }>(`SELECT id, provider, provider_ref, payment_account_id, currency FROM invoice_payments WHERE id = $1 AND invoice_id = $2`, [row.payment_id, row.invoice_id]);
  if (!p) return to(row, "restoring", { error: "payment_missing" });
  const before = await refundRow(row);
  if (before?.status === "failed") {
    // Refused earlier. When the refund failed after it had gone out, its money was already recorded as coming back.
    const back = await queryOne(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider_ref LIKE $2 LIMIT 1`, [row.invoice_id, `%#returned:${before.id}`]);
    return back ? to(row, "restoring", { error: "refund_failed" }) : release(row, "refund_failed");
  }
  let ref: string;
  try {
    ref = (await refundOnce({ dataId: row.user_id, key: `${RETURN_KEY}${row.id}`, source: { kind: "invoice", id: p.id }, invoiceId: row.invoice_id, accountId: p.payment_account_id, providerId: p.provider, providerRef: p.provider_ref ?? p.id, amountMinor: amount, currency: p.currency, reason: "Deposit larger than the bill" })).refundRef;
  } catch (err) {
    if (!(err instanceof PaymentProviderError)) throw err;
    const now = await refundRow(row);
    // It may have gone out: the payments sweep finds out, and tells this row if it did not arrive.
    if (now && now.status !== "failed") return null;
    return release(row, err.code);
  }
  const done = await to(row, "returned", { refund_ref: ref });
  if (!done) return null;
  await query(`UPDATE invoice_payments SET refund_ref = $2 WHERE id = $1`, [p.id, ref]);
  await query(
    `UPDATE rest_reservations SET deposit_status = CASE WHEN deposit_status = 'paid' THEN 'refunded' ELSE deposit_status END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deposit_status = 'paid'
        AND deposit_minor <= (SELECT COALESCE(SUM(x.amount_minor), 0) FROM rest_deposit_returns x WHERE x.user_id = $2 AND x.reservation_id = $1 AND x.status = 'returned')`,
    [row.reservation_id, row.user_id]
  );
  const { recomputeInvoiceStatus } = await import("@/lib/money/invoices");
  await recomputeInvoiceStatus(row.invoice_id);
  await emitEvent(row.user_id, { type: "payment.refunded", entity: "invoice", entityId: row.invoice_id, data: { payment_id: p.id, provider: p.provider, refund_ref: ref, amount_minor: amount, currency: row.currency, reason: "Deposit larger than the bill" } });
  const g = await guest(row);
  if (g?.contact_id) {
    const { sendDepositRefunded } = await import("@/lib/payment-plans/notify");
    await sendDepositRefunded(row.user_id, { id: row.reservation_id, contact_id: g.contact_id, label: "Table deposit", amount_minor: amount, currency: row.currency, refundable: true, cutoff_hours: 0 }, amount).catch(() => false);
  }
  return null;
}

/** The provider definitely did not send it: give the claim on the payment back. */
async function release(row: Row, error: string): Promise<Row | null> {
  return inTx(async (tx) => {
    const mine = await tx.one<Row>(`UPDATE rest_deposit_returns SET status = 'restoring', error = $2, updated_at = NOW() WHERE id = $1 AND status = 'refunding' RETURNING ${COLS}`, [row.id, error.slice(0, 200)]);
    if (mine) await tx.rows(`UPDATE invoice_payments SET refunded_minor = refunded_minor - $2, refunded_at = CASE WHEN refunded_minor - $2 > 0 THEN refunded_at ELSE NULL END WHERE id = $1 AND refunded_minor >= $2`, [row.payment_id, Number(row.amount_minor)]);
    return mine;
  });
}

async function restore(row: Row): Promise<Row | null> {
  const amount = Number(row.amount_minor);
  const { refundToGiftCard } = await import("@/lib/engagement/giftcards");
  await refundToGiftCard(row.user_id, row.card_id, amount, { refKind: "deposit_return_undo", refId: row.id });
  await query(`UPDATE invoice_payments SET refunded_minor = amount_minor, refunded_at = NOW(), refund_ref = $3 WHERE invoice_id = $1 AND provider = 'gift_card' AND provider_ref = $2 AND COALESCE(refunded_minor, 0) = 0`, [row.invoice_id, row.gift_ref, `deposit_return:${row.id}`]);
  const { recomputeInvoiceStatus } = await import("@/lib/money/invoices");
  await recomputeInvoiceStatus(row.invoice_id);
  return to(row, "credit");
}

const guest = (row: Row) => queryOne<{ name: string; email: string | null; contact_id: string | null }>(`SELECT name, email, contact_id FROM rest_reservations WHERE id = $1 AND user_id = $2`, [row.reservation_id, row.user_id]);

/** The guest never had this card's code, so it gets a new one, which only their email carries. */
async function giveCode(row: Row): Promise<Row | null> {
  const g = await guest(row);
  // From here on the card is the guest's own: the sweep leaves it alone.
  await query(`UPDATE rest_reservations SET deposit_status = 'credit', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deposit_status IN ('paid', 'applied', 'refunded')`, [row.reservation_id, row.user_id]);
  let emailed = false;
  if (g?.email) {
    const { reissueGiftCardCode } = await import("@/lib/engagement/giftcards");
    emailed = await reissueGiftCardCode(row.user_id, row.card_id, g.email);
  }
  await notifyOwner(
    row.user_id,
    "A table deposit could not be refunded",
    emailed ? `${g?.name ?? "A guest"}'s deposit was larger than the bill and the rest could not go back to the payment. They were emailed the code of a gift card with what is left.` : `${g?.name ?? "A guest"}'s deposit was larger than the bill, the rest could not go back to the payment and there is no email address to send a gift card to. Refund it by hand and void the card under Gift cards.`
  );
  return to(row, "credited");
}

/** The payments sweep or a webhook learned that the refund did not arrive. Its money is already recorded as back on the invoice. */
export async function onReturnFailed(dataId: string, id: string): Promise<void> {
  const row = await withRetry(() => queryOne<Row>(`UPDATE rest_deposit_returns SET status = 'restoring', error = 'refund_failed', claimed_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('refunding', 'returned') RETURNING ${COLS}`, [id, dataId]));
  if (row) await drive(row);
}
