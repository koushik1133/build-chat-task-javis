import { createHash, randomBytes, randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { chargeSavedOnce } from "@/lib/payments/charges";
import { PaymentProviderError, PaymentsNotSetUpError } from "@/lib/payments/errors";
import { notifyTeam } from "@/lib/payments/notify";
import { canSaveFor, capabilities, providerFor } from "@/lib/payments/resolve";
import { startSetup, type SavedMethod } from "@/lib/payments/setups";
import { appOrigin, hashToken } from "@/lib/share-tokens";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { advancePeriod, dunningStep } from "@/lib/memberships/pure";
import { logger } from "@/lib/log/logger";
import { emailDate, recipientI18n } from "@/lib/money/email-locale";
import { FundError } from "./http";
import { DONATION_REF_PREFIX, completeDonation, createDonationRow, failDonation, type GiftAidDeclaration } from "./donations";
import { refreshDonor } from "./donors";
import { donorMoney, donorTemplate } from "./messages";
import { money, sendDonorEmail } from "./notify";
import { RECURRING_INTERVALS, RECURRING_RETRY_DAYS, RECURRING_STATUSES, type RecurringInterval, type RecurringStatus } from "./pure";
import { getFundSettings } from "./settings";
import { getDonationRow, type DonationRow } from "./store";

/**
 * Recurring gifts: a small idempotent charger with dunning (same retry schedule shape as memberships).
 *
 *  - The cron claims due gifts with a conditional UPDATE lease (30 minutes), so two workers never charge
 *    the same gift at once.
 *  - Each period is one donation keyed `rg:<gift>:<period date>`; the provider idempotency key is
 *    `<donation>:<attempt>`. A re-run, a crash between steps or a second worker resumes the same
 *    donation and never charges a period twice.
 *  - The period only advances with a conditional UPDATE on the old `next_charge_at`.
 *  - A decline retries on day 1, 3 and 7 after the period's first attempt, then the gift is marked
 *    failed. Every failed attempt emits `recurring_gift.failed`.
 */

const LEASE_MS = 30 * 60_000;

export interface RecurringRow {
  id: string;
  user_id: string;
  contact_id: string;
  campaign_id: string | null;
  fund_id: string | null;
  page_id: string | null;
  amount_minor: string | number;
  cover_fees: boolean;
  currency: string;
  interval: string;
  anchor_day: number | null;
  status: string;
  provider: string | null;
  customer_ref: string | null;
  payment_ref: string | null;
  /** Workspace payment account the saved method belongs to. */
  payment_account_id: string | null;
  next_charge_at: string | Date | null;
  /** Start of the period being charged; stays put while a declined period is retried. */
  period_start: string | Date | null;
  failed_attempts: number;
  last_failure_at: string | Date | null;
  last_error: string | null;
  lease_until: string | Date | null;
  gift_aid: boolean;
  donation_template: string | null;
  manage_token_hash: string | null;
  started_at: string | Date;
  cancelled_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}
const COLS =
  "id, user_id, contact_id, campaign_id, fund_id, page_id, amount_minor, cover_fees, currency, interval, anchor_day, status, provider, customer_ref, payment_ref, payment_account_id, next_charge_at, period_start, failed_attempts, last_failure_at, last_error, lease_until, gift_aid, donation_template, manage_token_hash, started_at, cancelled_at, created_at, updated_at";

export interface Template {
  donor_name: string;
  donor_email: string | null;
  anonymous: boolean;
  gift_aid: GiftAidDeclaration | null;
  donor_tax_id: string | null;
  /** Public form submit key (dedupes a replayed sign-up). */
  web_key?: string | null;
}

export interface RecurringDTO {
  id: string;
  contact_id: string;
  donor_name: string | null;
  donor_email: string | null;
  campaign_id: string | null;
  campaign_title: string | null;
  fund_id: string | null;
  page_id: string | null;
  amount_minor: number;
  cover_fees: boolean;
  currency: string;
  interval: RecurringInterval;
  status: RecurringStatus;
  has_payment_method: boolean;
  next_charge_at: string | null;
  failed_attempts: number;
  last_failure_at: string | null;
  last_error: string | null;
  started_at: string;
  cancelled_at: string | null;
  created_at: string;
}

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
function template(r: RecurringRow): Template {
  try {
    const t = r.donation_template ? (JSON.parse(r.donation_template) as Partial<Template>) : {};
    return { donor_name: t.donor_name ?? "Donor", donor_email: t.donor_email ?? null, anonymous: Boolean(t.anonymous), gift_aid: t.gift_aid ?? null, donor_tax_id: t.donor_tax_id ?? null, web_key: t.web_key ?? null };
  } catch {
    return { donor_name: "Donor", donor_email: null, anonymous: false, gift_aid: null, donor_tax_id: null };
  }
}
export function toRecurringDTO(r: RecurringRow & { campaign_title?: string | null }): RecurringDTO {
  const t = template(r);
  return {
    id: r.id,
    contact_id: r.contact_id,
    donor_name: t.donor_name,
    donor_email: t.donor_email,
    campaign_id: r.campaign_id,
    campaign_title: r.campaign_title ?? null,
    fund_id: r.fund_id,
    page_id: r.page_id,
    amount_minor: Number(r.amount_minor),
    cover_fees: Boolean(r.cover_fees),
    currency: r.currency,
    interval: (RECURRING_INTERVALS as readonly string[]).includes(r.interval) ? (r.interval as RecurringInterval) : "month",
    status: (RECURRING_STATUSES as readonly string[]).includes(r.status) ? (r.status as RecurringStatus) : "active",
    has_payment_method: Boolean(r.payment_ref),
    next_charge_at: iso(r.next_charge_at),
    failed_attempts: Number(r.failed_attempts),
    last_failure_at: iso(r.last_failure_at),
    last_error: r.last_error,
    started_at: iso(r.started_at) ?? "",
    cancelled_at: iso(r.cancelled_at),
    created_at: iso(r.created_at) ?? "",
  };
}

export interface NewRecurring {
  contactId: string;
  campaignId: string | null;
  fundId: string | null;
  pageId: string | null;
  amountMinor: number;
  coverFees: boolean;
  currency: string;
  interval: RecurringInterval;
  provider: string;
  customerRef: string | null;
  paymentRef: string;
  accountId?: string | null;
  template: Template;
  startAt?: Date;
  /** Deterministic id for an idempotent sign-up (see `recurringIdFor`); random when omitted. */
  id?: string;
}

/** Stable id for a public sign-up, so a double-submitted form maps to one schedule (primary key), never two charges. */
export function recurringIdFor(dataId: string, contactId: string, webKey: string): string {
  const h = createHash("sha256").update(`fund-recurring|${dataId}|${contactId}|${webKey}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Create the schedule (first charge due now). Returns the raw manage token once, or null when `i.id` already exists (a replayed sign-up). */
export async function createRecurringGift(dataId: string, i: NewRecurring): Promise<{ gift: RecurringRow; manageToken: string } | null> {
  const start = i.startAt ?? new Date();
  const token = randomBytes(24).toString("base64url");
  const row = await queryOne<RecurringRow>(
    `INSERT INTO fund_recurring_gifts (id, user_id, contact_id, campaign_id, fund_id, page_id, amount_minor, cover_fees, currency, interval, anchor_day, status, provider, customer_ref, payment_ref,
       next_charge_at, period_start, failed_attempts, gift_aid, donation_template, manage_token_hash, started_at, payment_account_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active', $12, $13, $14, $15, $15, 0, $16, $17, $18, $15, $19) ON CONFLICT (id) DO NOTHING RETURNING ${COLS}`,
    [i.id ?? randomUUID(), dataId, i.contactId, i.campaignId, i.fundId, i.pageId, i.amountMinor, i.coverFees, i.currency, i.interval, start.getUTCDate(), i.provider, i.customerRef, i.paymentRef, start.toISOString(), Boolean(i.template.gift_aid), JSON.stringify(i.template), hashToken(token), i.accountId ?? null]
  );
  if (!row) {
    if (i.id) return null;
    throw new Error("recurring insert returned no row");
  }
  return { gift: row, manageToken: token };
}

export function manageUrl(orgSlug: string, token: string): string {
  return `${appOrigin()}/give/${orgSlug}/manage/${token}`;
}

export type ChargeOutcome =
  | { outcome: "succeeded"; donation: DonationRow }
  | { outcome: "retry"; at: Date; donation: DonationRow | null; error: string }
  | { outcome: "failed"; donation: DonationRow | null; error: string }
  | { outcome: "skipped" };

async function claim(dataId: string, giftId: string, now: Date): Promise<RecurringRow | null> {
  return queryOne<RecurringRow>(
    `UPDATE fund_recurring_gifts SET lease_until = $3 WHERE id = $1 AND user_id = $2 AND status IN ('active', 'past_due') AND next_charge_at IS NOT NULL AND next_charge_at <= $4
       AND (lease_until IS NULL OR lease_until < $4) RETURNING ${COLS}`,
    [giftId, dataId, new Date(now.getTime() + LEASE_MS).toISOString(), now.toISOString()]
  );
}

async function release(dataId: string, giftId: string): Promise<void> {
  await query(`UPDATE fund_recurring_gifts SET lease_until = NULL WHERE id = $1 AND user_id = $2`, [giftId, dataId]);
}

/**
 * Advance to the next period, only from the period we charged (a second runner's advance is a no-op).
 * A gift cancelled while the charge was in flight stays cancelled; a paused one keeps its pause but
 * still moves on, so resuming never charges the paid period again.
 */
async function advance(dataId: string, g: RecurringRow, periodStart: Date): Promise<void> {
  const interval = g.interval === "year" ? "year" : "month";
  const next = advancePeriod(periodStart, interval, 1, g.anchor_day ?? periodStart.getUTCDate());
  await query(
    `UPDATE fund_recurring_gifts SET next_charge_at = $3, period_start = $3, status = CASE WHEN status = 'paused' THEN status ELSE 'active' END, failed_attempts = 0, last_error = NULL, lease_until = NULL, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status IN ('active', 'past_due', 'paused') AND COALESCE(period_start, next_charge_at) = $4`,
    [g.id, dataId, next.toISOString(), periodStart.toISOString()]
  );
}

/** The period being charged: fixed while a declined period is retried (retry dates move next_charge_at only). */
function periodOf(g: RecurringRow): Date | null {
  const p = g.period_start ?? g.next_charge_at;
  return p ? new Date(p) : null;
}

/**
 * Charge one claimed gift for its current period. `extra.manageUrl` is passed to the first thank-you.
 * The caller must hold the lease (see `chargeGiftNow` / `chargeDueRecurringGifts`).
 */
async function chargeClaimed(
  dataId: string,
  g: RecurringRow,
  now: Date,
  extra: { manageUrl?: string | null; tribute?: Parameters<typeof createDonationRow>[1]["tribute"]; message?: string | null; first?: boolean } = {}
): Promise<ChargeOutcome> {
  const periodStart = periodOf(g);
  if (!g.next_charge_at || !periodStart) return { outcome: "skipped" };
  const t = template(g);
  const settings = await getFundSettings(dataId);
  const { row } = await createDonationRow(
    dataId,
    {
      campaignId: g.campaign_id,
      fundId: g.fund_id,
      pageId: g.page_id,
      recurringGiftId: g.id,
      contactId: g.contact_id,
      donorName: t.donor_name,
      donorEmail: t.donor_email,
      amountMinor: Number(g.amount_minor),
      coverFees: Boolean(g.cover_fees),
      currency: g.currency,
      method: g.provider === "simulated" ? "simulated" : "card",
      provider: g.provider,
      source: "recurring",
      anonymous: t.anonymous,
      message: extra.message ?? null,
      tribute: extra.tribute ?? null,
      giftAid: t.gift_aid,
      donorTaxId: t.donor_tax_id,
      idempotencyKey: `rg:${g.id}:${periodStart.toISOString().slice(0, 10)}`,
    },
    settings
  );
  if (row.status === "succeeded") {
    // Charged earlier (crash before the period moved on): finish the bookkeeping only.
    await completeDonation(dataId, row.id);
    await advance(dataId, g, periodStart);
    return { outcome: "succeeded", donation: row };
  }
  if (row.status !== "pending") {
    // This period's gift is already closed (refunded, or failed by a same-day pause/resume): move on.
    // Only releasing the lease would leave the gift due for ever and never charge it again.
    await advance(dataId, g, periodStart);
    return { outcome: "skipped" };
  }
  const attempt = Number(row.attempt) + 1;
  let res: { status: "succeeded" | "failed"; providerRef: string; error?: string | null };
  if (!g.payment_ref || !g.provider) res = { status: "failed", providerRef: "", error: "no_payment_method" };
  else {
    const c = await chargeSavedOnce({
      dataId, key: `${row.id}:${attempt}`, source: { kind: "donation", id: row.id }, invoiceId: null, accountId: g.payment_account_id, providerId: g.provider, paymentRef: g.payment_ref,
      amountMinor: Number(row.total_minor), currency: g.currency, description: "Recurring donation",
      stillOwed: async () => (await getDonationRow(dataId, row.id))?.status === "pending",
    });
    if (c.outcome === "succeeded") {
      res = { status: "succeeded", providerRef: c.providerRef };
      if (c.accountId) await query(`UPDATE fund_donations SET payment_account_id = $3 WHERE id = $1 AND user_id = $2`, [row.id, dataId, c.accountId]);
    } else if (c.outcome === "failed" || (c.outcome === "unavailable" && c.error === "simulated_payments_disabled")) res = { status: "failed", providerRef: "", error: c.error };
    else {
      // No outcome yet, or the payment account cannot be used: nothing counts against the donor. Look again later.
      const unavailable = c.outcome === "unavailable";
      const why = unavailable ? c.error : "outcome_unknown";
      const at = new Date(now.getTime() + (unavailable ? 24 * 3_600_000 : LEASE_MS));
      await query(`UPDATE fund_recurring_gifts SET next_charge_at = $3, last_error = $4, lease_until = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('active', 'past_due')`, [g.id, dataId, at.toISOString(), why]);
      if (unavailable && g.last_error !== why) await notifyTeam(dataId, "Regular gifts are not being collected", "A regular gift could not be collected because its payment account is not available. Connect the account again in Settings, Payments.", { recurring_gift_id: g.id });
      return { outcome: "retry", at, donation: row, error: why };
    }
  }
  await query(`UPDATE fund_donations SET attempt = $3, provider_ref = COALESCE(NULLIF($4, ''), provider_ref), error = $5, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [row.id, dataId, attempt, res.providerRef, res.error ?? null]);

  if (res.status === "succeeded") {
    // Cancelled or paused mid-charge marks the open gift failed, but the donor has paid: the money counts.
    await query(`UPDATE fund_donations SET status = 'pending', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'failed' AND finalized_at IS NULL`, [row.id, dataId]);
    const done = await completeDonation(dataId, row.id, { providerRef: res.providerRef || null, manageUrl: extra.manageUrl ?? null });
    await advance(dataId, g, periodStart);
    return { outcome: "succeeded", donation: done };
  }

  const failed = Number(g.failed_attempts) + 1;
  const step = dunningStep(failed, periodStart, RECURRING_RETRY_DAYS);
  const reason = res.error ?? "declined";
  if (extra.first) {
    // Sign-up payment declined while the donor is on the page: end the schedule, no dunning emails.
    await query(`UPDATE fund_recurring_gifts SET status = 'failed', next_charge_at = NULL, failed_attempts = 1, last_failure_at = $3, last_error = $4, lease_until = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [g.id, dataId, now.toISOString(), reason.slice(0, 300)]);
    await failDonation(dataId, row.id, reason, res.providerRef || null);
    return { outcome: "failed", donation: row, error: reason };
  }
  if (step.action === "expire") {
    await query(
      `UPDATE fund_recurring_gifts SET status = 'failed', next_charge_at = NULL, failed_attempts = $3, last_failure_at = $4, last_error = $5, lease_until = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('active', 'past_due')`,
      [g.id, dataId, failed, now.toISOString(), reason.slice(0, 300)]
    );
    await failDonation(dataId, row.id, reason, res.providerRef || null);
    await refreshDonor(dataId, g.contact_id).catch(() => undefined);
    await emitEvent(dataId, { type: "recurring_gift.failed", entity: "fund_recurring_gift", entityId: g.id, data: { contact_id: g.contact_id, donation_id: row.id, attempt: failed, final: true, reason, amount_minor: Number(row.total_minor), currency: g.currency, to: t.donor_email, name: t.donor_name } });
    await sendGiftNotice(dataId, "donationGiftStopped", g, t, Number(row.total_minor), null);
    return { outcome: "failed", donation: row, error: reason };
  }
  const at = step.at.getTime() > now.getTime() ? step.at : new Date(now.getTime() + 3_600_000);
  await query(
    `UPDATE fund_recurring_gifts SET status = 'past_due', failed_attempts = $3, last_failure_at = $4, last_error = $5, next_charge_at = $6, lease_until = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('active', 'past_due')`,
    [g.id, dataId, failed, now.toISOString(), reason.slice(0, 300), at.toISOString()]
  );
  // The donation keeps its period key and stays pending: the retry reuses it.
  await emitEvent(dataId, { type: "recurring_gift.failed", entity: "fund_recurring_gift", entityId: g.id, data: { contact_id: g.contact_id, donation_id: row.id, attempt: failed, final: false, next_retry_at: at.toISOString(), reason, amount_minor: Number(row.total_minor), currency: g.currency, to: t.donor_email, name: t.donor_name } });
  await sendGiftNotice(dataId, "donationGiftFailed", g, t, Number(row.total_minor), at);
  return { outcome: "retry", at, donation: row, error: reason };
}

/** "We will try again" / "it has stopped", in the donor's language. */
async function sendGiftNotice(dataId: string, template: "donationGiftFailed" | "donationGiftStopped", g: RecurringRow, t: Template, totalMinor: number, retryAt: Date | null): Promise<void> {
  const i18n = await recipientI18n(dataId, { contactId: g.contact_id, email: t.donor_email });
  await sendDonorEmail(
    dataId,
    t.donor_email,
    donorTemplate(template, i18n.locale, retryAt ? { date: emailDate(i18n, retryAt) } : {}),
    { donor_name: t.donor_name, amount: donorMoney(i18n, i18n.locale, totalMinor, g.currency, money(totalMinor, g.currency)) },
    { kind: template === "donationGiftFailed" ? "fundraising_recurring_failed" : "fundraising_recurring_stopped", recurring_gift_id: g.id, locale: i18n.locale }
  );
}

/** A charge of this gift's open donation went through after its answer was lost, or the donor paid it by link. */
export async function recordLateGiftCharge(dataId: string, donationId: string, providerRef: string, accountId: string | null = null): Promise<void> {
  const d = await getDonationRow(dataId, donationId);
  if (!d) return;
  if (d.status === "succeeded" || d.status === "refunded") {
    if (d.provider_ref && d.provider_ref !== providerRef) await notifyTeam(dataId, "A gift was paid twice", "A second payment came in for a gift that was already complete. Refund it with your payment provider.", { donation_id: donationId });
    return;
  }
  await query(`UPDATE fund_donations SET status = 'pending', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'failed' AND finalized_at IS NULL`, [donationId, dataId]);
  if (accountId) await query(`UPDATE fund_donations SET payment_account_id = $3 WHERE id = $1 AND user_id = $2`, [donationId, dataId, accountId]);
  await completeDonation(dataId, donationId, { providerRef });
  const g = d.recurring_gift_id ? await getRecurringRow(dataId, d.recurring_gift_id) : null;
  const period = g ? periodOf(g) : null;
  // Only while the gift still stands at the period this donation is for.
  if (g && period && d.idempotency_key === `rg:${g.id}:${period.toISOString().slice(0, 10)}`) await advance(dataId, g, period);
}

/** A new card for the gift. A past due gift is collected with it straight away. */
export async function applyGiftMethod(dataId: string, id: string, m: SavedMethod): Promise<void> {
  const r = await query<{ id: string }>(
    `UPDATE fund_recurring_gifts SET provider = $3, customer_ref = $4, payment_ref = $5, payment_account_id = $6, last_error = NULL, next_charge_at = CASE WHEN status = 'past_due' THEN NOW() ELSE next_charge_at END, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status IN ('active', 'past_due', 'paused') RETURNING id`,
    [id, dataId, m.providerId, m.customerRef, m.paymentRef, m.accountId]
  );
  if (r.length === 0) throw new FundError("not_found", "This regular gift has ended", 409);
}

/** What the donor's manage page may offer. A simulated gift has nothing to update. */
export async function giftPayment(g: RecurringRow): Promise<{ can_save_card: boolean; can_pay: boolean; card_reason: string | null }> {
  if (!["active", "past_due", "paused"].includes(g.status)) return { can_save_card: false, can_pay: false, card_reason: null };
  const pay = await capabilities(g.user_id, g.currency);
  if (pay.simulated) return { can_save_card: false, can_pay: false, card_reason: null };
  const save = await canSaveFor(g.user_id, g.currency, g.contact_id);
  return { can_save_card: save.supported, can_pay: g.status === "past_due" && pay.checkout.supported, card_reason: save.reason };
}

const payError = (err: unknown): FundError => {
  if (err instanceof FundError) return err;
  if (err instanceof PaymentsNotSetUpError || err instanceof PaymentProviderError) return new FundError("payments_unavailable", "Online payment is not available right now", 503);
  throw err;
};

/** Page where the donor saves another card for this gift. */
export async function startGiftCardSetup(g: RecurringRow, returnUrl: string): Promise<string> {
  const p = await giftPayment(g);
  if (!p.can_save_card) throw new FundError(p.card_reason ?? "not_available", "A card cannot be saved here", 409);
  try {
    return (await startSetup(g.user_id, { purpose: "gift_update", targetId: g.id, contactId: g.contact_id, currency: g.currency, returnUrl })).url;
  } catch (err) {
    throw payError(err);
  }
}

/** Checkout for the gift that could not be collected (declined, or the bank wants the donor to confirm). */
export async function giftPayUrl(g: RecurringRow, returnUrl: string): Promise<string> {
  const period = periodOf(g);
  const d = g.status === "past_due" && period ? await queryOne<{ id: string; total_minor: string; currency: string }>(`SELECT id, total_minor, currency FROM fund_donations WHERE user_id = $1 AND idempotency_key = $2 AND status = 'pending'`, [g.user_id, `rg:${g.id}:${period.toISOString().slice(0, 10)}`]) : null;
  if (!d) throw new FundError("nothing_due", "Nothing is due on this gift", 409);
  const unsettled = await queryOne(`SELECT id FROM payment_charges WHERE user_id = $1 AND source_kind = 'donation' AND source_id = $2 AND status IN ('open', 'unknown')`, [g.user_id, d.id]);
  if (unsettled) throw new FundError("payment_being_checked", "An earlier payment is still being checked. Try again later.", 409);
  try {
    const { provider, accountId } = await providerFor(g.user_id);
    if (!accountId) throw new PaymentsNotSetUpError();
    // The stored reference stays the last card attempt's until the checkout is really paid.
    return (await provider.createCheckout({ invoiceId: `${DONATION_REF_PREFIX}${d.id}`, amountMinor: Number(d.total_minor), currency: d.currency, description: "Donation", successUrl: `${returnUrl}?outcome=success`, cancelUrl: `${returnUrl}?outcome=cancel`, token: d.id })).url;
  } catch (err) {
    throw payError(err);
  }
}

/**
 * Claim and charge an existing gift now (the period it is due for: first period at sign-up, or a
 * retry the donor asked for). Retrying a period keeps the same donation, so the period's
 * idempotency key still holds.
 */
export async function chargeGiftNow(dataId: string, giftId: string, now: Date = new Date(), extra: Parameters<typeof chargeClaimed>[3] = {}): Promise<ChargeOutcome> {
  const g = await claim(dataId, giftId, now);
  if (!g) return { outcome: "skipped" };
  try {
    return await chargeClaimed(dataId, g, now, extra);
  } catch (err) {
    await release(dataId, giftId).catch(() => undefined);
    throw err;
  }
}

export interface RecurringRunResult {
  scanned: number;
  charged: number;
  retrying: number;
  failed: number;
  errors: number;
}

/** Cron: charge every due gift (bounded). Safe to run concurrently and repeatedly. */
export async function chargeDueRecurringGifts(limit = 100, now: Date = new Date()): Promise<RecurringRunResult> {
  const due = await query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM fund_recurring_gifts WHERE status IN ('active', 'past_due') AND next_charge_at IS NOT NULL AND next_charge_at <= $1 AND (lease_until IS NULL OR lease_until < $1)
      ORDER BY next_charge_at ASC LIMIT $2`,
    [now.toISOString(), Math.min(Math.max(limit, 1), 500)]
  );
  const out: RecurringRunResult = { scanned: due.length, charged: 0, retrying: 0, failed: 0, errors: 0 };
  for (const d of due) {
    try {
      const r = await chargeGiftNow(d.user_id, d.id, now);
      if (r.outcome === "succeeded") out.charged++;
      else if (r.outcome === "retry") out.retrying++;
      else if (r.outcome === "failed") out.failed++;
    } catch (err) {
      out.errors++;
      logger.error("recurring gift charge failed", { gift: d.id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}

/* ─── Management ─────────────────────────────────────────────────────── */

export async function getRecurringRow(dataId: string, id: string): Promise<RecurringRow | null> {
  return queryOne<RecurringRow>(`SELECT ${COLS} FROM fund_recurring_gifts WHERE id = $1 AND user_id = $2`, [id, dataId]);
}

export async function recurringByToken(token: string): Promise<RecurringRow | null> {
  if (!token || token.length > 100 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  return queryOne<RecurringRow>(`SELECT ${COLS} FROM fund_recurring_gifts WHERE manage_token_hash = $1`, [hashToken(token)]);
}

export type RecurringAction = "cancel" | "pause" | "resume" | "retry";

export async function actOnRecurring(dataId: string, id: string, action: RecurringAction, now: Date = new Date()): Promise<RecurringDTO> {
  const g = await getRecurringRow(dataId, id);
  if (!g) throw new FundError("not_found", "Recurring gift not found", 404);
  let res: { id: string }[] = [];
  if (action === "cancel") {
    res = await query(`UPDATE fund_recurring_gifts SET status = 'cancelled', cancelled_at = NOW(), next_charge_at = NULL, lease_until = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('active', 'past_due', 'paused') RETURNING id`, [id, dataId]);
    if (res.length) {
      // An open retry for the current period will never be charged now.
      await query(`UPDATE fund_donations SET status = 'failed', error = 'recurring gift cancelled', updated_at = NOW() WHERE user_id = $1 AND recurring_gift_id = $2 AND status = 'pending'`, [dataId, id]);
    }
  } else if (action === "pause") {
    res = await query(`UPDATE fund_recurring_gifts SET status = 'paused', lease_until = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('active', 'past_due') RETURNING id`, [id, dataId]);
  } else if (action === "resume") {
    // A paused gift picks up at its next scheduled date; a long pause skips the missed periods (a period
    // that was mid-retry when paused is dropped rather than charged late).
    const next = g.next_charge_at && new Date(g.next_charge_at).getTime() > now.getTime() && g.status === "paused" && Number(g.failed_attempts) === 0 ? new Date(g.next_charge_at) : now;
    res = await query(`UPDATE fund_recurring_gifts SET status = 'active', next_charge_at = $3, period_start = $3, failed_attempts = 0, last_error = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'paused' RETURNING id`, [id, dataId, next.toISOString()]);
    if (res.length) await query(`UPDATE fund_donations SET status = 'failed', error = 'period skipped (gift paused)', updated_at = NOW() WHERE user_id = $1 AND recurring_gift_id = $2 AND status = 'pending'`, [dataId, id]);
  } else if (action === "retry") {
    res = await query(`UPDATE fund_recurring_gifts SET next_charge_at = LEAST(next_charge_at, $3), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'past_due' RETURNING id`, [id, dataId, now.toISOString()]);
    if (res.length) await chargeGiftNow(dataId, id, now);
  }
  if (res.length === 0) throw new FundError("invalid_state", `Cannot ${action} a gift that is ${g.status.replace("_", " ")}`, 409);
  await refreshDonor(dataId, g.contact_id).catch(() => undefined);
  return toRecurringDTO((await getRecurringRow(dataId, id)) as RecurringRow);
}

export async function listRecurringGifts(dataId: string, opts: { status?: RecurringStatus | null; failing?: boolean; contactId?: string | null; cursor?: Cursor | null; limit?: number } = {}): Promise<RecurringDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS.split(", ").map((c) => `g.${c}`).join(", ")}, c.title AS campaign_title FROM fund_recurring_gifts g LEFT JOIN fund_campaigns c ON c.id = g.campaign_id AND c.user_id = g.user_id WHERE g.user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND g.status = $${params.length}`;
  }
  if (opts.failing) sql += ` AND (g.status IN ('past_due', 'failed') OR g.failed_attempts > 0)`;
  if (opts.contactId) {
    params.push(opts.contactId);
    sql += ` AND g.contact_id = $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "g." });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  sql += ` ORDER BY ${keysetOrder("g.")} LIMIT $${params.length}`;
  return (await query<RecurringRow & { campaign_title: string | null }>(sql, params)).map(toRecurringDTO);
}
