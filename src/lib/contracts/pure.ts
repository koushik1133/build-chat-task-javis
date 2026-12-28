import { z } from "zod";
import {
  CONTRACT_TYPES,
  OBLIGATION_KINDS,
  type ApprovalRuleDTO,
  type ContractStatus,
  type ContractType,
} from "./types";

/**
 * Pure contract logic (client-safe, no DB): calendar-date math for terms,
 * renewals and notice deadlines, the status machine, approval-rule selection,
 * clause assembly, redline summaries and validation of AI extraction output.
 *
 * Dates are calendar days as `YYYY-MM-DD` strings and all math is done in UTC
 * so a contract's dates never drift with the server's time zone.
 */

/* ─── calendar dates ───────────────────────────────────────────────────── */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

function parts(s: string): [number, number, number] {
  const m = DATE_RE.exec(s);
  if (!m) throw new Error(`Invalid date "${s}" (expected YYYY-MM-DD)`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 1-based month. */
export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function isMonthEnd(date: string): boolean {
  const [y, m, d] = parts(date);
  return d === daysInMonth(y, m);
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = parts(date);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Add calendar months, clamping the day to the target month's length (Jan 31 + 1 → Feb 28/29). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = parts(date);
  const idx = y * 12 + (m - 1) + n;
  const ty = Math.floor(idx / 12);
  const tm = (idx % 12 + 12) % 12 + 1;
  return fmt(ty, tm, Math.min(d, daysInMonth(ty, tm)));
}

/**
 * End-of-month-sticky month addition: a date that is the last day of its month
 * maps to the last day of the target month (Feb 28 2027 + 12 → Feb 29 2028,
 * Apr 30 + 1 → May 31); other dates clamp like `addMonths`.
 */
export function addMonthsEom(date: string, n: number): string {
  if (!isMonthEnd(date)) return addMonths(date, n);
  const shifted = addMonths(date, n);
  const [y, m] = parts(shifted);
  return fmt(y, m, daysInMonth(y, m));
}

/** Whole days from `a` to `b` (b − a). */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = parts(a);
  const [by, bm, bd] = parts(b);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Today's calendar date in UTC (or in `timeZone` when given). */
export function todayIso(now: Date = new Date(), timeZone?: string | null): string {
  if (timeZone) {
    try {
      const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
      if (isIsoDate(p)) return p;
    } catch {
      /* unknown zone: fall back to UTC */
    }
  }
  return now.toISOString().slice(0, 10);
}

/** Inclusive term end for a term of `months` starting on `start` (Jan 1 + 12 → Dec 31). */
export function termEndDate(start: string, months: number): string {
  if (!Number.isInteger(months) || months < 1) throw new Error("Term must be at least one month");
  return addDays(addMonths(start, months), -1);
}

/** Next term after `currentEnd`: starts the following day, ends `months` later (end-of-month sticky). */
export function renewalTerm(currentEnd: string, months: number): { start_date: string; end_date: string } {
  if (!Number.isInteger(months) || months < 1) throw new Error("Renewal term must be at least one month");
  return { start_date: addDays(currentEnd, 1), end_date: addMonthsEom(currentEnd, months) };
}

/** Last day on which notice of non-renewal / termination can be given. */
export function noticeDeadline(endDate: string | null, noticeDays: number | null): string | null {
  if (!endDate || noticeDays === null || noticeDays === undefined || noticeDays < 0) return null;
  return addDays(endDate, -noticeDays);
}

/** A reminder for `due` fires from `due − leadDays` onwards (late reminders still fire once). */
export function reminderWindowOpen(due: string, today: string, leadDays: number): boolean {
  return compareDates(today, addDays(due, -Math.max(0, leadDays))) >= 0;
}

/* ─── status machine ───────────────────────────────────────────────────── */

export const TRANSITIONS: Readonly<Record<ContractStatus, readonly ContractStatus[]>> = {
  draft: ["in_review", "approved"],
  in_review: ["approved", "draft"],
  approved: ["sent", "draft"],
  sent: ["signed", "draft"],
  signed: ["active", "terminated"],
  active: ["expired", "terminated", "renewed", "active"],
  renewed: ["active", "expired", "terminated"],
  expired: ["renewed", "active"],
  terminated: [],
};

export function canTransition(from: ContractStatus, to: ContractStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export class ContractError extends Error {
  constructor(message: string, public readonly status: 400 | 403 | 404 | 409 | 415 | 422 | 502 = 400, public readonly code = "bad_request") {
    super(message);
    this.name = "ContractError";
  }
}

export function assertTransition(from: ContractStatus, to: ContractStatus): void {
  if (!canTransition(from, to)) throw new ContractError(`A ${from.replace("_", " ")} contract cannot become ${to.replace("_", " ")}`, 409, "invalid_transition");
}

/** Statuses in which the body/terms may still be edited. */
export const EDITABLE_STATUSES: readonly ContractStatus[] = ["draft", "in_review", "approved"];
/** Statuses counted as "in force" for renewals and the portal. */
export const LIVE_STATUSES: readonly ContractStatus[] = ["signed", "active", "renewed"];

/**
 * Status a contract should have once fully signed (or on renewal), given its
 * start date: active when the term has started, otherwise it waits.
 */
export function inForceStatus(startDate: string | null, today: string, waiting: "signed" | "renewed"): ContractStatus {
  if (!startDate || compareDates(startDate, today) <= 0) return "active";
  return waiting;
}

/* ─── approval rules ───────────────────────────────────────────────────── */

export interface RuleSubject {
  contract_type: ContractType;
  value_minor: number;
  currency: string;
}

export function ruleMatches(rule: Pick<ApprovalRuleDTO, "active" | "contract_types" | "min_value_minor" | "max_value_minor" | "currency">, s: RuleSubject): boolean {
  if (!rule.active) return false;
  if (rule.contract_types.length > 0 && !rule.contract_types.includes(s.contract_type)) return false;
  if (rule.currency && rule.currency.toUpperCase() !== s.currency.toUpperCase()) return false;
  if (rule.min_value_minor !== null && s.value_minor < rule.min_value_minor) return false;
  if (rule.max_value_minor !== null && s.value_minor > rule.max_value_minor) return false;
  return true;
}

/**
 * The single rule that governs a contract: the matching active rule with the
 * lowest priority number; ties go to the more specific rule (type-restricted,
 * then higher minimum value), then the older rule. Null = no approval needed.
 */
export function selectApprovalRule<R extends Pick<ApprovalRuleDTO, "id" | "priority" | "active" | "contract_types" | "min_value_minor" | "max_value_minor" | "currency" | "created_at">>(rules: R[], s: RuleSubject): R | null {
  const matching = rules.filter((r) => ruleMatches(r, s));
  matching.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const at = a.contract_types.length > 0 ? 0 : 1;
    const bt = b.contract_types.length > 0 ? 0 : 1;
    if (at !== bt) return at - bt;
    const amin = a.min_value_minor ?? -1;
    const bmin = b.min_value_minor ?? -1;
    if (amin !== bmin) return bmin - amin;
    return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1;
  });
  return matching[0] ?? null;
}

/* ─── clause assembly ──────────────────────────────────────────────────── */

export interface AssemblyClause {
  title: string;
  body_md: string;
}

/** Preamble, then each clause as a numbered `##` section. Merge fields are left for renderMerge. */
export function assembleContractBody(title: string, intro: string, clauses: AssemblyClause[]): string {
  const out: string[] = [`# ${title.trim() || "Agreement"}`];
  if (intro.trim()) out.push(intro.trim());
  clauses.forEach((c, i) => {
    out.push(`## ${i + 1}. ${c.title.trim()}`);
    out.push(c.body_md.trim());
  });
  return out.join("\n\n") + "\n";
}

/* ─── redline summary ──────────────────────────────────────────────────── */

function paragraphs(md: string): string[] {
  return md
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** Longest-common-subsequence length over paragraph arrays (bounded for safety). */
function lcs(a: string[], b: string[]): number {
  const n = Math.min(a.length, 600);
  const m = Math.min(b.length, 600);
  let prev = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    const cur = new Array<number>(m + 1).fill(0);
    for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[m];
}

export interface RedlineTerms {
  start_date?: string | null;
  end_date?: string | null;
  value_minor?: number | null;
}

/** Plain-language summary of what changed between two versions. */
export function redlineSummary(prevBody: string | null, nextBody: string, prevTerms: RedlineTerms = {}, nextTerms: RedlineTerms = {}): string {
  const notes: string[] = [];
  if (prevBody === null) {
    notes.push("Initial version");
  } else {
    const a = paragraphs(prevBody);
    const b = paragraphs(nextBody);
    const common = lcs(a, b);
    const removed = a.length - common;
    const added = b.length - common;
    if (added === 0 && removed === 0) notes.push("Text unchanged");
    else {
      if (added) notes.push(`${added} paragraph${added === 1 ? "" : "s"} added or changed`);
      if (removed) notes.push(`${removed} paragraph${removed === 1 ? "" : "s"} removed or replaced`);
    }
  }
  if (prevBody !== null) {
    if ((prevTerms.start_date ?? null) !== (nextTerms.start_date ?? null) || (prevTerms.end_date ?? null) !== (nextTerms.end_date ?? null)) {
      notes.push(`term ${prevTerms.start_date ?? "?"} – ${prevTerms.end_date ?? "?"} → ${nextTerms.start_date ?? "?"} – ${nextTerms.end_date ?? "?"}`);
    }
    if ((prevTerms.value_minor ?? null) !== (nextTerms.value_minor ?? null)) notes.push(`value ${prevTerms.value_minor ?? 0} → ${nextTerms.value_minor ?? 0} (minor units)`);
  }
  return notes.join("; ");
}

/* ─── AI extraction output ─────────────────────────────────────────────── */

const ShortText = z.string().trim().min(1).max(500);
const IsoDate = z.string().refine(isIsoDate, "YYYY-MM-DD date expected");

/** Per-field validators: invalid fields are dropped (and reported), never guessed. */
const FIELD_SCHEMAS = {
  title: z.string().trim().min(1).max(200),
  contract_type: z.enum(CONTRACT_TYPES),
  counterparty_name: z.string().trim().min(1).max(200),
  value_minor: z.number().int().min(0).max(1_000_000_000_000),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  start_date: IsoDate,
  end_date: IsoDate,
  auto_renew: z.boolean(),
  renewal_term_months: z.number().int().min(1).max(120),
  notice_period_days: z.number().int().min(0).max(730),
  governing_law: z.string().trim().min(1).max(120),
  payment_terms: ShortText,
} as const;

export type ExtractedField = keyof typeof FIELD_SCHEMAS;
export const EXTRACTED_FIELDS = Object.keys(FIELD_SCHEMAS) as ExtractedField[];

export const ExtractedObligationSchema = z
  .object({
    kind: z.enum(OBLIGATION_KINDS),
    title: z.string().trim().min(1).max(200),
    detail: z.string().trim().max(1000).nullable().optional(),
    due_date: IsoDate.nullable().optional(),
  })
  .strip();

export const ExtractedClauseSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    category: z.string().trim().max(60).nullable().optional(),
    excerpt: z.string().trim().min(1).max(2000),
  })
  .strip();

