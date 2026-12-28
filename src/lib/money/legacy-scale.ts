import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { getOrgSettings } from "@/lib/org-settings";
import { LEGACY_DIGITS, isLegacyScale, minorDigitsFor, rescaleMinor } from "./minor";

/**
 * One-time conversion of fundraising, recruiting and spend amounts that were stored as hundredths of the major unit
 * whatever the currency. For two-digit currencies nothing changes; a JPY row moves from 120000 to 1200, a KWD row
 * from 1234 to 12340.
 *
 * Every row carries `amount_scale`: NULL until it is converted (or marked), then its number of minor digits. Each
 * conversion is a conditional UPDATE on `amount_scale IS NULL` in one transaction with everything that depends on the
 * row, so re-running, resuming after a failure or two people pressing the button can never convert a row twice.
 *
 *   planLegacyScale      dry run: what would change (no writes)
 *   convertLegacyScale   apply one bounded step; call until `done`
 *   convertClaim         one expense claim with its lines (also run when an old claim is opened)
 *   assertScaleReady     refuse a write that would mix old and new amounts
 */

export const SCALE_MODULES = ["fundraising", "recruiting", "spend"] as const;
export type ScaleModule = (typeof SCALE_MODULES)[number];

type Row = Record<string, unknown> & { amount_scale: number | null };
type Client = { query: (sql: string, params: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }> };

export interface ScaleTable {
  module: ScaleModule;
  table: string;
  /** Primary key column (`user_id` for one-row-per-org tables). */
  key: "id" | "user_id";
  /** Currency column; null = the organization's currency. */
  currency: string | null;
  cols: readonly string[];
  /** Extra columns read. */
  extra?: readonly string[];
  /** Rows that always used real minor units: marked, never changed. */
  alreadyReal?: (r: Row) => boolean;
  /** Extra column values to write (JSON columns, keys derived from amounts). */
  derive?: (r: Row, to: (n: number) => number, currency: string) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Dependent rows, in the same transaction. */
  after?: (client: Client, dataId: string, r: Row, to: (n: number) => number) => Promise<void>;
}

