import { z } from "zod";
import { minorDigitsFor } from "@/lib/i18n/format";

/**
 * Sales: shared shapes and pure maths (client-safe). Stage schema, weighted
 * forecast, lead score, marginal commission tiers, missed call rules.
 */

/* ---------- pipelines ---------- */

export const STAGE_KINDS = ["open", "won", "lost"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export const StageSchema = z
  .object({
    id: z.string().trim().regex(/^[a-z0-9_-]{1,40}$/),
    name: z.string().trim().min(1).max(60),
    probability: z.number().int().min(0).max(100),
    kind: z.enum(STAGE_KINDS),
  })
  .strict();
export type Stage = z.infer<typeof StageSchema>;

export const StagesSchema = z
  .array(StageSchema)
  .min(3)
  .max(20)
  .superRefine((stages, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (new Set(stages.map((s) => s.id)).size !== stages.length) fail("Two stages share an id");
    if (stages.filter((s) => s.kind === "won").length !== 1) fail("A pipeline needs exactly one won stage");
    if (stages.filter((s) => s.kind === "lost").length !== 1) fail("A pipeline needs exactly one lost stage");
    if (!stages.some((s) => s.kind === "open")) fail("A pipeline needs at least one open stage");
  });

export const DEFAULT_STAGES: Stage[] = [
  { id: "new", name: "New", probability: 10, kind: "open" },
  { id: "qualified", name: "Qualified", probability: 25, kind: "open" },
  { id: "proposal", name: "Proposal", probability: 50, kind: "open" },
  { id: "negotiation", name: "Negotiation", probability: 75, kind: "open" },
  { id: "won", name: "Won", probability: 100, kind: "won" },
  { id: "lost", name: "Lost", probability: 0, kind: "lost" },
];

export function parseStages(raw: string | null | undefined): Stage[] {
  try {
    const r = StagesSchema.safeParse(JSON.parse(raw || "[]"));
    if (r.success) return r.data;
  } catch {
    // fall through
  }
  return DEFAULT_STAGES;
}

/** Won counts in full and lost counts for nothing, whatever the stage's stored number says. */
export function stageProbability(stage: Pick<Stage, "kind" | "probability"> | undefined, override: number | null = null): number {
  if (!stage) return override ?? 0;
  if (stage.kind === "won") return 100;
  if (stage.kind === "lost") return 0;
  return override ?? stage.probability;
}

export const PipelineInputSchema = z.object({ name: z.string().trim().min(1).max(80), stages: StagesSchema, is_default: z.boolean().optional() }).strict();
export const PipelinePatchSchema = z.object({ name: z.string().trim().min(1).max(80).optional(), stages: StagesSchema.optional(), is_default: z.literal(true).optional() }).strict();

export interface PipelineDTO {
  id: string;
  name: string;
  stages: Stage[];
  is_default: boolean;
  created_at: string;
}

/* ---------- deals ---------- */

export const DEAL_STATUSES = ["open", "won", "lost"] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];
export const DEAL_SOURCES = ["manual", "form", "agent", "api"] as const;
export type DealSource = (typeof DEAL_SOURCES)[number];
export const LOST_REASONS = ["price", "competitor", "timing", "no_response", "no_budget", "not_a_fit", "duplicate", "other"] as const;
export type LostReason = (typeof LOST_REASONS)[number];
export const LOST_REASON_LABELS: Record<LostReason, string> = {
  price: "Price",
  competitor: "Chose someone else",
  timing: "Timing",
  no_response: "No response",
  no_budget: "No budget",
  not_a_fit: "Not a fit",
  duplicate: "Duplicate",
  other: "Other",
};
export const ACTIVITY_KINDS = ["note", "call", "email", "meeting", "todo"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

const Id = z.string().trim().min(1).max(100);
const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, "Not a date");
const Currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
/** Keeps value × probability and every sum well inside exact integers. */
export const MAX_VALUE_MINOR = 1_000_000_000_000;

