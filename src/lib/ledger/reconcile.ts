import { createHash, randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { parseCsv } from "@/lib/import/parse";
import { getTaxRate } from "@/lib/money/tax-rates";
import { accountKeyMap, getAccount, getLedgerSettings } from "./accounts";
import { getEntry, postEntry, reverseEntry, type PostLine } from "./journal";
import { bankLineKeys, guessBankColumns, mapBankRows, rankMatches, MATCH_WINDOW_DAYS, type BankColumnMap, type MatchSuggestion } from "./pure";
import { splitInclusive } from "./rules";
import { LedgerError, addDaysYmd, toYmd } from "./types";
import { minorDigitsFor } from "@/lib/money/minor";

/**
 * Bank reconciliation: CSV statement import (dedupe by a per-account line
 * hash), ranked match suggestions, manual match / unmatch, create-entry-from-
 * line (categorise), reconcile summary and statement lock.
 *
 * Gateway receipts are posted to the clearing account; matching a bank line
 * to such an entry posts a clearing → bank transfer so the bank account
 * mirrors the statement.
 */

export interface BankStatement {
  id: string;
  account_id: string;
  filename: string | null;
  imported_at: string;
  opening_minor: number | null;
  closing_minor: number | null;
  currency: string;
  reconciled_at: string | null;
  line_count?: number;
  unmatched_count?: number;
}
export type MatchStatus = "unmatched" | "matched" | "excluded";
export interface BankLine {
  id: string;
  statement_id: string;
  account_id: string;
  posted_at: string;
  description: string | null;
  amount_minor: number;
  reference: string | null;
  match_status: MatchStatus;
  matched_entry_id: string | null;
  transfer_entry_id: string | null;
  locked: boolean;
}

const iso = (v: string | Date | null): string | null => (v === null ? null : v instanceof Date ? v.toISOString() : String(v));
interface StatementRow { id: string; account_id: string; filename: string | null; imported_at: string | Date; opening_minor: string | null; closing_minor: string | null; currency: string; reconciled_at: string | Date | null; line_count?: string; unmatched_count?: string }
interface LineRow { id: string; statement_id: string; account_id: string; posted_at: string | Date; description: string | null; amount_minor: string; reference: string | null; match_status: string; matched_entry_id: string | null; transfer_entry_id: string | null; locked: boolean }

function toStatement(r: StatementRow): BankStatement {
  return {
    id: r.id, account_id: r.account_id, filename: r.filename, imported_at: iso(r.imported_at) ?? "", opening_minor: r.opening_minor === null ? null : Number(r.opening_minor),
    closing_minor: r.closing_minor === null ? null : Number(r.closing_minor), currency: r.currency, reconciled_at: iso(r.reconciled_at),
    ...(r.line_count !== undefined ? { line_count: Number(r.line_count), unmatched_count: Number(r.unmatched_count ?? 0) } : {}),
  };
}
function toLine(r: LineRow): BankLine {
  return {
    id: r.id, statement_id: r.statement_id, account_id: r.account_id, posted_at: toYmd(r.posted_at), description: r.description, amount_minor: Number(r.amount_minor),
    reference: r.reference, match_status: (["matched", "excluded"].includes(r.match_status) ? r.match_status : "unmatched") as MatchStatus,
    matched_entry_id: r.matched_entry_id, transfer_entry_id: r.transfer_entry_id, locked: Boolean(r.locked),
  };
}
const LINE_COLS = `id, statement_id, account_id, posted_at, description, amount_minor, reference, match_status, matched_entry_id, transfer_entry_id, locked`;

async function bankAccount(dataId: string, accountId: string) {
  const acc = await getAccount(dataId, accountId);
  if (!acc) throw new Error("Account not found");
  if (acc.subtype !== "bank" || acc.type !== "asset") throw new LedgerError(400, "not_bank_account", "Statements can only be imported into a bank account");
  return acc;
}

/* ─── import ───────────────────────────────────────────────────────────── */

const ColIdx = z.number().int().min(-1).max(200);
export const ImportSchema = z
  .object({
    account_id: z.string().min(1).max(100),
    csv: z.string().min(1).max(2_000_000),
    filename: z.string().trim().max(200).nullable().optional(),
    mapping: z.object({ date: ColIdx, description: ColIdx, amount: ColIdx, debit: ColIdx, credit: ColIdx, reference: ColIdx, balance: ColIdx }).strict().optional(),
    date_order: z.enum(["dmy", "mdy"]).optional(),
    opening_minor: z.number().int().nullable().optional(),
    closing_minor: z.number().int().nullable().optional(),
    /** Only parse and report the mapping; nothing is stored. */
    dry_run: z.boolean().optional(),
  })
  .strict();
export type ImportInput = z.infer<typeof ImportSchema>;

export interface ImportResult {
  statement: BankStatement | null;
  headers: string[];
  mapping: BankColumnMap;
  parsed: number;
  inserted: number;
  duplicates: number;
  errors: Array<{ row: number; message: string }>;
  preview: Array<{ posted_at: string; description: string; amount_minor: number; reference: string | null }>;
}

export function lineHash(accountId: string, key: string): string {
  return createHash("sha256").update(`${accountId}|${key}`).digest("hex");
}

export async function importStatement(dataId: string, input: ImportInput): Promise<ImportResult> {
  const acc = await bankAccount(dataId, input.account_id);
  const settings = await getLedgerSettings(dataId);
  const parsed = parseCsv(input.csv, { maxRows: 2000 });
  if (parsed.headers.length === 0) throw new LedgerError(400, "empty_csv", "The file has no header row");
  const mapping = input.mapping ?? guessBankColumns(parsed.headers);
  if (mapping.date < 0 || (mapping.amount < 0 && mapping.debit < 0 && mapping.credit < 0)) {
    throw new LedgerError(422, "unmapped_columns", "Could not find the date and amount columns. Choose them in the column mapping.");
  }
  const mapped = mapBankRows(parsed.rows, mapping, { dateOrder: input.date_order, decimals: minorDigitsFor(acc.currency ?? settings.base_currency) });
  const preview = mapped.rows.slice(0, 10).map((r) => ({ posted_at: r.posted_at, description: r.description, amount_minor: r.amount_minor, reference: r.reference }));
  const base: ImportResult = { statement: null, headers: parsed.headers, mapping, parsed: mapped.rows.length, inserted: 0, duplicates: 0, errors: mapped.errors, preview };
  if (input.dry_run || mapped.rows.length === 0) return base;

  const keys = bankLineKeys(mapped.rows);
  const hashes = keys.map((k) => lineHash(acc.id, k));
  const existing = new Set<string>();
  for (let i = 0; i < hashes.length; i += 500) {
    const rows = await query<{ hash: string }>(`SELECT hash FROM bank_lines WHERE user_id = $1 AND account_id = $2 AND hash = ANY($3::text[])`, [dataId, acc.id, hashes.slice(i, i + 500)]);
    for (const r of rows) existing.add(r.hash);
  }
  const unseen = mapped.rows.map((r, i) => ({ ...r, hash: hashes[i] })).filter((r) => !existing.has(r.hash));
  // A bank feed may have brought the same days in already: each feed line stands for one row of the file.
  const lineKey = (d: string, a: number, t: string | null) => `${d}|${a}|${(t ?? "").toLowerCase().replace(/\s+/g, " ").trim()}`;
  const fromFeed = new Map<string, number>();
  const days = [...new Set(unseen.map((r) => r.posted_at))];
  for (const f of days.length
    ? await query<{ posted_at: string | Date; amount_minor: string; description: string | null }>(
        `SELECT l.posted_at, l.amount_minor, l.description FROM bank_lines l JOIN bank_statements s ON s.id = l.statement_id AND s.user_id = l.user_id WHERE l.user_id = $1 AND l.account_id = $2 AND s.feed_account_id IS NOT NULL AND l.posted_at = ANY($3::date[]) LIMIT 10000`,
        [dataId, acc.id, days]
      )
    : []) {
    const k = lineKey(toYmd(f.posted_at), Number(f.amount_minor), f.description);
    fromFeed.set(k, (fromFeed.get(k) ?? 0) + 1);
  }
  const fresh = unseen.filter((r) => {
    const k = lineKey(r.posted_at, r.amount_minor, r.description || null);
    const left = fromFeed.get(k) ?? 0;
    if (left > 0) fromFeed.set(k, left - 1);
    return left === 0;
  });
  const withBalance = mapped.rows.filter((r) => r.balance_minor !== null);
  // Newest-first exports list the closing line first; put them in time order so same-day lines sort right.
  if (withBalance.length > 1 && withBalance[0].posted_at > withBalance[withBalance.length - 1].posted_at) withBalance.reverse();
  const closing = input.closing_minor ?? (withBalance.length ? withBalance.sort((a, b) => a.posted_at.localeCompare(b.posted_at))[withBalance.length - 1].balance_minor : null);
  const statementId = randomUUID();
  await query(
    `INSERT INTO bank_statements (id, user_id, account_id, filename, opening_minor, closing_minor, currency) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [statementId, dataId, acc.id, input.filename ?? null, input.opening_minor ?? null, closing, (acc.currency ?? settings.base_currency).toUpperCase()]
  );
  let inserted = 0;
  for (let i = 0; i < fresh.length; i += 200) {
    const chunk = fresh.slice(i, i + 200);
    const values: string[] = [];
    const params: unknown[] = [];
    for (const r of chunk) {
      const b = params.length;
      values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9})`);
      params.push(randomUUID(), dataId, statementId, acc.id, r.posted_at, r.description || null, r.amount_minor, r.reference, r.hash);
    }
    const rows = await query<{ id: string }>(
      `INSERT INTO bank_lines (id, user_id, statement_id, account_id, posted_at, description, amount_minor, reference, hash) VALUES ${values.join(", ")}
       ON CONFLICT (user_id, account_id, hash) DO NOTHING RETURNING id`,
      params
    );
    inserted += rows.length;
  }
  const statement = await getStatement(dataId, statementId);
  return { ...base, statement, inserted, duplicates: mapped.rows.length - inserted };
}