const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function parse<T>(raw: unknown, fallback: T): T {
  try {
    return typeof raw === "string" ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Order matters: gifts before the matches and pledges whose running totals are recomputed from them. */
export const SCALE_TABLES: readonly ScaleTable[] = [
  {
    module: "fundraising", table: "fund_donations", key: "id", currency: "currency", cols: ["amount_minor", "fee_minor", "total_minor", "net_minor"], extra: ["source"],
    // Online gifts were charged in real minor units; only gifts typed in by staff were hundredths.
    alreadyReal: (r) => r.source !== "staff",
    after: async (client, dataId, r, to) => {
      const allocs = await client.query(`SELECT id, amount_minor FROM fund_match_allocations WHERE user_id = $1 AND donation_id = $2`, [dataId, r.id]);
      for (const a of allocs.rows) await client.query(`UPDATE fund_match_allocations SET amount_minor = $3 WHERE user_id = $1 AND id = $2`, [dataId, a.id, to(n(a.amount_minor))]);
      const receipts = await client.query(`SELECT id, amount_minor, donor_snapshot FROM fund_receipts WHERE user_id = $1 AND donation_id = $2`, [dataId, r.id]);
      for (const c of receipts.rows) {
        const snap = parse<{ gifts?: Array<{ amount_minor?: number }> }>(c.donor_snapshot, {});
        const next = Array.isArray(snap.gifts) ? { ...snap, gifts: snap.gifts.map((g) => ({ ...g, amount_minor: to(n(g.amount_minor)) })) } : snap;
        await client.query(`UPDATE fund_receipts SET amount_minor = $3, donor_snapshot = $4 WHERE user_id = $1 AND id = $2`, [dataId, c.id, to(n(c.amount_minor)), c.donor_snapshot ? JSON.stringify(next) : null]);
      }
    },
  },
  {
    module: "fundraising", table: "fund_campaigns", key: "id", currency: "currency", cols: ["goal_minor", "min_amount_minor"], extra: ["suggested_amounts"],
    derive: (r, to) => ({ suggested_amounts: JSON.stringify(parse<unknown[]>(r.suggested_amounts, []).map((x) => Math.max(1, to(n(x))))) }),
  },
  {
    module: "fundraising", table: "fund_matches", key: "id", currency: "currency", cols: ["cap_minor"],
    after: async (client, dataId, r) => {
      await client.query(`UPDATE fund_matches SET matched_minor = (SELECT COALESCE(SUM(amount_minor), 0) FROM fund_match_allocations WHERE user_id = $1 AND match_id = $2 AND reversed = FALSE) WHERE user_id = $1 AND id = $2`, [dataId, r.id]);
    },
  },
  { module: "fundraising", table: "fund_pledges", key: "id", currency: "currency", cols: ["total_minor", "fulfilled_minor"] },
  { module: "fundraising", table: "fund_settings", key: "user_id", currency: null, cols: ["fee_fixed_minor"] },
  { module: "recruiting", table: "job_postings", key: "id", currency: "salary_currency", cols: ["salary_min_minor", "salary_max_minor"] },
  { module: "recruiting", table: "job_offers", key: "id", currency: "currency", cols: ["salary_minor"] },
  {
    module: "spend", table: "expense_policies", key: "id", currency: "currency", cols: [], extra: ["config"],
    derive: async (r, _to, currency) => {
      const [{ PolicyConfigSchema }, { rescalePolicy }] = await Promise.all([import("@/lib/spend/types"), import("@/lib/spend/pure")]);
      const p = PolicyConfigSchema.safeParse(parse<unknown>(r.config, null));
      return p.success ? { config: JSON.stringify(rescalePolicy(p.data, LEGACY_DIGITS, minorDigitsFor(currency))) } : {};
    },
  },
  { module: "spend", table: "expense_claims", key: "id", currency: "currency", cols: [] },
  { module: "spend", table: "expense_reimbursements", key: "id", currency: "currency", cols: ["total_minor"] },
  {
    module: "spend", table: "expense_card_transactions", key: "id", currency: "currency", cols: ["amount_minor"], extra: ["posted_on::text AS posted_on", "merchant", "card_last4"],
    derive: async (r, to, currency) => {
      const { cardDedupeKey } = await import("@/lib/spend/pure");
      return { dedupe_key: cardDedupeKey({ posted_on: String(r.posted_on).slice(0, 10), merchant: String(r.merchant ?? ""), amount_minor: to(n(r.amount_minor)), currency, card_last4: text(r.card_last4), description: null }) };
    },
  },
];

const select = (t: ScaleTable): string => [...new Set([t.key, ...(t.currency ? [t.currency] : []), ...t.cols, ...(t.extra ?? []), "amount_scale"])].join(", ");

async function currencyOf(t: ScaleTable, r: Row, dataId: string): Promise<string | null> {
  if (t.currency) return text(r[t.currency])?.toUpperCase() ?? null;
  return (await getOrgSettings(dataId).catch(() => null))?.currency ?? null;
}

/* ─── dry run ──────────────────────────────────────────────────────────── */

export interface ScalePlanTable {
  module: ScaleModule;
  table: string;
  /** Rows whose amounts change. */
  convert: number;
  /** Rows that only get their marker. */
  mark: number;
  /** Amounts with a fraction the currency cannot hold (rounded to the nearest unit). */
  rounded: number;
  samples: Array<{ id: string; currency: string; before: number; after: number }>;
}
export interface ScalePlan {
  tables: ScalePlanTable[];
  convert: number;
  mark: number;
  /** Ledger entries already posted from rows that change: review them (the books are never rewritten here). */
  ledger_entries_to_review: number;
  /** Consolidated receipts in affected currencies: re-issue them after converting. */
  annual_receipts_to_review: number;
  truncated: boolean;
}

const PLAN_LIMIT = 5000;

export async function planLegacyScale(dataId: string, opts: { module?: ScaleModule | null } = {}): Promise<ScalePlan> {
  const out: ScalePlan = { tables: [], convert: 0, mark: 0, ledger_entries_to_review: 0, annual_receipts_to_review: 0, truncated: false };
  const gifts: string[] = [];
  for (const t of SCALE_TABLES) {
    if (opts.module && t.module !== opts.module) continue;
    if (!(await tableExists(t.table))) continue;
    const rows = await query<Row>(`SELECT ${select(t)} FROM ${t.table} WHERE user_id = $1 AND amount_scale IS NULL ORDER BY ${t.key} ASC LIMIT ${PLAN_LIMIT}`, [dataId]);
    const p: ScalePlanTable = { module: t.module, table: t.table, convert: 0, mark: 0, rounded: 0, samples: [] };
    for (const r of rows) {
      const cur = await currencyOf(t, r, dataId);
      const changes = t.table === "expense_claims" ? await claimChanges(dataId, String(r.id), cur) : isLegacyScale(cur, null) && !t.alreadyReal?.(r);
      if (!changes || !cur) {
        p.mark += 1;
        continue;
      }
      p.convert += 1;
      const digits = minorDigitsFor(cur);
      if (t.table === "fund_donations") gifts.push(String(r.id));
      for (const c of t.cols) if (rescaleMinor(rescaleMinor(n(r[c]), LEGACY_DIGITS, digits), digits, LEGACY_DIGITS) !== n(r[c])) p.rounded += 1;
      const first = t.cols.find((c) => n(r[c]) !== 0);
      if (first && p.samples.length < 3) p.samples.push({ id: String(r[t.key]), currency: cur, before: n(r[first]), after: rescaleMinor(n(r[first]), LEGACY_DIGITS, digits) });
    }
    out.truncated ||= rows.length >= PLAN_LIMIT;
    out.convert += p.convert;
    out.mark += p.mark;
    out.tables.push(p);
  }
  if (gifts.length > 0) {
    if (await tableExists("journal_entries")) {
      const j = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1 AND source_kind IN ('donation', 'donation_refund') AND source_id = ANY($2::text[])`, [dataId, gifts.slice(0, PLAN_LIMIT)]);
      out.ledger_entries_to_review = Number(j?.n ?? 0);
    }
    const years = await query<{ currency: string; n: string }>(`SELECT currency, COUNT(*) AS n FROM fund_receipts WHERE user_id = $1 AND kind = 'annual' AND status = 'issued' GROUP BY currency`, [dataId]);
    out.annual_receipts_to_review = years.filter((y) => minorDigitsFor(y.currency) !== LEGACY_DIGITS).reduce((a, y) => a + Number(y.n), 0);
  }
  return out;
}

/* ─── apply ────────────────────────────────────────────────────────────── */

export interface ScaleStep {
  converted: number;
  marked: number;
  done: boolean;
  /** The table the next call continues with. */
  next: string | null;
}

async function convertRow(dataId: string, t: ScaleTable, r: Row): Promise<"converted" | "marked" | "skipped"> {
  if (t.table === "expense_claims") return convertClaim(dataId, String(r.id)).then((c) => (c ? "converted" : "marked"));
  const cur = await currencyOf(t, r, dataId);
  const key = t.key === "user_id" ? dataId : r.id;
  const digits = cur ? minorDigitsFor(cur) : LEGACY_DIGITS;
  if (!cur || !isLegacyScale(cur, null) || t.alreadyReal?.(r)) {
    const m = await query<{ k: string }>(`UPDATE ${t.table} SET amount_scale = $3 WHERE user_id = $1 AND ${t.key} = $2 AND amount_scale IS NULL RETURNING ${t.key} AS k`, [dataId, key, digits]);
    return m.length > 0 ? "marked" : "skipped";
  }
  const to = (v: number): number => rescaleMinor(v, LEGACY_DIGITS, digits);
  const derived = t.derive ? await t.derive(r, to, cur) : {};
  const values: Record<string, unknown> = { ...Object.fromEntries(t.cols.map((c) => [c, r[c] === null || r[c] === undefined ? null : to(n(r[c]))])), ...derived };
  const cols = Object.keys(values);
  let moved = false;
  await withRetry(() =>
    transaction(async (client) => {
      moved = false;
      // The amounts read are part of the claim: a row edited meanwhile (which also marks it) is left alone.
      const res = await client.query(
        `UPDATE ${t.table} SET ${[...cols.map((c, i) => `${c} = $${i + 4}`), "amount_scale = $3"].join(", ")} WHERE user_id = $1 AND ${t.key} = $2 AND amount_scale IS NULL${t.cols.map((c, i) => ` AND ${c} IS NOT DISTINCT FROM $${cols.length + 4 + i}`).join("")} RETURNING ${t.key}`,
        [dataId, key, digits, ...cols.map((c) => values[c]), ...t.cols.map((c) => r[c] ?? null)]
      );
      moved = (res.rowCount ?? res.rows.length) > 0;
      if (moved && t.after) await t.after(client as unknown as Client, dataId, r, to);
    })
  );
  return moved ? "converted" : "skipped";
}

/** One bounded step (at most `limit` rows), oldest tables first. Resumable: rows already handled are never read again. */
export async function convertLegacyScale(dataId: string, opts: { module?: ScaleModule | null; tables?: readonly string[]; limit?: number } = {}): Promise<ScaleStep> {
  const out: ScaleStep = { converted: 0, marked: 0, done: true, next: null };
  let budget = Math.min(Math.max(opts.limit ?? 200, 1), 1000);
  for (const t of SCALE_TABLES) {
    if (opts.module && t.module !== opts.module) continue;
    if (opts.tables && !opts.tables.includes(t.table)) continue;
    if (!(await tableExists(t.table))) continue;
    const rows = await query<Row>(`SELECT ${select(t)} FROM ${t.table} WHERE user_id = $1 AND amount_scale IS NULL ORDER BY ${t.key} ASC LIMIT $2`, [dataId, budget]);
    let converted = 0;
    for (const r of rows) {
      const res = await convertRow(dataId, t, r);
      if (res === "converted") converted += 1;
      else if (res === "marked") out.marked += 1;
    }
    out.converted += converted;
    if (t.table === "fund_donations" && converted > 0) await refreshGiftRollups(dataId);
    if (t.table === "fund_pledges" && converted > 0) await refreshPledges(dataId);
    budget -= rows.length;
    if (budget <= 0) {
      const left = await queryOne<{ x: number }>(`SELECT 1 AS x FROM ${t.table} WHERE user_id = $1 AND amount_scale IS NULL LIMIT 1`, [dataId]);
      const rest = SCALE_TABLES.slice(SCALE_TABLES.indexOf(t) + 1).find((x) => (!opts.module || x.module === opts.module) && (!opts.tables || opts.tables.includes(x.table)));
      if (left || rest) return { ...out, done: false, next: left ? t.table : rest?.table ?? null };
    }
  }
  return out;
}

async function refreshGiftRollups(dataId: string): Promise<void> {
  const { refreshDonor } = await import("@/lib/fundraising/donors");
  const rows = await query<{ contact_id: string; currency: string }>(`SELECT contact_id, currency FROM fund_donors WHERE user_id = $1 LIMIT 2000`, [dataId]);
  for (const r of rows) if (minorDigitsFor(r.currency) !== LEGACY_DIGITS) await refreshDonor(dataId, r.contact_id).catch(() => undefined);
}

async function refreshPledges(dataId: string): Promise<void> {
  const { refreshPledge } = await import("@/lib/fundraising/pledges");
  const rows = await query<{ id: string; currency: string }>(`SELECT id, currency FROM fund_pledges WHERE user_id = $1 AND status <> 'cancelled' LIMIT 2000`, [dataId]);
  for (const r of rows) if (minorDigitsFor(r.currency) !== LEGACY_DIGITS) await refreshPledge(dataId, r.id).catch(() => undefined);
}

/* ─── claims ───────────────────────────────────────────────────────────── */

async function claimChanges(dataId: string, id: string, currency: string | null): Promise<boolean> {
  if (isLegacyScale(currency, null)) return true;
  const items = await query<{ original_currency: string }>(`SELECT DISTINCT original_currency FROM expense_claim_items WHERE user_id = $1 AND claim_id = $2`, [dataId, id]);
  return items.some((i) => isLegacyScale(i.original_currency, null));
}

/** Convert one claim, its lines and its approval amounts together. True when this call handled the claim. */
export async function convertClaim(dataId: string, id: string): Promise<boolean> {
  const { dupKey } = await import("@/lib/spend/pure");
  type Kind = Parameters<typeof dupKey>[0];
  let moved = false;
  await withRetry(() =>
    transaction(async (c) => {
      moved = false;
      const client = c as unknown as Client;
      const cur = (await client.query(`SELECT currency, total_minor, approved_minor, reimbursable_minor, tax_minor FROM expense_claims WHERE user_id = $1 AND id = $2 AND amount_scale IS NULL`, [dataId, id])).rows[0];
      if (!cur) return;
      const currency = String(cur.currency).toUpperCase();
      const digits = minorDigitsFor(currency);
      const to = (v: unknown): number => rescaleMinor(n(v), LEGACY_DIGITS, digits);
      const claimed = await client.query(
        `UPDATE expense_claims SET total_minor = $3, approved_minor = $4, reimbursable_minor = $5, tax_minor = $6, amount_scale = $7 WHERE user_id = $1 AND id = $2 AND amount_scale IS NULL RETURNING id`,
        [dataId, id, to(cur.total_minor), to(cur.approved_minor), to(cur.reimbursable_minor), to(cur.tax_minor), digits]
      );
      if ((claimed.rowCount ?? claimed.rows.length) === 0) return;
      moved = true;
      const items = await client.query(`SELECT id, kind, merchant, spent_on::text AS spent_on, amount_minor, tax_minor, original_amount_minor, original_currency FROM expense_claim_items WHERE user_id = $1 AND claim_id = $2`, [dataId, id]);
      for (const i of items.rows) {
        const oc = String(i.original_currency ?? currency).toUpperCase();
        if (digits === LEGACY_DIGITS && minorDigitsFor(oc) === LEGACY_DIGITS) continue;
        const original = rescaleMinor(n(i.original_amount_minor), LEGACY_DIGITS, minorDigitsFor(oc));
        await client.query(`UPDATE expense_claim_items SET amount_minor = $3, tax_minor = $4, original_amount_minor = $5, dup_key = $6 WHERE user_id = $1 AND id = $2`, [dataId, i.id, to(i.amount_minor), to(i.tax_minor), original, dupKey(i.kind as Kind, text(i.merchant), original, oc, String(i.spent_on).slice(0, 10))]);
      }
      if (digits !== LEGACY_DIGITS) {
        const appr = await client.query(`SELECT id, amount_minor FROM expense_claim_approvals WHERE user_id = $1 AND claim_id = $2`, [dataId, id]);
        for (const a of appr.rows) await client.query(`UPDATE expense_claim_approvals SET amount_minor = $3 WHERE user_id = $1 AND id = $2`, [dataId, a.id, to(a.amount_minor)]);
      }
    })
  );
  return moved;
}

/* ─── guard ────────────────────────────────────────────────────────────── */

export class AmountScaleError extends Error {
  readonly status = 409;
  readonly code = "amounts_need_conversion";
  constructor(currency: string) {
    super(`Some older ${currency} amounts still use the previous format. A workspace owner needs to convert them (POST /api/admin/amount-scale) before new ${currency} amounts are added.`);
    this.name = "AmountScaleError";
  }
}

/** Refuse a write that would add real minor units next to rows of the same currency still stored as hundredths. */
export async function assertScaleReady(dataId: string, module: ScaleModule, currency: string): Promise<void> {
  if (!isLegacyScale(currency, null)) return;
  for (const t of SCALE_TABLES) {
    if (t.module !== module || !t.currency || !(await tableExists(t.table))) continue;
    const r = await queryOne<{ x: number }>(`SELECT 1 AS x FROM ${t.table} WHERE user_id = $1 AND amount_scale IS NULL AND UPPER(${t.currency}) = $2${t.table === "fund_donations" ? " AND source = 'staff'" : ""} LIMIT 1`, [dataId, currency.toUpperCase()]);
    if (r) throw new AmountScaleError(currency.toUpperCase());
  }
}
