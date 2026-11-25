import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { ensureClockSettings } from "@/lib/timeclock/settings";
import { payrollExport, type PayrollExport } from "./payroll";
import { isValidYmd } from "./pure";
import { WorkforceError } from "./staff";

/**
 * Pay runs: a frozen copy of the payroll export that a manager approves.
 * Payslips are printed only from approved runs. These are records of hours and
 * gross pay: nothing here works out tax, social charges or net pay.
 */

export const PayRunInputSchema = z.object({ from: z.string(), to: z.string(), pay_date: z.string().nullable().optional(), note: z.string().trim().max(500).nullable().optional() }).strict();
export type PayRunInput = z.infer<typeof PayRunInputSchema>;

export interface PayRunLine {
  id: string;
  staff_id: string;
  display_name: string;
  role_title: string | null;
  employment_type: string | null;
  currency: string;
  hourly_rate_minor: number;
  regular_hours: number;
  overtime_hours: number;
  paid_leave_hours: number;
  unpaid_leave_hours: number;
  gross_minor: number;
  reimbursement_minor: number;
}
export interface PayRun {
  id: string;
  number: number;
  period_from: string;
  period_to: string;
  pay_date: string | null;
  timezone: string;
  status: "draft" | "approved";
  totals: Record<string, number>;
  note: string | null;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  line_count?: number;
}

interface RunRow { id: string; number: number; period_from: string; period_to: string; pay_date: string | null; timezone: string; status: string; totals: string; note: string | null; created_by: string | null; approved_by: string | null; approved_at: string | Date | null; created_at: string | Date; line_count?: string }
interface LineRow { id: string; staff_id: string; display_name: string; role_title: string | null; employment_type: string | null; currency: string; hourly_rate_minor: string; regular_hours: string; overtime_hours: string; paid_leave_hours: string; unpaid_leave_hours: string; gross_minor: string; reimbursement_minor: string }

const RUN_COLS = "r.id, r.number, r.period_from::text AS period_from, r.period_to::text AS period_to, r.pay_date::text AS pay_date, r.timezone, r.status, r.totals, r.note, r.created_by, r.approved_by, r.approved_at, r.created_at";
const LINE_COLS = "l.id, l.staff_id, l.display_name, l.role_title, l.employment_type, l.currency, l.hourly_rate_minor, l.regular_hours, l.overtime_hours, l.paid_leave_hours, l.unpaid_leave_hours, l.gross_minor, l.reimbursement_minor";
const iso = (v: string | Date) => new Date(v).toISOString();

function parseTotals(raw: string): Record<string, number> {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(raw) as Record<string, unknown>).map(([k, v]) => [k, Number(v) || 0]));
  } catch {
    return {};
  }
}
function toRun(r: RunRow): PayRun {
  return {
    id: r.id, number: Number(r.number), period_from: r.period_from, period_to: r.period_to, pay_date: r.pay_date, timezone: r.timezone, status: r.status === "approved" ? "approved" : "draft", totals: parseTotals(r.totals), note: r.note,
    created_by: r.created_by, approved_by: r.approved_by, approved_at: r.approved_at ? iso(r.approved_at) : null, created_at: iso(r.created_at), ...(r.line_count !== undefined ? { line_count: Number(r.line_count) } : {}),
  };
}
const toLine = (l: LineRow): PayRunLine => ({
  id: l.id, staff_id: l.staff_id, display_name: l.display_name, role_title: l.role_title, employment_type: l.employment_type, currency: l.currency, hourly_rate_minor: Number(l.hourly_rate_minor), regular_hours: Number(l.regular_hours), overtime_hours: Number(l.overtime_hours),
  paid_leave_hours: Number(l.paid_leave_hours), unpaid_leave_hours: Number(l.unpaid_leave_hours), gross_minor: Number(l.gross_minor), reimbursement_minor: Number(l.reimbursement_minor),
});

/** Lines worth putting on a pay run: someone worked, took leave or is owed an expense. */
function runLines(exp: PayrollExport): Array<Omit<PayRunLine, "id">> {
  return exp.lines
    .map((l) => ({
      staff_id: l.staff_id, display_name: l.display_name, role_title: l.role_title, employment_type: l.employment_type, currency: l.currency, hourly_rate_minor: l.hourly_rate_minor, regular_hours: l.regular_hours, overtime_hours: l.overtime_hours,
      paid_leave_hours: l.paid_leave_hours, unpaid_leave_hours: l.unpaid_leave_hours, gross_minor: l.gross_minor, reimbursement_minor: exp.reimbursements?.[l.staff_id] ?? 0,
    }))
    .filter((l) => l.gross_minor > 0 || l.regular_hours > 0 || l.unpaid_leave_hours > 0 || l.reimbursement_minor > 0);
}

const fingerprint = (lines: Array<Omit<PayRunLine, "id">>): string =>
  [...lines].sort((a, b) => a.staff_id.localeCompare(b.staff_id)).map((l) => [l.staff_id, l.currency, l.hourly_rate_minor, l.regular_hours, l.overtime_hours, l.paid_leave_hours, l.unpaid_leave_hours, l.gross_minor, l.reimbursement_minor].join(",")).join(";");