export async function getStatement(dataId: string, id: string): Promise<BankStatement | null> {
  const r = await queryOne<StatementRow>(
    `SELECT s.*, (SELECT COUNT(*) FROM bank_lines l WHERE l.user_id = s.user_id AND l.statement_id = s.id) AS line_count,
            (SELECT COUNT(*) FROM bank_lines l WHERE l.user_id = s.user_id AND l.statement_id = s.id AND l.match_status = 'unmatched') AS unmatched_count
       FROM bank_statements s WHERE s.user_id = $1 AND s.id = $2`,
    [dataId, id]
  );
  return r ? toStatement(r) : null;
}

export async function listStatements(dataId: string, opts: { account_id?: string | null; limit?: number } = {}): Promise<BankStatement[]> {
  const rows = await query<StatementRow>(
    `SELECT s.id, s.account_id, s.filename, s.imported_at, s.opening_minor, s.closing_minor, s.currency, s.reconciled_at,
            (SELECT COUNT(*) FROM bank_lines l WHERE l.user_id = s.user_id AND l.statement_id = s.id) AS line_count,
            (SELECT COUNT(*) FROM bank_lines l WHERE l.user_id = s.user_id AND l.statement_id = s.id AND l.match_status = 'unmatched') AS unmatched_count
       FROM bank_statements s WHERE s.user_id = $1 AND ($2::text IS NULL OR s.account_id = $2) ORDER BY s.imported_at DESC, s.id DESC LIMIT $3`,
    [dataId, opts.account_id ?? null, Math.min(Math.max(opts.limit ?? 50, 1), 200)]
  );
  return rows.map(toStatement);
}

