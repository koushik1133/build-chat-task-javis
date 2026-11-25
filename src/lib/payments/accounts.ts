import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { decryptSecret, encryptSecret, isEncryptionConfigured, redactSecrets } from "@/lib/secure-store";
import { appOrigin } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { PaymentProviderError } from "./errors";
import { RAZORPAY_EVENTS, checkRazorpayKeys, createRazorpayProvider } from "./razorpay";
import { STRIPE_EVENTS, checkStripeKey, createStripeProvider } from "./stripe";
import type { AccountCheck, PaymentProvider } from "./types";

/**
 * A workspace's own payment accounts. Keys are encrypted at rest (secure-store), never returned and never
 * logged; without the encryption key nothing is saved. `payment_account_settings` names the one new payments
 * use; older payments keep the account they were taken with.
 */

export type AccountProvider = "stripe" | "razorpay";
export type AccountStatus = "needs_webhook" | "ready" | "disconnected";

export class PaymentAccountError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = "PaymentAccountError";
  }
}

export interface AccountRow {
  id: string;
  user_id: string;
  provider: AccountProvider;
  mode: "test" | "live";
  account_ref: string | null;
  display_name: string;
  country: string | null;
  credentials: string | null;
  webhook_secret: string | null;
  status: AccountStatus;
  last_checked_at: string | Date | null;
  last_check_ok: boolean | null;
  last_error: string | null;
  last_event_at: string | Date | null;
  last_event_type: string | null;
  disconnected_at: string | Date | null;
  created_at: string | Date;
}
const COLS = "id, user_id, provider, mode, account_ref, display_name, country, credentials, webhook_secret, status, last_checked_at, last_check_ok, last_error, last_event_at, last_event_type, disconnected_at, created_at";

/** What the settings page sees. There is no field a secret could be in. */
export interface AccountDTO {
  id: string;
  provider: AccountProvider;
  mode: "test" | "live";
  account_ref: string | null;
  display_name: string;
  country: string | null;
  status: AccountStatus;
  active: boolean;
  has_webhook_secret: boolean;
  webhook_url: string;
  webhook_events: readonly string[];
  last_checked_at: string | null;
  last_check_ok: boolean | null;
  last_error: string | null;
  last_event_at: string | null;
  last_event_type: string | null;
  created_at: string;
}

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);

export function webhookUrl(a: { id: string; provider: string }): string {
  return `${appOrigin()}/api/payments/webhook/${a.provider}/${a.id}`;
}

function toDTO(r: AccountRow, activeId: string | null): AccountDTO {
  return {
    id: r.id,
    provider: r.provider,
    mode: r.mode === "live" ? "live" : "test",
    account_ref: r.account_ref,
    display_name: r.display_name,
    country: r.country,
    status: r.status,
    active: r.id === activeId && r.status === "ready",
    has_webhook_secret: Boolean(r.webhook_secret),
    webhook_url: webhookUrl(r),
    webhook_events: r.provider === "stripe" ? STRIPE_EVENTS : RAZORPAY_EVENTS,
    last_checked_at: iso(r.last_checked_at),
    last_check_ok: r.last_check_ok,
    last_error: r.last_error,
    last_event_at: iso(r.last_event_at),
    last_event_type: r.last_event_type,
    created_at: iso(r.created_at) ?? "",
  };
}

async function ready(): Promise<boolean> {
  return tableExists("payment_accounts");
}

export async function activeAccountId(dataId: string): Promise<string | null> {
  if (!(await ready())) return null;
  return (await queryOne<{ active_account_id: string | null }>(`SELECT active_account_id FROM payment_account_settings WHERE user_id = $1`, [dataId]))?.active_account_id ?? null;
}

export async function accountRow(dataId: string, id: string): Promise<AccountRow | null> {
  if (!(await ready())) return null;
  return queryOne<AccountRow>(`SELECT ${COLS} FROM payment_accounts WHERE id = $1 AND user_id = $2`, [id, dataId]);
}

/** Webhook lookup: the id in the URL names the workspace; the signature proves the sender. */
export async function accountRowById(id: string): Promise<AccountRow | null> {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id) || !(await ready())) return null;
  return queryOne<AccountRow>(`SELECT ${COLS} FROM payment_accounts WHERE id = $1`, [id]);
}

