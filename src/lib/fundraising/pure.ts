/**
 * Fundraising rules as pure functions (client-safe: no DB or server imports).
 *
 * Money is always minor-unit integers. Nothing here is legal or tax advice: receipt wording and
 * Gift Aid rules are defaults an organisation should confirm with its adviser.
 */

export const CAMPAIGN_STATUSES = ["draft", "active", "paused", "ended"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export const DONATION_STATUSES = ["pending", "succeeded", "failed", "refunded"] as const;
export type DonationStatus = (typeof DONATION_STATUSES)[number];
export const DONATION_METHODS = ["card", "simulated", "cash", "cheque", "bank_transfer", "upi", "other"] as const;
export type DonationMethod = (typeof DONATION_METHODS)[number];
export const RECURRING_INTERVALS = ["month", "year"] as const;
export type RecurringInterval = (typeof RECURRING_INTERVALS)[number];
export const RECURRING_STATUSES = ["active", "past_due", "paused", "cancelled", "failed"] as const;
export type RecurringStatus = (typeof RECURRING_STATUSES)[number];
export const PLEDGE_SCHEDULES = ["one_time", "monthly", "quarterly", "yearly"] as const;
export type PledgeSchedule = (typeof PLEDGE_SCHEDULES)[number];
export const PLEDGE_STATUSES = ["open", "overdue", "fulfilled", "cancelled"] as const;
export type PledgeStatus = (typeof PLEDGE_STATUSES)[number];
export const TRIBUTE_KINDS = ["honour", "memory"] as const;
export type TributeKind = (typeof TRIBUTE_KINDS)[number];
export const RECEIPT_COUNTRIES = ["IN", "US", "UK", "OTHER"] as const;
export type ReceiptCountry = (typeof RECEIPT_COUNTRIES)[number];
export const RECEIPT_KINDS = ["single", "annual"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];
export const DONOR_SEGMENTS = ["champion", "major", "loyal", "recurring", "new", "promising", "at_risk", "lapsed", "one_time"] as const;
export type DonorSegment = (typeof DONOR_SEGMENTS)[number];

export const SEGMENT_LABEL: Record<DonorSegment, string> = {
  champion: "Champion",
  major: "Major donor",
  loyal: "Loyal",
  recurring: "Recurring",
  new: "New",
  promising: "Promising",
  at_risk: "At risk",
  lapsed: "Lapsed",
  one_time: "One-time",
};

/** Dunning schedule for recurring gifts: retry 1, 3 and 7 days after the period's first attempt, then stop. */
export const RECURRING_RETRY_DAYS: readonly number[] = [1, 3, 7];
export const DAY_MS = 86_400_000;
/** Slugs that collide with fixed public routes under /give/<org>/. */
export const RESERVED_CAMPAIGN_SLUGS: readonly string[] = ["manage", "receipt", "api", "new"];

export function slugify(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "campaign";
}

/* ─── Processing fees ────────────────────────────────────────────────────── */

export interface FeeConfig {
  /** Percentage in basis points (290 = 2.9%). */
  pct_bp: number;
  /** Fixed amount per charge in minor units. */
  fixed_minor: number;
}

/** Estimated processor fee on a charge of `grossMinor` (half-up rounding on the percentage part). */
export function processingFee(grossMinor: number, cfg: FeeConfig): number {
  if (!Number.isFinite(grossMinor) || grossMinor <= 0) return 0;
  const pct = Math.max(0, Math.min(5000, Math.floor(cfg.pct_bp)));
  const fixed = Math.max(0, Math.floor(cfg.fixed_minor));
  return Math.floor((grossMinor * pct + 5000) / 10000) + fixed;
}

export interface FeeBreakdown {
  /** The gift the donor chose. */
  amount_minor: number;
  /** Estimated processor fee on the charge. */
  fee_minor: number;
  /** What the donor is charged. */
  total_minor: number;
  /** What the organisation keeps (total - fee). */
  net_minor: number;
  fee_covered: boolean;
}

/**
 * Charge breakdown. When the donor covers fees the total is the smallest charge whose net is at least
 * the chosen amount, so the organisation receives the full gift (never less, at most one minor unit more).
 */
export function feeBreakdown(amountMinor: number, cfg: FeeConfig, coverFees: boolean): FeeBreakdown {
  const amount = Math.max(0, Math.floor(amountMinor));
  if (!coverFees || amount === 0) {
    const fee = Math.min(processingFee(amount, cfg), amount);
    return { amount_minor: amount, fee_minor: fee, total_minor: amount, net_minor: amount - fee, fee_covered: false };
  }
  const pct = Math.max(0, Math.min(5000, Math.floor(cfg.pct_bp)));
  const fixed = Math.max(0, Math.floor(cfg.fixed_minor));
  // Analytic gross-up, then settle rounding by walking at most a few units either way.
  let gross = Math.ceil(((amount + fixed) * 10000) / (10000 - pct));
  while (gross - processingFee(gross, cfg) < amount) gross++;
  while (gross - 1 >= amount && gross - 1 - processingFee(gross - 1, cfg) >= amount) gross--;
  const fee = processingFee(gross, cfg);
  return { amount_minor: amount, fee_minor: fee, total_minor: gross, net_minor: gross - fee, fee_covered: true };
}

/* ─── Matching gifts ─────────────────────────────────────────────────────── */

export interface MatchOffer {
  id: string;
  ratio_bp: number;
  cap_minor: number;
  matched_minor: number;
  currency: string;
  starts_at?: string | null;
  ends_at?: string | null;
  status?: string;
}

/** The match a single offer would add for a gift: amount × ratio, floored, never past the remaining cap. */
export function matchFor(giftMinor: number, offer: Pick<MatchOffer, "ratio_bp" | "cap_minor" | "matched_minor">): number {
  if (giftMinor <= 0 || offer.ratio_bp <= 0) return 0;
  const raw = Math.floor((giftMinor * offer.ratio_bp) / 10000);
  const left = Math.max(0, offer.cap_minor - offer.matched_minor);
  return Math.max(0, Math.min(raw, left));
}

/** Plan allocations across offers in order (each offer matches the gift independently, each capped). */
export function planMatches(giftMinor: number, currency: string, offers: readonly MatchOffer[], at: Date = new Date()): Array<{ id: string; amount_minor: number }> {
  const out: Array<{ id: string; amount_minor: number }> = [];
  for (const o of offers) {
    if ((o.status ?? "active") !== "active" || o.currency !== currency) continue;
    if (o.starts_at && new Date(o.starts_at).getTime() > at.getTime()) continue;
    if (o.ends_at && new Date(o.ends_at).getTime() < at.getTime()) continue;
    const amt = matchFor(giftMinor, o);
    if (amt > 0) out.push({ id: o.id, amount_minor: amt });
  }
  return out;
}

/* ─── Donor RFM segmentation ─────────────────────────────────────────────── */

export interface DonorStats {
  lifetime_minor: number;
  gift_count: number;
  /** Gifts in the last 365 days. */
  gifts_12m: number;
  largest_minor: number;
  first_gift_at: string | Date | null;
  last_gift_at: string | Date | null;
  recurring_active: boolean;
}

export interface RfmThresholds {
  /** Lifetime giving that makes a major donor (minor units). */
  major_minor: number;
  /** Days without a gift before a donor is at risk / lapsed. */
  at_risk_days: number;
  lapsed_days: number;
  /** A donor is "new" for this many days after the first gift. */
  new_days: number;
}

export const DEFAULT_RFM: RfmThresholds = { major_minor: 100_000, at_risk_days: 270, lapsed_days: 450, new_days: 90 };

export interface Rfm {
  r: number;
  f: number;
  m: number;
  segment: DonorSegment;
}

function score(value: number, cuts: readonly number[], higherIsBetter = true): number {
  // cuts are ascending; returns 1..5
  let s = 1;
  for (const c of cuts) if (value >= c) s++;
  return higherIsBetter ? s : 6 - s;
}

/** Recency / frequency / monetary scores (1-5) and a named segment. */
export function rfmSegment(stats: DonorStats, now: Date = new Date(), t: RfmThresholds = DEFAULT_RFM): Rfm {
  if (!stats.last_gift_at || stats.gift_count <= 0) return { r: 1, f: 1, m: 1, segment: "lapsed" };
  const days = (d: string | Date | null) => (d ? Math.max(0, Math.floor((now.getTime() - new Date(d).getTime()) / DAY_MS)) : Infinity);
  const recency = days(stats.last_gift_at);
  const tenure = days(stats.first_gift_at);
  const r = score(recency, [30, 90, 180, 365], false);
  const f = score(stats.gifts_12m, [2, 4, 6, 12]);
  const m = score(stats.lifetime_minor, [5_000, 25_000, 50_000, t.major_minor]);
  let segment: DonorSegment;
  if (recency >= t.lapsed_days) segment = "lapsed";
  else if (recency >= t.at_risk_days) segment = "at_risk";
  else if (stats.lifetime_minor >= t.major_minor && r >= 3) segment = r >= 4 && f >= 3 ? "champion" : "major";
  else if (stats.recurring_active) segment = "recurring";
  else if (tenure <= t.new_days) segment = "new";
  else if (f >= 3 && r >= 3) segment = "loyal";
  else if (stats.gift_count === 1) segment = "one_time";
  else segment = "promising";
  return { r, f, m, segment };
}

/* ─── Gift Aid (UK) ──────────────────────────────────────────────────────── */

const UK_POSTCODE = /^(GIR ?0AA|[A-PR-UWYZ]([0-9]{1,2}|[A-HK-Y][0-9]([0-9ABEHMNPRV-Y])?|[0-9][A-HJKPS-UW]) ?[0-9][ABD-HJLNP-UW-Z]{2})$/i;

export function normalisePostcode(pc: string): string {
  const s = pc.trim().toUpperCase().replace(/\s+/g, "");
  return s.length > 3 ? `${s.slice(0, -3)} ${s.slice(-3)}` : s;
}

export function isUkPostcode(pc: string | null | undefined): boolean {
  return Boolean(pc && UK_POSTCODE.test(pc.trim()));
}

export interface GiftAidCandidate {
  gift_aid: boolean;
  status: string;
  currency: string;
  amount_minor: number;
  source?: string | null;
  gift_aid_first_name?: string | null;
  gift_aid_last_name?: string | null;
  gift_aid_house?: string | null;
  gift_aid_postcode?: string | null;
  gift_aid_declared_at?: string | Date | null;
  gift_aid_claim_id?: string | null;
}

export type GiftAidReason = "ok" | "not_enabled" | "no_declaration" | "not_gbp" | "not_succeeded" | "missing_name" | "missing_address" | "invalid_postcode" | "already_claimed" | "zero_amount";

/**
 * Eligibility for an HMRC Gift Aid claim: org has Gift Aid on, the donor declared, the gift is in GBP,
 * succeeded and unclaimed, and the declaration carries a full name, house name/number and a UK postcode.
 * (Company match money is never on the donation row, so it is excluded by construction.)
 */
export function giftAidEligibility(d: GiftAidCandidate, orgEnabled: boolean): GiftAidReason {
  if (!orgEnabled) return "not_enabled";
  if (!d.gift_aid || !d.gift_aid_declared_at) return "no_declaration";
  if (d.currency !== "GBP") return "not_gbp";
  if (d.status !== "succeeded") return "not_succeeded";
  if (d.amount_minor <= 0) return "zero_amount";
  if (d.gift_aid_claim_id) return "already_claimed";
  if (!d.gift_aid_first_name?.trim() || !d.gift_aid_last_name?.trim()) return "missing_name";
  if (!d.gift_aid_house?.trim()) return "missing_address";
  if (!isUkPostcode(d.gift_aid_postcode)) return "invalid_postcode";
  return "ok";
}

/** Gift Aid reclaimed at the basic rate: 25p per £1 donated. */
export function giftAidValue(amountMinor: number): number {
  return Math.floor(Math.max(0, amountMinor) / 4);
}

export interface GiftAidRow {
  title?: string | null;
  first_name: string;
  last_name: string;
  house: string;
  postcode: string;
  date: string | Date;
  amount_minor: number;
  sponsored?: boolean;
}

/** Spreadsheet-safe CSV cell: quote, double quotes, neutralise formula prefixes. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function ddmmyy(d: string | Date): string {
  const x = new Date(d);
  const dd = String(x.getUTCDate()).padStart(2, "0");
  const mm = String(x.getUTCMonth() + 1).padStart(2, "0");
  const yy = String(x.getUTCFullYear()).slice(-2);
  return `${dd}/${mm}/${yy}`;
}

/** HMRC Charities Online donations schedule columns (one row per donation, no aggregation). */
export const GIFT_AID_HEADERS = ["Item", "Title", "First name or initial", "Last name", "House name or number", "Postcode", "Aggregated donations", "Sponsored event", "Donation date", "Amount"] as const;

export function giftAidCsv(rows: readonly GiftAidRow[]): string {
  const lines = [GIFT_AID_HEADERS.join(",")];
  rows.forEach((r, i) => {
    lines.push(
      [
        i + 1,
        (r.title ?? "").slice(0, 4),
        r.first_name.trim().slice(0, 35),
        r.last_name.trim().slice(0, 35),
        r.house.trim().slice(0, 40),
        normalisePostcode(r.postcode),
        "",
        r.sponsored ? "Yes" : "",
        ddmmyy(r.date),
        (r.amount_minor / 100).toFixed(2),
      ]
        .map(csvCell)
        .join(",")
    );
  });
  return lines.join("\r\n") + "\r\n";
}

/* ─── Receipts ───────────────────────────────────────────────────────────── */

export interface ReceiptOrg {
  country: ReceiptCountry;
  legal_name: string;
  registration_number?: string | null;
  tax_id?: string | null;
  registration_valid_until?: string | null;
  hmrc_charity_ref?: string | null;
  legal_text?: string | null;
}

/** Statutory-style wording per country. An org's own `legal_text` replaces the default. */
export function receiptLegalText(org: ReceiptOrg, opts: { goodsOrServices?: boolean } = {}): string {
  if (org.legal_text?.trim()) return org.legal_text.trim();
  const name = org.legal_name.trim() || "This organisation";
  switch (org.country) {
    case "IN":
      return [
        `${name} is approved under section 80G of the Income-tax Act, 1961${org.registration_number ? ` (registration ${org.registration_number}${org.registration_valid_until ? `, valid until ${org.registration_valid_until}` : ""})` : ""}.`,
        `Donations are eligible for deduction under section 80G subject to the limits in the Act${org.tax_id ? `. PAN of the organisation: ${org.tax_id}` : ""}.`,
        "Cash donations above INR 2,000 are not eligible for deduction. The donor's PAN is required for the donation to be reported in Form 10BD and a certificate issued in Form 10BE.",
      ].join(" ");
    case "US":
      return [
        `${name} is a tax-exempt organization under section 501(c)(3) of the Internal Revenue Code${org.tax_id ? ` (EIN ${org.tax_id})` : ""}.`,
        opts.goodsOrServices ? "Goods or services were provided in exchange for this contribution; only the amount above their fair market value is deductible." : "No goods or services were provided in exchange for this contribution.",
        "Please keep this receipt for your tax records.",
      ].join(" ");
    case "UK":
      return [
        `${name}${org.registration_number ? ` is a registered charity (number ${org.registration_number})` : " is a charity"}${org.hmrc_charity_ref ? ` with HMRC reference ${org.hmrc_charity_ref}` : ""}.`,
        "If you made a Gift Aid declaration and pay enough UK Income or Capital Gains Tax, we can claim 25p for every GBP 1 you gave. If you pay less tax than the amount of Gift Aid claimed on all your donations in a tax year, it is your responsibility to pay any difference.",
      ].join(" ");
    default:
      return `Thank you for your gift to ${name}. Please keep this receipt for your records.`;
  }
}

/** Tax year a gift falls in. India runs April-March (FY labelled by its start year); others use the calendar year. UK Gift Aid claims are dated per donation. */
export function taxYearOf(date: Date, country: ReceiptCountry): number {
  const y = date.getUTCFullYear();
  if (country === "IN") return date.getUTCMonth() >= 3 ? y : y - 1;
  return y;
}

export function formatReceiptNumber(prefix: string | null | undefined, year: number, n: number): string {
  const p = prefix && /^[A-Z0-9]{1,10}$/.test(prefix) ? prefix : "RCPT";
  return `${p}-${year}-${String(n).padStart(6, "0")}`;
}

/** Counter storage used by the sequential allocator (doc_counters in production, an in-memory map in tests). */
export interface CounterStore {
  read(key: string): Promise<number | null>;
  /** Insert the first row (value = next free number). False when another writer got there first. */
  insertFirst(key: string, next: number): Promise<boolean>;
  /** Compare-and-set; false when `expected` is stale. */
  cas(key: string, expected: number, next: number): Promise<boolean>;
}

/**
 * Allocate the next number for `key` with optimistic concurrency: read, then a conditional write that
 * only succeeds against the value read. A lost race re-reads, so concurrent callers never share a number
 * and the sequence has no gaps.
 */
export async function allocateSequential(store: CounterStore, key: string, maxAttempts = 25): Promise<number> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const cur = await store.read(key);
    if (cur === null) {
      if (await store.insertFirst(key, 2)) return 1;
      continue;
    }
    if (await store.cas(key, cur, cur + 1)) return cur;
  }
  throw new Error("counter contention: could not allocate a number");
}

