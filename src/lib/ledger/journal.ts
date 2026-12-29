import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { fxFactor, listFxRates, minorScale } from "@/lib/money/fx";
import { CurrencySchema } from "@/lib/money/items";
import { accountKeyMap, getLedgerSettings } from "./accounts";
import { firstOpenDate, isPeriodClosed } from "./periods";
import { assertBalanced, computeBase, reverseLines, sumDebit } from "./rules";
import {
  LedgerError, PeriodClosedError, isYmd, periodKeyOf, toYmd,
  type EntryStatus, type JournalEntry, type JournalLine, type RuleEntry, type SourceKind,
} from "./types";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Journal: the only writer of `journal_entries` / `journal_lines`.
 *
 *   postEntry        balanced-or-throw, base-currency conversion, open period required, idempotent on
 *                    (source_kind, source_id, source_event_id)
 *   postRuleEntry    posting-rule output → postEntry (roles → accounts, FX rate lookup)
 *   reverseEntry     mirror entry linked by `reverses_id`; the original becomes `reversed`
 *   drafts           manual journals: create / update / delete while draft, then postDraft
 *
 * Closed periods: a manual post or reversal dated in a closed period is
 * rejected (409 period_closed). Automatic postings (`onClosed: "next_open"`)
 * are never dropped: they are dated on the first day of the next open period
 * and the memo records the original date, so the closed books stay frozen
 * while the sub-ledgers still tie out.
 */

export interface PostLine {
  account_id: string;
  debit: number;
  credit: number;
  memo?: string | null;
  contact_id?: string | null;
  tax_rate_id?: string | null;
  base_debit?: number;
  base_credit?: number;
}

export interface PostInput {
  entry_date: string;
  memo?: string | null;
  source_kind: SourceKind;
  source_id: string;
  source_event_id?: string;
  currency: string;
  /** Base units per 1 entry-currency unit. Looked up from the org FX table when omitted. */
  fx_rate?: number;
  lines: PostLine[];
  created_by?: string | null;
  reverses_id?: string | null;
  onClosed?: "reject" | "next_open";
  /** Skip the `ledger.entry_posted` event (bulk backfills). */
  silent?: boolean;
}

export interface PostResult {
  entry: JournalEntry;
  duplicate: boolean;
}

interface EntryRow {
  id: string; number: number | string; entry_date: string | Date; memo: string | null; source_kind: string; source_id: string; source_event_id: string;
  status: string; reverses_id: string | null; period_key: string; currency: string; fx_rate: string; created_by: string | null;
  created_at: string | Date; posted_at: string | Date | null; total_minor?: string | number | null;
}
interface LineRow {
  id: string; entry_id: string; account_id: string; debit_minor: string | number; credit_minor: string | number; currency: string;
  base_debit_minor: string | number; base_credit_minor: string | number; contact_id: string | null; tax_rate_id: string | null; memo: string | null; line_no: number;
  account_code?: string; account_name?: string;
}

const iso = (v: string | Date | null): string | null => (v === null ? null : v instanceof Date ? v.toISOString() : String(v));
const ENTRY_COLS = `e.id, e.number, e.entry_date, e.memo, e.source_kind, e.source_id, e.source_event_id, e.status, e.reverses_id, e.period_key, e.currency, e.fx_rate, e.created_by, e.created_at, e.posted_at`;

function toEntry(r: EntryRow): JournalEntry {
  return {
    id: r.id, number: Number(r.number), entry_date: toYmd(r.entry_date), memo: r.memo, source_kind: r.source_kind, source_id: r.source_id, source_event_id: r.source_event_id,
    status: (r.status === "posted" || r.status === "reversed" ? r.status : "draft") as EntryStatus, reverses_id: r.reverses_id, period_key: r.period_key, currency: r.currency,
    fx_rate: String(r.fx_rate), created_by: r.created_by, created_at: iso(r.created_at) ?? "", posted_at: iso(r.posted_at),
    ...(r.total_minor !== undefined ? { total_minor: Number(r.total_minor ?? 0) } : {}),
  };
}
function toLine(r: LineRow): JournalLine {
  return {
    id: r.id, entry_id: r.entry_id, account_id: r.account_id, debit_minor: Number(r.debit_minor), credit_minor: Number(r.credit_minor), currency: r.currency,
    base_debit_minor: Number(r.base_debit_minor), base_credit_minor: Number(r.base_credit_minor), contact_id: r.contact_id, tax_rate_id: r.tax_rate_id, memo: r.memo, line_no: Number(r.line_no),
    ...(r.account_code !== undefined ? { account_code: r.account_code, account_name: r.account_name } : {}),
  };
}