export async function activeAccount(dataId: string): Promise<AccountRow | null> {
  const id = await activeAccountId(dataId);
  const row = id ? await accountRow(dataId, id) : null;
  return row && row.status === "ready" && row.credentials ? row : null;
}

export async function listAccounts(dataId: string): Promise<AccountDTO[]> {
  if (!(await ready())) return [];
  const active = await activeAccountId(dataId);
  const rows = await query<AccountRow>(`SELECT ${COLS} FROM payment_accounts WHERE user_id = $1 ORDER BY (status = 'disconnected') ASC, created_at ASC LIMIT 50`, [dataId]);
  return rows.map((r) => toDTO(r, active));
}

export async function getAccount(dataId: string, id: string): Promise<AccountDTO | null> {
  const r = await accountRow(dataId, id);
  return r ? toDTO(r, await activeAccountId(dataId)) : null;
}

/* ── credentials ─────────────────────────────────────────────────────── */

export type AccountKeys = { provider: "stripe"; secret_key: string } | { provider: "razorpay"; key_id: string; key_secret: string };

function requireEncryption(): void {
  if (!isEncryptionConfigured()) throw new PaymentAccountError("encryption_not_configured", "Payment keys cannot be stored until CREDENTIAL_ENCRYPTION_KEY is set on the server.", 503);
}

function parseKeys(row: Pick<AccountRow, "provider" | "credentials">): AccountKeys | null {
  const text = decryptSecret(row.credentials);
  if (!text) return null;
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (row.provider === "stripe" && typeof j.secret_key === "string") return { provider: "stripe", secret_key: j.secret_key };
    if (row.provider === "razorpay" && typeof j.key_id === "string" && typeof j.key_secret === "string") return { provider: "razorpay", key_id: j.key_id, key_secret: j.key_secret };
  } catch {
    /* unreadable: treated as missing */
  }
  return null;
}

/** A provider that can only act as this account. Keys are decrypted at call time. */
export function providerOfAccount(row: AccountRow): PaymentProvider {
  if (row.provider === "stripe") {
    return createStripeProvider(() => {
      const k = parseKeys(row);
      return k?.provider === "stripe" ? { secretKey: k.secret_key, webhookSecret: decryptSecret(row.webhook_secret) } : null;
    });
  }
  return createRazorpayProvider(() => {
    const k = parseKeys(row);
    return k?.provider === "razorpay" ? { keyId: k.key_id, keySecret: k.key_secret, webhookSecret: decryptSecret(row.webhook_secret) } : null;
  });
}

function secretsOf(k: AccountKeys): string[] {
  return k.provider === "stripe" ? [k.secret_key] : [k.key_secret];
}

async function check(keys: AccountKeys): Promise<AccountCheck> {
  try {
    const c = keys.provider === "stripe" ? await checkStripeKey(keys.secret_key) : await checkRazorpayKeys(keys.key_id, keys.key_secret);
    if (!c.ready) throw new PaymentAccountError("account_not_ready", "This account cannot take payments yet. Finish its setup with the provider first.", 409);
    return c;
  } catch (err) {
    if (err instanceof PaymentProviderError) {
      throw new PaymentAccountError(err.outcome === "unknown" ? "provider_unreachable" : "keys_rejected", redactSecrets(err.outcome === "not_sent" ? "The provider refused these keys." : err.message, secretsOf(keys)), err.outcome === "unknown" ? 502 : 400);
    }
    throw err;
  }
}

const sealKeys = (k: AccountKeys): string => encryptSecret(JSON.stringify(k.provider === "stripe" ? { secret_key: k.secret_key } : { key_id: k.key_id, key_secret: k.key_secret }));
const nameFor = (c: AccountCheck, provider: AccountProvider, given: string | null | undefined): string => (given?.trim() || c.displayName || c.accountRef || (provider === "stripe" ? "Stripe account" : "Razorpay account")).slice(0, 120);

/* ── connect, keys, webhook, choose, disconnect ──────────────────────── */

