import { handleCreditPaymentEvent } from "@/lib/credits/webhook";
import { handlePlanPaymentEvent } from "@/lib/plans/webhook";
import { handleDepositPaymentEvent } from "@/lib/payment-plans/deposits";
import { randomUUID } from "crypto";
import { isUndefinedColumn, query, queryOne } from "@/lib/dsql";
import { logger } from "@/lib/log/logger";
import { applyPaymentEvent } from "@/lib/money/invoices";
import { accountRowById, noteEvent, providerOfAccount, type AccountRow } from "./accounts";
import { chargeByKey, settleCharge } from "./charges";
import { recordDispute } from "./disputes";
import { getProvider, isProviderId, simulatedPaymentsAllowed } from "./index";
import { targetOf } from "./objects";
import { recordProviderRefund, refundByProviderKey, settleRefund } from "./refunds";
import { finishSetupByRef } from "./setups";
import type { PaymentEvent, ProviderSignal, VerifyWebhookResult } from "./types";

/**
 * Two kinds of webhook that never mix:
 *
 *  - Platform (`processPlatformWebhook`): signed with the platform's own secrets. Platform plans and AI credits,
 *    plus checkouts opened on the platform account before workspaces had their own.
 *  - Workspace account (`processAccountWebhook`): signed with that account's secret, which the workspace knows.
 *    It can only ever touch records of that workspace that belong to that account. It never reaches plans or
 *    credits, and its idempotency keys are its own, so it cannot block another account's events either.
 *
 * The simulated provider runs its signed event through `processWebhook`, scoped by the page that started it.
 * Fail closed: anything that is not verified, well formed and first seen is rejected or ignored.
 */

export type WebhookOutcome =
  | { status: 401; body: { error: string } }
  | { status: 404; body: { error: string } }
  | { status: 409; body: { error: string } }
  | { status: 200; body: { ok: true; replay?: boolean; ignored?: boolean; invoiceId?: string; invoiceStatus?: string | null; creditPurchaseId?: string; credited?: boolean; planInvoiceId?: string; planActivated?: boolean; depositId?: string; donationId?: string; applied?: string } }
  | { status: 500; body: { error: string } };

const OK_REPLAY: WebhookOutcome = { status: 200, body: { ok: true, replay: true } };
const OK_IGNORED: WebhookOutcome = { status: 200, body: { ok: true, ignored: true } };

function isDuplicate(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
  const cause = err && typeof err === "object" && "cause" in err ? (err as { cause?: { code?: unknown } }).cause : null;
  return code === "23505" || String(cause?.code ?? "") === "23505";
}

/** A delivery whose process died is run again after this. Applying an event is idempotent. */
const EVENT_STALE_MS = 2 * 60_000;

/** First writer wins; `busy` while another delivery is being applied, so the provider comes back. */
async function claimEvent(provider: string, eventId: string, payload: string, accountId: string | null): Promise<{ id: string } | "replay" | "busy"> {
  let tracked = true;
  const find = async (): Promise<{ id: string; state: string | null } | null> => {
    try {
      return await queryOne<{ id: string; state: string | null }>(`SELECT id, state FROM payment_events WHERE provider = $1 AND provider_event_id = $2`, [provider, eventId]);
    } catch (err) {
      if (!isUndefinedColumn(err)) throw err;
      tracked = false;
      return queryOne<{ id: string; state: string | null }>(`SELECT id, NULL AS state FROM payment_events WHERE provider = $1 AND provider_event_id = $2`, [provider, eventId]);
    }
  };
  const taken = async (row: { id: string; state: string | null }): Promise<{ id: string } | "replay" | "busy"> => {
    if (row.state !== "open") return "replay";
    const again = await queryOne<{ id: string }>(`UPDATE payment_events SET processed_at = NOW() WHERE id = $1 AND state = 'open' AND processed_at < $2 RETURNING id`, [row.id, new Date(Date.now() - EVENT_STALE_MS).toISOString()]);
    return again ?? "busy";
  };
  const seen = await find();
  if (seen) return taken(seen);
  const id = randomUUID();
  try {
    try {
      if (tracked) await query(`INSERT INTO payment_events (id, provider, provider_event_id, payload, payment_account_id, state) VALUES ($1, $2, $3, $4, $5, 'open')`, [id, provider, eventId, payload, accountId]);
      else if (accountId) await query(`INSERT INTO payment_events (id, provider, provider_event_id, payload, payment_account_id) VALUES ($1, $2, $3, $4, $5)`, [id, provider, eventId, payload, accountId]);
      else await query(`INSERT INTO payment_events (id, provider, provider_event_id, payload) VALUES ($1, $2, $3, $4)`, [id, provider, eventId, payload]);
    } catch (err) {
      if (!isUndefinedColumn(err) || accountId) throw err;
      await query(`INSERT INTO payment_events (id, provider, provider_event_id, payload) VALUES ($1, $2, $3, $4)`, [id, provider, eventId, payload]);
    }
    return { id };
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    const other = await find();
    return other ? taken(other) : "replay";
  }
}