class CounterRace extends Error {
  code = "40001";
  constructor() {
    super("journal counter race (OC000)");
  }
}

/** Per-org sequential entry number (no sequences in DSQL: conditional UPDATE on the counter row). */
export async function nextEntryNumber(dataId: string): Promise<number> {
  return withRetry(async () => {
    const row = await queryOne<{ next_value: number | string }>(`SELECT next_value FROM doc_counters WHERE user_id = $1 AND kind = 'journal_entry'`, [dataId]);
    if (!row) {
      const ins = await query<{ user_id: string }>(
        `INSERT INTO doc_counters (user_id, kind, next_value) VALUES ($1, 'journal_entry', 2) ON CONFLICT (user_id, kind) DO NOTHING RETURNING user_id`,
        [dataId]
      );
      if (ins.length === 0) throw new CounterRace();
      return 1;
    }
    const old = Number(row.next_value);
    const upd = await query<{ user_id: string }>(
      `UPDATE doc_counters SET next_value = $2 WHERE user_id = $1 AND kind = 'journal_entry' AND next_value = $3 RETURNING user_id`,
      [dataId, old + 1, old]
    );
    if (upd.length === 0) throw new CounterRace();
    return old;
  }, 8);
}

/** Base units per 1 `currency` unit using the org's FX table; `found` is false when no path exists (rate 1 is used). */
export async function baseRate(dataId: string, currency: string, baseCurrency: string): Promise<{ rate: number; found: boolean }> {
  const c = currency.toUpperCase();
  const b = baseCurrency.toUpperCase();
  if (c === b) return { rate: 1, found: true };
  const rates = await listFxRates(dataId).catch(() => []);
  const f = fxFactor(c, b, rates);
  // Amounts are minor units, so the rate is minor per minor (it differs from the stored rate for JPY, KWD and the like).
  const scale = minorScale(c, b);
  return f === null ? { rate: scale, found: false } : { rate: f * scale, found: true };
}

function rateText(rate: number): string {
  return Number.isInteger(rate) ? String(rate) : rate.toFixed(10).replace(/\.?0+$/, "");
}

async function findBySource(dataId: string, kind: string, id: string, eventId: string): Promise<JournalEntry | null> {
  const r = await queryOne<EntryRow>(
    `SELECT ${ENTRY_COLS} FROM journal_entries e WHERE e.user_id = $1 AND e.source_kind = $2 AND e.source_id = $3 AND e.source_event_id = $4`,
    [dataId, kind, id, eventId]
  );
  return r ? toEntry(r) : null;
}

type Queryable = { query: (sql: string, params: unknown[]) => Promise<unknown> };

async function insertLines(client: Queryable, dataId: string, entryId: string, currency: string, lines: ReadonlyArray<PostLine & { base_debit: number; base_credit: number }>): Promise<void> {
  const SIZE = 100;
  for (let off = 0; off < lines.length; off += SIZE) {
    const chunk = lines.slice(off, off + SIZE);
    const values: string[] = [];
    const params: unknown[] = [];
    chunk.forEach((l, i) => {
      const b = params.length;
      values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12}, $${b + 13})`);
      params.push(randomUUID(), dataId, entryId, l.account_id, l.debit, l.credit, currency, l.base_debit, l.base_credit, l.contact_id ?? null, l.tax_rate_id ?? null, l.memo ?? null, off + i + 1);
    });
    await client.query(
      `INSERT INTO journal_lines (id, user_id, entry_id, account_id, debit_minor, credit_minor, currency, base_debit_minor, base_credit_minor, contact_id, tax_rate_id, memo, line_no)
       VALUES ${values.join(", ")}`,
      params
    );
  }
}

async function assertAccounts(dataId: string, ids: readonly string[], allowArchived: boolean): Promise<void> {
  const unique = Array.from(new Set(ids));
  const rows = await query<{ id: string; archived_at: string | Date | null }>(`SELECT id, archived_at FROM ledger_accounts WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, unique]);
  if (rows.length !== unique.length) throw new LedgerError(400, "unknown_account", "One or more accounts do not exist");
  if (!allowArchived && rows.some((r) => r.archived_at)) throw new LedgerError(400, "archived_account", "Archived accounts cannot be posted to");
}