/* ─── Thank-you templates ────────────────────────────────────────────────── */

export interface ThankYouTemplate {
  subject: string;
  body: string;
}
export interface ThankYouTemplates {
  one_time: ThankYouTemplate;
  recurring: ThankYouTemplate;
  tribute: ThankYouTemplate;
}

export const DEFAULT_THANK_YOU: ThankYouTemplates = {
  one_time: {
    subject: "Thank you for your gift to {{org}}",
    body: "Dear {{donor_name}},\n\nThank you for your generous gift of {{amount}} to {{campaign}}. Your support makes a real difference.\n\n{{receipt_line}}\n\nWith gratitude,\n{{org}}",
  },
  recurring: {
    subject: "Thank you for your {{interval}} gift to {{org}}",
    body: "Dear {{donor_name}},\n\nThank you for giving {{amount}} every {{interval}} to {{campaign}}. Regular gifts let us plan ahead.\n\n{{receipt_line}}\n\nYou can change or stop your gift at any time: {{manage_url}}\n\nWith gratitude,\n{{org}}",
  },
  tribute: {
    subject: "A gift has been made {{tribute_phrase}}",
    body: "Hello,\n\n{{donor_name}} has made a gift to {{campaign}} {{tribute_phrase}}.\n\n{{tribute_message}}\n\n{{org}}",
  },
};

