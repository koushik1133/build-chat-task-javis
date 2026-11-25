import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { logger } from "@/lib/log/logger";
import { tableExists } from "@/lib/table-exists";
import { PaymentProviderError, PaymentUnsupportedError, outcomeOf } from "./errors";
import { providerFor, providerForAccount } from "./resolve";

/**
 * Saving a card on a real provider's own page. The row remembers what the card is for and the consent the
 * customer gave before leaving; nothing is kept until the provider itself says the card was saved.
 */

export type SetupPurpose = "membership" | "card" | "plan" | "gift" | "gift_update";

export interface SavedMethod {
  providerId: string;
  accountId: string | null;
  customerRef: string;
  paymentRef: string;
  label: string | null;
}

interface SetupRow {
  id: string;
  user_id: string;
  payment_account_id: string;
  provider: string;
  purpose: SetupPurpose;
  target_id: string;
  contact_id: string;
  customer_ref: string;
  setup_ref: string | null;
  data: string | null;
  status: "pending" | "completing" | "completed" | "failed" | "expired";
  error: string | null;
  claimed_at: string | Date | null;
  created_at: string | Date;
}
const COLS = "id, user_id, payment_account_id, provider, purpose, target_id, contact_id, customer_ref, setup_ref, data, status, error, claimed_at, created_at";

export interface StartSetupInput {
  purpose: SetupPurpose;
  targetId: string;
  contactId: string;
  /** Given on the form, when the customer record has none. */
  phone?: string | null;
  /**
   * An anonymous form: only what was typed into it goes to the provider's page. The contact behind that email address
   * may be somebody else, whose stored name and phone number must not be shown to whoever filled in the form.
   */
  typed?: { name: string; email: string | null; phone: string | null };
  currency: string;
  /** Page of ours the customer comes back to. */
  returnUrl: string;
  maxMinor?: number | null;
  /** Consent evidence and the like, needed to finish. */
  data?: Record<string, unknown>;
}

/** Open the provider's page. Throws `PaymentsNotSetUpError`, or a typed unsupported error the page explains. */
export async function startSetup(dataId: string, input: StartSetupInput): Promise<{ id: string; url: string }> {
  const { provider, accountId } = await providerFor(dataId);
  if (!accountId) throw new PaymentUnsupportedError("simulated", "The simulated provider has no card page");
  const s = provider.supports("savedMethods", input.currency);
  if (!s.supported) throw new PaymentUnsupportedError(s.reason ?? "unsupported", "This payment account cannot keep a card on file in this currency");
  const c = await queryOne<{ full_name: string | null; email: string | null; phone: string | null }>(`SELECT full_name, email, phone FROM crm_contacts WHERE id = $1 AND user_id = $2`, [input.contactId, dataId]);
  if (!c) throw new PaymentProviderError("rejected", "no_contact", "Customer not found");
  const who = input.typed ?? { name: c.full_name ?? "Customer", email: c.email, phone: c.phone ?? input.phone ?? null };
  const prior = input.typed ? null : await queryOne<{ customer_ref: string }>(`SELECT customer_ref FROM payment_setups WHERE user_id = $1 AND payment_account_id = $2 AND contact_id = $3 ORDER BY created_at DESC LIMIT 1`, [dataId, accountId, input.contactId]);
  const customerRef = prior?.customer_ref ?? (await provider.createCustomer({ contactId: input.contactId, ...who })).customerRef;
  const id = randomUUID();
  await query(
    `INSERT INTO payment_setups (id, user_id, payment_account_id, provider, purpose, target_id, contact_id, customer_ref, data, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending')`,
    [id, dataId, accountId, provider.id, input.purpose, input.targetId, input.contactId, customerRef, JSON.stringify(input.data ?? {})]
  );
  const back = new URL(input.returnUrl);
  back.searchParams.set("setup", id);
  const cancel = new URL(input.returnUrl);
  cancel.searchParams.set("outcome", "cancel");
  try {
    const out = await provider.createSetupCheckout({ customerRef, successUrl: back.toString(), cancelUrl: cancel.toString(), setupId: id, currency: input.currency, customer: who, maxMinor: input.maxMinor ?? null });
    await query(`UPDATE payment_setups SET setup_ref = $2 WHERE id = $1`, [id, out.setupRef]);
    return { id, url: out.url };
  } catch (err) {
    await query(`UPDATE payment_setups SET status = 'failed', error = $2 WHERE id = $1 AND status = 'pending'`, [id, err instanceof PaymentProviderError ? err.code : "error"]).catch(() => undefined);
    throw err;
  }
}

export type SetupOutcome = { status: "completed" | "pending" | "failed"; error: string | null };
const STALE_MS = 2 * 60_000;