/** Lines with base amounts at `rate`; a base rounding residual becomes a base-only line on the rounding account. */
async function withBaseAmounts(dataId: string, lines: readonly PostLine[], rate: number): Promise<Array<PostLine & { base_debit: number; base_credit: number }>> {
  const { lines: out, residual } = computeBase(lines, rate);
  if (residual !== 0) {
    const map = await accountKeyMap(dataId);
    const rounding = map.get("rounding");
    if (!rounding) throw new LedgerError(500, "missing_account", "Rounding account is missing");
    out.push({ account_id: rounding, debit: 0, credit: 0, base_debit: residual < 0 ? -residual : 0, base_credit: residual > 0 ? residual : 0, memo: "FX rounding" });
  }
  return out;
}

export async function postEntry(dataId: string, input: PostInput): Promise<PostResult> {
  if (!isYmd(input.entry_date)) throw new LedgerError(400, "invalid_date", "entry_date must be YYYY-MM-DD");
  const eventId = input.source_event_id ?? "";
  assertBalanced(input.lines);

  const existing = await findBySource(dataId, input.source_kind, input.source_id, eventId);
  if (existing) return { entry: existing, duplicate: true };

  await assertAccounts(dataId, input.lines.map((l) => l.account_id), input.source_kind !== "manual" && input.source_kind !== "bank_line");
  const settings = await getLedgerSettings(dataId);
  const currency = input.currency.toUpperCase();
  let memo = input.memo ?? null;
  let rate = input.fx_rate;
  if (rate === undefined) {
    const r = await baseRate(dataId, currency, settings.base_currency);
    rate = r.rate;
    if (!r.found) memo = `${memo ?? ""} [no ${currency}→${settings.base_currency} rate: booked 1:1]`.trim();
  }
  if (!(rate > 0) || !Number.isFinite(rate)) throw new LedgerError(400, "invalid_rate", "fx_rate must be positive");

  let date = input.entry_date;
  if (await isPeriodClosed(dataId, periodKeyOf(date))) {
    if (input.onClosed !== "next_open") throw new PeriodClosedError(periodKeyOf(date));
    const moved = await firstOpenDate(dataId, date);
    memo = `${memo ?? ""} (dated ${date}; period ${periodKeyOf(date)} is closed)`.trim();
    date = moved;
  }

  const lines = await withBaseAmounts(dataId, input.lines, rate);
  const id = input.source_kind === "manual" && input.source_id ? input.source_id : randomUUID();
  const number = await nextEntryNumber(dataId);
  let inserted = false;
  await withRetry(() =>
    transaction(async (client) => {
      const res = await client.query(
        `INSERT INTO journal_entries (id, user_id, number, entry_date, memo, source_kind, source_id, source_event_id, status, reverses_id, period_key, currency, fx_rate, created_by, posted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'posted', $9, $10, $11, $12, $13, NOW())
         ON CONFLICT (user_id, source_kind, source_id, source_event_id) DO NOTHING RETURNING id`,
        [id, dataId, number, date, memo ? memo.slice(0, 1000) : null, input.source_kind, input.source_id, eventId, input.reverses_id ?? null, periodKeyOf(date), currency, rateText(rate ?? 1), input.created_by ?? null]
      );
      inserted = (res.rowCount ?? 0) > 0;
      if (inserted) await insertLines(client, dataId, id, currency, lines);
    })
  );
  if (!inserted) {
    const dup = await findBySource(dataId, input.source_kind, input.source_id, eventId);
    if (!dup) throw new Error("Journal entry not found");
    return { entry: dup, duplicate: true };
  }
  const entry = await getEntry(dataId, id);
  if (!entry) throw new Error("Journal entry not found");
  if (!input.silent) {
    void emitEvent(dataId, {
      type: "ledger.entry_posted", entity: "journal_entry", entityId: id,
      data: { number, source_kind: input.source_kind, source_id: input.source_id, total_minor: sumDebit(input.lines), currency, entry_date: date },
    });
  }
  return { entry, duplicate: false };
}

/** Post a posting-rule result: resolves account roles and applies the closed-period relocation policy. */
export async function postRuleEntry(dataId: string, rule: RuleEntry, opts: { silent?: boolean; created_by?: string | null; fx_rate?: number } = {}): Promise<PostResult> {
  const map = await accountKeyMap(dataId);
  const lines: PostLine[] = rule.lines.map((l) => {
    const account_id = map.get(l.account);
    if (!account_id) throw new LedgerError(500, "missing_account", `System account "${l.account}" is missing`);
    return { account_id, debit: l.debit, credit: l.credit, memo: l.memo ?? null, contact_id: l.contact_id ?? null, tax_rate_id: l.tax_rate_id ?? null, base_debit: l.base_debit, base_credit: l.base_credit };
  });
  return postEntry(dataId, {
    entry_date: rule.entry_date, memo: rule.memo, source_kind: rule.source_kind, source_id: rule.source_id, source_event_id: rule.source_event_id,
    currency: rule.currency, lines, onClosed: "next_open", silent: opts.silent, created_by: opts.created_by ?? null, fx_rate: opts.fx_rate,
  });
}

