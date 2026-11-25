import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { PaymentProviderError, PaymentsNotSetUpError } from "@/lib/payments/errors";
import { capabilities, providerFor } from "@/lib/payments/resolve";
import { startSetup, type SavedMethod } from "@/lib/payments/setups";
import { appOrigin } from "@/lib/share-tokens";
import { recordConsent, type ConsentEvidence } from "@/lib/privacy/consent";
import { likeContains } from "@/lib/like";
import { logger } from "@/lib/log/logger";
import { FundError } from "./http";
import { CAMPAIGN_COLS, campaignOpen, campaignProgress, getCampaignBySlug, listDesignations, toCampaignDTO, type CampaignDTO, type CampaignRow } from "./campaigns";
import { DONATION_REF_PREFIX, completeDonation, createDonationRow, failDonation } from "./donations";
import { matchOrCreateDonor } from "./donors";
import { activePageId, leaderboard, toPublicPage, type PublicPageDTO } from "./pages";
import { RECURRING_INTERVALS, TRIBUTE_KINDS, isUkPostcode, type Progress, type RecurringInterval } from "./pure";
import { chargeGiftNow, createRecurringGift, manageUrl, recurringIdFor } from "./recurring";
import { getFundSettings } from "./settings";

/** Public giving pages: campaign list, campaign detail and the donate flow. */

export interface PublicCampaignSummary {
  slug: string;
  title: string;
  summary: string | null;
  cover_url: string | null;
  goal_minor: number;
  currency: string;
  ends_at: string | null;
  open: boolean;
  progress: Progress;
}

export interface PublicCampaign extends PublicCampaignSummary {
  story_md: string | null;
  suggested_amounts: number[];
  allow_custom: boolean;
  min_amount_minor: number;
  recurring_options: RecurringInterval[];
  allow_cover_fees: boolean;
  default_cover_fees: boolean;
  allow_tribute: boolean;
  allow_peer_pages: boolean;
  funds: Array<{ id: string; name: string }>;
  default_fund_id: string | null;
  fee: { pct_bp: number; fixed_minor: number };
  gift_aid_available: boolean;
  tax_id_label: string | null;
  /** What the workspace's payment account can do right now. */
  payment: { simulated: boolean; checkout: boolean; recurring: boolean; needs_phone: boolean };
  leaderboard: PublicPageDTO[];
  recent: Array<{ name: string; at: string; recurring: boolean }>;
}

const summaryOf = (c: CampaignDTO, now: Date): PublicCampaignSummary => ({
  slug: c.slug,
  title: c.title,
  summary: c.summary,
  cover_url: c.cover_url,
  goal_minor: c.goal_minor,
  currency: c.currency,
  ends_at: c.ends_at,
  open: campaignOpen(c, now),
  progress: c.progress,
});

/** Campaigns visible on /give/<org>: active or ended (drafts and paused ones stay private). */
export async function publicCampaigns(dataId: string, now: Date = new Date()): Promise<PublicCampaignSummary[]> {
  const rows = await query<CampaignRow>(`SELECT ${CAMPAIGN_COLS} FROM fund_campaigns WHERE user_id = $1 AND status IN ('active', 'ended') ORDER BY status ASC, created_at DESC LIMIT 60`, [dataId]);
  const progress = await campaignProgress(dataId, rows);
  return rows.map((r, i) => summaryOf(toCampaignDTO(r, progress[i]), now));
}

export async function loadPublicCampaign(dataId: string, slug: string): Promise<CampaignDTO | null> {
  const row = await getCampaignBySlug(dataId, slug);
  if (!row || (row.status !== "active" && row.status !== "ended")) return null;
  const [p] = await campaignProgress(dataId, [row]);
  return toCampaignDTO(row, p);
}

function firstName(full: string | null): string {
  const f = (full ?? "").trim().split(/\s+/)[0] ?? "";
  return f ? f.slice(0, 30) : "A supporter";
}

