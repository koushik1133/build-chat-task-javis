import { randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { assertScaleReady } from "@/lib/money/legacy-scale";
import { isLegacyScale, minorDigitsFor } from "@/lib/money/minor";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { PaymentProviderError } from "@/lib/payments/errors";
import { notifyTeam } from "@/lib/payments/notify";
import { rememberObject } from "@/lib/payments/objects";
import { refundOnce } from "@/lib/payments/refunds";
import type { PaymentEvent } from "@/lib/payments/types";
import { logger } from "@/lib/log/logger";
import { FundError } from "./http";
import { campaignGoal, campaignProgress, getCampaignRow, type CampaignRow } from "./campaigns";
import { refreshDonor } from "./donors";
import { emailText } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { donorMoney, giftInterval, localiseThankYou } from "./messages";
import { money, notifyTribute, sendDonorEmail } from "./notify";
import { refreshPledge } from "./pledges";
import { DONATION_METHODS, feeBreakdown, normalisePostcode, planMatches, type DonationMethod, type MatchOffer, type TributeKind } from "./pure";
import { issueGiftReceipt, markReceiptEmailed, voidReceiptsForDonation } from "./receipts";
import { getFundSettings, type FundSettings } from "./settings";
import { DONATION_COLS, getDonation, getDonationRow, type DonationDTO, type DonationRow } from "./store";

/**
 * Donation lifecycle: pending → succeeded | failed, succeeded → refunded.
 *
 *  - `(user_id, idempotency_key)` is unique: a double-submitted form or a re-run recurring charge maps to
 *    the same row, never a second gift.
 *  - Status changes are conditional UPDATEs (`WHERE status = 'pending'`), so only one caller wins.
 *  - Side effects (matching, rollups, receipt, thank-you, tribute notice, events, goal check) run once,
 *    guarded by claiming `finalized_at`.
 */

export interface GiftAidDeclaration {
  title?: string | null;
  first_name: string;
  last_name: string;
  house: string;
  address?: string | null;
  postcode: string;
}

export interface NewDonation {
  campaignId: string | null;
  fundId: string | null;
  pageId?: string | null;
  pledgeId?: string | null;
  recurringGiftId?: string | null;
  contactId: string | null;
  donorName: string;
  donorEmail: string | null;
  amountMinor: number;
  coverFees: boolean;
  currency: string;
  method: DonationMethod;
  provider?: string | null;
  source: "web" | "staff" | "recurring" | "api" | "import";
  anonymous?: boolean;
  message?: string | null;
  tribute?: { kind: TributeKind; name: string; notify_email?: string | null; message?: string | null } | null;
  giftAid?: GiftAidDeclaration | null;
  donorTaxId?: string | null;
  idempotencyKey: string;
  /** Offline methods are not charged by a processor: no fee estimate. */
  noFee?: boolean;
  receivedAt?: string | null;
}

/** Insert (or load, on a repeated idempotency key) a pending donation. */
export async function createDonationRow(dataId: string, d: NewDonation, settings: FundSettings): Promise<{ row: DonationRow; created: boolean }> {
  const fees = d.noFee ? { amount_minor: d.amountMinor, fee_minor: 0, total_minor: d.amountMinor, net_minor: d.amountMinor, fee_covered: false } : feeBreakdown(d.amountMinor, { pct_bp: settings.fee_pct_bp, fixed_minor: settings.fee_fixed_minor }, d.coverFees);
  const ga = d.giftAid ?? null;
  const row = await queryOne<DonationRow>(
    `INSERT INTO fund_donations (id, user_id, campaign_id, fund_id, page_id, pledge_id, recurring_gift_id, contact_id, donor_name, donor_email, amount_minor, fee_minor, fee_covered, total_minor, net_minor,
       currency, method, provider, status, source, anonymous, message, tribute_kind, tribute_name, tribute_notify_email, tribute_message, gift_aid, gift_aid_title, gift_aid_first_name, gift_aid_last_name,
       gift_aid_house, gift_aid_address, gift_aid_postcode, gift_aid_declared_at, donor_tax_id, idempotency_key, received_at, amount_scale)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'pending', $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36, $37)
     ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING ${DONATION_COLS}`,
    [
      randomUUID(), dataId, d.campaignId, d.fundId, d.pageId ?? null, d.pledgeId ?? null, d.recurringGiftId ?? null, d.contactId, d.donorName.slice(0, 200), d.donorEmail,
      fees.amount_minor, fees.fee_minor, fees.fee_covered, fees.total_minor, fees.net_minor, d.currency, d.method, d.provider ?? null, d.source, d.anonymous ?? false,
      d.message?.slice(0, 1000) ?? null, d.tribute?.kind ?? null, d.tribute?.name.slice(0, 200) ?? null, d.tribute?.notify_email ?? null, d.tribute?.message?.slice(0, 1000) ?? null,
      Boolean(ga), ga?.title ?? null, ga?.first_name ?? null, ga?.last_name ?? null, ga?.house ?? null, ga?.address ?? null, ga ? normalisePostcode(ga.postcode) : null, ga ? new Date().toISOString() : null,
      d.donorTaxId ?? null, d.idempotencyKey, d.receivedAt ?? null, minorDigitsFor(d.currency),
    ]
  );
  if (row) return { row, created: true };
  const existing = await queryOne<DonationRow>(`SELECT ${DONATION_COLS} FROM fund_donations WHERE user_id = $1 AND idempotency_key = $2`, [dataId, d.idempotencyKey]);
  if (!existing) throw new Error("donation insert lost and no existing row");
  return { row: existing, created: false };
}

/** pending → succeeded (one winner), then the once-only side effects. Returns the fresh row. */
export async function completeDonation(dataId: string, id: string, opts: { providerRef?: string | null; receivedAt?: Date; manageUrl?: string | null } = {}): Promise<DonationRow> {
  const at = (opts.receivedAt ?? new Date()).toISOString();
  const row = await queryOne<DonationRow>(
    `UPDATE fund_donations SET status = 'succeeded', provider_ref = COALESCE($3, provider_ref), received_at = COALESCE(received_at, $4), error = NULL, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING ${DONATION_COLS}`,
    [id, dataId, opts.providerRef ?? null, at]
  );
  const cur = row ?? (await getDonationRow(dataId, id));
  if (!cur) throw new FundError("not_found", "Donation not found", 404);
  if (cur.status === "succeeded") await finalizeDonation(dataId, cur, { manageUrl: opts.manageUrl ?? null });
  return (await getDonationRow(dataId, id)) ?? cur;
}

export async function failDonation(dataId: string, id: string, error: string, providerRef?: string | null): Promise<void> {
  await query(`UPDATE fund_donations SET status = 'failed', error = $3, provider_ref = COALESCE($4, provider_ref), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending'`, [id, dataId, error.slice(0, 500), providerRef ?? null]);
}

/* ─── Matching ───────────────────────────────────────────────────────── */

/**
 * Allocate sponsor matches for a gift. Each offer's running total moves with a conditional UPDATE that
 * refuses to pass the cap, so concurrent gifts can never over-spend a sponsor; the allocation row is
 * unique per (offer, gift), so re-running is a no-op.
 */
export async function applyMatches(dataId: string, d: Pick<DonationRow, "id" | "campaign_id" | "amount_minor" | "currency">, at: Date = new Date()): Promise<number> {
  if (!d.campaign_id) return 0;
  let total = 0;
  for (let round = 0; round < 3; round++) {
    const offers = await query<MatchOffer & { cap_minor: string | number; matched_minor: string | number; amount_scale: number | null }>(
      `SELECT id, ratio_bp, cap_minor, matched_minor, currency, starts_at, ends_at, status, amount_scale FROM fund_matches WHERE user_id = $1 AND campaign_id = $2 AND status = 'active'
        AND id NOT IN (SELECT match_id FROM fund_match_allocations WHERE donation_id = $3) ORDER BY sort ASC, created_at ASC`,
      [dataId, d.campaign_id, d.id]
    );
    const plan = planMatches(Number(d.amount_minor), d.currency, offers.filter((o) => !isLegacyScale(o.currency, o.amount_scale)).map((o) => ({ ...o, ratio_bp: Number(o.ratio_bp), cap_minor: Number(o.cap_minor), matched_minor: Number(o.matched_minor), starts_at: o.starts_at ? new Date(o.starts_at).toISOString() : null, ends_at: o.ends_at ? new Date(o.ends_at).toISOString() : null })), at);
    if (plan.length === 0) break;
    let raced = false;
    for (const p of plan) {
      const moved = await withRetry(() =>
        query<{ matched_minor: string; cap_minor: string }>(
          `UPDATE fund_matches SET matched_minor = matched_minor + $3, status = CASE WHEN matched_minor + $3 >= cap_minor THEN 'exhausted' ELSE status END, updated_at = NOW()
            WHERE id = $1 AND user_id = $2 AND status = 'active' AND matched_minor + $3 <= cap_minor RETURNING matched_minor, cap_minor`,
          [p.id, dataId, p.amount_minor]
        )
      );
      if (moved.length === 0) {
        raced = true; // another gift moved the total first: re-plan with fresh numbers
        continue;
      }
      const ins = await query(
        `INSERT INTO fund_match_allocations (id, user_id, match_id, donation_id, campaign_id, amount_minor) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (match_id, donation_id) DO NOTHING RETURNING id`,
        [randomUUID(), dataId, p.id, d.id, d.campaign_id, p.amount_minor]
      );
      if (ins.length === 0) {
        await query(`UPDATE fund_matches SET matched_minor = matched_minor - $3, status = CASE WHEN status = 'exhausted' THEN 'active' ELSE status END WHERE id = $1 AND user_id = $2`, [p.id, dataId, p.amount_minor]);
        continue;
      }
      total += p.amount_minor;
    }
    if (!raced) break;
  }
  return total;
}

async function reverseMatches(dataId: string, donationId: string): Promise<void> {
  const allocs = await query<{ id: string; match_id: string; amount_minor: string }>(`UPDATE fund_match_allocations SET reversed = TRUE WHERE user_id = $1 AND donation_id = $2 AND reversed = FALSE RETURNING id, match_id, amount_minor`, [dataId, donationId]);
  for (const a of allocs) {
    await query(`UPDATE fund_matches SET matched_minor = GREATEST(matched_minor - $3, 0), status = CASE WHEN status = 'exhausted' THEN 'active' ELSE status END, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [a.match_id, dataId, Number(a.amount_minor)]);
  }
}

/* ─── Finalisation ───────────────────────────────────────────────────── */

async function checkGoal(dataId: string, campaign: CampaignRow): Promise<void> {
  if (campaignGoal(campaign) <= 0 || campaign.goal_reached_at) return;
  const [p] = await campaignProgress(dataId, [campaign]);
  if (!p || p.total_minor < campaignGoal(campaign)) return;
  const flipped = await query(`UPDATE fund_campaigns SET goal_reached_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND goal_reached_at IS NULL AND goal_minor > 0 RETURNING id`, [campaign.id, dataId]);
  if (flipped.length === 0) return;
  await emitEvent(dataId, {
    type: "campaign.goal_reached",
    entity: "fund_campaign",
    entityId: campaign.id,
    data: { title: campaign.title, slug: campaign.slug, goal_minor: campaignGoal(campaign), total_minor: p.total_minor, raised_minor: p.raised_minor, matched_minor: p.matched_minor, currency: campaign.currency, donors: p.donors },
  });
}

/** Once-only side effects of a succeeded gift. Safe to call repeatedly. */
export async function finalizeDonation(dataId: string, d: DonationRow, extra: { manageUrl?: string | null } = {}): Promise<void> {
  const claimed = await query(`UPDATE fund_donations SET finalized_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'succeeded' AND finalized_at IS NULL RETURNING id`, [d.id, dataId]);
  if (claimed.length === 0) return;
  const [settings, campaign] = await Promise.all([getFundSettings(dataId), d.campaign_id ? getCampaignRow(dataId, d.campaign_id) : Promise.resolve(null)]);
  const matched = await applyMatches(dataId, d).catch((err: unknown) => {
    logger.warn("fundraising match failed", { err: err instanceof Error ? err.message : String(err) });
    return 0;
  });
  if (d.pledge_id) await refreshPledge(dataId, d.pledge_id).catch(() => undefined);
  if (d.contact_id) await refreshDonor(dataId, d.contact_id).catch((err: unknown) => logger.warn("donor rollup failed", { err: err instanceof Error ? err.message : String(err) }));

  let receiptUrl: string | null = null;
  let receiptId: string | null = null;
  let receiptNumber: string | null = null;
  if (settings.per_gift_receipts) {
    try {
      const r = await issueGiftReceipt(dataId, d, campaign?.title ?? null, settings);
      receiptUrl = r.url;
      receiptId = r.receipt.id;
      receiptNumber = r.receipt.number;
    } catch (err) {
      logger.warn("receipt issue failed", { err: err instanceof Error ? err.message : String(err) });
    }
  }

  const recurring = d.recurring_gift_id ? await queryOne<{ interval: string }>(`SELECT interval FROM fund_recurring_gifts WHERE id = $1 AND user_id = $2`, [d.recurring_gift_id, dataId]) : null;
  const custom = campaign?.thank_you_subject && campaign.thank_you_body ? { subject: campaign.thank_you_subject, body: campaign.thank_you_body } : null;
  const i18n = await getRecipientI18n(dataId, { contactId: d.contact_id, email: d.donor_email });
  const kind = recurring ? "recurring" : "one_time";
  const { tpl, locale } = custom ? { tpl: custom, locale: "en" as const } : localiseThankYou(kind, settings.thank_you[kind], i18n.locale);
  const emailId = await sendDonorEmail(
    dataId,
    d.donor_email,
    tpl,
    {
      donor_name: d.donor_name ?? emailText("email.donation.friend", locale),
      amount: donorMoney(i18n, locale, Number(d.total_minor), d.currency, money(Number(d.total_minor), d.currency)),
      campaign: campaign?.title ?? emailText("email.donation.ourWork", locale),
      interval: giftInterval(recurring?.interval, locale),
      receipt_url: receiptUrl ?? "",
      receipt_line: receiptUrl && receiptNumber ? emailText("email.donation.receiptLine", locale, { number: receiptNumber, url: receiptUrl }) : "",
      manage_url: extra.manageUrl ?? emailText("email.donation.manageFallback", locale),
    },
    { kind: "fundraising_thank_you", donation_id: d.id, receipt_id: receiptId }
  );
  if (emailId && receiptId) await markReceiptEmailed(dataId, receiptId).catch(() => undefined);

  if (d.tribute_kind && d.tribute_name && d.tribute_notify_email) {
    const ok = await notifyTribute(dataId, { to: d.tribute_notify_email, kind: d.tribute_kind === "memory" ? "memory" : "honour", name: d.tribute_name, donorName: d.anonymous ? null : d.donor_name, campaign: campaign?.title ?? null, message: d.tribute_message, donationId: d.id, tpl: settings.thank_you.tribute });
    if (ok) await query(`UPDATE fund_donations SET tribute_notified_at = NOW() WHERE id = $1 AND user_id = $2`, [d.id, dataId]);
  }

  await emitEvent(dataId, {
    type: "donation.received",
    entity: "fund_donation",
    entityId: d.id,
    data: {
      campaign_id: d.campaign_id, fund_id: d.fund_id, page_id: d.page_id, contact_id: d.contact_id, recurring_gift_id: d.recurring_gift_id, pledge_id: d.pledge_id,
      amount_minor: Number(d.amount_minor), total_minor: Number(d.total_minor), fee_minor: Number(d.fee_minor), fee_covered: Boolean(d.fee_covered), net_minor: Number(d.net_minor),
      matched_minor: matched, currency: d.currency, method: d.method, source: d.source, anonymous: Boolean(d.anonymous), name: d.anonymous ? null : d.donor_name, to: d.donor_email,
      tribute: d.tribute_kind ?? null, gift_aid: Boolean(d.gift_aid), receipt_id: receiptId,
    },
  });
  if (campaign) await checkGoal(dataId, (await getCampaignRow(dataId, campaign.id)) ?? campaign);
}

/* ─── Refunds ────────────────────────────────────────────────────────── */

export async function refundDonation(dataId: string, id: string, reason: string | null): Promise<DonationDTO> {
  const d = await getDonationRow(dataId, id);
  if (!d) throw new FundError("not_found", "Donation not found", 404);
  if (d.status !== "succeeded") throw new FundError("not_refundable", "Only completed gifts can be refunded", 409);
  if (d.gift_aid_claim_id) throw new FundError("gift_aid_claimed", "Gift Aid was already claimed on this gift; adjust the claim with HMRC first", 409);
  // Claim the refund before the provider is called so two clicks cannot pay the gift back twice.
  const claimed = await queryOne<{ id: string }>(
    `UPDATE fund_donations SET status = 'refunded', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'succeeded' AND gift_aid_claim_id IS NULL RETURNING id`,
    [id, dataId]
  );
  if (!claimed) throw new FundError("not_refundable", "This gift changed while refunding; reload and try again", 409);
  let refundRef: string | null = null;
  if ((d.method === "card" || d.method === "simulated") && d.provider && d.provider_ref) {
    let outcome: string;
    try {
      const res = await refundOnce({ dataId, key: `donation:${d.id}`, source: { kind: "donation", id: d.id }, accountId: d.payment_account_id, providerId: d.provider, providerRef: d.provider_ref, amountMinor: Number(d.total_minor), currency: d.currency, reason });
      refundRef = res.refundRef;
      outcome = res.outcome;
    } catch (err) {
      await query(`UPDATE fund_donations SET status = 'succeeded', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'refunded' AND refunded_at IS NULL`, [id, dataId]);
      if (err instanceof PaymentProviderError) throw new FundError("refund_failed", err.message, 502);
      throw err;
    }
    // Not confirmed: the claim stays and the sweep finishes it. It is never sent a second time.
    if (outcome === "unknown") throw new FundError("outcome_unknown", "The refund was sent but is not confirmed yet. It is checked again automatically.", 502);
  }
  if (!(await closeRefund(dataId, id, refundRef, reason))) throw new FundError("not_refundable", "This gift changed while refunding; reload and try again", 409);
  return (await getDonation(dataId, id)) as DonationDTO;
}

/** The money went back: matches, receipts, pledge and donor follow. Only the first caller does it. */
async function closeRefund(dataId: string, id: string, refundRef: string | null, reason: string | null): Promise<boolean> {
  const row = await queryOne<DonationRow>(
    `UPDATE fund_donations SET status = 'refunded', refunded_at = NOW(), refund_ref = $3, error = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'refunded' AND refunded_at IS NULL RETURNING ${DONATION_COLS}`,
    [id, dataId, refundRef, reason ? `refund: ${reason.slice(0, 300)}` : null]
  );
  if (!row) return false;
  await reverseMatches(dataId, id);
  await voidReceiptsForDonation(dataId, id, `Gift refunded${reason ? `: ${reason.slice(0, 200)}` : ""}`);
  if (row.pledge_id) await refreshPledge(dataId, row.pledge_id).catch(() => undefined);
  if (row.contact_id) await refreshDonor(dataId, row.contact_id).catch(() => undefined);
  return true;
}

/** The outcome of an unconfirmed refund is known now (sweep or webhook). Idempotent. */
export async function finishDonationRefund(dataId: string, id: string, done: boolean, refundRef: string | null): Promise<void> {
  if (done) {
    await closeRefund(dataId, id, refundRef, null);
    return;
  }
  await query(`UPDATE fund_donations SET status = 'succeeded', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'refunded' AND refunded_at IS NULL`, [id, dataId]);
}

/* ─── Checkout payments ──────────────────────────────────────────────── */

export const DONATION_REF_PREFIX = "donation:";

/** Verified event of a hosted checkout for a gift; null when it is not about a gift of this workspace. */
export async function handleDonationPaymentEvent(dataId: string, accountId: string | null, provider: string, evt: PaymentEvent): Promise<{ donationId: string } | null> {
  if (!accountId || !evt.invoiceId?.startsWith(DONATION_REF_PREFIX)) return null;
  const d = await getDonationRow(dataId, evt.invoiceId.slice(DONATION_REF_PREFIX.length));
  if (!d || (d.payment_account_id && d.payment_account_id !== accountId)) return null;
  if (evt.type === "payment.failed") {
    // An older checkout of the same gift may expire after a newer one was opened.
    if (d.provider_ref === evt.providerRef && !d.recurring_gift_id) await failDonation(dataId, d.id, "not_paid");
    return { donationId: d.id };
  }
  if (evt.amountMinor !== Number(d.total_minor) || evt.currency !== d.currency.toUpperCase()) {
    await notifyTeam(dataId, "A gift payment did not match", "The amount or currency paid is not what was asked for. Check it with your payment provider.", { donation_id: d.id });
    return { donationId: d.id };
  }
  await query(`UPDATE fund_donations SET method = 'card', provider = $3 WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'failed')`, [d.id, dataId, provider]);
  const { recordLateGiftCharge } = await import("./recurring");
  await recordLateGiftCharge(dataId, d.id, evt.providerRef, accountId);
  if (evt.paymentId) await rememberObject(dataId, accountId, evt.paymentId, { kind: "donation", id: d.id });
  return { donationId: d.id };
}

/* ─── Staff entry (offline gifts) ────────────────────────────────────── */

export const StaffDonationSchema = z
  .object({
    contact_id: z.string().min(1).max(100),
    campaign_id: z.string().min(1).max(100).nullable().optional(),
    fund_id: z.string().min(1).max(100).nullable().optional(),
    pledge_id: z.string().min(1).max(100).nullable().optional(),
    amount_minor: z.number().int().min(1).max(100_000_000_000),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
    method: z.enum(DONATION_METHODS).refine((m) => m !== "card" && m !== "simulated", "Card gifts come through the donation form"),
    received_at: Timestamp.optional(),
    anonymous: z.boolean().optional(),
    message: z.string().trim().max(1000).nullable().optional(),
    donor_tax_id: z.string().trim().max(40).nullable().optional(),
    gift_aid: z.object({ title: z.string().trim().max(10).nullable().optional(), first_name: z.string().trim().min(1).max(35), last_name: z.string().trim().min(1).max(35), house: z.string().trim().min(1).max(40), address: z.string().trim().max(200).nullable().optional(), postcode: z.string().trim().min(5).max(10) }).strict().nullable().optional(),
    idempotency_key: z.string().trim().min(8).max(100).optional(),
  })
  .strict();

export async function recordStaffDonation(dataId: string, input: z.infer<typeof StaffDonationSchema>): Promise<DonationDTO> {
  const contact = await queryOne<{ id: string; full_name: string | null; email: string | null }>(`SELECT id, full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2`, [input.contact_id, dataId]);
  if (!contact) throw new FundError("invalid_contact", "Contact not found");
  let campaign: CampaignRow | null = null;
  if (input.campaign_id) {
    campaign = await getCampaignRow(dataId, input.campaign_id);
    if (!campaign) throw new FundError("invalid_campaign", "Campaign not found");
    if (campaign.currency !== input.currency) throw new FundError("currency_mismatch", `This campaign takes ${campaign.currency}`);
  }
  if (input.fund_id && !(await queryOne(`SELECT id FROM fund_designations WHERE id = $1 AND user_id = $2`, [input.fund_id, dataId]))) throw new FundError("invalid_fund", "Fund not found");
  if (input.pledge_id) {
    const p = await queryOne<{ currency: string; status: string }>(`SELECT currency, status FROM fund_pledges WHERE id = $1 AND user_id = $2 AND contact_id = $3`, [input.pledge_id, dataId, input.contact_id]);
    if (!p) throw new FundError("invalid_pledge", "Pledge not found for this contact");
    if (p.currency !== input.currency) throw new FundError("currency_mismatch", `This pledge is in ${p.currency}`);
  }
  await assertScaleReady(dataId, "fundraising", input.currency);
  const settings = await getFundSettings(dataId);
  const { row } = await createDonationRow(
    dataId,
    {
      campaignId: input.campaign_id ?? null,
      fundId: input.fund_id ?? campaign?.default_fund_id ?? null,
      pledgeId: input.pledge_id ?? null,
      contactId: contact.id,
      donorName: contact.full_name ?? "Donor",
      donorEmail: contact.email,
      amountMinor: input.amount_minor,
      coverFees: false,
      currency: input.currency,
      method: input.method,
      source: "staff",
      anonymous: input.anonymous,
      message: input.message ?? null,
      giftAid: input.gift_aid ?? null,
      donorTaxId: input.donor_tax_id ?? null,
      idempotencyKey: input.idempotency_key ? `staff:${input.idempotency_key}` : `staff:${randomUUID()}`,
      noFee: true,
      receivedAt: input.received_at ?? null,
    },
    settings
  );
  await completeDonation(dataId, row.id, { receivedAt: input.received_at ? new Date(input.received_at) : undefined });
  return (await getDonation(dataId, row.id)) as DonationDTO;
}

/** Campaign rows for a set of ids (used by list decorations). */
export async function campaignTitles(dataId: string, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await query<{ id: string; title: string }>(`SELECT id, title FROM fund_campaigns WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, [...new Set(ids)]]);
  return new Map(rows.map((r) => [r.id, r.title]));
}