/* ─── reads ────────────────────────────────────────────────────────────── */

export async function getEntry(dataId: string, id: string): Promise<JournalEntry | null> {
  const r = await queryOne<EntryRow>(`SELECT ${ENTRY_COLS} FROM journal_entries e WHERE e.user_id = $1 AND e.id = $2`, [dataId, id]);
  if (!r) return null;
  const lines = await query<LineRow>(
    `SELECT l.id, l.entry_id, l.account_id, l.debit_minor, l.credit_minor, l.currency, l.base_debit_minor, l.base_credit_minor, l.contact_id, l.tax_rate_id, l.memo, l.line_no,
            a.code AS account_code, a.name AS account_name
       FROM journal_lines l LEFT JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
      WHERE l.user_id = $1 AND l.entry_id = $2 ORDER BY l.line_no ASC, l.id ASC`,
    [dataId, id]
  );
  const entry = toEntry(r);
  entry.lines = lines.map(toLine);
  entry.total_minor = entry.lines.reduce((a, l) => a + l.debit_minor, 0);
  return entry;
}

export interface ListEntriesOpts {
  status?: string | null;
  source_kind?: string | null;
  account_id?: string | null;
  from?: string | null;
  to?: string | null;
  q?: string | null;
  /** Keyset cursor: entries with a number below this. */
  before?: number | null;
  limit?: number;
}

