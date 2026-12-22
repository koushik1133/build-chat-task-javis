import { z } from "zod";
import { CurrencySchema } from "@/lib/money/items";
import { RefundRequestKey } from "@/lib/money/refund-key";

/** Property, rentals and stays: constants, request schemas and money/date rules. Pure and client-safe. */

export const PROPERTY_KINDS = ["residential", "commercial", "holiday", "mixed"] as const;
export const UNIT_KINDS = ["apartment", "house", "room", "studio", "cottage", "office", "shop", "storage", "parking", "other"] as const;
export const APPLICATION_KINDS = ["enquiry", "application"] as const;
export const APPLICATION_STATUSES = ["new", "reviewing", "viewing", "offered", "approved", "declined", "withdrawn", "converted"] as const;
export const LEASE_STATUSES = ["draft", "out_for_signature", "signed", "active", "notice", "ended", "cancelled"] as const;
export const LEASE_OCCUPYING: readonly LeaseStatus[] = ["signed", "active", "notice", "out_for_signature"];
export const FREQUENCIES = ["weekly", "monthly"] as const;
export const LATE_FEE_KINDS = ["none", "fixed", "percent"] as const;
export const CHARGE_KINDS = ["rent", "late_fee", "utility", "maintenance", "damage", "other"] as const;
export const INSPECTION_KINDS = ["move_in", "move_out", "routine"] as const;
export const CONDITIONS = ["good", "fair", "poor", "damaged", "missing"] as const;
export const MAINTENANCE_STATUSES = ["new", "awaiting_approval", "approved", "scheduled", "done", "declined", "cancelled"] as const;
export const MAINTENANCE_CATEGORIES = ["general", "plumbing", "electrical", "heating", "appliance", "structural", "pest", "safety"] as const;
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const BILL_TO = ["owner", "tenant", "business"] as const;
export const STAY_STATUSES = ["held", "confirmed", "checked_in", "checked_out", "cancelled", "expired", "no_show"] as const;
export const CANCELLATION_POLICIES = ["flexible", "moderate", "strict", "non_refundable"] as const;
export const HOUSEKEEPING_STATUSES = ["todo", "in_progress", "done", "inspected"] as const;
export const HIRE_KINDS = ["vehicle", "equipment"] as const;
export const HIRE_STATUSES = ["reserved", "out", "returned", "cancelled"] as const;
export const USAGE_UNITS = ["km", "mi", "hours"] as const;
export const RELEASE_METHODS = ["bank", "cash", "provider"] as const;

export type LeaseStatus = (typeof LEASE_STATUSES)[number];
export type StayStatus = (typeof STAY_STATUSES)[number];
export type CancellationPolicy = (typeof CANCELLATION_POLICIES)[number];
export type ChargeKind = (typeof CHARGE_KINDS)[number];
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];
export type HireStatus = (typeof HIRE_STATUSES)[number];
export type LateFeeKind = (typeof LATE_FEE_KINDS)[number];

/* ─── dates (calendar days as YYYY-MM-DD, UTC arithmetic) ───────────────── */

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isYmd(v: unknown): v is string {
  if (typeof v !== "string" || !YMD_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export const ymd = (d: Date): string => d.toISOString().slice(0, 10);
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
/** Same day next month(s), clamped to the month's length. */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const len = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return ymd(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, len))));
}
/** Today in a timezone; falls back to UTC for an unknown zone. */
export function todayIn(tz: string | null | undefined, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return ymd(now);
  }
}
export function isTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
export function nightsOf(checkIn: string, checkOut: string): string[] {
  const n = daysBetween(checkIn, checkOut);
  return n > 0 ? Array.from({ length: n }, (_, i) => addDays(checkIn, i)) : [];
}
/** Friday and Saturday nights. */
export function isWeekendNight(day: string): boolean {
  const w = new Date(`${day}T00:00:00Z`).getUTCDay();
  return w === 5 || w === 6;
}
export const rangesOverlap = (aStart: string, aEnd: string, bStart: string, bEnd: string): boolean => aStart < bEnd && bStart < aEnd;

export function slugify(s: string): string {
  const out = s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/g, "");
  return out || "unit";
}
/** Path segments the public pages use for themselves. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(["booking"]);

const round = (n: number): number => Math.floor(n + 0.5);

/* ─── rent schedule ─────────────────────────────────────────────────────── */

