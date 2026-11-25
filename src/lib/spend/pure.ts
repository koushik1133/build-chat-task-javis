import { minorDigitsFor, minorWithCode, rescaleMinor } from "@/lib/money/minor";
import {
  MILEAGE_CATEGORY,
  PER_DIEM_CATEGORY,
  type ApprovalStage,
  type ItemKind,
  type ItemStatus,
  type PolicyConfig,
  type ReceiptSuggestion,
  type Violation,
} from "./types";

/**
 * Employee spend — pure engine (client-safe, no DB): policy evaluation,
 * mileage / per diem math, FX application, approval routing + escalation,
 * duplicate keys, claim totals, card-statement parsing and matching, and the
 * receipt-text heuristics behind OCR-lite.
 */

/* ─────────────────────────────── dates ─────────────────────────────── */

/** Strict YYYY-MM-DD that is a real calendar date. */
export function isRealYmd(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isWeekend(ymd: string): boolean {
  const day = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

export function monthOf(ymd: string): string {
  return ymd.slice(0, 7);
}

/* ─────────────────────────────── money math ─────────────────────────────── */

/** Round half away from zero, tolerant of binary float noise (2.675 → 3 when meant). */
export function roundMinor(n: number): number {
  const r = Math.round(Math.abs(n) * 1e6) / 1e6;
  return Math.sign(n) * Math.floor(r + 0.5);
}

/** Mileage: distance × rate (minor units per km/mi, decimals allowed); round trips double the distance. */
export function mileageAmount(distance: number, ratePerUnit: number, roundTrip = false): number {
  if (!(distance > 0) || !(ratePerUnit >= 0)) return 0;
  const d = Math.round(distance * 100) / 100;
  return roundMinor(d * (roundTrip ? 2 : 1) * ratePerUnit);
}

/**
 * Per diem: `days` × daily rate. With `travelDays`, a trip of two or more days
 * pays its first and last day at `travelDayPct`%. Fractional days (0.5) are paid pro rata.
 */
export function perDiemAmount(dailyMinor: number, days: number, travelDays = false, travelDayPct = 75): number {
  if (!(days > 0) || !(dailyMinor > 0)) return 0;
  if (travelDays && days >= 2) return roundMinor((days - 2) * dailyMinor + 2 * dailyMinor * (travelDayPct / 100));
  return roundMinor(days * dailyMinor);
}

/** Daily rate for a destination (case-insensitive exact, then prefix match), else the policy default. */
export function perDiemRate(policy: Pick<PolicyConfig, "per_diem">, destination: string): number {
  const want = destination.trim().toLowerCase();
  const rates = policy.per_diem.rates;
  const exact = rates.find((r) => r.destination.trim().toLowerCase() === want);
  if (exact) return exact.daily_minor;
  const prefix = rates.find((r) => want.startsWith(r.destination.trim().toLowerCase()) || r.destination.trim().toLowerCase().startsWith(want));
  return prefix ? prefix.daily_minor : policy.per_diem.default_daily_minor;
}

export function mileageRate(policy: Pick<PolicyConfig, "mileage">, vehicle: string): number | null {
  const rates = policy.mileage.rates as Partial<Record<string, number>>;
  const r = rates[vehicle];
  return typeof r === "number" && r >= 0 ? r : null;
}

/**
 * Convert a receipt amount into the claim currency. `factor` is the org FX
 * multiplier between major units (1 from = factor to) or null when no rate exists; a manual rate
 * wins when supplied. Amounts are in each currency's own minor units. Returns null when the currencies differ and there is no rate.
 */
export function convertAmount(
  amountMinor: number,
  from: string,
  to: string,
  factor: number | null,
  manualRate?: string | null
): { amount_minor: number; fx_rate: string | null } | null {
  if (from.toUpperCase() === to.toUpperCase()) return { amount_minor: amountMinor, fx_rate: null };
  const rate = manualRate ? Number(manualRate) : factor;
  if (rate === null || rate === undefined || !Number.isFinite(rate) || rate <= 0) return null;
  return { amount_minor: roundMinor(amountMinor * rate * 10 ** (minorDigitsFor(to) - minorDigitsFor(from))), fx_rate: manualRate ? manualRate : formatRate(rate) };
}

export function formatRate(rate: number): string {
  return rate.toFixed(10).replace(/\.?0+$/, "");
}

/** "12.34", "1,234.5", "(12.00)", "$12" → minor units of `currency` (absolute); null when not a number. */
export function parseAmountToMinor(raw: string, currency = "USD"): number | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  let cleaned = s.replace(/[()\s]/g, "").replace(/[^\d.,-]/g, "").replace(/-/g, "");
  // "1.234,56" (comma decimal) vs "1,234.56"
  if (/,\d{1,2}$/.test(cleaned) && cleaned.includes(".")) cleaned = cleaned.replace(/\./g, "").replace(",", ".");
  else if (/^\d+,\d{1,2}$/.test(cleaned)) cleaned = cleaned.replace(",", ".");
  else cleaned = cleaned.replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Math.round(Number(cleaned) * 10 ** minorDigitsFor(currency));
  return Number.isFinite(n) ? n : null;
}

/* ─────────────────────────────── duplicates ─────────────────────────────── */

export function normalizeMerchant(m: string | null | undefined): string {
  return String(m ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/** Same merchant + amount + currency + date (across all staff) = possible duplicate. Null for computed lines. */
export function dupKey(kind: ItemKind, merchant: string | null | undefined, amountMinor: number, currency: string, ymd: string): string | null {
  if (kind !== "expense") return null;
  const m = normalizeMerchant(merchant);
  if (!m) return null;
  return `${m}|${amountMinor}|${currency.toUpperCase()}|${ymd}`;
}

/* ─────────────────────────────── policy engine ─────────────────────────────── */

export interface EngineItem {
  id: string;
  kind: ItemKind;
  category: string;
  spent_on: string;
  amount_minor: number;
  receipt_attachment_id: string | null;
  dup_key: string | null;
  status: ItemStatus;
}

export interface EngineHistory {
  /** Same claimant's other non-rejected items in the months this claim touches (other claims only). */
  otherItems: Array<Pick<EngineItem, "category" | "spent_on" | "amount_minor">>;
  /** dup_keys that also exist on other non-rejected items in the org (any staff). */
  duplicateKeys: ReadonlySet<string>;
}

const money = minorWithCode;

/**
 * Evaluate every live item of a claim against the policy. Returns violations
 * keyed by item id (items without findings map to []). Rejected items are
 * ignored and do not count towards limits.
 */
export function evaluateClaim(policy: PolicyConfig, items: readonly EngineItem[], history: EngineHistory = { otherItems: [], duplicateKeys: new Set() }): Map<string, Violation[]> {
  const out = new Map<string, Violation[]>();
  const live = items.filter((i) => i.status !== "rejected");
  for (const i of items) out.set(i.id, []);
  const add = (id: string, v: Violation) => {
    const list = out.get(id) ?? [];
    if (!list.some((x) => x.code === v.code)) list.push(v);
    out.set(id, list);
  };
  const cur = policy.currency;
  const rules = new Map(policy.categories.map((c) => [c.key, c]));

  // Category sums for limits (this claim + same claimant's history).
  const byClaimCat = new Map<string, number>();
  const byDay = new Map<string, number>();
  const byMonth = new Map<string, number>();
  for (const i of live) {
    byClaimCat.set(i.category, (byClaimCat.get(i.category) ?? 0) + i.amount_minor);
    byDay.set(`${i.category}|${i.spent_on}`, (byDay.get(`${i.category}|${i.spent_on}`) ?? 0) + i.amount_minor);
    byMonth.set(`${i.category}|${monthOf(i.spent_on)}`, (byMonth.get(`${i.category}|${monthOf(i.spent_on)}`) ?? 0) + i.amount_minor);
  }
  for (const h of history.otherItems) {
    const dk = `${h.category}|${h.spent_on}`;
    const mk = `${h.category}|${monthOf(h.spent_on)}`;
    if (byDay.has(dk)) byDay.set(dk, (byDay.get(dk) ?? 0) + h.amount_minor);
    if (byMonth.has(mk)) byMonth.set(mk, (byMonth.get(mk) ?? 0) + h.amount_minor);
  }
  const keyCount = new Map<string, number>();
  for (const i of live) if (i.dup_key) keyCount.set(i.dup_key, (keyCount.get(i.dup_key) ?? 0) + 1);

  for (const i of live) {
    const rule = rules.get(i.category);
    if (!rule) {
      add(i.id, { code: "disallowed_category", severity: "block", message: `Category "${i.category}" is not allowed by the expense policy.` });
    } else {
      const claimSum = byClaimCat.get(i.category) ?? 0;
      if (rule.per_claim_limit_minor != null && claimSum > rule.per_claim_limit_minor) {
        add(i.id, { code: "over_limit_claim", severity: "warn", message: `${rule.label}: ${money(claimSum, cur)} on this claim is over the ${money(rule.per_claim_limit_minor, cur)} per-claim limit.` });
      }
      const daySum = byDay.get(`${i.category}|${i.spent_on}`) ?? 0;
      if (rule.per_day_limit_minor != null && daySum > rule.per_day_limit_minor) {
        add(i.id, { code: "over_limit_day", severity: "warn", message: `${rule.label}: ${money(daySum, cur)} on ${i.spent_on} is over the ${money(rule.per_day_limit_minor, cur)} daily limit.` });
      }
      const monthSum = byMonth.get(`${i.category}|${monthOf(i.spent_on)}`) ?? 0;
      if (rule.per_month_limit_minor != null && monthSum > rule.per_month_limit_minor) {
        add(i.id, { code: "over_limit_month", severity: "warn", message: `${rule.label}: ${money(monthSum, cur)} in ${monthOf(i.spent_on)} is over the ${money(rule.per_month_limit_minor, cur)} monthly limit.` });
      }
    }
    if (i.kind === "expense" && !i.receipt_attachment_id) {
      const threshold = rule?.receipt_required_above_minor ?? policy.receipt_required_above_minor;
      if (i.amount_minor > threshold) add(i.id, { code: "missing_receipt", severity: "warn", message: `A receipt is required above ${money(threshold, cur)}.` });
    }
    if (policy.flag_weekend && isRealYmd(i.spent_on) && isWeekend(i.spent_on) && i.category !== PER_DIEM_CATEGORY && i.category !== MILEAGE_CATEGORY) {
      add(i.id, { code: "weekend", severity: "warn", message: `Spent on a weekend (${i.spent_on}).` });
    }
    if (i.dup_key && ((keyCount.get(i.dup_key) ?? 0) > 1 || history.duplicateKeys.has(i.dup_key))) {
      add(i.id, { code: "duplicate", severity: "warn", message: "Same merchant, amount and date as another expense — possible duplicate." });
    }
  }
  return out;
}

export function hasBlocking(violations: Iterable<Violation[]>): boolean {
  for (const list of violations) if (list.some((v) => v.severity === "block")) return true;
  return false;
}

/* ─────────────────────────────── totals ─────────────────────────────── */

export interface TotalsItem {
  amount_minor: number;
  tax_minor: number;
  status: ItemStatus;
  paid_by: "personal" | "company_card";
  violations?: readonly Violation[];
}

export interface ClaimTotals {
  total_minor: number;
  approved_minor: number;
  rejected_minor: number;
  reimbursable_minor: number;
  tax_minor: number;
  item_count: number;
  flag_count: number;
}

/**
 * Claim totals. `total` counts every non-rejected item, `approved` the items
 * still standing after decisions (pending + approved), `reimbursable` only the
 * personally paid ones (company-card lines are already paid).
 */
export function claimTotals(items: readonly TotalsItem[]): ClaimTotals {
  const t: ClaimTotals = { total_minor: 0, approved_minor: 0, rejected_minor: 0, reimbursable_minor: 0, tax_minor: 0, item_count: items.length, flag_count: 0 };
  for (const i of items) {
    if ((i.violations?.length ?? 0) > 0 && i.status !== "rejected") t.flag_count++;
    if (i.status === "rejected") {
      t.rejected_minor += i.amount_minor;
      continue;
    }
    t.total_minor += i.amount_minor;
    t.approved_minor += i.amount_minor;
    t.tax_minor += i.tax_minor;
    if (i.paid_by === "personal") t.reimbursable_minor += i.amount_minor;
  }
  return t;
}

/* ─────────────────────────────── approval routing ─────────────────────────────── */

export interface ApprovalStep {
  stage: ApprovalStage;
  level: number;
  /** Who may decide this step. Empty = anyone who may edit billing (owner/admin/manager by default). */
  approvers: string[];
}

function stepOrder(s: Pick<ApprovalStep, "stage" | "level">): number {
  return s.stage === "manager" ? 0 : s.stage === "escalation" ? s.level : 1000;
}

/**
 * The approval chain for a claim: the line manager (or the configured
 * approvers when the claimant has no manager with a login), then one
 * escalation step per threshold the amount exceeds (ascending), then finance
 * when the policy asks for a final approval. The claimant never appears as
 * their own approver.
 */
export function approvalChain(policy: PolicyConfig, input: { amount_minor: number; managerUserIds: readonly string[]; claimantUserId: string | null }): ApprovalStep[] {
  const notSelf = (ids: readonly string[]) => [...new Set(ids)].filter((id) => id && id !== input.claimantUserId);
  const managers = notSelf(input.managerUserIds);
  const chain: ApprovalStep[] = [{ stage: "manager", level: 0, approvers: managers.length ? managers : notSelf(policy.approval.approver_user_ids) }];
  const escalations = [...policy.approval.escalations].sort((a, b) => a.above_minor - b.above_minor);
  escalations.forEach((e, idx) => {
    if (input.amount_minor > e.above_minor) chain.push({ stage: "escalation", level: idx + 1, approvers: notSelf(e.approver_user_ids) });
  });
  if (policy.approval.finance_approval) chain.push({ stage: "finance", level: 0, approvers: notSelf(policy.approval.finance_user_ids) });
  return chain;
}

/** The step after `current` in a (re)computed chain; null when the claim is fully approved. */
export function nextStep(chain: readonly ApprovalStep[], current: Pick<ApprovalStep, "stage" | "level"> | null): ApprovalStep | null {
  if (!current) return chain[0] ?? null;
  const at = stepOrder(current);
  return [...chain].sort((a, b) => stepOrder(a) - stepOrder(b)).find((s) => stepOrder(s) > at) ?? null;
}

/**
 * Time-out escalation: who takes over a step nobody decided in time. A
 * manager step falls back to the configured approvers, then to the first
 * escalation group; anything else falls back to billing editors (empty list).
 * Returns null when the fallback is the same group (nothing to do).
 */
export function timeoutFallback(policy: PolicyConfig, step: ApprovalStep, claimantUserId: string | null): string[] | null {
  const notSelf = (ids: readonly string[]) => [...new Set(ids)].filter((id) => id && id !== claimantUserId);
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const candidates: string[][] = [];
  if (step.stage === "manager") {
    candidates.push(notSelf(policy.approval.approver_user_ids));
    const first = [...policy.approval.escalations].sort((a, b) => a.above_minor - b.above_minor)[0];
    if (first) candidates.push(notSelf(first.approver_user_ids));
  }
  candidates.push([]);
  for (const c of candidates) if (!same(c, step.approvers)) return c;
  return null;
}

export interface Actor {
  userId: string;
  role: string;
  canEditBilling: boolean;
}

/** May `actor` decide a step? Never on their own claim; owner/admin may always step in. */
export function mayDecide(approvers: readonly string[], actor: Actor, claimantUserId: string | null): boolean {
  if (claimantUserId && actor.userId === claimantUserId) return false;
  if (approvers.includes(actor.userId)) return true;
  if (actor.role === "owner" || actor.role === "admin") return true;
  return approvers.length === 0 && actor.canEditBilling;
}

/* ─────────────────────────────── card statements ─────────────────────────────── */

export interface CardRow {
  posted_on: string;
  merchant: string;
  amount_minor: number;
  currency: string;
  card_last4: string | null;
  description: string | null;
}

const HEADER_ALIASES: Record<keyof Omit<CardRow, "amount_minor"> | "amount" | "debit", string[]> = {
  posted_on: ["date", "posted", "posted date", "posting date", "transaction date", "trans date", "posted_on"],
  merchant: ["merchant", "payee", "name", "merchant name", "description", "details"],
  amount: ["amount", "value", "charge", "total", "amount_minor"],
  debit: ["debit", "withdrawal", "spent"],
  currency: ["currency", "ccy", "currency code"],
  card_last4: ["card", "card number", "last4", "last 4", "card last 4", "card_last4", "account"],
  description: ["memo", "notes", "reference", "category", "description 2"],
};

function findHeader(headers: string[], aliases: string[], taken: Set<string>): string | null {
  const norm = (s: string) => s.trim().toLowerCase().replace(/[_\-]+/g, " ");
  for (const a of aliases) {
    const h = headers.find((x) => norm(x) === a && !taken.has(x));
    if (h) return h;
  }
  return null;
}

/** "2026-03-04", "03/04/2026" (dayFirst picks 4 Mar vs 3 Apr), "4 Mar 2026", "Mar 4, 2026" → YYYY-MM-DD. */
export function parseLooseDate(raw: string, dayFirst = false): string | null {
  const s = String(raw ?? "").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return ymdOf(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const [a, b] = [Number(m[1]), Number(m[2])];
    return dayFirst || a > 12 ? ymdOf(y, b, a) : ymdOf(y, a, b);
  }
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  m = /^(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/i.exec(s);
  if (m) return ymdOf(+m[3], months.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(s);
  if (m) return ymdOf(+m[3], months.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  return null;
}

function ymdOf(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12) return null;
  const v = `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isRealYmd(v) ? v : null;
}

/**
 * Map parsed CSV rows (header → value) to card transactions. Credits/refunds
 * (negative amounts or a credit column) are skipped; charges keep their
 * absolute value. Returns accepted rows plus per-row errors (1-based data row numbers).
 */
export function mapCardRows(
  rows: ReadonlyArray<Record<string, string>>,
  headers: string[],
  opts: { currency: string; dayFirst?: boolean }
): { rows: CardRow[]; errors: Array<{ row: number; error: string }>; skipped: number } {
  const taken = new Set<string>();
  const pick = (key: keyof typeof HEADER_ALIASES) => {
    const h = findHeader(headers, HEADER_ALIASES[key], taken);
    if (h) taken.add(h);
    return h;
  };
  const dateH = pick("posted_on");
  const amountH = pick("amount");
  const debitH = amountH ? null : pick("debit");
  const merchantH = pick("merchant");
  const currencyH = pick("currency");
  const cardH = pick("card_last4");
  const descH = pick("description");
  const errors: Array<{ row: number; error: string }> = [];
  if (!dateH || !(amountH || debitH) || !merchantH) {
    return { rows: [], errors: [{ row: 0, error: "CSV needs date, merchant/description and amount columns" }], skipped: 0 };
  }
  const out: CardRow[] = [];
  let skipped = 0;
  rows.forEach((r, idx) => {
    const n = idx + 1;
    const date = parseLooseDate(r[dateH] ?? "", opts.dayFirst);
    const rawAmount = (amountH ? r[amountH] : r[debitH as string]) ?? "";
    const ccy = currencyH ? String(r[currencyH] ?? "").trim().toUpperCase() : "";
    const currency = /^[A-Z]{3}$/.test(ccy) ? ccy : opts.currency.toUpperCase();
    const amount = parseAmountToMinor(rawAmount, currency);
    const merchant = String(r[merchantH] ?? "").trim().slice(0, 200);
    if (!date) return errors.push({ row: n, error: "unreadable date" });
    if (amount === null) return errors.push({ row: n, error: "unreadable amount" });
    if (!merchant) return errors.push({ row: n, error: "missing merchant" });
    if (/^\s*-|^\s*\(/.test(rawAmount) || amount === 0) {
      skipped++;
      return;
    }
    const last4 = cardH ? String(r[cardH] ?? "").replace(/\D/g, "").slice(-4) || null : null;
    out.push({ posted_on: date, merchant, amount_minor: amount, currency, card_last4: last4, description: descH ? String(r[descH] ?? "").trim().slice(0, 500) || null : null });
  });
  return { rows: out, errors, skipped };
}

export function cardDedupeKey(r: CardRow): string {
  return `${r.posted_on}|${normalizeMerchant(r.merchant)}|${r.amount_minor}|${r.currency}|${r.card_last4 ?? ""}`;
}

function tokens(s: string): Set<string> {
  return new Set(
    String(s ?? "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !/^\d+$/.test(t))
  );
}

/** 0..1 merchant similarity: normalized containment, else token overlap (statement descriptors are noisy). */
export function merchantSimilarity(a: string, b: string): number {
  const na = normalizeMerchant(a);
  const nb = normalizeMerchant(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return 0.9;
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / Math.min(ta.size, tb.size);
}

export interface MatchCandidate {
  id: string;
  spent_on: string;
  merchant: string | null;
  /** Compared in the card's currency: the original receipt amount. */
  original_amount_minor: number;
  original_currency: string;
}

/** 0..100: amount must match exactly (same currency); date within 5 days and merchant similarity add confidence. */
export function scoreCardMatch(txn: Pick<CardRow, "posted_on" | "merchant" | "amount_minor" | "currency">, item: MatchCandidate): number {
  if (txn.currency.toUpperCase() !== item.original_currency.toUpperCase()) return 0;
  if (txn.amount_minor !== item.original_amount_minor) return 0;
  const days = Math.abs(Date.parse(`${txn.posted_on}T00:00:00Z`) - Date.parse(`${item.spent_on}T00:00:00Z`)) / 86_400_000;
  if (!Number.isFinite(days) || days > 5) return 0;
  const dateScore = days === 0 ? 30 : days <= 2 ? 22 : 12;
  return Math.round(50 + dateScore + 20 * merchantSimilarity(txn.merchant, item.merchant ?? ""));
}

export const AUTO_MATCH_SCORE = 75;

/** Greedy best-first one-to-one matching above `minScore`. */
export function pickMatches<T extends Pick<CardRow, "posted_on" | "merchant" | "amount_minor" | "currency"> & { id: string }>(
  txns: readonly T[],
  items: readonly MatchCandidate[],
  minScore = AUTO_MATCH_SCORE
): Array<{ txn_id: string; item_id: string; score: number }> {
  const pairs: Array<{ txn_id: string; item_id: string; score: number }> = [];
  for (const t of txns) for (const i of items) {
    const score = scoreCardMatch(t, i);
    if (score >= minScore) pairs.push({ txn_id: t.id, item_id: i.id, score });
  }
  pairs.sort((a, b) => b.score - a.score || a.txn_id.localeCompare(b.txn_id) || a.item_id.localeCompare(b.item_id));
  const usedT = new Set<string>();
  const usedI = new Set<string>();
  const out: Array<{ txn_id: string; item_id: string; score: number }> = [];
  for (const p of pairs) {
    if (usedT.has(p.txn_id) || usedI.has(p.item_id)) continue;
    usedT.add(p.txn_id);
    usedI.add(p.item_id);
    out.push(p);
  }
  return out;
}

/* ─────────────────────────────── receipt text (OCR-lite) ─────────────────────────────── */

const SYMBOLS: Array<[RegExp, string]> = [
  [/€/, "EUR"],
  [/£/, "GBP"],
  [/₹|\bRs\.?\s/i, "INR"],
  [/¥/, "JPY"],
  [/\bA\$/, "AUD"],
  [/\bC\$/, "CAD"],
  [/\$/, "USD"],
];

const AMOUNT_RE = /(?:[$€£₹¥]\s?)?(\d{1,3}(?:[,.\s]\d{3})*(?:[.,]\d{2})|\d+[.,]\d{2})\b/g;

function amountsIn(line: string, currency: string): number[] {
  const out: number[] = [];
  for (const m of line.matchAll(AMOUNT_RE)) {
    const v = parseAmountToMinor(m[1].replace(/\s/g, ""), currency);
    if (v !== null) out.push(v);
  }
  return out;
}

/**
 * Pull merchant / date / total / tax / currency out of receipt text (PDF text
 * layer). Heuristic and deliberately conservative: anything it cannot read is
 * null, and the result is only ever a suggestion the person confirms.
 */
export function extractReceiptFields(text: string, source: ReceiptSuggestion["source"] = "pdf_text"): ReceiptSuggestion {
  const lines = String(text ?? "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 400);
  const merchant =
    lines.find((l) => /[a-z]{3,}/i.test(l) && !/receipt|invoice|tax|total|date|order|thank|www\.|http|tel|phone|@/i.test(l) && l.length <= 80)?.slice(0, 120) ?? null;

  let date: string | null = null;
  for (const l of lines) {
    const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(l);
    const dmy = /\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\b/.exec(l);
    const named = /\b(\d{1,2}\s+[a-z]{3,9}\.?,?\s+\d{4}|[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})\b/i.exec(l);
    const cand = iso?.[1] ?? dmy?.[1] ?? named?.[1];
    const parsed = cand ? parseLooseDate(cand) : null;
    if (parsed) {
      date = parsed;
      break;
    }
  }

  let currency: string | null = null;
  const joined = lines.join("\n");
  const iso = /\b(USD|EUR|GBP|INR|AUD|CAD|JPY|CHF|SGD|AED|NZD|ZAR|MXN|BRL)\b/.exec(joined);
  if (iso) currency = iso[1];
  else for (const [re, code] of SYMBOLS) if (re.test(joined)) {
    currency = code;
    break;
  }
  // Amounts are in the receipt currency's own minor units (hundredths when the currency is unknown).
  const unit = currency ?? "USD";

  let total: number | null = null;
  const totalLines = lines.filter((l) => /\b(grand\s+)?total\b|amount\s+(due|paid)|balance\s+due/i.test(l) && !/sub\s*-?\s*total/i.test(l));
  for (const l of totalLines) {
    const vals = amountsIn(l, unit);
    if (vals.length) total = Math.max(total ?? 0, ...vals);
  }
  if (total === null) {
    const all = lines.flatMap((l) => amountsIn(l, unit));
    total = all.length ? Math.max(...all) : null;
  }

  let tax: number | null = null;
  for (const l of lines) {
    if (!/\b(tax|vat|gst|hst|iva|mwst)\b/i.test(l) || /total\s+incl|incl\.?\s+tax/i.test(l)) continue;
    const vals = amountsIn(l, unit).filter((v) => total === null || v < total);
    if (vals.length) {
      tax = vals[vals.length - 1];
      break;
    }
  }

  return { source, merchant, date, total_minor: total, tax_minor: tax, currency, needs_confirmation: true };
}

/** Parse the model's JSON answer for a receipt; unknown/invalid fields become null. */
export function parseReceiptJson(raw: string, source: ReceiptSuggestion["source"]): ReceiptSuggestion | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const date = str(obj.date, 40);
  const ccy = str(obj.currency, 10)?.toUpperCase() ?? null;
  const currency = ccy && /^[A-Z]{3}$/.test(ccy) ? ccy : null;
  const unit = currency ?? "USD";
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 10 ** minorDigitsFor(unit)) : typeof v === "string" ? parseAmountToMinor(v, unit) : null);
  return {
    source,
    merchant: str(obj.merchant, 120),
    date: date ? parseLooseDate(date) : null,
    total_minor: num(obj.total),
    tax_minor: num(obj.tax),
    currency,
    needs_confirmation: true,
  };
}

/** A policy's amounts re-expressed in another number of minor digits (currency change, rows written as hundredths). */
export function rescalePolicy(cfg: PolicyConfig, fromDigits: number, toDigits: number): PolicyConfig {
  if (fromDigits === toDigits) return cfg;
  const r = (n: number) => rescaleMinor(n, fromDigits, toDigits);
  const opt = (n: number | null | undefined) => (n === null || n === undefined ? n : r(n));
  const factor = 10 ** (toDigits - fromDigits);
  return {
    ...cfg,
    receipt_required_above_minor: r(cfg.receipt_required_above_minor),
    categories: cfg.categories.map((c) => ({ ...c, per_claim_limit_minor: opt(c.per_claim_limit_minor), per_day_limit_minor: opt(c.per_day_limit_minor), per_month_limit_minor: opt(c.per_month_limit_minor), receipt_required_above_minor: opt(c.receipt_required_above_minor) })),
    // Rates per km or mile keep their decimals.
    mileage: { ...cfg.mileage, rates: Object.fromEntries(Object.entries(cfg.mileage.rates).map(([k, v]) => [k, Math.round(Number(v) * factor * 1e4) / 1e4])) as PolicyConfig["mileage"]["rates"] },
    per_diem: { ...cfg.per_diem, default_daily_minor: r(cfg.per_diem.default_daily_minor), rates: cfg.per_diem.rates.map((x) => ({ ...x, daily_minor: r(x.daily_minor) })) },
    approval: { ...cfg.approval, escalations: cfg.approval.escalations.map((e) => ({ ...e, above_minor: r(e.above_minor) })) },
  };
}

/* ─────────────────────────────── payout CSV ─────────────────────────────── */

export interface PayoutLine {
  staff_id: string | null;
  payee: string;
  email: string | null;
  claim_ids: string[];
  amount_minor: number;
  currency: string;
}

/** One payout line per payee (staff profile, else app user) per currency. */
export function groupPayouts(claims: ReadonlyArray<{ id: string; staff_id: string | null; claimant_user_id: string | null; payee: string; email: string | null; reimbursable_minor: number; currency: string }>): PayoutLine[] {
  const map = new Map<string, PayoutLine>();
  for (const c of claims) {
    if (c.reimbursable_minor <= 0) continue;
    const key = `${c.staff_id ?? `user:${c.claimant_user_id ?? c.id}`}|${c.currency}`;
    const line = map.get(key) ?? { staff_id: c.staff_id, payee: c.payee, email: c.email, claim_ids: [], amount_minor: 0, currency: c.currency };
    line.claim_ids.push(c.id);
    line.amount_minor += c.reimbursable_minor;
    map.set(key, line);
  }
  return [...map.values()].sort((a, b) => a.payee.localeCompare(b.payee));
}