const grossTotals = (lines: Array<Omit<PayRunLine, "id">>) => lines.reduce<Record<string, number>>((t, l) => ({ ...t, [l.currency]: (t[l.currency] ?? 0) + l.gross_minor }), {});

export async function listPayRuns(dataId: string, opts: { status?: string | null; limit?: number } = {}): Promise<PayRun[]> {
  const status = opts.status === "draft" || opts.status === "approved" ? opts.status : null;
  return (
    await query<RunRow>(
      `SELECT ${RUN_COLS}, (SELECT COUNT(*) FROM pay_run_lines l WHERE l.run_id = r.id AND l.user_id = r.user_id)::text AS line_count FROM pay_runs r WHERE r.user_id = $1 AND ($2::text IS NULL OR r.status = $2) ORDER BY r.period_from DESC, r.number DESC LIMIT $3`,
      [dataId, status, Math.min(Math.max(opts.limit ?? 100, 1), 500)]
    )
  ).map(toRun);
}

export async function getPayRun(dataId: string, id: string): Promise<{ run: PayRun; lines: PayRunLine[] } | null> {
  const r = await queryOne<RunRow>(`SELECT ${RUN_COLS} FROM pay_runs r WHERE r.user_id = $1 AND r.id = $2`, [dataId, id]);
  if (!r) return null;
  const lines = await query<LineRow>(`SELECT ${LINE_COLS} FROM pay_run_lines l WHERE l.user_id = $1 AND l.run_id = $2 ORDER BY l.display_name ASC LIMIT 2000`, [dataId, id]);
  return { run: toRun(r), lines: lines.map(toLine) };
}

async function writeLines(client: { query: (sql: string, params: unknown[]) => Promise<unknown> }, dataId: string, runId: string, lines: Array<Omit<PayRunLine, "id">>): Promise<void> {
  await client.query(`DELETE FROM pay_run_lines WHERE user_id = $1 AND run_id = $2`, [dataId, runId]);
  for (let i = 0; i < lines.length; i += 100) {
    const params: unknown[] = [];
    const values = lines.slice(i, i + 100).map((l) => {
      const row = [randomUUID(), dataId, runId, l.staff_id, l.display_name, l.role_title, l.employment_type, l.currency, l.hourly_rate_minor, String(l.regular_hours), String(l.overtime_hours), String(l.paid_leave_hours), String(l.unpaid_leave_hours), l.gross_minor, l.reimbursement_minor];
      const at = params.length;
      params.push(...row);
      return `(${row.map((_, k) => `$${at + k + 1}`).join(", ")})`;
    });
    await client.query(
      `INSERT INTO pay_run_lines (id, user_id, run_id, staff_id, display_name, role_title, employment_type, currency, hourly_rate_minor, regular_hours, overtime_hours, paid_leave_hours, unpaid_leave_hours, gross_minor, reimbursement_minor) VALUES ${values.join(", ")}`,
      params
    );
  }
}