export interface RentTerms {
  start_date: string;
  end_date: string | null;
  frequency: "weekly" | "monthly";
  rent_day: number;
  rent_minor: number;
}
export interface RentPeriod {
  key: string;
  start: string;
  /** Last day of the period (inclusive). */
  end: string;
  due: string;
  amount_minor: number;
  prorated: boolean;
}

/**
 * Rent periods of a lease whose first day falls on or before `through`. A period cut short by
 * the lease start or end is charged by the day: full rent × days let ÷ days in the full period.
 */
export function rentPeriods(t: RentTerms, through: string): RentPeriod[] {
  const out: RentPeriod[] = [];
  const day = Math.min(Math.max(t.rent_day, 1), 28);
  // Anchor = start of the full period that contains the lease start.
  let anchor: string;
  if (t.frequency === "weekly") anchor = t.start_date;
  else {
    anchor = `${t.start_date.slice(0, 8)}${String(day).padStart(2, "0")}`;
    if (anchor > t.start_date) anchor = addMonths(anchor, -1);
  }
  for (let i = 0; i < 1200; i++) {
    const fullStart = anchor;
    const next = t.frequency === "weekly" ? addDays(fullStart, 7) : addMonths(fullStart, 1);
    anchor = next;
    const start = fullStart < t.start_date ? t.start_date : fullStart;
    if (start > through) break;
    if (t.end_date && start > t.end_date) break;
    const fullEnd = addDays(next, -1);
    const end = t.end_date && t.end_date < fullEnd ? t.end_date : fullEnd;
    const fullDays = daysBetween(fullStart, next);
    const days = daysBetween(start, end) + 1;
    const prorated = days < fullDays;
    out.push({ key: start, start, end, due: start, amount_minor: prorated ? round((t.rent_minor * days) / fullDays) : t.rent_minor, prorated });
  }
  return out;
}

export interface LateFeeRule {
  kind: LateFeeKind;
  fixed_minor: number;
  percent_bp: number;
  grace_days: number;
}
/** Fee for one unpaid charge, or 0 while the grace period is running or no rule applies. */
export function lateFee(rule: LateFeeRule, due: string, outstandingMinor: number, today: string): number {
  if (rule.kind === "none" || outstandingMinor <= 0) return 0;
  if (today <= addDays(due, rule.grace_days)) return 0;
  return rule.kind === "fixed" ? rule.fixed_minor : round((outstandingMinor * rule.percent_bp) / 10_000);
}

export const AGE_BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];
export type Ageing = Record<AgeBucket, number>;
export const emptyAgeing = (): Ageing => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 });
export function ageBucket(due: string, today: string): AgeBucket {
  const late = daysBetween(due, today);
  if (late <= 0) return "current";
  if (late <= 30) return "d1_30";
  if (late <= 60) return "d31_60";
  return late <= 90 ? "d61_90" : "d90_plus";
}

/* ─── owners ────────────────────────────────────────────────────────────── */

export const isPeriodKey = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

/** Split an amount by share (basis points). The owners' parts add up to the total owned share; rounding goes to the largest holder. */
export function splitByShare(amount: number, shares: ReadonlyArray<{ id: string; share_bp: number }>): Map<string, number> {
  const out = new Map<string, number>();
  const totalBp = shares.reduce((a, s) => a + s.share_bp, 0);
  if (totalBp <= 0) return out;
  const target = amount < 0 ? -round((-amount * totalBp) / 10_000) : round((amount * totalBp) / 10_000);
  let used = 0;
  for (const s of shares) {
    const part = Math.trunc((amount * s.share_bp) / 10_000);
    out.set(s.id, part);
    used += part;
  }
  const biggest = [...shares].sort((a, b) => b.share_bp - a.share_bp || (a.id < b.id ? -1 : 1))[0];
  out.set(biggest.id, (out.get(biggest.id) ?? 0) + (target - used));
  return out;
}

/* ─── stays ─────────────────────────────────────────────────────────────── */

