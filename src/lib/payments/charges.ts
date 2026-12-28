import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { logger } from "@/lib/log/logger";
import { tableExists } from "@/lib/table-exists";
import { PaymentProviderError, outcomeOf } from "./errors";
import { simulatedPaymentsAllowed } from "./index";
import { providerForAccount, type BoundProvider } from "./resolve";

/**
 * Every off session charge has one row per key before the provider is called, and its answer is stored on that
 * row. A repeat of the same key returns the stored answer; when the answer was lost the provider is asked what
 * happened before anything is charged again. `open` and `unknown` rows on an invoice mean "do not take another
 * payment for this yet".
 */

export type ChargeSource = "membership" | "instalment" | "payoff" | "card" | "gift" | "donation";

export interface ChargeRow {
  id: string;
  user_id: string;
  charge_key: string;
  payment_account_id: string | null;
  provider: string;
  source_kind: ChargeSource;
  source_id: string;
  invoice_id: string | null;
  payment_ref: string;
  amount_minor: string | number;
  currency: string;
  description: string | null;
  status: "open" | "unknown" | "succeeded" | "failed" | "not_charged";
  provider_ref: string | null;
  error: string | null;
  attempts: number;
  claimed_at: string | Date | null;
  created_at: string | Date;
}
const COLS = "id, user_id, charge_key, payment_account_id, provider, source_kind, source_id, invoice_id, payment_ref, amount_minor, currency, description, status, provider_ref, error, attempts, claimed_at, created_at";

/** A call that died without an answer is picked up again after this. */
const STALE_MS = 3 * 60_000;
/** After this long without a trace at the provider, the charge never happened. */
const GIVE_UP_MS = 3_600_000;
/** An account that cannot be asked any more stops blocking the invoice after this; a person is told. */
const UNREACHABLE_MS = 24 * 3_600_000;

export interface ChargeOnceInput {
  dataId: string;
  key: string;
  source: { kind: ChargeSource; id: string };
  invoiceId: string | null;
  /** Stored account and provider of the saved method. */
  accountId: string | null;
  providerId: string | null;
  paymentRef: string;
  amountMinor: number;
  currency: string;
  description: string;
  /** Asked when an interrupted charge turns out not to exist at the provider: is this amount still owed? */
  stillOwed?: () => Promise<boolean>;
}

export type ChargeOnceResult =
  | { outcome: "succeeded"; providerId: string; accountId: string | null; providerRef: string }
  | { outcome: "failed"; error: string }
  /** May have happened. Keep every claim and call again with the same key. */
  | { outcome: "unknown" }
  /** Nothing was sent: the account is disconnected, refused its keys or cannot do this. */
  | { outcome: "unavailable"; error: string }
  /** Nothing was sent: another charge on the same invoice is still being checked. */
  | { outcome: "busy" }
  /** Never happened and is not owed any more. */
  | { outcome: "superseded" };

const asResult = (r: ChargeRow): ChargeOnceResult => (r.status === "succeeded" ? { outcome: "succeeded", providerId: r.provider, accountId: r.payment_account_id, providerRef: r.provider_ref ?? "" } : { outcome: "failed", error: r.error ?? "declined" });