export async function publicCampaign(dataId: string, c: CampaignDTO, now: Date = new Date()): Promise<PublicCampaign> {
  const [settings, funds, board, recent] = await Promise.all([
    getFundSettings(dataId),
    listDesignations(dataId, { activeOnly: true }),
    c.allow_peer_pages ? leaderboard(dataId, c.id, c.currency, 5) : Promise.resolve([]),
    query<{ donor_name: string | null; anonymous: boolean; received_at: string | Date; recurring_gift_id: string | null }>(
      `SELECT donor_name, anonymous, received_at, recurring_gift_id FROM fund_donations WHERE user_id = $1 AND campaign_id = $2 AND status = 'succeeded' ORDER BY received_at DESC LIMIT 6`,
      [dataId, c.id]
    ),
  ]);
  const allowed = new Set(c.fund_ids);
  const pay = await capabilities(dataId, c.currency);
  return {
    ...summaryOf(c, now),
    story_md: c.story_md,
    suggested_amounts: c.suggested_amounts,
    allow_custom: c.allow_custom,
    min_amount_minor: c.min_amount_minor,
    // Regular giving needs a card on file: not offered where the account cannot keep one.
    recurring_options: pay.savedMethods.supported ? c.recurring_options : [],
    payment: { simulated: pay.simulated, checkout: pay.checkout.supported, recurring: pay.savedMethods.supported, needs_phone: pay.needsPhone },
    allow_cover_fees: c.allow_cover_fees,
    default_cover_fees: c.default_cover_fees,
    allow_tribute: c.allow_tribute,
    allow_peer_pages: c.allow_peer_pages,
    funds: funds.filter((f) => allowed.has(f.id)).map((f) => ({ id: f.id, name: f.name })),
    default_fund_id: c.default_fund_id,
    fee: { pct_bp: settings.fee_pct_bp, fixed_minor: settings.fee_fixed_minor },
    gift_aid_available: settings.gift_aid_enabled && c.currency === "GBP",
    tax_id_label: settings.receipt_country === "IN" ? "PAN (for your 80G certificate)" : null,
    leaderboard: board.map(toPublicPage),
    recent: recent.map((r) => ({ name: r.anonymous ? "Anonymous" : firstName(r.donor_name), at: new Date(r.received_at).toISOString(), recurring: Boolean(r.recurring_gift_id) })),
  };
}

/* ─── Donate ─────────────────────────────────────────────────────────── */

export const DonateSchema = z
  .object({
    amount_minor: z.number().int().min(1).max(100_000_000),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
    fund_id: z.string().min(1).max(100).nullable().optional(),
    page: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,59}$/).nullable().optional(),
    recurring: z.enum(["none", ...RECURRING_INTERVALS]).default("none"),
    cover_fees: z.boolean().default(false),
    donor: z
      .object({
        first_name: z.string().trim().min(1).max(60),
        last_name: z.string().trim().min(1).max(60),
        email: z.string().trim().toLowerCase().email().max(320),
        phone: z.string().trim().max(40).optional(),
      })
      .strict(),
    anonymous: z.boolean().optional(),
    message: z.string().trim().max(500).nullable().optional(),
    tribute: z
      .object({
        kind: z.enum(TRIBUTE_KINDS),
        name: z.string().trim().min(1).max(120),
        notify_email: z.string().trim().toLowerCase().email().max(320).nullable().optional(),
        message: z.string().trim().max(500).nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    gift_aid: z
      .object({
        declared: z.literal(true),
        title: z.string().trim().max(10).nullable().optional(),
        house: z.string().trim().min(1).max(40),
        address: z.string().trim().max(200).nullable().optional(),
        postcode: z.string().trim().min(5).max(10),
      })
      .strict()
      .nullable()
      .optional(),
    donor_tax_id: z.string().trim().max(20).nullable().optional(),
    consent: z.object({ marketing: z.boolean().optional(), recurring_terms: z.boolean().optional() }).strict().default({}),
    payment: z.object({ simulate: z.enum(["success", "decline"]).default("success") }).strict().default({ simulate: "success" }),
    idempotency_key: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  })
  .strict();
export type DonateInput = z.infer<typeof DonateSchema>;

export interface DonateResult {
  /** `redirect`: the gift is paid (or its card saved) on the payment provider's page at `url`. */
  status: "succeeded" | "failed" | "redirect";
  url?: string;
  donation_id: string | null;
  recurring_gift_id: string | null;
  amount_minor: number;
  fee_minor: number;
  total_minor: number;
  currency: string;
  recurring: RecurringInterval | null;
  error: string | null;
}