export const DealInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    contact_id: Id.nullable().optional(),
    pipeline_id: Id.nullable().optional(),
    stage_id: z.string().trim().max(40).nullable().optional(),
    value_minor: z.number().int().min(0).max(MAX_VALUE_MINOR).default(0),
    currency: Currency.optional(),
    expected_close: Ymd.nullable().optional(),
    owner_user_id: Id.nullable().optional(),
    next_step: z.string().trim().max(300).nullable().optional(),
    next_step_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();
export type DealInput = z.infer<typeof DealInputSchema>;

export const DealPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    contact_id: Id.nullable().optional(),
    value_minor: z.number().int().min(0).max(MAX_VALUE_MINOR).optional(),
    currency: Currency.optional(),
    expected_close: Ymd.nullable().optional(),
    owner_user_id: Id.nullable().optional(),
    probability_override: z.number().int().min(0).max(100).nullable().optional(),
    next_step: z.string().trim().max(300).nullable().optional(),
    next_step_at: z.string().datetime({ offset: true }).nullable().optional(),
    /** The version the editor had on screen; a newer row answers 409. */
    version: z.number().int().min(1).optional(),
  })
  .strict();
export type DealPatch = z.infer<typeof DealPatchSchema>;

export const MoveDealSchema = z
  .object({
    stage_id: z.string().trim().min(1).max(40),
    lost_reason: z.enum(LOST_REASONS).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    version: z.number().int().min(1).optional(),
  })
  .strict();
export type MoveDealInput = z.infer<typeof MoveDealSchema>;