async function finish(row: SetupRow): Promise<SetupOutcome> {
  if (row.status === "completed") return { status: "completed", error: null };
  if (row.status === "failed" || row.status === "expired") return { status: "failed", error: row.error };
  if (!row.setup_ref) return { status: "pending", error: null };
  const claimed = await withRetry(() =>
    queryOne<SetupRow>(
      `UPDATE payment_setups SET status = 'completing', claimed_at = NOW() WHERE id = $1 AND (status = 'pending' OR (status = 'completing' AND claimed_at < $2)) RETURNING ${COLS}`,
      [row.id, new Date(Date.now() - STALE_MS).toISOString()]
    )
  );
  if (!claimed) return { status: "pending", error: null };
  const end = async (status: "completed" | "pending" | "failed", error: string | null): Promise<SetupOutcome> => {
    await query(`UPDATE payment_setups SET status = $2, error = $3, claimed_at = NULL, completed_at = CASE WHEN $2 = 'completed' THEN NOW() ELSE completed_at END, data = CASE WHEN $2 = 'pending' THEN data ELSE NULL END WHERE id = $1 AND status = 'completing'`, [row.id, status, error?.slice(0, 200) ?? null]);
    return { status, error };
  };
  let method: SavedMethod;
  try {
    const { provider } = await providerForAccount(row.user_id, row.payment_account_id, row.provider);
    const saved = await provider.attachPaymentMethod({ customerRef: row.customer_ref, setupRef: row.setup_ref });
    method = { providerId: row.provider, accountId: row.payment_account_id, customerRef: row.customer_ref, paymentRef: saved.paymentRef, label: saved.label ?? null };
  } catch (err) {
    const code = err instanceof PaymentProviderError ? err.code : "error";
    if (outcomeOf(err) === "rejected" && code !== "setup_incomplete") return end("failed", code);
    return end("pending", code);
  }
  try {
    await apply(claimed, method);
    return end("completed", null);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err && typeof (err as { code: unknown }).code === "string" ? (err as { code: string }).code : "error";
    // A busy plan or a database conflict is tried again; a definite no is not.
    const again = code === "busy" || (err instanceof Error && err.name === "DbError");
    logger.warn("saved card could not be applied", { setup_id: row.id, code });
    return end(again ? "pending" : "failed", code);
  }
}

async function apply(row: SetupRow, method: SavedMethod): Promise<void> {
  let data: Record<string, unknown> = {};
  try {
    data = row.data ? (JSON.parse(row.data) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  const s = (k: string): string | null => (typeof data[k] === "string" ? (data[k] as string) : null);
  const evidence = { ip: s("ip"), ua: s("ua"), lang: s("lang") };
  switch (row.purpose) {
    case "membership":
      await (await import("@/lib/memberships/subscriptions")).applySavedMethod(row.user_id, row.target_id, method);
      return;
    case "card":
      await (await import("@/lib/payment-plans/cards")).completeRequestedCard(row.user_id, row.target_id, { ...evidence, consentText: s("consent_text") ?? "" }, method);
      return;
    case "plan":
      await (await import("@/lib/payment-plans/plans")).acceptPlan(row.user_id, row.target_id, { autopay: true, ...evidence, consentText: s("consent_text"), method });
      return;
    case "gift":
      await (await import("@/lib/fundraising/public")).completeGiftSignup(row.user_id, row.contact_id, data, method);
      return;
    case "gift_update":
      await (await import("@/lib/fundraising/recurring")).applyGiftMethod(row.user_id, row.target_id, method);
      return;
  }
}

/** The customer came back. The setup has to be for exactly this target, so an id from another page does nothing. */
export async function finishSetup(dataId: string, id: string, expect: { purpose: SetupPurpose; /** Null for a sign-up page that does not know the id yet; the setup id itself cannot be guessed. */ targetId: string | null }): Promise<SetupOutcome | null> {
  if (!(await tableExists("payment_setups"))) return null;
  const row = await queryOne<SetupRow>(`SELECT ${COLS} FROM payment_setups WHERE id = $1 AND user_id = $2 AND purpose = $3 AND ($4::text IS NULL OR target_id = $4)`, [id, dataId, expect.purpose, expect.targetId]);
  return row ? finish(row) : null;
}

/** Webhook: only a setup of this workspace's own account is looked at. */
export async function finishSetupByRef(dataId: string, accountId: string, setupRef: string): Promise<boolean> {
  const row = await queryOne<SetupRow>(`SELECT ${COLS} FROM payment_setups WHERE user_id = $1 AND payment_account_id = $2 AND setup_ref = $3`, [dataId, accountId, setupRef]);
  if (!row) return false;
  await finish(row);
  return true;
}

/** Cron: setups whose webhook never came, and ones nobody finished. */
export async function sweepSetups(limit = 25, now: Date = new Date()): Promise<{ checked: number; completed: number; expired: number }> {
  const out = { checked: 0, completed: 0, expired: 0 };
  if (!(await tableExists("payment_setups"))) return out;
  const gone = await query<{ id: string }>(`UPDATE payment_setups SET status = 'expired', data = NULL WHERE status IN ('pending', 'completing') AND created_at < $1 RETURNING id`, [new Date(now.getTime() - 3 * 86_400_000).toISOString()]);
  out.expired = gone.length;
  const rows = await query<SetupRow>(`SELECT ${COLS} FROM payment_setups WHERE status IN ('pending', 'completing') AND setup_ref IS NOT NULL AND created_at < $1 ORDER BY claimed_at ASC NULLS FIRST, created_at DESC LIMIT $2`, [new Date(now.getTime() - 15 * 60_000).toISOString(), limit]);
  for (const r of rows) {
    out.checked++;
    try {
      if ((await finish(r)).status === "completed") out.completed++;
    } catch (err) {
      logger.error("setup sweep failed", { setup_id: r.id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