function validate(c: CampaignDTO, settings: Awaited<ReturnType<typeof getFundSettings>>, input: DonateInput, now: Date): void {
  if (!campaignOpen(c, now)) throw new FundError("campaign_closed", "This campaign is not taking gifts right now", 409);
  if (input.currency && input.currency !== c.currency) throw new FundError("currency_mismatch", `This campaign takes ${c.currency}`);
  if (input.amount_minor < c.min_amount_minor) throw new FundError("amount_too_small", "That amount is below the minimum gift");
  if (!c.allow_custom && !c.suggested_amounts.includes(input.amount_minor)) throw new FundError("amount_not_allowed", "Choose one of the suggested amounts");
  if (input.recurring !== "none" && !c.recurring_options.includes(input.recurring)) throw new FundError("recurring_not_allowed", "Regular giving is not offered on this campaign");
  if (input.recurring !== "none" && input.consent.recurring_terms !== true) throw new FundError("recurring_terms_required", "Please agree to the regular payment");
  if (input.cover_fees && !c.allow_cover_fees) throw new FundError("cover_fees_not_allowed", "Covering fees is not offered on this campaign");
  if (input.tribute && !c.allow_tribute) throw new FundError("tribute_not_allowed", "Tribute gifts are not offered on this campaign");
  if (input.fund_id && !c.fund_ids.includes(input.fund_id)) throw new FundError("invalid_fund", "Choose one of the listed funds");
  if (input.gift_aid) {
    if (!settings.gift_aid_enabled || c.currency !== "GBP") throw new FundError("gift_aid_unavailable", "Gift Aid is not available on this campaign");
    if (!isUkPostcode(input.gift_aid.postcode)) throw new FundError("invalid_postcode", "Enter a valid UK postcode for Gift Aid");
  }
}

/**
 * Public donation, paid into the workspace's own account. A real provider takes the payment (or saves the card of
 * a regular gift) on its own page; the simulated provider stands in with test cards, where that is allowed.
 */