export const ActivityInputSchema = z
  .object({
    kind: z.enum(ACTIVITY_KINDS).default("note"),
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().max(5000).nullable().optional(),
    due_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();
export type ActivityInput = z.infer<typeof ActivityInputSchema>;

export interface DealDTO {
  id: string;
  title: string;
  pipeline_id: string;
  stage_id: string;
  stage_name: string;
  status: DealStatus;
  contact_id: string | null;
  contact_name: string | null;
  value_minor: number;
  currency: string;
  probability: number;
  probability_override: number | null;
  weighted_minor: number;
  expected_close: string | null;
  owner_user_id: string | null;
  lost_reason: LostReason | null;
  source: DealSource;
  next_step: string | null;
  next_step_at: string | null;
  stage_entered_at: string;
  closed_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface DealDetail extends DealDTO {
  history: Array<{ id: string; from_stage: string | null; to_stage: string; from_status: string | null; to_status: string; days_in_stage: number | null; actor_id: string | null; note: string | null; created_at: string }>;
  activities: Array<{ id: string; kind: ActivityKind; title: string; body: string | null; due_at: string | null; done_at: string | null; actor_id: string | null; created_at: string }>;
  links: Array<{ kind: "quote" | "invoice"; ref_id: string; number: string | null; status: string | null; total_minor: number | null; currency: string | null }>;
}

/* ---------- forecast ---------- */

export interface ForecastDeal {
  value_minor: number;
  currency: string;
  probability: number;
  expected_close: string | null;
  owner_user_id: string | null;
}

export interface ForecastCell {
  /** YYYY-MM, or "overdue" / "undated". */
  month: string;
  currency: string;
  owner_user_id: string | null;
  deals: number;
  total_minor: number;
  weighted_minor: number;
}

export function weightedMinor(value: number, probability: number): number {
  return Math.round((value * Math.min(100, Math.max(0, probability))) / 100);
}

/** Open deals by close month and owner. A close date before this month is overdue rather than silently dropped. */
export function forecast(deals: ReadonlyArray<ForecastDeal>, today: string): ForecastCell[] {
  const thisMonth = today.slice(0, 7);
  const cells = new Map<string, ForecastCell>();
  for (const d of deals) {
    const m = d.expected_close?.slice(0, 7) ?? null;
    const month = !m ? "undated" : m < thisMonth ? "overdue" : m;
    const key = `${month}|${d.currency}|${d.owner_user_id ?? ""}`;
    const c = cells.get(key) ?? { month, currency: d.currency, owner_user_id: d.owner_user_id, deals: 0, total_minor: 0, weighted_minor: 0 };
    c.deals += 1;
    c.total_minor += d.value_minor;
    c.weighted_minor += weightedMinor(d.value_minor, d.probability);
    cells.set(key, c);
  }
  const rank = (m: string) => (m === "overdue" ? "0" : m === "undated" ? "9999-99" : m);
  return [...cells.values()].sort((a, b) => rank(a.month).localeCompare(rank(b.month)) || a.currency.localeCompare(b.currency) || (a.owner_user_id ?? "~").localeCompare(b.owner_user_id ?? "~"));
}

export interface ClosedDeal {
  status: "won" | "lost";
  created_at: string;
  closed_at: string;
  owner_user_id: string | null;
  value_minor: number;
  currency: string;
  lost_reason: string | null;
}

export interface SalesStats {
  won: number;
  lost: number;
  win_rate_pct: number | null;
  avg_cycle_days: number | null;
  won_value: Record<string, number>;
  lost_reasons: Record<string, number>;
}

export function closedStats(deals: ReadonlyArray<ClosedDeal>): SalesStats {
  const out: SalesStats = { won: 0, lost: 0, win_rate_pct: null, avg_cycle_days: null, won_value: {}, lost_reasons: {} };
  let days = 0;
  for (const d of deals) {
    if (d.status === "won") {
      out.won += 1;
      out.won_value[d.currency] = (out.won_value[d.currency] ?? 0) + d.value_minor;
      days += Math.max(0, Date.parse(d.closed_at) - Date.parse(d.created_at)) / 86_400_000;
    } else {
      out.lost += 1;
      const r = d.lost_reason ?? "other";
      out.lost_reasons[r] = (out.lost_reasons[r] ?? 0) + 1;
    }
  }
  const total = out.won + out.lost;
  if (total) out.win_rate_pct = Math.round((out.won / total) * 1000) / 10;
  if (out.won) out.avg_cycle_days = Math.round((days / out.won) * 10) / 10;
  return out;
}

/* ---------- lead scoring ---------- */

export const FIT_FIELDS = ["email_domain", "phone", "company", "role", "lifecycle", "tag", "language"] as const;
export type FitField = (typeof FIT_FIELDS)[number];
export const FIT_OPS = ["is", "is_not", "contains", "set", "not_set"] as const;
export type FitOp = (typeof FIT_OPS)[number];
export const ACTIVITY_SIGNALS = ["form_submitted", "booking_made", "booking_no_show", "quote_accepted", "quote_declined", "invoice_paid", "email_opened", "email_clicked", "message_received", "ticket_opened", "activity_logged", "unsubscribed"] as const;
export type ActivitySignal = (typeof ACTIVITY_SIGNALS)[number];

export const ScoreRuleSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    kind: z.enum(["fit", "activity"]),
    signal: z.string().trim().max(40),
    op: z.enum(FIT_OPS).nullable().default(null),
    value: z.string().trim().max(120).nullable().default(null),
    points: z.number().int().min(-100).max(100),
    half_life_days: z.number().int().min(1).max(730).nullable().default(null),
    max_points: z.number().int().min(1).max(100).nullable().default(null),
    active: z.boolean().default(true),
  })
  .strict()
  .superRefine((r, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (r.kind === "fit") {
      if (!(FIT_FIELDS as readonly string[]).includes(r.signal)) fail("Unknown contact field");
      if (!r.op) fail("Choose a comparison");
      else if (r.op !== "set" && r.op !== "not_set" && !r.value) fail("Enter a value to compare with");
    } else if (!(ACTIVITY_SIGNALS as readonly string[]).includes(r.signal)) fail("Unknown activity");
  });
export type ScoreRuleInput = z.infer<typeof ScoreRuleSchema>;
export interface ScoreRule extends ScoreRuleInput {
  id: string;
}

export const DEFAULT_RULES: ScoreRuleInput[] = [
  { label: "Has a phone number", kind: "fit", signal: "phone", op: "set", value: null, points: 10, half_life_days: null, max_points: null, active: true },
  { label: "Company is known", kind: "fit", signal: "company", op: "set", value: null, points: 15, half_life_days: null, max_points: null, active: true },
  { label: "Sent a form", kind: "activity", signal: "form_submitted", op: null, value: null, points: 20, half_life_days: 30, max_points: 40, active: true },
  { label: "Made a booking", kind: "activity", signal: "booking_made", op: null, value: null, points: 25, half_life_days: 45, max_points: 50, active: true },
  { label: "Clicked an email", kind: "activity", signal: "email_clicked", op: null, value: null, points: 8, half_life_days: 14, max_points: 24, active: true },
  { label: "Opened an email", kind: "activity", signal: "email_opened", op: null, value: null, points: 2, half_life_days: 14, max_points: 10, active: true },
  { label: "Wrote a message", kind: "activity", signal: "message_received", op: null, value: null, points: 15, half_life_days: 21, max_points: 30, active: true },
  { label: "Missed a booking", kind: "activity", signal: "booking_no_show", op: null, value: null, points: -15, half_life_days: 60, max_points: 30, active: true },
  { label: "Unsubscribed", kind: "activity", signal: "unsubscribed", op: null, value: null, points: -30, half_life_days: null, max_points: 30, active: true },
];

export const ScoringSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    warm_at: z.number().int().min(1).max(100).default(25),
    qualified_at: z.number().int().min(1).max(100).default(60),
    auto_assign: z.boolean().default(false),
    pool: z.array(Id).max(100).default([]),
  })
  .strict()
  .refine((s) => s.warm_at <= s.qualified_at, "Warm must not be above qualified");