export async function listLines(dataId: string, opts: { statement_id?: string | null; account_id?: string | null; status?: string | null; limit?: number } = {}): Promise<BankLine[]> {
  const rows = await query<LineRow>(
    `SELECT ${LINE_COLS} FROM bank_lines WHERE user_id = $1 AND ($2::text IS NULL OR statement_id = $2) AND ($3::text IS NULL OR account_id = $3) AND ($4::text IS NULL OR match_status = $4)
      ORDER BY posted_at ASC, id ASC LIMIT $5`,
    [dataId, opts.statement_id ?? null, opts.account_id ?? null, opts.status && ["unmatched", "matched", "excluded"].includes(opts.status) ? opts.status : null, Math.min(Math.max(opts.limit ?? 200, 1), 1000)]
  );
  return rows.map(toLine);
}

export async function getLine(dataId: string, id: string): Promise<BankLine | null> {
  const r = await queryOne<LineRow>(`SELECT ${LINE_COLS} FROM bank_lines WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return r ? toLine(r) : null;
}

/* ─── suggestions ──────────────────────────────────────────────────────── */

/**
 * Posted entries within ±3 days of the line that move cash and are not already matched to another line.
 * Till cash is not on a bank statement: it reaches the bank through a safe drop, whose bank side is what matches.
 */
export async function suggestMatches(dataId: string, lineId: string, limit = 5): Promise<MatchSuggestion[]> {
  const line = await getLine(dataId, lineId);
  if (!line) throw new Error("Bank line not found");
  const st = await getStatement(dataId, line.statement_id);
  const rows = await query<{ entry_id: string; number: number; entry_date: string | Date; memo: string | null; amount: string }>(
    `SELECT e.id AS entry_id, e.number, e.entry_date, e.memo, SUM(l.debit_minor - l.credit_minor) AS amount
       FROM journal_entries e
       JOIN journal_lines l ON l.entry_id = e.id AND l.user_id = e.user_id
       JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
      WHERE e.user_id = $1 AND e.status = 'posted' AND e.source_kind NOT IN ('bank_transfer', 'reversal') AND a.subtype = 'bank' AND COALESCE(a.system_key, '') <> 'cash_drawer' AND l.currency = $5
        AND e.entry_date >= $2::date AND e.entry_date <= $3::date
        AND NOT EXISTS (SELECT 1 FROM bank_lines b WHERE b.user_id = e.user_id AND b.matched_entry_id = e.id AND b.id <> $4)
      GROUP BY e.id, e.number, e.entry_date, e.memo
      LIMIT 500`,
    [dataId, addDaysYmd(line.posted_at, -MATCH_WINDOW_DAYS), addDaysYmd(line.posted_at, MATCH_WINDOW_DAYS), line.id, st?.currency ?? ""]
  );
  const ranked = rankMatches(line, rows.map((r) => ({ entry_id: r.entry_id, number: Number(r.number), entry_date: toYmd(r.entry_date), memo: r.memo, amount_minor: Number(r.amount) })));
  return ranked.slice(0, Math.min(Math.max(limit, 1), 20));
}

/** Score at or above which `autoMatch` links a line without review (amount + date + reference). */
export const AUTO_MATCH_SCORE = 85;

export async function autoMatch(dataId: string, statementId: string, actorId?: string | null): Promise<{ matched: number; reviewed: number }> {
  const lines = await listLines(dataId, { statement_id: statementId, status: "unmatched", limit: 1000 });
  let matched = 0;
  const used = new Set<string>();
  for (const l of lines) {
    const sugg = (await suggestMatches(dataId, l.id, 3)).filter((s) => !used.has(s.entry_id));
    const top = sugg[0];
    const clear = top && (top.score >= AUTO_MATCH_SCORE || sugg.length === 1) && (!sugg[1] || sugg[1].score < top.score);
    if (!clear) continue;
    try {
      await matchLine(dataId, l.id, top.entry_id, actorId);
      used.add(top.entry_id);
      matched += 1;
    } catch (err) {
      console.error(`[ledger] auto-match ${l.id} failed:`, err);
    }
  }
  return { matched, reviewed: lines.length };
}

/* ─── match / unmatch / categorise ─────────────────────────────────────── */

async function claimLine(dataId: string, lineId: string, from: MatchStatus, to: MatchStatus, entryId: string | null): Promise<boolean> {
  const rows = await query<{ id: string }>(
    `UPDATE bank_lines SET match_status = $4, matched_entry_id = $5 WHERE user_id = $1 AND id = $2 AND match_status = $3 AND locked = FALSE RETURNING id`,
    [dataId, lineId, from, to, entryId]
  );
  return rows.length > 0;
}

/** Two lines matched to one entry at the same moment meet on the entry's row, so only one gets it. */
async function claimMatch(dataId: string, lineId: string, entryId: string): Promise<boolean> {
  let ok = false;
  await withRetry(() =>
    transaction(async (c) => {
      ok = false;
      const entry = await c.query(`UPDATE journal_entries SET status = status WHERE user_id = $1 AND id = $2 AND status = 'posted' RETURNING id`, [dataId, entryId]);
      if (entry.rows.length === 0) throw new LedgerError(409, "not_posted", "Only posted entries can be matched");
      const taken = await c.query(`SELECT id FROM bank_lines WHERE user_id = $1 AND matched_entry_id = $2 AND id <> $3 LIMIT 1`, [dataId, entryId, lineId]);
      if (taken.rows.length > 0) throw new LedgerError(409, "entry_matched", "That entry is already matched to another bank line");
      const r = await c.query(`UPDATE bank_lines SET match_status = 'matched', matched_entry_id = $3 WHERE user_id = $1 AND id = $2 AND match_status = 'unmatched' AND locked = FALSE RETURNING id`, [dataId, lineId, entryId]);
      ok = r.rows.length > 0;
    })
  );
  return ok;
}

export async function matchLine(dataId: string, lineId: string, entryId: string, actorId?: string | null): Promise<BankLine> {
  const line = await getLine(dataId, lineId);
  if (!line) throw new Error("Bank line not found");
  if (line.locked) throw new LedgerError(409, "reconciled", "This line belongs to a reconciled statement");
  if (line.match_status !== "unmatched") throw new LedgerError(409, "already_matched", "Unmatch the line first");
  const entry = await getEntry(dataId, entryId);
  if (!entry) throw new Error("Journal entry not found");
  if (entry.status !== "posted") throw new LedgerError(409, "not_posted", "Only posted entries can be matched");
  const taken = await queryOne<{ id: string }>(`SELECT id FROM bank_lines WHERE user_id = $1 AND matched_entry_id = $2 AND id <> $3 LIMIT 1`, [dataId, entryId, lineId]);
  if (taken) throw new LedgerError(409, "entry_matched", "That entry is already matched to another bank line");
  const bankAccs = await query<{ id: string }>(`SELECT id FROM ledger_accounts WHERE user_id = $1 AND subtype = 'bank' AND COALESCE(system_key, '') <> 'cash_drawer'`, [dataId]);
  const bankIds = new Set(bankAccs.map((a) => a.id));
  const cash = new Map<string, number>();
  for (const l of entry.lines ?? []) if (bankIds.has(l.account_id)) cash.set(l.account_id, (cash.get(l.account_id) ?? 0) + l.debit_minor - l.credit_minor);
  const total = [...cash.values()].reduce((a, b) => a + b, 0);
  if (total !== line.amount_minor) throw new LedgerError(422, "amount_mismatch", `The entry moves ${total} but the bank line is ${line.amount_minor}`);
  if (!(await claimMatch(dataId, lineId, entryId))) throw new LedgerError(409, "already_matched", "The line was matched by someone else");

  // Cash recorded on clearing / another bank account: move it into this bank account.
  const transfer: PostLine[] = [];
  for (const [acc, amt] of cash) {
    if (acc === line.account_id || amt === 0) continue;
    transfer.push({ account_id: line.account_id, debit: amt > 0 ? amt : 0, credit: amt < 0 ? -amt : 0, memo: line.description ?? "Bank transfer" });
    transfer.push({ account_id: acc, debit: amt < 0 ? -amt : 0, credit: amt > 0 ? amt : 0, memo: line.description ?? "Bank transfer" });
  }
  if (transfer.length > 0) {
    try {
      const prior = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1 AND source_kind = 'bank_transfer' AND source_id = $2`, [dataId, lineId]);
      const t = await postEntry(dataId, {
        entry_date: line.posted_at, memo: `Settlement to bank: ${entry.memo ?? `#${entry.number}`}`, source_kind: "bank_transfer", source_id: lineId,
        source_event_id: `${entryId}:${Number(prior?.n ?? 0)}`, currency: entry.currency, fx_rate: Number(entry.fx_rate) || 1, lines: transfer, created_by: actorId ?? null, onClosed: "next_open",
      });
      await query(`UPDATE bank_lines SET transfer_entry_id = $3 WHERE user_id = $1 AND id = $2`, [dataId, lineId, t.entry.id]);
    } catch (err) {
      await claimLine(dataId, lineId, "matched", "unmatched", null);
      throw err;
    }
  }
  void emitEvent(dataId, { type: "bank.line_matched", entity: "bank_line", entityId: lineId, data: { entry_id: entryId, amount_minor: line.amount_minor, posted_at: line.posted_at, kind: "match" } });
  const out = await getLine(dataId, lineId);
  if (!out) throw new Error("Bank line not found");
  return out;
}