export interface RateRule {
  starts_on: string;
  /** Last night the rule covers (inclusive). */
  ends_on: string;
  nightly_minor: number;
  weekend_minor: number | null;
  min_nights: number | null;
}
export interface LengthRule {
  min_nights: number;
  discount_bp: number;
}
export interface StayRates {
  nightly_minor: number;
  weekend_minor: number;
  cleaning_minor: number;
  stay_tax_bp: number;
  guest_levy_minor: number;
  min_nights: number;
  max_nights: number;
  max_guests: number;
  length_rules: LengthRule[];
}
export interface StayQuote {
  nights: Array<{ night: string; amount_minor: number }>;
  nights_minor: number;
  discount_minor: number;
  cleaning_minor: number;
  tax_minor: number;
  levy_minor: number;
  total_minor: number;
}
export type StayQuoteError = "dates_invalid" | "min_nights" | "max_nights" | "too_many_guests" | "not_priced";

/** Later seasons win where they overlap. */
export function nightRate(rates: Pick<StayRates, "nightly_minor" | "weekend_minor">, rules: readonly RateRule[], night: string): number {
  const rule = [...rules].filter((r) => r.starts_on <= night && night <= r.ends_on).sort((a, b) => (a.starts_on < b.starts_on ? 1 : -1))[0];
  const weekend = isWeekendNight(night);
  if (rule) return weekend && rule.weekend_minor ? rule.weekend_minor : rule.nightly_minor;
  return weekend && rates.weekend_minor > 0 ? rates.weekend_minor : rates.nightly_minor;
}

export function quoteStay(rates: StayRates, rules: readonly RateRule[], input: { check_in: string; check_out: string; guests: number }): { ok: true; quote: StayQuote } | { ok: false; error: StayQuoteError; limit?: number } {
  const n = isYmd(input.check_in) && isYmd(input.check_out) ? daysBetween(input.check_in, input.check_out) : 0;
  if (n <= 0 || n > 365) return { ok: false, error: "dates_invalid" };
  const season = rules.find((r) => r.starts_on <= input.check_in && input.check_in <= r.ends_on && r.min_nights);
  const min = season?.min_nights ?? rates.min_nights;
  if (n < min) return { ok: false, error: "min_nights", limit: min };
  if (n > rates.max_nights) return { ok: false, error: "max_nights", limit: rates.max_nights };
  if (input.guests < 1 || input.guests > rates.max_guests) return { ok: false, error: "too_many_guests", limit: rates.max_guests };
  const nights = nightsOf(input.check_in, input.check_out).map((night) => ({ night, amount_minor: nightRate(rates, rules, night) }));
  const nights_minor = nights.reduce((a, x) => a + x.amount_minor, 0);
  if (nights.some((x) => x.amount_minor <= 0)) return { ok: false, error: "not_priced" };
  const best = rates.length_rules.filter((r) => n >= r.min_nights).sort((a, b) => b.discount_bp - a.discount_bp)[0];
  const discount_minor = best ? round((nights_minor * best.discount_bp) / 10_000) : 0;
  const taxable = nights_minor - discount_minor;
  // Per-line rounding, the same as the invoice, so the guest is charged exactly what was quoted.
  const tax_minor = round((taxable * rates.stay_tax_bp) / 10_000) + round((rates.cleaning_minor * rates.stay_tax_bp) / 10_000);
  const levy_minor = rates.guest_levy_minor * n * input.guests;
  return { ok: true, quote: { nights, nights_minor, discount_minor, cleaning_minor: rates.cleaning_minor, tax_minor, levy_minor, total_minor: taxable + rates.cleaning_minor + tax_minor + levy_minor } };
}

/** Share of the price returned (basis points) when a guest cancels `daysBefore` full days before arrival. */
export function refundShareBp(policy: CancellationPolicy, daysBefore: number): number {
  switch (policy) {
    case "flexible":
      return daysBefore >= 1 ? 10_000 : 0;
    case "moderate":
      return daysBefore >= 5 ? 10_000 : daysBefore >= 1 ? 5_000 : 0;
    case "strict":
      return daysBefore >= 14 ? 10_000 : daysBefore >= 7 ? 5_000 : 0;
    default:
      return 0;
  }
}

/* ─── hire ──────────────────────────────────────────────────────────────── */