/** Check the keys with a read call, then save them encrypted. Connecting an account again brings the same one back. */
export async function connectAccount(dataId: string, keys: AccountKeys, opts: { displayName?: string | null; actor: string }): Promise<AccountDTO> {
  requireEncryption();
  if (!(await ready())) throw new PaymentAccountError("not_available", "Payment accounts are not available yet. Run the database migrations.", 503);
  const c = await check(keys);
  const sealed = sealKeys(keys);
  const prior = c.accountRef
    ? await queryOne<AccountRow>(`SELECT ${COLS} FROM payment_accounts WHERE user_id = $1 AND provider = $2 AND mode = $3 AND account_ref = $4 ORDER BY created_at ASC LIMIT 1`, [dataId, keys.provider, c.mode, c.accountRef])
    : null;
  if (prior) {
    await query(
      `UPDATE payment_accounts SET credentials = $3, display_name = $4, country = $5, status = CASE WHEN webhook_secret IS NULL THEN 'needs_webhook' ELSE 'ready' END, last_checked_at = NOW(), last_check_ok = TRUE, last_error = NULL, disconnected_at = NULL, updated_at = NOW()
        WHERE id = $1 AND user_id = $2`,
      [prior.id, dataId, sealed, nameFor(c, keys.provider, opts.displayName ?? prior.display_name), c.country]
    );
    return (await getAccount(dataId, prior.id)) as AccountDTO;
  }
  const open = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM payment_accounts WHERE user_id = $1`, [dataId]);
  if (Number(open?.n ?? 0) >= 20) throw new PaymentAccountError("too_many", "This workspace has too many payment accounts.", 409);
  const id = randomUUID();
  await query(
    `INSERT INTO payment_accounts (id, user_id, provider, mode, account_ref, display_name, country, credentials, status, last_checked_at, last_check_ok, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'needs_webhook',NOW(),TRUE,$9)`,
    [id, dataId, keys.provider, c.mode, c.accountRef, nameFor(c, keys.provider, opts.displayName), c.country, sealed, opts.actor]
  );
  return (await getAccount(dataId, id)) as AccountDTO;
}

/** Replace the keys of an account. They have to belong to the same account, so older payments stay refundable. */
export async function replaceKeys(dataId: string, id: string, keys: AccountKeys): Promise<AccountDTO> {
  requireEncryption();
  const row = await accountRow(dataId, id);
  if (!row) throw new PaymentAccountError("not_found", "Payment account not found.", 404);
  if (row.provider !== keys.provider) throw new PaymentAccountError("wrong_provider", "These keys are for another provider.");
  const c = await check(keys);
  if (c.mode !== row.mode) throw new PaymentAccountError("mode_mismatch", `This account is in ${row.mode} mode. Connect ${c.mode} keys as a new account.`);
  const sameRef = Boolean(c.accountRef && row.account_ref && c.accountRef === row.account_ref);
  if (!sameRef) {
    if (row.provider === "stripe" && c.accountRef && row.account_ref) throw new PaymentAccountError("other_account", "These keys belong to another account. Connect it as a new one.", 409);
    // Any payment taken with this account will do; "#" marks rows that only point at one.
    const known = await queryOne<{ provider_ref: string }>(
      `SELECT provider_ref FROM (
         SELECT provider_ref, created_at FROM invoice_payments WHERE payment_account_id = $1 AND status = 'succeeded'
         UNION ALL SELECT provider_ref, created_at FROM deposits WHERE payment_account_id = $1 AND user_id = $2 AND paid_at IS NOT NULL
         UNION ALL SELECT provider_ref, created_at FROM fund_donations WHERE payment_account_id = $1 AND user_id = $2 AND status IN ('succeeded', 'refunded')
         UNION ALL SELECT provider_ref, created_at FROM payment_charges WHERE payment_account_id = $1 AND user_id = $2 AND status = 'succeeded'
       ) x WHERE provider_ref IS NOT NULL AND provider_ref <> '' ORDER BY created_at DESC LIMIT 1`,
      [id, dataId]
    );
    if (known) {
      const owns = await providerOfAccount({ ...row, credentials: sealKeys(keys) }).ownsPayment(known.provider_ref).catch(() => null);
      if (owns === null) throw new PaymentAccountError("provider_unreachable", "The provider could not be reached. Try again.", 502);
      if (!owns) throw new PaymentAccountError("other_account", "These keys belong to another account. Connect it as a new one.", 409);
    }
  }
  await query(
    `UPDATE payment_accounts SET credentials = $3, account_ref = COALESCE($4, account_ref), status = CASE WHEN webhook_secret IS NULL THEN 'needs_webhook' ELSE 'ready' END, last_checked_at = NOW(), last_check_ok = TRUE, last_error = NULL, disconnected_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`,
    [id, dataId, sealKeys(keys), c.accountRef]
  );
  return (await getAccount(dataId, id)) as AccountDTO;
}

export async function setWebhookSecret(dataId: string, id: string, secret: string): Promise<AccountDTO> {
  requireEncryption();
  const row = await accountRow(dataId, id);
  if (!row || row.status === "disconnected") throw new PaymentAccountError("not_found", "Payment account not found.", 404);
  const s = secret.trim();
  if (row.provider === "stripe" ? !/^whsec_[A-Za-z0-9+/=_-]{16,}$/.test(s) : s.length < 12) {
    throw new PaymentAccountError("webhook_secret_invalid", row.provider === "stripe" ? "Enter the signing secret of the webhook endpoint (whsec_)." : "Enter the webhook secret you chose, at least 12 characters.");
  }
  await query(`UPDATE payment_accounts SET webhook_secret = $3, status = 'ready', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'disconnected'`, [id, dataId, encryptSecret(s)]);
  return (await getAccount(dataId, id)) as AccountDTO;
}

export async function renameAccount(dataId: string, id: string, name: string): Promise<AccountDTO> {
  const r = await query<{ id: string }>(`UPDATE payment_accounts SET display_name = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING id`, [id, dataId, name.trim().slice(0, 120)]);
  if (r.length === 0) throw new PaymentAccountError("not_found", "Payment account not found.", 404);
  return (await getAccount(dataId, id)) as AccountDTO;
}

/** Choose the account new payments go to; null turns online payments off. */
export async function chooseAccount(dataId: string, id: string | null, actor: string): Promise<void> {
  if (id) {
    const row = await accountRow(dataId, id);
    if (!row || row.status === "disconnected") throw new PaymentAccountError("not_found", "Payment account not found.", 404);
    if (row.status !== "ready") throw new PaymentAccountError("needs_webhook", "Add the webhook secret first, so payments can be confirmed.", 409);
  }
  await withRetry(() =>
    query(
      `INSERT INTO payment_account_settings (user_id, active_account_id, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id) DO UPDATE SET active_account_id = $2, updated_by = $3, updated_at = NOW()`,
      [dataId, id, actor]
    )
  );
}

/** Read call with the saved keys. Stores whether it worked. */
export async function recheckAccount(dataId: string, id: string): Promise<AccountDTO> {
  const row = await accountRow(dataId, id);
  if (!row || row.status === "disconnected") throw new PaymentAccountError("not_found", "Payment account not found.", 404);
  const keys = parseKeys(row);
  let error: string | null = null;
  if (!keys) error = "The saved keys cannot be read. Enter them again.";
  else {
    try {
      await check(keys);
    } catch (err) {
      error = err instanceof PaymentAccountError ? err.message.slice(0, 300) : "The check failed.";
    }
  }
  await query(`UPDATE payment_accounts SET last_checked_at = NOW(), last_check_ok = $3, last_error = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, error === null, error]);
  return (await getAccount(dataId, id)) as AccountDTO;
}