export type ScoringSettings = z.infer<typeof ScoringSettingsSchema>;

export interface ContactForScore {
  email: string | null;
  phone: string | null;
  company: string | null;
  role: string | null;
  lifecycle: string | null;
  tags: string[];
  language: string | null;
}

export interface ScorePart {
  rule_id: string;
  label: string;
  kind: "fit" | "activity";
  points: number;
  /** Activity only: how many times, and the latest. */
  count?: number;
  last_at?: string;
  capped?: boolean;
}

export interface ScoreResult {
  score: number;
  fit: number;
  activity: number;
  parts: ScorePart[];
}

function fitMatches(rule: ScoreRule, c: ContactForScore): boolean {
  const raw: string[] =
    rule.signal === "tag" ? c.tags
    : rule.signal === "email_domain" ? [c.email?.split("@")[1] ?? ""]
    : [String(c[rule.signal as "phone" | "company" | "role" | "lifecycle" | "language"] ?? "")];
  const vals = raw.map((v) => v.trim().toLowerCase()).filter(Boolean);
  // Several values may be listed with commas ("gmail.com, outlook.com").
  const wants = (rule.value ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
  switch (rule.op) {
    case "set": return vals.length > 0;
    case "not_set": return vals.length === 0;
    case "is": return vals.some((v) => wants.includes(v));
    case "is_not": return vals.length > 0 && !vals.some((v) => wants.includes(v));
    case "contains": return vals.some((v) => wants.some((w) => v.includes(w)));
    default: return false;
  }
}

/** Points left after `ageDays` when they halve every `halfLife` days. */
export function decayed(points: number, ageDays: number, halfLife: number | null): number {
  if (!halfLife) return points;
  return points * 0.5 ** (Math.max(0, ageDays) / halfLife);
}

/** Total is held between 0 and 100; every rule that moved it is listed so the number can be explained. */
export function scoreLead(rules: ReadonlyArray<ScoreRule>, contact: ContactForScore, signals: Partial<Record<ActivitySignal, string[]>>, now: Date): ScoreResult {
  const parts: ScorePart[] = [];
  for (const r of rules) {
    if (!r.active || r.points === 0) continue;
    if (r.kind === "fit") {
      if (fitMatches(r, contact)) parts.push({ rule_id: r.id, label: r.label, kind: "fit", points: r.points });
      continue;
    }
    const at = signals[r.signal as ActivitySignal] ?? [];
    const times = at.map((t) => Date.parse(t)).filter((t) => Number.isFinite(t) && t <= now.getTime() + 60_000);
    if (times.length === 0) continue;
    const sum = times.reduce((n, t) => n + decayed(r.points, (now.getTime() - t) / 86_400_000, r.half_life_days), 0);
    const cap = r.max_points;
    const held = cap === null ? sum : Math.sign(sum) * Math.min(Math.abs(sum), cap);
    const points = Math.round(held * 10) / 10;
    if (points === 0) continue;
    parts.push({ rule_id: r.id, label: r.label, kind: "activity", points, count: times.length, last_at: new Date(Math.max(...times)).toISOString(), ...(cap !== null && Math.abs(sum) > cap ? { capped: true } : {}) });
  }
  const total = (k: ScorePart["kind"]) => parts.filter((p) => p.kind === k).reduce((n, p) => n + p.points, 0);
  const fit = Math.round(total("fit"));
  const activity = Math.round(total("activity"));
  parts.sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
  return { score: Math.max(0, Math.min(100, Math.round(total("fit") + total("activity")))), fit, activity, parts };
}

export type ScoreBand = "cold" | "warm" | "qualified";
export function bandFor(score: number, s: Pick<ScoringSettings, "warm_at" | "qualified_at">): ScoreBand {
  return score >= s.qualified_at ? "qualified" : score >= s.warm_at ? "warm" : "cold";
}

/** Once qualified, a lead must cool clearly (below 80% of the threshold) before it can qualify again. */
export function coolBelow(qualifiedAt: number): number {
  return Math.floor(qualifiedAt * 0.8);
}

export interface LeadScoreDTO {
  contact_id: string;
  contact_name: string | null;
  contact_email: string | null;
  score: number;
  fit_score: number;
  activity_score: number;
  band: ScoreBand;
  breakdown: ScorePart[];
  qualified_at: string | null;
  owner_user_id: string | null;
  computed_at: string;
}

/* ---------- commissions ---------- */

export const PLAN_KINDS = ["percent", "tiered"] as const;
export const BASES = ["net", "gross"] as const;
export const TIER_PERIODS = ["month", "quarter", "year"] as const;
export type TierPeriod = (typeof TIER_PERIODS)[number];

export const TierSchema = z.object({ from_minor: z.number().int().min(0).max(MAX_VALUE_MINOR), rate_bp: z.number().int().min(0).max(10_000) }).strict();
export type Tier = z.infer<typeof TierSchema>;

export const CommissionPlanSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: z.enum(PLAN_KINDS),
    basis: z.enum(BASES).default("net"),
    rate_bp: z.number().int().min(0).max(10_000).default(0),
    tiers: z.array(TierSchema).max(10).default([]),
    tier_period: z.enum(TIER_PERIODS).default("month"),
    currency: Currency.nullable().default(null),
  })
  .strict()
  .superRefine((p, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (p.kind === "percent" && p.rate_bp <= 0) fail("Enter a rate above zero");
    if (p.kind === "tiered") {
      if (!p.currency) fail("A tiered plan needs a currency");
      if (p.tiers.length === 0 || p.tiers[0].from_minor !== 0) fail("The first tier starts at zero");
      for (let i = 1; i < p.tiers.length; i++) if (p.tiers[i].from_minor <= p.tiers[i - 1].from_minor) fail("Each tier starts above the one before it");
    }
  });