/** Run once per event. A failure gives the slot back, so the provider's retry can succeed. */
async function once(provider: string, eventId: string, payload: string, accountId: string | null, run: () => Promise<WebhookOutcome>): Promise<WebhookOutcome> {
  const claim = await claimEvent(provider, eventId, payload, accountId);
  if (claim === "replay") return OK_REPLAY;
  if (claim === "busy") return { status: 409, body: { error: "in_progress" } };
  const rowId = claim.id;
  try {
    const out = await run();
    await query(`UPDATE payment_events SET state = 'done' WHERE id = $1`, [rowId]).catch(() => undefined);
    return out;
  } catch (err) {
    await query(`DELETE FROM payment_events WHERE id = $1`, [rowId]).catch(() => undefined);
    console.error(`[payments] apply failed for ${provider}:${eventId}`, err instanceof Error ? err.message : err);
    return { status: 500, body: { error: "apply_failed" } };
  }
}

/** What the customer side of a workspace can be paid for. */
async function applyCustomerPayment(provider: string, evt: PaymentEvent, scope: { dataId: string; accountId: string | null } | { legacy: true } | undefined): Promise<WebhookOutcome | null> {
  const applied = await applyPaymentEvent(provider, evt, scope);
  if (applied) return { status: 200, body: { ok: true, invoiceId: applied.invoiceId, invoiceStatus: applied.status } };
  const deposit = await handleDepositPaymentEvent(provider, evt, scope);
  if (deposit) return { status: 200, body: { ok: true, depositId: deposit.depositId } };
  if (scope && "dataId" in scope) {
    const { handleDonationPaymentEvent } = await import("@/lib/fundraising/donations");
    const gift = await handleDonationPaymentEvent(scope.dataId, scope.accountId, provider, evt);
    if (gift) return { status: 200, body: { ok: true, donationId: gift.donationId } };
  }
  return null;
}

/**
 * In process events: the simulated checkout pages (`scope` names the workspace of the page's token) and the
 * platform's own products. Not reachable over HTTP for customer payments.
 */
export async function processWebhook(providerId: string, rawBody: string, headers: Headers, scope?: { dataId: string }): Promise<WebhookOutcome> {
  if (!isProviderId(providerId)) return { status: 404, body: { error: "unknown_provider" } };
  if (providerId !== "simulated") return processPlatformWebhook(providerId, rawBody, headers);
  if (!simulatedPaymentsAllowed()) return { status: 404, body: { error: "unknown_provider" } };
  const v = await getProvider("simulated").verifyWebhook(rawBody, headers);
  if (!v.ok) return { status: 401, body: { error: v.error ?? "verification_failed" } };
  if (!v.event) return OK_IGNORED;
  const evt = v.event;
  if (!evt.eventId) return { status: 401, body: { error: "missing_event_id" } };
  return once("simulated", evt.eventId, rawBody.slice(0, 200_000), null, async () => {
    const out = await applyCustomerPayment("simulated", evt, scope ? { dataId: scope.dataId, accountId: null } : undefined);
    if (out) return out;
    return (scope ? null : await applyPlatformPayment("simulated", evt)) ?? OK_IGNORED;
  });
}

async function applyPlatformPayment(providerId: string, evt: PaymentEvent): Promise<WebhookOutcome | null> {
  const credit = await handleCreditPaymentEvent(providerId, evt);
  if (credit) return { status: 200, body: { ok: true, creditPurchaseId: credit.purchaseId, credited: credit.credited } };
  const plan = await handlePlanPaymentEvent(providerId, evt);
  if (plan) return { status: 200, body: { ok: true, planInvoiceId: plan.invoiceId, planActivated: plan.activated } };
  return null;
}

/** The platform's own webhook: plans and AI credits. Customer payments only where the checkout was opened on the platform account. */
export async function processPlatformWebhook(providerId: string, rawBody: string, headers: Headers): Promise<WebhookOutcome> {
  if (!isProviderId(providerId)) return { status: 404, body: { error: "unknown_provider" } };
  if (providerId === "simulated" && !simulatedPaymentsAllowed()) return { status: 404, body: { error: "unknown_provider" } };
  const v = await getProvider(providerId).verifyWebhook(rawBody, headers);
  if (!v.ok) return { status: 401, body: { error: v.error ?? "verification_failed" } };
  if (!v.event) return OK_IGNORED;
  const evt = v.event;
  if (!evt.eventId) return { status: 401, body: { error: "missing_event_id" } };
  return once(providerId, evt.eventId, rawBody.slice(0, 200_000), null, async () => {
    const own = await applyPlatformPayment(providerId, evt);
    if (own) return own;
    if (providerId !== "simulated") {
      const legacy = await applyCustomerPayment(providerId, evt, { legacy: true });
      if (legacy) return legacy;
    }
    logger.warn("platform payment event did not match anything", { provider: providerId });
    return OK_IGNORED;
  });
}