export async function listEntries(dataId: string, opts: ListEntriesOpts = {}): Promise<JournalEntry[]> {
  const where: string[] = ["e.user_id = $1"];
  const params: unknown[] = [dataId];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace("?", `$${params.length}`));
  };
  if (opts.status && ["draft", "posted", "reversed"].includes(opts.status)) add("e.status = ?", opts.status);
  if (opts.source_kind) add("e.source_kind = ?", opts.source_kind);
  if (opts.from && isYmd(opts.from)) add("e.entry_date >= ?::date", opts.from);
  if (opts.to && isYmd(opts.to)) add("e.entry_date <= ?::date", opts.to);
  if (opts.before && Number.isInteger(opts.before) && opts.before < 2 ** 31) add("e.number < ?", opts.before);
  if (opts.q?.trim()) add("e.memo ILIKE ?", `%${opts.q.trim().replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  if (opts.account_id) add("EXISTS (SELECT 1 FROM journal_lines x WHERE x.user_id = e.user_id AND x.entry_id = e.id AND x.account_id = ?)", opts.account_id);
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  const rows = await query<EntryRow>(
    `SELECT ${ENTRY_COLS}, (SELECT SUM(l.debit_minor) FROM journal_lines l WHERE l.user_id = e.user_id AND l.entry_id = e.id) AS total_minor
       FROM journal_entries e WHERE ${where.join(" AND ")} ORDER BY e.number DESC LIMIT $${params.length}`,
    params
  );
  return rows.map(toEntry);
}

/* ─── manual journals ──────────────────────────────────────────────────── */

const Minor = z.number().int().min(0).max(1_000_000_000_000);
export const JournalLineSchema = z
  .object({
    account_id: z.string().min(1).max(100),
    debit_minor: Minor.default(0),
    credit_minor: Minor.default(0),
    memo: z.string().trim().max(500).nullable().optional(),
    contact_id: z.string().max(100).nullable().optional(),
    tax_rate_id: z.string().max(100).nullable().optional(),
  })
  .strict()
  .refine((l) => !(l.debit_minor > 0 && l.credit_minor > 0), { message: "A line is either a debit or a credit" });

export const JournalInputSchema = z
  .object({
    entry_date: CalendarDate,
    memo: z.string().trim().max(1000).nullable().optional(),
    currency: CurrencySchema.optional(),
    lines: z.array(JournalLineSchema).min(2).max(200),
    /** Post immediately instead of saving a draft. */
    post: z.boolean().optional(),
  })
  .strict();
export type JournalInput = z.infer<typeof JournalInputSchema>;

function manualLines(input: JournalInput): PostLine[] {
  return input.lines.map((l) => ({ account_id: l.account_id, debit: l.debit_minor, credit: l.credit_minor, memo: l.memo ?? null, contact_id: l.contact_id ?? null, tax_rate_id: l.tax_rate_id ?? null }));
}

export async function createManualEntry(dataId: string, input: JournalInput, actorId?: string | null): Promise<JournalEntry> {
  if (!isYmd(input.entry_date)) throw new LedgerError(400, "invalid_date", "entry_date must be a real calendar date");
  const settings = await getLedgerSettings(dataId);
  const currency = (input.currency ?? settings.base_currency).toUpperCase();
  const lines = manualLines(input);
  const id = randomUUID();
  if (input.post) {
    const res = await postEntry(dataId, { entry_date: input.entry_date, memo: input.memo ?? null, source_kind: "manual", source_id: id, currency, lines, created_by: actorId ?? null, onClosed: "reject" });
    return res.entry;
  }
  await assertAccounts(dataId, lines.map((l) => l.account_id), false);
  const number = await nextEntryNumber(dataId);
  await withRetry(() =>
    transaction(async (client) => {
      await client.query(
        `INSERT INTO journal_entries (id, user_id, number, entry_date, memo, source_kind, source_id, source_event_id, status, period_key, currency, fx_rate, created_by)
         VALUES ($1, $2, $3, $4, $5, 'manual', $1, '', 'draft', $6, $7, '1', $8)`,
        [id, dataId, number, input.entry_date, input.memo ?? null, periodKeyOf(input.entry_date), currency, actorId ?? null]
      );
      await insertLines(client, dataId, id, currency, lines.map((l) => ({ ...l, base_debit: 0, base_credit: 0 })));
    })
  );
  const out = await getEntry(dataId, id);
  if (!out) throw new Error("Journal entry not found");
  return out;
}

export async function updateDraft(dataId: string, id: string, input: JournalInput): Promise<JournalEntry> {
  const cur = await getEntry(dataId, id);
  if (!cur) throw new Error("Journal entry not found");
  if (cur.status !== "draft") throw new LedgerError(409, "not_draft", "Only draft entries can be edited. Reverse a posted entry instead.");
  if (!isYmd(input.entry_date)) throw new LedgerError(400, "invalid_date", "entry_date must be a real calendar date");
  const lines = manualLines(input);
  await assertAccounts(dataId, lines.map((l) => l.account_id), false);
  const currency = (input.currency ?? cur.currency).toUpperCase();
  await withRetry(() =>
    transaction(async (client) => {
      const res = await client.query(
        `UPDATE journal_entries SET entry_date = $3, memo = $4, period_key = $5, currency = $6 WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`,
        [dataId, id, input.entry_date, input.memo ?? null, periodKeyOf(input.entry_date), currency]
      );
      if ((res.rowCount ?? 0) === 0) throw new LedgerError(409, "not_draft", "Entry is no longer a draft");
      await client.query(`DELETE FROM journal_lines WHERE user_id = $1 AND entry_id = $2`, [dataId, id]);
      await insertLines(client, dataId, id, currency, lines.map((l) => ({ ...l, base_debit: 0, base_credit: 0 })));
    })
  );
  if (input.post) return postDraft(dataId, id);
  const out = await getEntry(dataId, id);
  if (!out) throw new Error("Journal entry not found");
  return out;
}

export async function deleteDraft(dataId: string, id: string): Promise<boolean> {
  const rows = await query<{ id: string }>(`DELETE FROM journal_entries WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`, [dataId, id]);
  if (rows.length === 0) {
    const exists = await queryOne<{ id: string }>(`SELECT id FROM journal_entries WHERE user_id = $1 AND id = $2`, [dataId, id]);
    if (exists) throw new LedgerError(409, "not_draft", "Posted entries cannot be deleted. Reverse the entry instead.");
    return false;
  }
  await query(`DELETE FROM journal_lines WHERE user_id = $1 AND entry_id = $2`, [dataId, id]);
  return true;
}

export async function postDraft(dataId: string, id: string): Promise<JournalEntry> {
  const cur = await getEntry(dataId, id);
  if (!cur) throw new Error("Journal entry not found");
  if (cur.status !== "draft") throw new LedgerError(409, "not_draft", `Entry is already ${cur.status}`);
  const raw: PostLine[] = (cur.lines ?? []).map((l) => ({ account_id: l.account_id, debit: l.debit_minor, credit: l.credit_minor, memo: l.memo, contact_id: l.contact_id, tax_rate_id: l.tax_rate_id }));
  assertBalanced(raw);
  await assertAccounts(dataId, raw.map((l) => l.account_id), false);
  if (await isPeriodClosed(dataId, periodKeyOf(cur.entry_date))) throw new PeriodClosedError(periodKeyOf(cur.entry_date));
  const settings = await getLedgerSettings(dataId);
  const r = await baseRate(dataId, cur.currency, settings.base_currency);
  if (!r.found) throw new LedgerError(422, "missing_fx_rate", `Add a ${cur.currency} → ${settings.base_currency} exchange rate before posting this entry`);
  const lines = await withBaseAmounts(dataId, raw, r.rate);
  await withRetry(() =>
    transaction(async (client) => {
      const res = await client.query(
        `UPDATE journal_entries SET status = 'posted', posted_at = NOW(), fx_rate = $3 WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`,
        [dataId, id, rateText(r.rate)]
      );
      if ((res.rowCount ?? 0) === 0) throw new LedgerError(409, "not_draft", "Entry was already posted");
      await client.query(`DELETE FROM journal_lines WHERE user_id = $1 AND entry_id = $2`, [dataId, id]);
      await insertLines(client, dataId, id, cur.currency, lines);
    })
  );
  void emitEvent(dataId, { type: "ledger.entry_posted", entity: "journal_entry", entityId: id, data: { number: cur.number, source_kind: "manual", source_id: id, total_minor: sumDebit(raw), currency: cur.currency, entry_date: cur.entry_date } });
  const out = await getEntry(dataId, id);
  if (!out) throw new Error("Journal entry not found");
  return out;
}

export const ReverseSchema = z
  .object({ entry_date: CalendarDate.optional(), memo: z.string().trim().max(500).optional() })
  .strict();

/**
 * Reverse a posted entry with a mirror entry (same base amounts, so the pair
 * nets to zero in both currencies). Entries matched to a bank line must be
 * unmatched first; lines of a reconciled statement are locked for good.
 */
export async function reverseEntry(
  dataId: string,
  id: string,
  opts: { entry_date?: string; memo?: string; actorId?: string | null; onClosed?: "reject" | "next_open"; silent?: boolean; ignoreBankMatch?: boolean } = {}
): Promise<JournalEntry> {
  const cur = await getEntry(dataId, id);
  if (!cur) throw new Error("Journal entry not found");
  if (cur.status === "draft") throw new LedgerError(409, "not_posted", "Draft entries are deleted, not reversed");
  if (cur.status === "reversed") {
    const prior = await findBySource(dataId, "reversal", id, "");
    if (prior) return prior;
    throw new LedgerError(409, "already_reversed", "Entry is already reversed");
  }
  if (cur.source_kind === "reversal") throw new LedgerError(409, "is_reversal", "A reversal entry cannot itself be reversed; post a new entry instead");
  if (!opts.ignoreBankMatch) {
    const matched = await queryOne<{ locked: boolean }>(
      `SELECT locked FROM bank_lines WHERE user_id = $1 AND (matched_entry_id = $2 OR transfer_entry_id = $2) ORDER BY locked DESC LIMIT 1`,
      [dataId, id]
    );
    if (matched?.locked) throw new LedgerError(409, "reconciled", "This entry is part of a reconciled bank statement and is locked");
    if (matched) throw new LedgerError(409, "bank_matched", "Unmatch the bank line before reversing this entry");
  }
  const date = opts.entry_date ?? toYmd(new Date());
  const mirrored = reverseLines((cur.lines ?? []).map((l) => ({
    account_id: l.account_id, debit: l.debit_minor, credit: l.credit_minor, base_debit: l.base_debit_minor, base_credit: l.base_credit_minor,
    memo: l.memo, contact_id: l.contact_id, tax_rate_id: l.tax_rate_id,
  })));
  const res = await postEntry(dataId, {
    entry_date: date, memo: opts.memo ?? `Reversal of #${cur.number}${cur.memo ? `: ${cur.memo}` : ""}`, source_kind: "reversal", source_id: id,
    currency: cur.currency, fx_rate: Number(cur.fx_rate) || 1, lines: mirrored, created_by: opts.actorId ?? null, reverses_id: id,
    onClosed: opts.onClosed ?? "reject", silent: opts.silent,
  });
  await query(`UPDATE journal_entries SET status = 'reversed' WHERE user_id = $1 AND id = $2 AND status = 'posted'`, [dataId, id]);
  return res.entry;
}

export { findBySource };