export async function createPayRun(dataId: string, input: PayRunInput, actor: string): Promise<{ run: PayRun; lines: PayRunLine[] }> {
  if (input.pay_date && !isValidYmd(input.pay_date)) throw new WorkforceError(400, "pay_date must be YYYY-MM-DD");
  const exp = await payrollExport(dataId, { from: input.from, to: input.to });
  const lines = runLines(exp);
  if (lines.length === 0) throw new WorkforceError(422, "There are no hours, leave or reimbursements in this period");
  await ensureClockSettings(dataId);
  const id = randomUUID();
  await withRetry(() =>
    transaction(async (client) => {
      const seq = await client.query(`UPDATE time_clock_settings SET pay_seq = pay_seq + 1, updated_at = NOW() WHERE user_id = $1 RETURNING pay_seq::text AS n`, [dataId]);
      await client.query(`INSERT INTO pay_runs (id, user_id, number, period_from, period_to, pay_date, timezone, totals, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [
        id, dataId, Number((seq.rows[0] as { n: string }).n), input.from, input.to, input.pay_date ?? null, exp.timezone, JSON.stringify(grossTotals(lines)), input.note ?? null, actor,
      ]);
      await writeLines(client, dataId, id, lines);
    })
  );
  return (await getPayRun(dataId, id)) as { run: PayRun; lines: PayRunLine[] };
}

/** Rebuild a draft from the current hours. */
export async function refreshPayRun(dataId: string, id: string): Promise<{ run: PayRun; lines: PayRunLine[] }> {
  const cur = await getPayRun(dataId, id);
  if (!cur) throw new WorkforceError(404, "Pay run not found");
  if (cur.run.status !== "draft") throw new WorkforceError(409, "An approved pay run cannot be changed");
  const lines = runLines(await payrollExport(dataId, { from: cur.run.period_from, to: cur.run.period_to }));
  await withRetry(() =>
    transaction(async (client) => {
      const won = await client.query(`UPDATE pay_runs SET totals = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`, [dataId, id, JSON.stringify(grossTotals(lines))]);
      if (won.rows.length === 0) throw new WorkforceError(409, "An approved pay run cannot be changed");
      await writeLines(client, dataId, id, lines);
    })
  );
  return (await getPayRun(dataId, id)) as { run: PayRun; lines: PayRunLine[] };
}

export async function deletePayRun(dataId: string, id: string): Promise<void> {
  await withRetry(() =>
    transaction(async (client) => {
      const r = await client.query(`DELETE FROM pay_runs WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`, [dataId, id]);
      if (r.rows.length === 0) throw new WorkforceError(409, "Only a draft pay run can be deleted");
      await client.query(`DELETE FROM pay_run_lines WHERE user_id = $1 AND run_id = $2`, [dataId, id]);
    })
  );
}

/**
 * Approve: the hours must not have changed since the draft was built, and no
 * one may already be on an approved run that covers any of the same days. The
 * settings row is the serialisation point, so two overlapping drafts approved
 * at the same moment end with one approved.
 */
export async function approvePayRun(dataId: string, id: string, actor: string): Promise<{ run: PayRun; lines: PayRunLine[]; ledger: { posted: number; skipped: number; errors: number } | null }> {
  const cur = await getPayRun(dataId, id);
  if (!cur) throw new WorkforceError(404, "Pay run not found");
  if (cur.run.status !== "draft") throw new WorkforceError(409, "This pay run is already approved");
  const fresh = runLines(await payrollExport(dataId, { from: cur.run.period_from, to: cur.run.period_to }));
  if (fingerprint(fresh) !== fingerprint(cur.lines)) throw new WorkforceError(409, "Hours, leave or rates changed since this draft was built. Refresh it and check it again.");
  await ensureClockSettings(dataId);
  await withRetry(() =>
    transaction(async (client) => {
      await client.query(`UPDATE time_clock_settings SET updated_at = NOW() WHERE user_id = $1`, [dataId]);
      const clash = await client.query(
        `SELECT r.number FROM pay_runs r WHERE r.user_id = $1 AND r.id <> $2 AND r.status = 'approved' AND r.period_from <= $4::date AND r.period_to >= $3::date
            AND EXISTS (SELECT 1 FROM pay_run_lines a JOIN pay_run_lines b ON b.staff_id = a.staff_id AND b.user_id = a.user_id WHERE a.user_id = $1 AND a.run_id = $2 AND b.run_id = r.id) LIMIT 1`,
        [dataId, id, cur.run.period_from, cur.run.period_to]
      );
      if (clash.rows.length > 0) throw new WorkforceError(409, `Pay run ${(clash.rows[0] as { number: number }).number} already pays some of these people for overlapping dates`);
      const won = await client.query(`UPDATE pay_runs SET status = 'approved', approved_by = $3, approved_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`, [dataId, id, actor]);
      if (won.rows.length === 0) throw new WorkforceError(409, "This pay run is already approved");
    })
  );
  const done = (await getPayRun(dataId, id)) as { run: PayRun; lines: PayRunLine[] };
  await emitEvent(dataId, { type: "payroll.run_approved", entity: "pay_run", entityId: id, data: { number: done.run.number, from: done.run.period_from, to: done.run.period_to, totals: done.run.totals } });
  const { postPayRun } = await import("@/lib/ledger/posting");
  const ledger = await postPayRun(dataId, id).catch((err) => {
    console.error("[pay-runs] ledger posting failed (the sweep retries):", err);
    return null;
  });
  return { ...done, ledger };
}

/** Payslips of one person, approved runs only. */
export async function listPayslips(dataId: string, staffId: string, limit = 60): Promise<Array<{ run: PayRun; line: PayRunLine }>> {
  const rows = await query<LineRow & { run_id: string }>(
    `SELECT ${LINE_COLS}, l.run_id FROM pay_run_lines l JOIN pay_runs r ON r.id = l.run_id AND r.user_id = l.user_id WHERE l.user_id = $1 AND l.staff_id = $2 AND r.status = 'approved' ORDER BY r.period_from DESC LIMIT $3`,
    [dataId, staffId, Math.min(Math.max(limit, 1), 200)]
  );
  if (rows.length === 0) return [];
  const runs = new Map((await query<RunRow>(`SELECT ${RUN_COLS} FROM pay_runs r WHERE r.user_id = $1 AND r.id = ANY($2::text[])`, [dataId, [...new Set(rows.map((r) => r.run_id))]])).map((r) => [r.id, toRun(r)]));
  return rows.flatMap((r) => {
    const run = runs.get(r.run_id);
    return run ? [{ run, line: toLine(r) }] : [];
  });
}

export async function getPayslip(dataId: string, lineId: string): Promise<{ run: PayRun; line: PayRunLine } | null> {
  const l = await queryOne<LineRow & { run_id: string }>(`SELECT ${LINE_COLS}, l.run_id FROM pay_run_lines l WHERE l.user_id = $1 AND l.id = $2`, [dataId, lineId]);
  if (!l) return null;
  const r = await queryOne<RunRow>(`SELECT ${RUN_COLS} FROM pay_runs r WHERE r.user_id = $1 AND r.id = $2 AND r.status = 'approved'`, [dataId, l.run_id]);
  return r ? { run: toRun(r), line: toLine(l) } : null;
}