/** The saved method's reference is only kept while the provider may still have to be asked. */
async function setStatus(id: string, status: ChargeRow["status"], patch: { providerRef?: string | null; error?: string | null } = {}): Promise<boolean> {
  const r = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE payment_charges SET status = $2, provider_ref = COALESCE($3, provider_ref), error = $4, claimed_at = NULL,
              payment_ref = CASE WHEN $2 = 'unknown' THEN payment_ref ELSE '' END, updated_at = NOW() WHERE id = $1 AND status IN ('open', 'unknown', 'not_charged') RETURNING id`,
      [id, status, patch.providerRef || null, patch.error?.slice(0, 300) ?? null]
    )
  );
  return r.length > 0;
}

export async function chargeSavedOnce(input: ChargeOnceInput): Promise<ChargeOnceResult> {
  const res = await attempt(input);
  // Known not to have happened: a payment that came in meanwhile is no longer waiting for this one.
  if (input.invoiceId && (res.outcome === "failed" || res.outcome === "superseded")) {
    const { checkOverpayment } = await import("./holds");
    await checkOverpayment(input.dataId, input.invoiceId).catch((err: unknown) => logger.warn("overpayment check failed", { invoice_id: input.invoiceId, err: err instanceof Error ? err.message : String(err) }));
  }
  return res;
}

async function attempt(input: ChargeOnceInput): Promise<ChargeOnceResult> {
  let bound: BoundProvider;
  try {
    bound = await providerForAccount(input.dataId, input.accountId, input.providerId);
    if (bound.mode === "simulated" && !simulatedPaymentsAllowed()) throw new PaymentProviderError("not_sent", "simulated_payments_disabled", "Simulated payments are off here");
    if (bound.mode === "legacy") throw new PaymentProviderError("not_sent", "account_missing", "This card was saved before the workspace had its own payment account");
    const s = bound.provider.supports("savedMethods", input.currency);
    if (!s.supported) throw new PaymentProviderError("not_sent", s.reason ?? "unsupported", "This payment account cannot charge a saved card in this currency");
  } catch (err) {
    if (err instanceof PaymentProviderError) return { outcome: "unavailable", error: err.code };
    throw err;
  }

  // Another charge on this invoice has no outcome yet (it may be this money): settle that one first.
  if (input.invoiceId && (await unsettledCharge(input.dataId, input.invoiceId, input.key))) return { outcome: "busy" };

  const now = new Date();
  const id = randomUUID();
  const inserted = await withRetry(() =>
    query<ChargeRow>(
      `INSERT INTO payment_charges (id, user_id, charge_key, payment_account_id, provider, source_kind, source_id, invoice_id, payment_ref, amount_minor, currency, description, status, attempts, claimed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'open',1,$13) ON CONFLICT (user_id, charge_key) DO NOTHING RETURNING ${COLS}`,
      [id, input.dataId, input.key, bound.accountId, bound.provider.id, input.source.kind, input.source.id, input.invoiceId, input.paymentRef, input.amountMinor, input.currency.toUpperCase(), input.description.slice(0, 250), now.toISOString()]
    )
  );
  let row = inserted[0];
  let resume = false;
  let maybeSent = false;
  if (!row) {
    const prior = await queryOne<ChargeRow>(`SELECT ${COLS} FROM payment_charges WHERE user_id = $1 AND charge_key = $2`, [input.dataId, input.key]);
    if (!prior) return { outcome: "unknown" };
    if (prior.status === "succeeded" || prior.status === "failed") return asResult(prior);
    const mine = await withRetry(() =>
      queryOne<ChargeRow>(
        `UPDATE payment_charges SET attempts = attempts + 1, claimed_at = $2, status = 'unknown', payment_ref = CASE WHEN payment_ref = '' THEN $5 ELSE payment_ref END, updated_at = NOW()
          WHERE id = $1 AND attempts = $3 AND status IN ('open', 'unknown', 'not_charged') AND (claimed_at IS NULL OR claimed_at < $4) RETURNING ${COLS}`,
        [prior.id, now.toISOString(), prior.attempts, new Date(now.getTime() - STALE_MS).toISOString(), input.paymentRef]
      )
    );
    if (!mine) return { outcome: "unknown" };
    row = { ...mine, payment_ref: mine.payment_ref || input.paymentRef };
    resume = true;
    maybeSent = prior.status !== "not_charged";
    if (maybeSent && ((row.payment_account_id ?? null) !== bound.accountId || row.provider !== bound.provider.id)) {
      const seen = await askEarlierAccount(row);
      if (seen) return seen;
    }
    if ((row.payment_account_id ?? null) !== bound.accountId || row.provider !== bound.provider.id) {
      await query(`UPDATE payment_charges SET payment_account_id = $2, provider = $3, payment_ref = $4, updated_at = NOW() WHERE id = $1`, [row.id, bound.accountId, bound.provider.id, input.paymentRef]);
      row = { ...row, payment_account_id: bound.accountId, provider: bound.provider.id, payment_ref: input.paymentRef };
    }
  }
  // Two charges claimed at the same moment each see the other here: neither goes out, and the next try starts over.
  if (input.invoiceId && !maybeSent && (await unsettledCharge(input.dataId, input.invoiceId, input.key))) {
    await setStatus(row.id, "not_charged", { error: "busy" });
    return { outcome: "busy" };
  }

  const p = bound.provider;
  try {
    if (resume) {
      const seen = await p.lookupCharge({ paymentRef: row.payment_ref, idempotencyKey: row.charge_key, since: new Date(row.created_at) });
      if (seen.status === "pending") throw new PaymentProviderError("unknown", "pending", "The payment is still being processed");
      if (seen.status === "succeeded" || seen.status === "failed") {
        await setStatus(row.id, seen.status, { providerRef: seen.providerRef, error: seen.status === "failed" ? (seen.error ?? "declined") : null });
        return seen.status === "succeeded" ? { outcome: "succeeded", providerId: p.id, accountId: bound.accountId, providerRef: seen.providerRef ?? "" } : { outcome: "failed", error: seen.error ?? "declined" };
      }
      if (input.stillOwed && !(await input.stillOwed())) {
        await setStatus(row.id, "not_charged", { error: "superseded" });
        return { outcome: "superseded" };
      }
      // The earlier try was with a card the customer has replaced or taken off file since: that card is not charged again.
      if (maybeSent && row.payment_ref !== input.paymentRef) {
        if (Date.now() - new Date(row.created_at).getTime() <= GIVE_UP_MS) throw new PaymentProviderError("unknown", "card_changed", "The earlier try is still being checked");
        if (!input.paymentRef) throw new PaymentProviderError("rejected", "card_removed", "The card is not on file any more");
        await query(`UPDATE payment_charges SET payment_ref = $2, updated_at = NOW() WHERE id = $1`, [row.id, input.paymentRef]);
        row = { ...row, payment_ref: input.paymentRef };
      }
    }
    const res = await p.chargeSaved({
      paymentRef: row.payment_ref,
      amountMinor: Number(row.amount_minor),
      currency: row.currency,
      invoiceId: input.invoiceId ?? input.source.id,
      description: input.description,
      idempotencyKey: row.charge_key,
    });
    await setStatus(row.id, res.status, { providerRef: res.providerRef, error: res.status === "failed" ? (res.error ?? "declined") : null });
    return res.status === "succeeded" ? { outcome: "succeeded", providerId: p.id, accountId: bound.accountId, providerRef: res.providerRef } : { outcome: "failed", error: res.error ?? "declined" };
  } catch (err) {
    const outcome = outcomeOf(err);
    const code = err instanceof PaymentProviderError ? err.code : "error";
    if (outcome === "unknown") {
      await setStatus(row.id, "unknown", { error: code });
      logger.warn("charge outcome unknown", { charge_id: row.id, code });
      return { outcome: "unknown" };
    }
    if (outcome === "rejected") {
      await setStatus(row.id, "failed", { error: code });
      return { outcome: "failed", error: code };
    }
    // Refused before it could happen. An interrupted earlier try still has to be looked up, so it stays unknown.
    await setStatus(row.id, maybeSent ? "unknown" : "not_charged", { error: code });
    return maybeSent ? { outcome: "unknown" } : { outcome: "unavailable", error: code };
  }
}

/** The interrupted try went through another account than the card on file now: only that account knows. Null: it never happened there. */
async function askEarlierAccount(row: ChargeRow): Promise<ChargeOnceResult | null> {
  try {
    const { provider } = await providerForAccount(row.user_id, row.payment_account_id, row.provider);
    const seen = await provider.lookupCharge({ paymentRef: row.payment_ref, idempotencyKey: row.charge_key, since: new Date(row.created_at) });
    if (seen.status === "succeeded" || seen.status === "failed") {
      await setStatus(row.id, seen.status, { providerRef: seen.providerRef, error: seen.status === "failed" ? (seen.error ?? "declined") : null });
      return seen.status === "succeeded" ? { outcome: "succeeded", providerId: row.provider, accountId: row.payment_account_id, providerRef: seen.providerRef ?? "" } : { outcome: "failed", error: seen.error ?? "declined" };
    }
    if (seen.status === "none" && Date.now() - new Date(row.created_at).getTime() > GIVE_UP_MS) return null;
  } catch (err) {
    logger.warn("charge could not be checked with its own account", { charge_id: row.id, code: err instanceof PaymentProviderError ? err.code : "error" });
  }
  await setStatus(row.id, "unknown", { error: "other_account" });
  return { outcome: "unknown" };
}

/** A charge on this invoice whose outcome is not known yet: do not take another payment for it. */
export async function unsettledCharge(dataId: string, invoiceId: string, exceptKey: string | null = null): Promise<boolean> {
  if (!(await tableExists("payment_charges"))) return false;
  return Boolean(await queryOne(`SELECT 1 AS ok FROM payment_charges WHERE user_id = $1 AND invoice_id = $2 AND status IN ('open', 'unknown') AND ($3::text IS NULL OR charge_key <> $3) LIMIT 1`, [dataId, invoiceId, exceptKey]));
}

export async function chargeByKey(dataId: string, accountId: string, key: string): Promise<ChargeRow | null> {
  return queryOne<ChargeRow>(`SELECT ${COLS} FROM payment_charges WHERE user_id = $1 AND payment_account_id = $2 AND charge_key = $3`, [dataId, accountId, key]);
}

/**
 * The outcome became known some other way (webhook, sweep): store it and give a success to whatever it was for.
 * Recording is idempotent, so it does not matter whether the caller that started the charge also records it.
 */
export async function settleCharge(row: ChargeRow, res: { status: "succeeded" | "failed" | "not_charged"; providerRef?: string | null; error?: string | null }): Promise<void> {
  await setStatus(row.id, res.status, { providerRef: res.providerRef, error: res.status === "succeeded" ? null : (res.error ?? "declined") });
  const ref = res.providerRef ?? row.provider_ref;
  if (res.status === "succeeded" && ref) {
    if (row.invoice_id) {
      const { recordPayment } = await import("@/lib/money/invoices");
      try {
        await recordPayment({ invoiceId: row.invoice_id, provider: row.provider, providerRef: ref, amountMinor: Number(row.amount_minor), currency: row.currency, accountId: row.payment_account_id });
      } catch (err) {
        // Its invoice cannot take it: the money is real, so a person decides.
        const { holdUnplacedCharge } = await import("./holds");
        await holdUnplacedCharge({ ...row, provider_ref: ref }, err instanceof Error ? err.message : "not recorded");
      }
    } else if (row.source_kind === "donation" || row.source_kind === "gift") {
      const { recordLateGiftCharge } = await import("@/lib/fundraising/recurring");
      await recordLateGiftCharge(row.user_id, row.source_id, ref, row.payment_account_id);
    }
  }
  if (row.source_kind === "instalment" && row.invoice_id) {
    const { reconcilePlan } = await import("@/lib/payment-plans/plans");
    await reconcilePlan(row.user_id, row.invoice_id);
  }
  if (row.invoice_id) {
    const { checkOverpayment } = await import("./holds");
    await checkOverpayment(row.user_id, row.invoice_id);
  }
}

/** Cron: ask the providers about charges nobody came back for. Bounded; one worker per row. */
export async function settleUnknownCharges(limit = 50, now: Date = new Date()): Promise<{ checked: number; settled: number }> {
  const out = { checked: 0, settled: 0 };
  if (!(await tableExists("payment_charges"))) return out;
  const rows = await query<ChargeRow>(`SELECT ${COLS} FROM payment_charges WHERE status IN ('open', 'unknown') AND updated_at < $1 ORDER BY updated_at ASC LIMIT $2`, [new Date(now.getTime() - 10 * 60_000).toISOString(), Math.min(limit, 200)]);
  for (const r of rows) {
    const mine = await withRetry(() =>
      queryOne<ChargeRow>(
        `UPDATE payment_charges SET attempts = attempts + 1, claimed_at = $2, updated_at = NOW() WHERE id = $1 AND attempts = $3 AND status IN ('open', 'unknown') AND (claimed_at IS NULL OR claimed_at < $4) RETURNING ${COLS}`,
        [r.id, now.toISOString(), r.attempts, new Date(now.getTime() - STALE_MS).toISOString()]
      )
    );
    if (!mine) continue;
    out.checked++;
    const age = now.getTime() - new Date(mine.created_at).getTime();
    try {
      const { provider, mode } = await providerForAccount(mine.user_id, mine.payment_account_id, mine.provider);
      const seen = await provider.lookupCharge({ paymentRef: mine.payment_ref, idempotencyKey: mine.charge_key, since: new Date(mine.created_at) });
      if (seen.status === "succeeded" || seen.status === "failed") {
        await settleCharge(mine, { status: seen.status, providerRef: seen.providerRef, error: seen.error });
        out.settled++;
      } else if (seen.status === "none" && (age > GIVE_UP_MS || mode === "simulated")) {
        await settleCharge(mine, { status: "not_charged", error: "never_reached_provider" });
        out.settled++;
      } else await query(`UPDATE payment_charges SET claimed_at = NULL, updated_at = NOW() WHERE id = $1`, [mine.id]);
    } catch (err) {
      if (outcomeOf(err) === "not_sent" && age > UNREACHABLE_MS) {
        await settleCharge(mine, { status: "not_charged", error: "could_not_be_checked" }).catch(() => undefined);
        const { notifyTeam } = await import("./notify");
        await notifyTeam(mine.user_id, "Check a card payment", `A charge of a saved card could not be checked because its payment account is not reachable. Look it up with the provider before charging again.`, { charge_id: mine.id });
        out.settled++;
        continue;
      }
      await query(`UPDATE payment_charges SET claimed_at = NULL, updated_at = NOW() WHERE id = $1`, [mine.id]).catch(() => undefined);
      logger.warn("unknown charge could not be checked", { charge_id: mine.id, code: err instanceof PaymentProviderError ? err.code : "error" });
    }
  }
  out.settled += await recordForgottenCharges(limit, now);
  return out;
}

/** The card was charged but the process died before the invoice heard of it: record it, so nobody asks for the money again. */
async function recordForgottenCharges(limit: number, now: Date): Promise<number> {
  const held = (await tableExists("payment_holds")) ? `AND NOT EXISTS (SELECT 1 FROM payment_holds h WHERE h.user_id = c.user_id AND h.dedupe_key = 'charge:' || c.id)` : "";
  const rows = await query<ChargeRow>(
    `SELECT ${COLS.split(", ").map((x) => `c.${x}`).join(", ")} FROM payment_charges c WHERE c.status = 'succeeded' AND c.invoice_id IS NOT NULL AND c.provider_ref IS NOT NULL AND c.updated_at < $1 AND c.updated_at > $2
        AND NOT EXISTS (SELECT 1 FROM invoice_payments p WHERE p.invoice_id = c.invoice_id AND p.provider = c.provider AND p.provider_ref = c.provider_ref AND p.status = 'succeeded') ${held} ORDER BY c.updated_at ASC LIMIT $3`,
    [new Date(now.getTime() - 10 * 60_000).toISOString(), new Date(now.getTime() - 3 * 86_400_000).toISOString(), Math.min(limit, 200)]
  );
  for (const r of rows) await settleCharge(r, { status: "succeeded", providerRef: r.provider_ref }).catch((err: unknown) => logger.error("charge could not be recorded", { charge_id: r.id, err: err instanceof Error ? err.message : String(err) }));
  return rows.length;
}