export const TEMPLATE_VARS = ["donor_name", "amount", "campaign", "org", "receipt_line", "receipt_url", "manage_url", "interval", "tribute_phrase", "tribute_message"] as const;
export type TemplateVar = (typeof TEMPLATE_VARS)[number];

/** Replace {{var}} placeholders with plain text (unknown placeholders are removed; emails are plain text). */
export function renderTemplate(tpl: string, vars: Partial<Record<TemplateVar, string>>): string {
  return tpl
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => ((TEMPLATE_VARS as readonly string[]).includes(k) ? vars[k as TemplateVar] ?? "" : ""))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function tributePhrase(kind: TributeKind, name: string): string {
  return `${kind === "memory" ? "in memory of" : "in honour of"} ${name.trim()}`;
}

/* ─── Progress ───────────────────────────────────────────────────────────── */

export interface Progress {
  raised_minor: number;
  matched_minor: number;
  total_minor: number;
  goal_minor: number;
  donors: number;
  gifts: number;
  /** 0-100, rounded down; null when there is no goal. */
  pct: number | null;
}

export function progressOf(raised: number, matched: number, goal: number, donors: number, gifts: number): Progress {
  const total = raised + matched;
  return { raised_minor: raised, matched_minor: matched, total_minor: total, goal_minor: goal, donors, gifts, pct: goal > 0 ? Math.min(100, Math.floor((total * 100) / goal)) : null };
}

/** Next pledge instalment after `from`, or null when the schedule is one-off. */
export function nextPledgeDue(from: Date, schedule: PledgeSchedule): Date | null {
  const months = schedule === "monthly" ? 1 : schedule === "quarterly" ? 3 : schedule === "yearly" ? 12 : 0;
  if (months === 0) return null;
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** Due date of instalment `n` (0 = the first). Counted from the start, so a pledge on the 31st comes back to the 31st after a short month. */
export function pledgeDueAt(start: Date, schedule: PledgeSchedule, n: number): Date {
  const months = schedule === "monthly" ? 1 : schedule === "quarterly" ? 3 : schedule === "yearly" ? 12 : 0;
  const d = new Date(start);
  if (months === 0 || n <= 0) return d;
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months * n);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d;
}

/** Amount of one pledge instalment (the last one absorbs rounding). */
export function pledgeInstalment(totalMinor: number, installments: number, fulfilledMinor: number): number {
  const n = Math.max(1, Math.floor(installments));
  const per = Math.ceil(totalMinor / n);
  return Math.max(0, Math.min(per, totalMinor - fulfilledMinor));
}