export async function donate(dataId: string, orgSlug: string, c: CampaignDTO, input: DonateInput, evidence: ConsentEvidence = {}, now: Date = new Date()): Promise<DonateResult> {
  const settings = await getFundSettings(dataId);
  validate(c, settings, input, now);
  const pay = await capabilities(dataId, c.currency);
  if (!pay.checkout.supported) throw new FundError("payments_unavailable", "Online giving is not available yet.", 503);
  if (input.recurring !== "none" && !pay.savedMethods.supported) throw new FundError("recurring_not_allowed", "Regular giving is not offered on this campaign");
  if (input.recurring !== "none" && pay.needsPhone && !input.donor.phone) throw new FundError("phone_required", "Enter a phone number for a regular gift");
  const { provider, accountId } = await providerFor(dataId);
  const pageId = await activePageId(dataId, c.id, input.page ?? null);
  const name = `${input.donor.first_name} ${input.donor.last_name}`.trim();
  const contact = await matchOrCreateDonor(dataId, { name, email: input.donor.email, phone: input.donor.phone ?? null });
  if (contact.created && input.consent.marketing !== undefined) {
    void recordConsent(dataId, { kind: "contact", id: contact.id }, "marketing_email", input.consent.marketing ? "granted" : "withdrawn", "form", { ...evidence, text: `Donation to ${c.title}` }).catch(() => undefined);
  }
  const giftAid = input.gift_aid ? { title: input.gift_aid.title ?? null, first_name: input.donor.first_name, last_name: input.donor.last_name, house: input.gift_aid.house, address: input.gift_aid.address ?? null, postcode: input.gift_aid.postcode } : null;
  const fundId = input.fund_id ?? c.default_fund_id;
  const tribute = input.tribute ? { kind: input.tribute.kind, name: input.tribute.name, notify_email: input.tribute.notify_email ?? null, message: input.tribute.message ?? null } : null;
  const key = input.idempotency_key ?? randomUUID();

  if (accountId) {
    const back = `${appOrigin()}/give/${encodeURIComponent(orgSlug)}/${encodeURIComponent(c.slug)}`;
    const common = { campaignId: c.id, fundId, pageId, coverFees: input.cover_fees, currency: c.currency };
    try {
      if (input.recurring !== "none") {
        const giftId = recurringIdFor(dataId, contact.id, key);
        const out = await startSetup(dataId, {
          purpose: "gift", targetId: giftId, contactId: contact.id, typed: { name, email: input.donor.email, phone: input.donor.phone ?? null }, currency: c.currency, returnUrl: back,
          data: {
            ...common, gift_id: giftId, org_slug: orgSlug, amount_minor: input.amount_minor, interval: input.recurring, tribute, message: input.message ?? null,
            template: { donor_name: name, donor_email: input.donor.email, anonymous: Boolean(input.anonymous), gift_aid: giftAid, donor_tax_id: input.donor_tax_id ?? null, web_key: key },
          },
        });
        return { status: "redirect", url: out.url, donation_id: null, recurring_gift_id: null, amount_minor: input.amount_minor, fee_minor: 0, total_minor: input.amount_minor, currency: c.currency, recurring: input.recurring, error: null };
      }
      const { row } = await createDonationRow(
        dataId,
        { ...common, contactId: contact.id, donorName: name, donorEmail: input.donor.email, amountMinor: input.amount_minor, method: "card", provider: provider.id, source: "web", anonymous: input.anonymous, message: input.message ?? null, tribute, giftAid, donorTaxId: input.donor_tax_id ?? null, idempotencyKey: `web:${contact.id}:${key}` },
        settings
      );
      const base = { donation_id: row.id, recurring_gift_id: null, amount_minor: Number(row.amount_minor), fee_minor: Number(row.fee_minor), total_minor: Number(row.total_minor), currency: row.currency, recurring: null };
      if (row.status !== "pending") return { ...base, status: row.status === "succeeded" ? "succeeded" : "failed", error: row.status === "succeeded" ? null : row.error };
      const checkout = await provider.createCheckout({
        invoiceId: `${DONATION_REF_PREFIX}${row.id}`, amountMinor: Number(row.total_minor), currency: row.currency, description: `Donation: ${c.title}`.slice(0, 120),
        successUrl: `${back}?gift=done`, cancelUrl: `${back}?gift=cancelled`, token: row.id,
      });
      await query(`UPDATE fund_donations SET provider_ref = $3, payment_account_id = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending'`, [row.id, dataId, checkout.providerRef, accountId]);
      return { ...base, status: "redirect", url: checkout.url, error: null };
    } catch (err) {
      if (err instanceof PaymentsNotSetUpError) throw new FundError("payments_unavailable", "Online giving is not available yet.", 503);
      if (err instanceof PaymentProviderError) {
        logger.warn("donation checkout failed", { code: err.code });
        throw new FundError(err.code === "phone_required" || err.code === "amount_precision" ? err.code : "payments_unavailable", "Online giving is not available right now. Please try again later.", err.code === "phone_required" || err.code === "amount_precision" ? 400 : 503);
      }
      throw err;
    }
  }

  const { customerRef } = await provider.createCustomer({ contactId: contact.id, email: input.donor.email, name });
  const { paymentRef } = await provider.attachPaymentMethod({ customerRef, simulate: input.payment.simulate === "decline" ? "decline" : "ok" });

  if (input.recurring === "none") {
    const { row } = await createDonationRow(
      dataId,
      { campaignId: c.id, fundId, pageId, contactId: contact.id, donorName: name, donorEmail: input.donor.email, amountMinor: input.amount_minor, coverFees: input.cover_fees, currency: c.currency, method: "simulated", provider: provider.id, source: "web", anonymous: input.anonymous, message: input.message ?? null, tribute, giftAid, donorTaxId: input.donor_tax_id ?? null, idempotencyKey: `web:${key}` },
      settings
    );
    const base = { donation_id: row.id, recurring_gift_id: null, amount_minor: Number(row.amount_minor), fee_minor: Number(row.fee_minor), total_minor: Number(row.total_minor), currency: row.currency, recurring: null };
    // A replayed submit never charges twice: report the first outcome.
    if (row.status !== "pending") return { ...base, status: row.status === "succeeded" ? "succeeded" : "failed", error: row.status === "succeeded" ? null : row.error };
    const res = await provider.chargeSaved({ paymentRef, amountMinor: Number(row.total_minor), currency: row.currency, invoiceId: row.id, description: `Donation: ${c.title}`.slice(0, 120), idempotencyKey: `${row.id}:1` });
    await query(`UPDATE fund_donations SET attempt = 1, provider_ref = $3 WHERE id = $1 AND user_id = $2`, [row.id, dataId, res.providerRef]);
    if (res.status !== "succeeded") {
      await failDonation(dataId, row.id, res.error ?? "declined", res.providerRef);
      return { ...base, status: "failed", error: res.error ?? "declined" };
    }
    await completeDonation(dataId, row.id, { providerRef: res.providerRef });
    return { ...base, status: "succeeded", error: null };
  }

  // Regular gift: dedupe a replayed submit by the key kept in the schedule's template.
  const interval = input.recurring;
  const replayOf = async (giftId: string): Promise<DonateResult> => {
    const first = await queryOne<{ id: string; status: string; amount_minor: string; fee_minor: string; total_minor: string; error: string | null }>(`SELECT id, status, amount_minor, fee_minor, total_minor, error FROM fund_donations WHERE user_id = $1 AND recurring_gift_id = $2 ORDER BY created_at ASC LIMIT 1`, [dataId, giftId]);
    return { status: first?.status === "succeeded" ? "succeeded" : "failed", donation_id: first?.id ?? null, recurring_gift_id: giftId, amount_minor: Number(first?.amount_minor ?? input.amount_minor), fee_minor: Number(first?.fee_minor ?? 0), total_minor: Number(first?.total_minor ?? input.amount_minor), currency: c.currency, recurring: interval, error: first?.error ?? null };
  };
  const dup = await queryOne<{ id: string }>(`SELECT id FROM fund_recurring_gifts WHERE user_id = $1 AND contact_id = $2 AND donation_template LIKE $3 LIMIT 1`, [dataId, contact.id, likeContains(`"web_key":"${key}"`)]);
  if (dup) return replayOf(dup.id);
  // The id is derived from the key, so two submits racing past the check above still create one schedule.
  const giftId = recurringIdFor(dataId, contact.id, key);
  const created = await createRecurringGift(dataId, {
    id: giftId,
    contactId: contact.id,
    campaignId: c.id,
    fundId,
    pageId,
    amountMinor: input.amount_minor,
    coverFees: input.cover_fees,
    currency: c.currency,
    interval: input.recurring,
    provider: provider.id,
    customerRef,
    paymentRef,
    template: { donor_name: name, donor_email: input.donor.email, anonymous: Boolean(input.anonymous), gift_aid: giftAid, donor_tax_id: input.donor_tax_id ?? null, web_key: key },
    startAt: now,
  });
  if (!created) return replayOf(giftId);
  const { gift, manageToken } = created;
  const outcome = await chargeGiftNow(dataId, gift.id, now, { manageUrl: manageUrl(orgSlug, manageToken), tribute, message: input.message ?? null, first: true });
  const d = outcome.outcome === "skipped" ? null : outcome.donation;
  const error = outcome.outcome === "retry" || outcome.outcome === "failed" ? outcome.error : outcome.outcome === "skipped" ? "not_charged" : null;
  if (error) logger.info("first recurring payment not completed", { gift: gift.id, error });
  return {
    status: outcome.outcome === "succeeded" ? "succeeded" : "failed",
    donation_id: d?.id ?? null,
    recurring_gift_id: gift.id,
    amount_minor: Number(d?.amount_minor ?? input.amount_minor),
    fee_minor: Number(d?.fee_minor ?? 0),
    total_minor: Number(d?.total_minor ?? input.amount_minor),
    currency: c.currency,
    recurring: input.recurring,
    error,
  };
}