export type CommissionPlanInput = z.infer<typeof CommissionPlanSchema>;
export interface CommissionPlanDTO extends CommissionPlanInput {
  id: string;
  active: boolean;
  members: Array<{ id: string; member_user_id: string; starts_on: string; ends_on: string | null }>;
  created_at: string;
}

export const AssignmentSchema = z.object({ member_user_id: Id, starts_on: Ymd, ends_on: Ymd.nullable().default(null) }).strict().refine((a) => !a.ends_on || a.ends_on >= a.starts_on, "The end date is before the start date");

export function tierPeriodKey(periodKey: string, period: TierPeriod): string {
  const [y, m] = periodKey.split("-");
  if (period === "year") return y;
  if (period === "quarter") return `${y}-Q${Math.ceil(Number(m) / 3)}`;
  return periodKey;
}

/** Commission on `base` when `already` of the period's sales came before it: each slice pays its own tier's rate. */
export function marginalCommission(tiers: ReadonlyArray<Tier>, already: number, base: number): number {
  let sum = 0;
  for (let i = 0; i < tiers.length; i++) {
    const lo = Math.max(tiers[i].from_minor, already);
    const hi = Math.min(tiers[i + 1]?.from_minor ?? Number.POSITIVE_INFINITY, already + base);
    if (hi > lo) sum += (hi - lo) * tiers[i].rate_bp;
  }
  return Math.round(sum / 10_000);
}

