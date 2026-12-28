import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { LedgerError, isPeriodKey, isYmd, nextPeriodKey, periodEnd, periodKeyOf, periodStart, toYmd } from "./types";

/**
 * Accounting periods (calendar months). A period with no row is open.
 *
 * Policy (documented in docs/ACCOUNTING.md and journal.ts): manual posts and
 * reversals into a closed period are rejected with 409 `period_closed`;
 * automatic postings move to the first day of the next open period with a
 * memo note, so a closed month is never altered after the fact.
 */

export interface PeriodRow {
  period_key: string;
  status: "open" | "closed";
  closed_at: string | null;
  closed_by: string | null;
}

const iso = (v: string | Date | null): string | null => (v === null ? null : v instanceof Date ? v.toISOString() : String(v));

export async function isPeriodClosed(dataId: string, periodKey: string): Promise<boolean> {
  const r = await queryOne<{ status: string }>(`SELECT status FROM ledger_periods WHERE user_id = $1 AND period_key = $2`, [dataId, periodKey]);
  return r?.status === "closed";
}

/** First date on/after `ymd` that falls in an open period (the date itself when its period is open). */
export async function firstOpenDate(dataId: string, ymd: string): Promise<string> {
  const closed = await query<{ period_key: string }>(`SELECT period_key FROM ledger_periods WHERE user_id = $1 AND status = 'closed' AND period_key >= $2`, [dataId, periodKeyOf(ymd)]);
  const set = new Set(closed.map((r) => r.period_key));
  let key = periodKeyOf(ymd);
  if (!set.has(key)) return ymd;
  for (let i = 0; i < 600 && set.has(key); i++) key = nextPeriodKey(key);
  return periodStart(key);
}

export async function listPeriods(dataId: string): Promise<PeriodRow[]> {
  const rows = await query<{ period_key: string; status: string; closed_at: string | Date | null; closed_by: string | null }>(
    `SELECT period_key, status, closed_at, closed_by FROM ledger_periods WHERE user_id = $1 ORDER BY period_key DESC LIMIT 240`,
    [dataId]
  );
  return rows.map((r) => ({ period_key: r.period_key, status: r.status === "closed" ? "closed" : "open", closed_at: iso(r.closed_at), closed_by: r.closed_by }));
}

/** Months with activity plus the current month, newest first, merged with their stored status. */
export async function periodOverview(dataId: string, today = toYmd(new Date())): Promise<PeriodRow[]> {
  const [stored, active] = await Promise.all([
    listPeriods(dataId),
    query<{ period_key: string }>(`SELECT DISTINCT period_key FROM journal_entries WHERE user_id = $1 ORDER BY period_key DESC LIMIT 36`, [dataId]),
  ]);
  const by = new Map(stored.map((p) => [p.period_key, p]));
  for (const a of active) if (!by.has(a.period_key)) by.set(a.period_key, { period_key: a.period_key, status: "open", closed_at: null, closed_by: null });
  const cur = periodKeyOf(today);
  if (!by.has(cur)) by.set(cur, { period_key: cur, status: "open", closed_at: null, closed_by: null });
  return [...by.values()].sort((a, b) => b.period_key.localeCompare(a.period_key));
}

export interface ChecklistItem {
  key: "drafts" | "unreconciled" | "tie_out";
  ok: boolean;
  count: number;
  detail: string;
}
export interface CloseChecklist {
  period_key: string;
  from: string;
  to: string;
  items: ChecklistItem[];
  ready: boolean;
}

/** Pre-close checks. They are advisory: an owner/admin may close with warnings (`force`). */
export async function closeChecklist(dataId: string, periodKey: string): Promise<CloseChecklist> {
  if (!isPeriodKey(periodKey)) throw new LedgerError(400, "invalid_period", "period must be YYYY-MM");
  const from = periodStart(periodKey);
  const to = periodEnd(periodKey);
  const [drafts, unrec] = await Promise.all([
    queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1 AND status = 'draft' AND period_key = $2`, [dataId, periodKey]),
    queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM bank_lines WHERE user_id = $1 AND match_status = 'unmatched' AND posted_at >= $2::date AND posted_at <= $3::date`, [dataId, from, to]),
  ]);
  const { getTieOut } = await import("./reports");
  const tie = await getTieOut(dataId, { from, to });
  const variances = tie.rows.filter((r) => !r.ok);
  const items: ChecklistItem[] = [
    { key: "drafts", ok: Number(drafts?.n ?? 0) === 0, count: Number(drafts?.n ?? 0), detail: "Draft journal entries dated in this period" },
    { key: "unreconciled", ok: Number(unrec?.n ?? 0) === 0, count: Number(unrec?.n ?? 0), detail: "Unmatched bank lines dated in this period" },
    { key: "tie_out", ok: variances.length === 0, count: variances.length, detail: variances.length ? variances.map((v) => `${v.check} ${v.currency} variance ${v.variance_minor}`).join("; ") : "Receivables, payables and tax tie out" },
  ];
  return { period_key: periodKey, from, to, items, ready: items.every((i) => i.ok) };
}

export async function closePeriod(dataId: string, periodKey: string, actorId: string, opts: { force?: boolean } = {}): Promise<{ period: PeriodRow; checklist: CloseChecklist }> {
  const checklist = await closeChecklist(dataId, periodKey);
  const drafts = checklist.items.find((i) => i.key === "drafts");
  if (drafts && !drafts.ok) throw new LedgerError(409, "drafts_pending", `Post or delete the ${drafts.count} draft entr${drafts.count === 1 ? "y" : "ies"} in ${periodKey} first`);
  if (!checklist.ready && !opts.force) throw new LedgerError(409, "checklist_incomplete", "The close checklist has open items. Resolve them or close with force.");
  const rows = await query<{ period_key: string }>(
    `INSERT INTO ledger_periods (user_id, period_key, status, closed_at, closed_by) VALUES ($1, $2, 'closed', NOW(), $3)
     ON CONFLICT (user_id, period_key) DO UPDATE SET status = 'closed', closed_at = NOW(), closed_by = $3 WHERE ledger_periods.status <> 'closed'
     RETURNING period_key`,
    [dataId, periodKey, actorId]
  );
  if (rows.length > 0) {
    void emitEvent(dataId, { type: "ledger.period_closed", entity: "ledger_period", entityId: periodKey, data: { period_key: periodKey, forced: Boolean(opts.force && !checklist.ready), closed_by: actorId } });
  }
  const period = (await listPeriods(dataId)).find((p) => p.period_key === periodKey);
  if (!period) throw new Error("Period not found");
  return { period, checklist };
}

export async function reopenPeriod(dataId: string, periodKey: string): Promise<PeriodRow> {
  if (!isPeriodKey(periodKey)) throw new LedgerError(400, "invalid_period", "period must be YYYY-MM");
  await query(`UPDATE ledger_periods SET status = 'open', closed_at = NULL, closed_by = NULL WHERE user_id = $1 AND period_key = $2`, [dataId, periodKey]);
  return { period_key: periodKey, status: "open", closed_at: null, closed_by: null };
}

export function assertYmd(v: unknown, name: string): string {
  if (!isYmd(v)) throw new LedgerError(400, "invalid_date", `${name} must be YYYY-MM-DD`);
  return v;
}