export interface HireRates {
  hourly_minor: number;
  daily_minor: number;
  included_per_day: number;
  overage_minor: number;
  late_hourly_minor: number;
}
export interface HirePrice {
  days: number;
  hours: number;
  total_minor: number;
}
/** Whole days at the daily rate; the rest by the hour, never more than another day. */
export function priceHire(rates: Pick<HireRates, "hourly_minor" | "daily_minor">, startsAt: Date, endsAt: Date, qty = 1): HirePrice | null {
  const hoursTotal = Math.ceil((endsAt.getTime() - startsAt.getTime()) / 3_600_000 - 1e-9);
  if (!Number.isFinite(hoursTotal) || hoursTotal <= 0 || qty < 1) return null;
  if (rates.daily_minor <= 0 && rates.hourly_minor <= 0) return null;
  if (rates.daily_minor <= 0) return { days: 0, hours: hoursTotal, total_minor: hoursTotal * rates.hourly_minor * qty };
  let days = Math.floor(hoursTotal / 24);
  let hours = hoursTotal - days * 24;
  let rest = hours * rates.hourly_minor;
  if (hours > 0 && (rates.hourly_minor <= 0 || rest >= rates.daily_minor)) {
    days += 1;
    hours = 0;
    rest = 0;
  }
  return { days, hours, total_minor: (days * rates.daily_minor + rest) * qty };
}
export const hireDays = (startsAt: Date, endsAt: Date): number => Math.max(1, Math.ceil((endsAt.getTime() - startsAt.getTime()) / 86_400_000 - 1e-9));

export function hireExtras(rates: HireRates, b: { starts_at: Date; ends_at: Date; returned_at: Date; used: number | null; qty?: number }): { overage_units: number; overage_minor: number; late_hours: number; late_minor: number } {
  const included = rates.included_per_day * hireDays(b.starts_at, b.ends_at);
  const overage_units = b.used !== null && rates.overage_minor > 0 ? Math.max(0, b.used - included) : 0;
  const lateMs = b.returned_at.getTime() - b.ends_at.getTime();
  // Half an hour of grace before a late hour counts.
  const late_hours = lateMs > 30 * 60_000 && rates.late_hourly_minor > 0 ? Math.ceil(lateMs / 3_600_000) : 0;
  return { overage_units, overage_minor: overage_units * rates.overage_minor, late_hours, late_minor: late_hours * rates.late_hourly_minor * Math.max(1, b.qty ?? 1) };
}

/* ─── request schemas ───────────────────────────────────────────────────── */

const Id = z.string().trim().min(1).max(100);
const Money = z.number().int().min(0).max(100_000_000_000);
const Day = z.string().refine(isYmd, "Expected a YYYY-MM-DD date");
const Text = (max: number) => z.string().trim().max(max).nullable().optional();
const Amenities = z.array(z.string().trim().min(1).max(60)).max(60);
const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:MM");

export const PropertyAddress = z.object({ line1: Text(200), line2: Text(200), city: Text(120), state: Text(120), postal_code: Text(20), country: Text(60) }).strict();

export const PropertyInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    kind: z.enum(PROPERTY_KINDS).optional(),
    address: PropertyAddress.nullable().optional(),
    description: Text(5000),
    amenities: Amenities.optional(),
    currency: CurrencySchema.optional(),
    timezone: z.string().max(60).refine(isTimezone, "Unknown timezone").optional(),
    mgmt_fee_bp: z.number().int().min(0).max(10_000).optional(),
    maintenance_limit_minor: Money.optional(),
  })
  .strict();
export const PropertyPatch = PropertyInput.omit({ currency: true }).partial().extend({ status: z.enum(["active", "archived"]).optional() }).strict();

export const UnitInput = z
  .object({
    property_id: Id,
    name: z.string().trim().min(1).max(200),
    kind: z.enum(UNIT_KINDS).optional(),
    bedrooms: z.number().int().min(0).max(100).optional(),
    bathrooms: z.number().int().min(0).max(100).optional(),
    size_sqm: z.number().int().min(0).max(1_000_000).nullable().optional(),
    max_guests: z.number().int().min(1).max(100).optional(),
    amenities: Amenities.optional(),
    description: Text(5000),
    rent_minor: Money.optional(),
    deposit_minor: Money.optional(),
    listed: z.boolean().optional(),
    available_from: Day.nullable().optional(),
    stays_enabled: z.boolean().optional(),
    nightly_minor: Money.optional(),
    weekend_minor: Money.optional(),
    cleaning_minor: Money.optional(),
    stay_tax_bp: z.number().int().min(0).max(5_000).optional(),
    guest_levy_minor: Money.optional(),
    min_nights: z.number().int().min(1).max(365).optional(),
    max_nights: z.number().int().min(1).max(365).optional(),
    length_rules: z.array(z.object({ min_nights: z.number().int().min(2).max(365), discount_bp: z.number().int().min(1).max(9_000) }).strict()).max(10).optional(),
    cancellation_policy: z.enum(CANCELLATION_POLICIES).optional(),
    checkin_time: Clock.optional(),
    checkout_time: Clock.optional(),
    checkin_instructions: Text(5000),
  })
  .strict();