export interface EntryForCalc {
  id: string;
  kind: "earn" | "clawback";
  ref_entry_id: string | null;
  plan_id: string;
  base_minor: number;
  period_key: string;
  earned_at: string;
  /** Set once the entry sits on an approved statement. */
  amount_minor: number | null;
}

export type PlanForCalc = Pick<CommissionPlanInput, "kind" | "rate_bp" | "tiers" | "tier_period">;

/**
 * Amount per entry for one person and currency. Approved entries keep their
 * amount. Sales count toward tiers in the order they were earned; a clawback
 * returns the same share of commission as the share of the sale refunded.
 */
export function entryAmounts(entries: ReadonlyArray<EntryForCalc>, plans: ReadonlyMap<string, PlanForCalc>): Map<string, number> {
  const out = new Map<string, number>();
  const earned = entries.filter((e) => e.kind === "earn").sort((a, b) => a.earned_at.localeCompare(b.earned_at) || a.id.localeCompare(b.id));
  const running = new Map<string, number>();
  for (const e of earned) {
    const plan = plans.get(e.plan_id);
    let amount = 0;
    if (plan) {
      if (plan.kind === "percent") amount = Math.round((e.base_minor * plan.rate_bp) / 10_000);
      else {
        const key = `${e.plan_id}|${tierPeriodKey(e.period_key, plan.tier_period)}`;
        const already = running.get(key) ?? 0;
        amount = marginalCommission(plan.tiers, already, e.base_minor);
        running.set(key, already + e.base_minor);
      }
    }
    out.set(e.id, e.amount_minor ?? amount);
  }
  // Several refunds of one sale never take back more than it paid.
  const taken = new Map<string, number>();
  const base = new Map(earned.map((e) => [e.id, e.base_minor]));
  const claws = entries.filter((e) => e.kind === "clawback").sort((a, b) => a.earned_at.localeCompare(b.earned_at) || a.id.localeCompare(b.id));
  const clawBase = new Map<string, number>();
  for (const c of claws) {
    const ref = c.ref_entry_id ?? "";
    const sale = base.get(ref) ?? 0;
    const paid = out.get(ref) ?? 0;
    const cum = (clawBase.get(ref) ?? 0) + Math.abs(c.base_minor);
    clawBase.set(ref, cum);
    const target = sale > 0 ? Math.round((paid * Math.min(cum, sale)) / sale) : 0;
    const before = taken.get(ref) ?? 0;
    const amount = c.amount_minor ?? -Math.max(0, target - before);
    taken.set(ref, before + Math.abs(amount));
    out.set(c.id, amount === 0 ? 0 : amount);
  }
  return out;
}

export interface StatementLine {
  entry_id: string;
  kind: "earn" | "clawback";
  invoice_id: string;
  invoice_number: string | null;
  deal_id: string | null;
  deal_title: string | null;
  plan_name: string | null;
  base_minor: number;
  amount_minor: number;
  earned_at: string;
}