export async function unmatchLine(dataId: string, lineId: string, actorId?: string | null): Promise<BankLine> {
  const line = await getLine(dataId, lineId);
  if (!line) throw new Error("Bank line not found");
  if (line.locked) throw new LedgerError(409, "reconciled", "This line belongs to a reconciled statement");
  if (line.match_status === "unmatched") return line;
  if (line.transfer_entry_id) {
    await reverseEntry(dataId, line.transfer_entry_id, { entry_date: line.posted_at, actorId, onClosed: "next_open", ignoreBankMatch: true, memo: "Bank match undone" });
  }
  // A categorised line owns its entry: reverse it too.
  if (line.matched_entry_id) {
    const e = await queryOne<{ source_kind: string; source_id: string; status: string }>(`SELECT source_kind, source_id, status FROM journal_entries WHERE user_id = $1 AND id = $2`, [dataId, line.matched_entry_id]);
    if (e?.source_kind === "bank_line" && e.source_id === line.id && e.status === "posted") {
      await reverseEntry(dataId, line.matched_entry_id, { entry_date: line.posted_at, actorId, onClosed: "next_open", ignoreBankMatch: true, memo: "Bank categorisation undone" });
    }
  }
  const rows = await query<{ id: string }>(
    `UPDATE bank_lines SET match_status = 'unmatched', matched_entry_id = NULL, transfer_entry_id = NULL WHERE user_id = $1 AND id = $2 AND locked = FALSE RETURNING id`,
    [dataId, lineId]
  );
  if (rows.length === 0) throw new LedgerError(409, "reconciled", "This line belongs to a reconciled statement");
  const out = await getLine(dataId, lineId);
  if (!out) throw new Error("Bank line not found");
  return out;
}