export interface AccountUse {
  memberships: number;
  plans: number;
  gifts: number;
  cards: number;
  /** Charges and refunds whose outcome is still being checked. */
  unsettled: number;
  examples: Array<{ kind: "membership" | "plan" | "gift"; id: string; label: string }>;
}

/** What stops being charged automatically when this account goes. */
export async function accountUse(dataId: string, id: string): Promise<AccountUse> {
  const n = async (sql: string): Promise<number> => Number((await queryOne<{ n: string }>(sql, [dataId, id]))?.n ?? 0);
  const [memberships, plans, gifts, cards, charges, refunds] = await Promise.all([
    n(`SELECT COUNT(*) AS n FROM customer_subscriptions WHERE user_id = $1 AND payment_account_id = $2 AND payment_ref IS NOT NULL AND status NOT IN ('cancelled', 'expired')`),
    n(`SELECT COUNT(*) AS n FROM payment_plans p JOIN saved_payment_methods m ON m.id = p.method_id AND m.user_id = p.user_id WHERE p.user_id = $1 AND m.payment_account_id = $2 AND p.status IN ('proposed', 'active', 'past_due', 'defaulted')`),
    n(`SELECT COUNT(*) AS n FROM fund_recurring_gifts WHERE user_id = $1 AND payment_account_id = $2 AND status IN ('active', 'past_due', 'paused')`),
    n(`SELECT COUNT(*) AS n FROM saved_payment_methods WHERE user_id = $1 AND payment_account_id = $2 AND status = 'active'`),
    n(`SELECT COUNT(*) AS n FROM payment_charges WHERE user_id = $1 AND payment_account_id = $2 AND status IN ('open', 'unknown')`),
    n(`SELECT COUNT(*) AS n FROM payment_refunds WHERE user_id = $1 AND payment_account_id = $2 AND status IN ('open', 'unknown', 'pending')`),
  ]);
  const ms = await query<{ id: string; label: string | null }>(
    `SELECT s.id, COALESCE(c.full_name, c.email) AS label FROM customer_subscriptions s LEFT JOIN crm_contacts c ON c.id = s.contact_id AND c.user_id = s.user_id
      WHERE s.user_id = $1 AND s.payment_account_id = $2 AND s.payment_ref IS NOT NULL AND s.status NOT IN ('cancelled', 'expired') ORDER BY s.created_at DESC LIMIT 5`,
    [dataId, id]
  );
  const ps = await query<{ id: string; label: string | null }>(
    `SELECT p.id, i.number AS label FROM payment_plans p JOIN saved_payment_methods m ON m.id = p.method_id AND m.user_id = p.user_id LEFT JOIN invoices i ON i.id = p.invoice_id AND i.user_id = p.user_id
      WHERE p.user_id = $1 AND m.payment_account_id = $2 AND p.status IN ('proposed', 'active', 'past_due', 'defaulted') ORDER BY p.created_at DESC LIMIT 5`,
    [dataId, id]
  );
  const gs = await query<{ id: string; label: string | null }>(
    `SELECT g.id, COALESCE(c.full_name, c.email) AS label FROM fund_recurring_gifts g LEFT JOIN crm_contacts c ON c.id = g.contact_id AND c.user_id = g.user_id
      WHERE g.user_id = $1 AND g.payment_account_id = $2 AND g.status IN ('active', 'past_due', 'paused') ORDER BY g.created_at DESC LIMIT 5`,
    [dataId, id]
  );
  const ex = (kind: "membership" | "plan" | "gift", rows: Array<{ id: string; label: string | null }>) => rows.map((r) => ({ kind, id: r.id, label: r.label ?? "" }));
  return { memberships, plans, gifts, cards, unsettled: charges + refunds, examples: [...ex("membership", ms), ...ex("plan", ps), ...ex("gift", gs)] };
}

/** Erase the keys. The row stays so that older payments still name their account; connecting it again restores it. */
export async function disconnectAccount(dataId: string, id: string, actor: string): Promise<void> {
  const row = await accountRow(dataId, id);
  if (!row || row.status === "disconnected") throw new PaymentAccountError("not_found", "Payment account not found.", 404);
  await withRetry(() =>
    transaction(async (c) => {
      await c.query(`UPDATE payment_accounts SET status = 'disconnected', credentials = NULL, webhook_secret = NULL, disconnected_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId]);
      await c.query(`UPDATE payment_account_settings SET active_account_id = NULL, updated_by = $3, updated_at = NOW() WHERE user_id = $1 AND active_account_id = $2`, [dataId, id, actor]);
    })
  );
}

export async function noteEvent(id: string, type: string): Promise<void> {
  await query(`UPDATE payment_accounts SET last_event_at = NOW(), last_event_type = $2 WHERE id = $1`, [id, type.slice(0, 80)]);
}