export interface StatementDTO {
  /** null = not approved yet (worked out live). */
  id: string | null;
  member_user_id: string;
  period_key: string;
  currency: string;
  total_minor: number;
  entry_count: number;
  status: "open" | "approved" | "paid";
  approved_at: string | null;
  approved_by: string | null;
  paid_at: string | null;
  payment_ref: string | null;
  lines?: StatementLine[];
}

/* ---------- missed calls ---------- */

export const HourSchema = z
  .object({ weekday: z.number().int().min(0).max(6), start_minute: z.number().int().min(0).max(1439), end_minute: z.number().int().min(1).max(1440) })
  .strict()
  .refine((h) => h.end_minute > h.start_minute, "Closing time is before opening time");

export const MissedCallSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    open_message: z.string().trim().max(320).default(""),
    closed_message: z.string().trim().max(320).default(""),
    /** Empty = use the main calendar's hours. */
    hours: z.array(HourSchema).max(28).default([]),
  })
  .strict();
export type MissedCallSettings = z.infer<typeof MissedCallSettingsSchema>;

export const DEFAULT_OPEN_MESSAGE = "Hi, this is {business}. Sorry we missed your call. How can we help? Reply here. Reply STOP to opt out.";
export const DEFAULT_CLOSED_MESSAGE = "Hi, this is {business}. Sorry we missed your call. We are closed right now and will get back to you when we open. Reply here with how we can help. Reply STOP to opt out.";

export const MISSED_CALL_WINDOW_HOURS = 12;

/** Full international numbers only: withheld, short and malformed callers cannot be texted. */
export function textableNumber(raw: string): string | null {
  const n = raw.trim().replace(/[\s().-]/g, "");
  if (!/^\+[1-9]\d{7,14}$/.test(n)) return null;
  // Networks use these for withheld callers (ANONYMOUS, UNKNOWN, RESTRICTED, BLOCKED on a keypad).
  if (["+266696687", "+86282452253", "+7378742833", "+2562533", "+464"].includes(n)) return null;
  return n;
}

export type MissedVerdict = "missed" | "helped" | "waiting";

/** What a status callback means. Completed without help counts as hanging up early. */
export function missedVerdict(status: string, helped: boolean): MissedVerdict {
  const s = status.trim().toLowerCase();
  if (s === "no-answer" || s === "busy" || s === "failed" || s === "canceled") return helped ? "helped" : "missed";
  if (s === "completed") return helped ? "helped" : "missed";
  return "waiting";
}

export function isOpenAt(hours: ReadonlyArray<{ weekday: number; start_minute: number; end_minute: number }>, weekday: number, minute: number): boolean {
  return hours.some((h) => h.weekday === weekday && minute >= h.start_minute && minute < h.end_minute);
}

const STOP_WORDS = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|optout|opt out|revoke|arret|alto|baja|parar|stopp)\s*[.!]?\s*$/i;
const START_WORDS = /^\s*(start|unstop|yes)\s*[.!]?\s*$/i;

/** True when the caller's latest keyword in the text thread was an opt out. */
export function optedOutInThread(turns: ReadonlyArray<{ role: string; content: string }>): boolean {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role !== "user") continue;
    if (STOP_WORDS.test(turns[i].content)) return true;
    if (START_WORDS.test(turns[i].content)) return false;
  }
  return false;
}

/* ---------- money text ---------- */

/** "1250.5" → minor units of that currency; null when it is not a positive amount. */
export function parseAmount(text: string, currency: string): number | null {
  const n = Number(text.replace(/[,\s]/g, ""));
  if (!text.trim() || !Number.isFinite(n) || n < 0) return null;
  const minor = Math.round(n * 10 ** minorDigitsFor(currency));
  return minor <= MAX_VALUE_MINOR ? minor : null;
}

export function amountText(minor: number, currency: string): string {
  const d = minorDigitsFor(currency);
  return (minor / 10 ** d).toFixed(d);
}