export const UnitPatch = UnitInput.omit({ property_id: true }).partial().extend({ status: z.enum(["active", "archived"]).optional() }).strict();

export const OwnerInput = z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320).nullable().optional(), phone: Text(40), notes: Text(2000), contact_id: Id.nullable().optional() }).strict();
export const OwnerPatch = OwnerInput.partial().extend({ archived: z.boolean().optional() }).strict();
export const OwnershipInput = z
  .object({ owners: z.array(z.object({ owner_id: Id, share_bp: z.number().int().min(1).max(10_000) }).strict()).max(50) })
  .strict()
  .superRefine((v, ctx) => {
    if (new Set(v.owners.map((o) => o.owner_id)).size !== v.owners.length) ctx.addIssue({ code: "custom", message: "Each owner can appear once" });
    if (v.owners.reduce((a, o) => a + o.share_bp, 0) > 10_000) ctx.addIssue({ code: "custom", message: "Shares cannot add up to more than 100%" });
  });

export const ApplicationDecision = z
  .object({
    status: z.enum(["reviewing", "viewing", "offered", "approved", "declined", "withdrawn"]),
    reason: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
  .refine((v) => v.status !== "declined" || (v.reason ?? "").length >= 5, { message: "Give the reason for declining", path: ["reason"] });

export const PublicApplication = z
  .object({
    kind: z.enum(APPLICATION_KINDS),
    full_name: z.string().trim().min(1).max(200),
    email: z.string().trim().toLowerCase().email().max(320),
    phone: Text(40),
    message: Text(4000),
    move_in_date: Day.nullable().optional(),
    household_size: z.number().int().min(1).max(50).nullable().optional(),
    employment: Text(500),
    income_minor: Money.nullable().optional(),
    consent: z.literal(true),
  })
  .strict();

export const LeaseInput = z
  .object({
    unit_id: Id,
    contact_id: Id.optional(),
    application_id: Id.optional(),
    start_date: Day,
    end_date: Day.nullable().optional(),
    frequency: z.enum(FREQUENCIES).optional(),
    rent_day: z.number().int().min(1).max(28).optional(),
    rent_minor: Money.optional(),
    deposit_minor: Money.optional(),
    late_fee_kind: z.enum(LATE_FEE_KINDS).optional(),
    late_fee_minor: Money.optional(),
    late_fee_bp: z.number().int().min(0).max(5_000).optional(),
    late_grace_days: z.number().int().min(0).max(60).optional(),
    notice_days: z.number().int().min(0).max(730).optional(),
    auto_send: z.boolean().optional(),
    notes: Text(5000),
  })
  .strict()
  .refine((v) => Boolean(v.contact_id) !== Boolean(v.application_id), { message: "Choose a tenant or an application", path: ["contact_id"] })
  .refine((v) => !v.end_date || v.end_date > v.start_date, { message: "The end date must be after the start date", path: ["end_date"] });

export const LeaseAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send_contract"), template_id: Id, message: Text(2000) }).strict(),
  z.object({ action: z.literal("sync") }).strict(),
  z.object({ action: z.literal("mark_signed"), note: z.string().trim().min(3).max(500) }).strict(),
  z.object({ action: z.literal("activate") }).strict(),
  z.object({ action: z.literal("cancel") }).strict(),
  z.object({ action: z.literal("give_notice"), by: z.enum(["tenant", "landlord"]), given_on: Day, end_date: Day }).strict(),
  z.object({ action: z.literal("renew"), end_date: Day, rent_minor: Money.optional() }).strict(),
  z.object({ action: z.literal("end"), ended_on: Day }).strict(),
  z.object({ action: z.literal("request_deposit") }).strict(),
]);
export type LeaseActionInput = z.infer<typeof LeaseAction>;