export async function setExcluded(dataId: string, lineId: string, excluded: boolean): Promise<BankLine> {
  const ok = excluded ? await claimLine(dataId, lineId, "unmatched", "excluded", null) : await claimLine(dataId, lineId, "excluded", "unmatched", null);
  if (!ok) throw new LedgerError(409, "invalid_state", excluded ? "Only unmatched lines can be excluded" : "Line is not excluded");
  const out = await getLine(dataId, lineId);
  if (!out) throw new Error("Bank line not found");
  return out;
}

export const CategoriseSchema = z
  .object({
    line_id: z.string().min(1).max(100),
    account_id: z.string().min(1).max(100),
    tax_rate_id: z.string().max(100).nullable().optional(),
    memo: z.string().trim().max(500).nullable().optional(),
    contact_id: z.string().max(100).nullable().optional(),
  })
  .strict();
export type CategoriseInput = z.infer<typeof CategoriseSchema>;

/**
 * Create the journal entry for an unexplained bank line (bank fees, a card
 * purchase, interest) and match the line to it. With a tax rate the amount is
 * treated as tax-inclusive: money out reclaims input tax, money in owes output tax.
 */
export async function categoriseLine(dataId: string, input: CategoriseInput, actorId?: string | null): Promise<{ line: BankLine; entry_id: string }> {
  const line = await getLine(dataId, input.line_id);
  if (!line) throw new Error("Bank line not found");
  if (line.locked) throw new LedgerError(409, "reconciled", "This line belongs to a reconciled statement");
  if (line.match_status !== "unmatched") throw new LedgerError(409, "already_matched", "Unmatch the line first");
  const target = await getAccount(dataId, input.account_id);
  if (!target || target.archived_at) throw new Error("Account not found");
  if (target.id === line.account_id) throw new LedgerError(400, "same_account", "Choose the account that explains the money, not the bank account itself");
  const st = await getStatement(dataId, line.statement_id);
  let rateBp = 0;
  let taxRateId: string | null = null;
  if (input.tax_rate_id) {
    const tr = await getTaxRate(dataId, input.tax_rate_id);
    if (!tr) throw new Error("Tax rate not found");
    rateBp = tr.rate_bp;
    taxRateId = tr.id;
  }
  const { net, tax } = splitInclusive(line.amount_minor, rateBp);
  const map = await accountKeyMap(dataId);
  const memo = input.memo ?? line.description ?? "Bank line";
  const lines: PostLine[] = [];
  const gross = Math.abs(line.amount_minor);
  if (line.amount_minor > 0) {
    lines.push({ account_id: line.account_id, debit: gross, credit: 0, memo });
    lines.push({ account_id: target.id, debit: 0, credit: net, memo, contact_id: input.contact_id ?? null });
    if (tax > 0) lines.push({ account_id: map.get("tax_payable") ?? "", debit: 0, credit: tax, memo: "Output tax", tax_rate_id: taxRateId });
  } else {
    lines.push({ account_id: target.id, debit: net, credit: 0, memo, contact_id: input.contact_id ?? null });
    if (tax > 0) lines.push({ account_id: map.get("tax_receivable") ?? "", debit: tax, credit: 0, memo: "Input tax", tax_rate_id: taxRateId });
    lines.push({ account_id: line.account_id, debit: 0, credit: gross, memo });
  }
  const res = await postEntry(dataId, {
    entry_date: line.posted_at, memo, source_kind: "bank_line", source_id: line.id, source_event_id: `cat:${Date.now()}`, currency: st?.currency ?? (await getLedgerSettings(dataId)).base_currency,
    lines, created_by: actorId ?? null, onClosed: "reject",
  });
  const claimed = await claimLine(dataId, line.id, "unmatched", "matched", res.entry.id);
  if (!claimed) {
    await reverseEntry(dataId, res.entry.id, { entry_date: line.posted_at, onClosed: "next_open", ignoreBankMatch: true, memo: "Categorisation raced with another match" }).catch(() => undefined);
    throw new LedgerError(409, "already_matched", "The line was matched by someone else");
  }
  void emitEvent(dataId, { type: "bank.line_matched", entity: "bank_line", entityId: line.id, data: { entry_id: res.entry.id, amount_minor: line.amount_minor, posted_at: line.posted_at, kind: "categorise", account_id: target.id } });
  const out = await getLine(dataId, line.id);
  if (!out) throw new Error("Bank line not found");
  return { line: out, entry_id: res.entry.id };
}