/* ── workspace accounts ──────────────────────────────────────────────── */

/** Keep no customer data of the workspace's event: the provider has it. */
function summary(v: VerifyWebhookResult): string {
  return JSON.stringify({ type: v.eventType ?? null, object: v.event?.providerRef ?? (v.signal && "refundRef" in v.signal ? v.signal.refundRef : v.signal && "disputeRef" in v.signal ? v.signal.disputeRef : v.signal && "setupRef" in v.signal ? v.signal.setupRef : v.signal?.providerRef) ?? null });
}

export async function processAccountWebhook(providerId: string, accountId: string, rawBody: string, headers: Headers): Promise<WebhookOutcome> {
  if (providerId !== "stripe" && providerId !== "razorpay") return { status: 404, body: { error: "not_found" } };
  const account = await accountRowById(accountId);
  if (!account || account.provider !== providerId || account.status === "disconnected" || !account.webhook_secret) return { status: 404, body: { error: "not_found" } };
  const v = await providerOfAccount(account).verifyWebhook(rawBody, headers);
  if (!v.ok) return { status: 401, body: { error: "verification_failed" } };
  if (!v.eventId) return { status: 401, body: { error: "missing_event_id" } };
  // Signed, but about the other mode or another account of the same owner.
  if (v.livemode !== undefined && v.livemode !== (account.mode === "live")) return OK_IGNORED;
  if (v.accountRef && account.account_ref && v.accountRef !== account.account_ref) return OK_IGNORED;
  await noteEvent(account.id, v.eventType ?? "event").catch(() => undefined);
  if (!v.event && !v.signal) return OK_IGNORED;

  return once(providerId, `${account.id}:${v.eventId}`, summary(v), account.id, async () => {
    const out = v.event ? await applyCustomerPayment(providerId, v.event, { dataId: account.user_id, accountId: account.id }) : await applySignal(account, v.signal as ProviderSignal);
    if (out) return out;
    logger.warn("account payment event is not about a record of this workspace", { account_id: account.id, type: v.eventType });
    return OK_IGNORED;
  });
}

async function applySignal(account: AccountRow, s: ProviderSignal): Promise<WebhookOutcome | null> {
  const dataId = account.user_id;
  const done = (applied: string): WebhookOutcome => ({ status: 200, body: { ok: true, applied } });
  if (s.kind === "setup") return (await finishSetupByRef(dataId, account.id, s.setupRef)) ? done("setup") : null;
  if (s.kind === "charge") {
    const row = await chargeByKey(dataId, account.id, s.chargeKey);
    if (!row) return null;
    // Charged, and the process that did it may have died before telling the invoice. Recording twice is harmless.
    if (row.status === "succeeded" && s.status === "succeeded" && row.invoice_id) await settleCharge(row, { status: "succeeded", providerRef: row.provider_ref ?? s.providerRef });
    if (row.status === "succeeded" || (row.status === "failed" && s.status === "failed")) return done("charge");
    // A failed attempt that is still being sent belongs to whoever is sending it; a success is safe to record twice.
    if (s.status === "failed") {
      if (row.status === "unknown") await settleCharge(row, { status: "failed", providerRef: s.providerRef, error: s.error });
      return done("charge");
    }
    if (s.amountMinor !== Number(row.amount_minor) || s.currency !== row.currency.toUpperCase()) return null;
    await settleCharge(row, { status: "succeeded", providerRef: s.providerRef });
    return done("charge");
  }
  if (s.kind === "refund") {
    const mine = s.refundKey ? await refundByProviderKey(dataId, s.refundKey) : await queryOne<{ id: string }>(`SELECT id FROM payment_refunds WHERE user_id = $1 AND payment_account_id = $2 AND refund_ref = $3 AND origin = 'app'`, [dataId, account.id, s.refundRef]).then((r) => (r ? refundByProviderKey(dataId, r.id) : null));
    if (mine) {
      if (mine.payment_account_id !== account.id || Number(mine.amount_minor) !== s.amountMinor) return null;
      await settleRefund(mine, { status: s.status, refundRef: s.refundRef, error: s.error });
      return done("refund");
    }
    const target = await targetOf(dataId, account.id, s.paymentId);
    if (!target) return null;
    await recordProviderRefund(dataId, account.id, account.provider, s, target);
    return done("refund");
  }
  const target = await targetOf(dataId, account.id, s.paymentId);
  if (!target) return null;
  await recordDispute(dataId, account.id, account.provider, s, target);
  return done("dispute");
}