export const InspectionInput = z.object({ unit_id: Id, lease_id: Id.nullable().optional(), kind: z.enum(INSPECTION_KINDS), scheduled_on: Day.nullable().optional(), areas: z.array(z.string().trim().min(1).max(100)).max(60).optional() }).strict();
const InspectionItem = z.object({ area: z.string().trim().min(1).max(100), condition: z.enum(CONDITIONS).nullable(), note: z.string().trim().max(1000).nullable().optional(), photo_ids: z.array(Id).max(20).optional() }).strict();
export type InspectionItemT = z.infer<typeof InspectionItem>;
export const Signature = z.object({ name: z.string().trim().min(1).max(200), typed_confirm: z.literal(true) }).strict();
export const InspectionPatch = z.object({ items: z.array(InspectionItem).max(60).optional(), notes: Text(5000), scheduled_on: Day.nullable().optional(), staff_signature: Signature.optional(), complete: z.boolean().optional() }).strict();

export const ManualCharge = z.object({ lease_id: Id, kind: z.enum(["utility", "damage", "other"]), description: z.string().trim().min(1).max(300), amount_minor: z.number().int().min(1).max(100_000_000_000), due_date: Day, request_id: z.string().trim().min(8).max(100) }).strict();
export const RentPayment = z.object({ charge_id: Id, amount_minor: z.number().int().min(1).max(100_000_000_000), method: z.enum(["bank", "cash", "manual"]), reference: z.string().trim().min(1).max(100) }).strict();
export const DepositRelease = z.object({ amount_minor: z.number().int().min(1).max(100_000_000_000), kind: z.enum(["refund", "deduct"]), method: z.enum(RELEASE_METHODS).optional(), invoice_id: Id.optional(), reference: Text(100), note: z.string().trim().min(3).max(500), request_key: RefundRequestKey.optional() }).strict();

export const MaintenanceInput = z
  .object({
    property_id: Id,
    unit_id: Id.nullable().optional(),
    lease_id: Id.nullable().optional(),
    title: z.string().trim().min(1).max(200),
    description: Text(5000),
    category: z.enum(MAINTENANCE_CATEGORIES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    bill_to: z.enum(BILL_TO).optional(),
    estimate_minor: Money.optional(),
  })
  .strict();
export const MaintenanceAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("estimate"), estimate_minor: Money, bill_to: z.enum(BILL_TO).optional() }).strict(),
  z.object({ action: z.literal("assign"), staff_id: Id.nullable().optional(), supplier_id: Id.nullable().optional(), scheduled_start: z.string().datetime({ offset: true }).nullable().optional(), scheduled_end: z.string().datetime({ offset: true }).nullable().optional() }).strict(),
  z.object({ action: z.literal("approve") }).strict(),
  z.object({ action: z.literal("decline"), reason: z.string().trim().min(3).max(500) }).strict(),
  z.object({ action: z.literal("complete"), cost_minor: Money }).strict(),
  z.object({ action: z.literal("cancel") }).strict(),
]);
export type MaintenanceActionInput = z.infer<typeof MaintenanceAction>;
export const PortalMaintenance = z.object({ lease_id: Id, title: z.string().trim().min(3).max(200), description: z.string().trim().min(3).max(4000), category: z.enum(MAINTENANCE_CATEGORIES).optional(), priority: z.enum(PRIORITIES).optional() }).strict();

export const RateRuleInput = z
  .object({ unit_id: Id, name: z.string().trim().min(1).max(100), starts_on: Day, ends_on: Day, nightly_minor: z.number().int().min(1).max(100_000_000_000), weekend_minor: Money.nullable().optional(), min_nights: z.number().int().min(1).max(365).nullable().optional() })
  .strict()
  .refine((v) => v.ends_on >= v.starts_on, { message: "The season must end on or after its first night", path: ["ends_on"] });
export const BlockInput = z.object({ unit_id: Id, starts_on: Day, ends_on: Day, reason: z.enum(["maintenance", "owner", "other"]), summary: Text(200) }).strict().refine((v) => v.ends_on > v.starts_on, { message: "The end must be after the start", path: ["ends_on"] });
export const FeedInput = z.object({ unit_id: Id, name: z.string().trim().min(1).max(100), url: z.string().trim().url().max(2000) }).strict();

export const PublicStay = z
  .object({
    check_in: Day,
    check_out: Day,
    guests: z.number().int().min(1).max(100),
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().toLowerCase().email().max(320),
    phone: Text(40),
    notes: Text(2000),
    /** The total the guest saw; the server prices the stay again and refuses a different figure. */
    expected_total_minor: Money,
    accept_terms: z.literal(true),
  })
  .strict();