/* ─── reconcile ────────────────────────────────────────────────────────── */

export interface ReconcileSummary {
  statement: BankStatement;
  statement_closing_minor: number | null;
  /** Ledger balance of the bank account on the last statement day (statement currency). */
  ledger_balance_minor: number;
  difference_minor: number | null;
  through: string | null;
  counts: { matched: number; unmatched: number; excluded: number };
  unreconciled: BankLine[];
  can_reconcile: boolean;
}

export async function reconcileSummary(dataId: string, statementId: string): Promise<ReconcileSummary> {
  const statement = await getStatement(dataId, statementId);
  if (!statement) throw new Error("Statement not found");
  // Counts and the cut-off come from every line: a statement may hold more lines than one page lists.
  const [unmatched, agg] = await Promise.all([
    listLines(dataId, { statement_id: statementId, status: "unmatched", limit: 1000 }),
    query<{ match_status: string; n: string; through: string | null }>(`SELECT match_status, COUNT(*) AS n, MAX(posted_at)::text AS through FROM bank_lines WHERE user_id = $1 AND statement_id = $2 GROUP BY match_status`, [dataId, statementId]),
  ]);
  const through = agg.reduce<string | null>((a, r) => (r.through && (!a || r.through > a) ? r.through : a), null);
  const bal = await queryOne<{ bal: string | null }>(
    `SELECT SUM(l.debit_minor - l.credit_minor) AS bal FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
      WHERE l.user_id = $1 AND l.account_id = $2 AND l.currency = $3 AND e.status IN ('posted', 'reversed') AND ($4::date IS NULL OR e.entry_date <= $4::date)`,
    [dataId, statement.account_id, statement.currency, through]
  );
  const ledger = Number(bal?.bal ?? 0);
  const counts = { matched: 0, unmatched: 0, excluded: 0 };
  for (const r of agg) if (r.match_status === "matched" || r.match_status === "unmatched" || r.match_status === "excluded") counts[r.match_status] += Number(r.n);
  const difference = statement.closing_minor === null ? null : statement.closing_minor - ledger;
  return {
    statement, statement_closing_minor: statement.closing_minor, ledger_balance_minor: ledger, difference_minor: difference, through, counts,
    unreconciled: unmatched, can_reconcile: counts.unmatched === 0 && (difference === null || difference === 0) && !statement.reconciled_at,
  };
}

/** Lock a fully matched statement. Locked lines (and their entries) can no longer be unmatched or reversed. */
export async function reconcileStatement(dataId: string, statementId: string, actorId: string): Promise<ReconcileSummary> {
  const s = await reconcileSummary(dataId, statementId);
  if (s.statement.reconciled_at) return s;
  if (s.counts.unmatched > 0) throw new LedgerError(409, "unmatched_lines", `${s.counts.unmatched} line${s.counts.unmatched === 1 ? " is" : "s are"} still unmatched`);
  if (s.difference_minor !== null && s.difference_minor !== 0) throw new LedgerError(409, "balance_difference", `Statement and ledger differ by ${s.difference_minor}`);
  await withRetry(async () => {
    await query(`UPDATE bank_lines SET locked = TRUE WHERE user_id = $1 AND statement_id = $2 AND locked = FALSE`, [dataId, statementId]);
    await query(`UPDATE bank_statements SET reconciled_at = NOW(), reconciled_by = $3 WHERE user_id = $1 AND id = $2 AND reconciled_at IS NULL`, [dataId, statementId, actorId]);
  });
  return reconcileSummary(dataId, statementId);
}