export interface ExtractedTerms {
  fields: Partial<{ [K in ExtractedField]: z.infer<(typeof FIELD_SCHEMAS)[K]> }>;
  obligations: z.infer<typeof ExtractedObligationSchema>[];
  clauses: z.infer<typeof ExtractedClauseSchema>[];
  /** Field names (or `obligations[i]`) the model returned but that failed validation. */
  dropped: string[];
  /** Always true: these are suggestions for a human to confirm, never applied automatically. */
  requires_confirmation: true;
}

/**
 * Validate a model's JSON object into suggestions. Unknown keys are ignored,
 * invalid values dropped, list sizes capped. Returns null when the payload is
 * not an object at all.
 */
export function validateExtraction(raw: unknown): ExtractedTerms | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const src = obj.fields && typeof obj.fields === "object" && !Array.isArray(obj.fields) ? (obj.fields as Record<string, unknown>) : obj;
  const fields: ExtractedTerms["fields"] = {};
  const dropped: string[] = [];
  for (const key of EXTRACTED_FIELDS) {
    const v = src[key];
    if (v === undefined || v === null || v === "") continue;
    const parsed = FIELD_SCHEMAS[key].safeParse(v);
    if (parsed.success) (fields as Record<string, unknown>)[key] = parsed.data;
    else dropped.push(key);
  }
  if (fields.start_date && fields.end_date && compareDates(fields.end_date, fields.start_date) < 0) {
    delete fields.end_date;
    dropped.push("end_date");
  }
  const obligations: ExtractedTerms["obligations"] = [];
  if (Array.isArray(obj.obligations)) {
    obj.obligations.slice(0, 30).forEach((o, i) => {
      const p = ExtractedObligationSchema.safeParse(o);
      if (p.success) obligations.push(p.data);
      else dropped.push(`obligations[${i}]`);
    });
  }
  const clauses: ExtractedTerms["clauses"] = [];
  if (Array.isArray(obj.clauses)) {
    obj.clauses.slice(0, 40).forEach((c, i) => {
      const p = ExtractedClauseSchema.safeParse(c);
      if (p.success) clauses.push(p.data);
      else dropped.push(`clauses[${i}]`);
    });
  }
  return { fields, obligations, clauses, dropped, requires_confirmation: true };
}