export const StaffStay = z
  .object({ unit_id: Id, check_in: Day, check_out: Day, guests: z.number().int().min(1).max(100), name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320), phone: Text(40), notes: Text(2000), total_minor: Money.optional() })
  .strict();
export const StayAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cancel"), refund_minor: Money.optional(), reason: Text(500) }).strict(),
  z.object({ action: z.literal("check_in") }).strict(),
  z.object({ action: z.literal("check_out") }).strict(),
  z.object({ action: z.literal("no_show") }).strict(),
  z.object({ action: z.literal("resend_link") }).strict(),
]);
export type StayActionInput = z.infer<typeof StayAction>;
export const GuestRegister = z
  .object({
    guests: z
      .array(z.object({ full_name: z.string().trim().min(1).max(200), nationality: Text(60), date_of_birth: Day.nullable().optional(), document_type: z.enum(["passport", "id_card", "driving_licence", "other"]).nullable().optional(), document_last4: z.string().trim().regex(/^[A-Za-z0-9]{0,4}$/).nullable().optional() }).strict())
      .min(1)
      .max(50),
  })
  .strict();
export const HousekeepingPatch = z.object({ status: z.enum(HOUSEKEEPING_STATUSES).optional(), staff_id: Id.nullable().optional(), notes: Text(1000) }).strict();

export const HireItemInput = z
  .object({
    kind: z.enum(HIRE_KINDS),
    name: z.string().trim().min(1).max(200),
    registration: Text(60),
    description: Text(2000),
    product_id: Id.nullable().optional(),
    qty: z.number().int().min(1).max(100_000).optional(),
    currency: CurrencySchema.optional(),
    hourly_minor: Money.optional(),
    daily_minor: Money.optional(),
    deposit_minor: Money.optional(),
    tax_bp: z.number().int().min(0).max(5_000).optional(),
    usage_unit: z.enum(USAGE_UNITS).nullable().optional(),
    included_per_day: z.number().int().min(0).max(100_000).optional(),
    overage_minor: Money.optional(),
    late_hourly_minor: Money.optional(),
    buffer_minutes: z.number().int().min(0).max(10_080).optional(),
    current_reading: z.number().int().min(0).max(10_000_000).optional(),
  })
  .strict();
export const HireItemPatch = HireItemInput.omit({ currency: true, product_id: true }).partial().extend({ status: z.enum(["active", "archived"]).optional() }).strict();
export const HireBookingInput = z
  .object({
    item_id: Id,
    qty: z.number().int().min(1).max(100_000).optional(),
    contact_id: Id.optional(),
    customer_name: z.string().trim().min(1).max(200),
    customer_email: z.string().trim().toLowerCase().email().max(320),
    customer_phone: Text(40),
    starts_at: z.string().datetime({ offset: true }),
    ends_at: z.string().datetime({ offset: true }),
    notes: Text(2000),
  })
  .strict()
  .refine((v) => Date.parse(v.ends_at) > Date.parse(v.starts_at), { message: "The end must be after the start", path: ["ends_at"] });
const Condition = z.object({ notes: Text(2000), fuel_pct: z.number().int().min(0).max(100).nullable().optional(), marks: z.array(z.string().trim().min(1).max(200)).max(50).optional(), signature: Signature.optional() }).strict();
export const HireAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("check_out"), reading: z.number().int().min(0).max(10_000_000).nullable().optional(), condition: Condition, skip_deposit: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("check_in"), reading: z.number().int().min(0).max(10_000_000).nullable().optional(), condition: Condition, damage_minor: Money.optional(), damage_note: Text(500) }).strict(),
  // Left out: everything paid for the hire goes back.
  z.object({ action: z.literal("cancel"), refund_minor: Money.optional() }).strict(),
]);
export type HireActionInput = z.infer<typeof HireAction>;

/** Wording shown with every public application and stored with the applicant's consent. English is the record kept as evidence. */
export const APPLICATION_CONSENT_TEXT =
  "I agree that my details and documents are used to assess this application and to contact me about it. Every application is read and decided by a person, against the same criteria, without regard to race, religion, sex, gender, sexual orientation, disability, age, family status or nationality.";