/** The donor's card was saved: create the regular gift and collect the first one. A declined first gift ends it. */
export async function completeGiftSignup(dataId: string, contactId: string, data: Record<string, unknown>, m: SavedMethod, now: Date = new Date()): Promise<void> {
  const parsed = GiftSignup.safeParse(data);
  if (!parsed.success) throw new FundError("invalid", "The sign-up details are missing", 409);
  const d = parsed.data;
  const created = await createRecurringGift(dataId, {
    id: d.gift_id, contactId, campaignId: d.campaignId, fundId: d.fundId, pageId: d.pageId ?? null, amountMinor: d.amount_minor, coverFees: d.coverFees, currency: d.currency, interval: d.interval,
    provider: m.providerId, accountId: m.accountId, customerRef: m.customerRef, paymentRef: m.paymentRef, template: d.template, startAt: now,
  });
  // Seen before: the first run charged (or is charging) it.
  if (!created) return;
  const out = await chargeGiftNow(dataId, created.gift.id, now, { manageUrl: manageUrl(d.org_slug, created.manageToken), tribute: d.tribute, message: d.message, first: true });
  if (out.outcome === "failed") throw new FundError("card_declined", "The card was declined", 402);
}

const GiftSignup = z.object({
  gift_id: z.string().min(1).max(100),
  org_slug: z.string().min(1).max(100),
  campaignId: z.string(),
  fundId: z.string().nullable(),
  pageId: z.string().nullable().optional(),
  coverFees: z.boolean(),
  currency: z.string(),
  amount_minor: z.number().int().positive(),
  interval: z.enum(RECURRING_INTERVALS),
  message: z.string().nullable(),
  tribute: z.object({ kind: z.enum(TRIBUTE_KINDS), name: z.string(), notify_email: z.string().nullable(), message: z.string().nullable() }).nullable(),
  template: z.object({
    donor_name: z.string(),
    donor_email: z.string().nullable(),
    anonymous: z.boolean(),
    gift_aid: z.object({ title: z.string().nullable().optional(), first_name: z.string(), last_name: z.string(), house: z.string(), address: z.string().nullable().optional(), postcode: z.string() }).nullable(),
    donor_tax_id: z.string().nullable(),
    web_key: z.string().nullable().optional(),
  }),
});