/* ─── risk flags ───────────────────────────────────────────────────────── */

export const RISK_SEVERITIES = ["low", "medium", "high"] as const;
export type RiskSeverity = (typeof RISK_SEVERITIES)[number];

export const RiskFlagSchema = z
  .object({
    clause: z.string().trim().min(1).max(200),
    severity: z.enum(RISK_SEVERITIES),
    issue: z.string().trim().min(1).max(1000),
    suggested_fallback: z.string().trim().max(2000).nullable().optional(),
  })
  .strip();
export type RiskFlag = z.infer<typeof RiskFlagSchema> & { source: "library" | "ai" };

export function validateRiskFlags(raw: unknown): RiskFlag[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { flags?: unknown }).flags) ? (raw as { flags: unknown[] }).flags : [];
  const out: RiskFlag[] = [];
  for (const item of list.slice(0, 40)) {
    const p = RiskFlagSchema.safeParse(item);
    if (p.success) out.push({ ...p.data, source: "ai" });
  }
  return out;
}

/** Deterministic check: approved library clauses whose title never appears in the contract body. */
export function missingLibraryClauses(body: string, library: Array<{ title: string; approved: boolean; category: string }>): RiskFlag[] {
  const hay = body.toLowerCase();
  return library
    .filter((c) => c.approved && !hay.includes(c.title.trim().toLowerCase()))
    .map((c) => ({ clause: c.title, severity: "low" as const, issue: `No "${c.title}" clause (${c.category}) found; the clause library has an approved standard wording.`, suggested_fallback: null, source: "library" as const }));
}

/** Markdown note appended to a contract's notes when risk flags are saved. */
export function riskNotes(flags: RiskFlag[], when: Date = new Date()): string {
  if (flags.length === 0) return `Risk review ${when.toISOString().slice(0, 10)}: no issues flagged.`;
  const lines = flags.map((f) => `- [${f.severity}] ${f.clause}: ${f.issue}${f.suggested_fallback ? ` Suggested fallback: ${f.suggested_fallback}` : ""}`);
  return [`Risk review ${when.toISOString().slice(0, 10)} (draft, needs legal review):`, ...lines].join("\n");
}

/* ─── misc ─────────────────────────────────────────────────────────────── */

export function normaliseTags(tags: readonly string[] | null | undefined): string[] {
  const seen = new Set<string>();
  for (const t of tags ?? []) {
    const v = t.trim().toLowerCase().replace(/\s+/g, "-").slice(0, 40);
    if (v) seen.add(v);
  }
  return [...seen].slice(0, 20);
}

export function parseJsonArray<T = unknown>(raw: string | null | undefined, guard: (v: unknown) => v is T): T[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(guard) : [];
  } catch {
    return [];
  }
}

export const isString = (v: unknown): v is string => typeof v === "string";
