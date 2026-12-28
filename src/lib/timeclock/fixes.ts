import { randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { orgTimezone } from "@/lib/calendar/booking";
import { emitEvent } from "@/lib/events/bus";
import { rateLimitAsync } from "@/lib/request-limits";
import { matchShift, releaseOpenSlot } from "@/lib/workforce/attendance";
import { localDate } from "@/lib/workforce/pure";
import { staffNames, WorkforceError } from "@/lib/workforce/staff";
import { FIX_PROBLEM_TEXT, netMinutes, resolveFix } from "./pure";

/**
 * Missed punch fixes. The worker asks, a manager decides; nobody decides their
 * own request (the workspace owner excepted, so a one-person team is not
 * stuck). A decision is claimed with a conditional UPDATE, so two managers
 * pressing approve at once change the hours once.
 */

const Iso = Timestamp;

export const FixInputSchema = z
  .object({
    attendance_id: z.string().trim().min(1).max(100).nullable().optional(),
    clock_in: Iso.nullable().optional(),
    clock_out: Iso.nullable().optional(),
    break_minutes: z.number().int().min(0).max(600).nullable().optional(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export type FixInput = z.infer<typeof FixInputSchema>;

export interface FixDTO {
  id: string;
  staff_id: string;
  staff_name: string | null;
  attendance_id: string | null;
  clock_in: string | null;
  clock_out: string | null;
  break_minutes: number | null;
  reason: string;
  status: "pending" | "approved" | "rejected";
  source: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  /** The punch as it stands now (null when the fix adds a new one). */
  current: { clock_in: string; clock_out: string | null } | null;
}

interface Row {
  id: string;
  staff_id: string;
  attendance_id: string | null;
  clock_in: string | Date | null;
  clock_out: string | Date | null;
  break_minutes: number | null;
  reason: string;
  status: string;
  source: string;
  decided_by: string | null;
  decided_at: string | Date | null;
  decision_note: string | null;
  created_at: string | Date;
  cur_in?: string | Date | null;
  cur_out?: string | Date | null;
}

const iso = (v: string | Date | null | undefined) => (v === null || v === undefined ? null : new Date(v).toISOString());

function toFix(r: Row, names?: Map<string, string>): FixDTO {
  const curIn = iso(r.cur_in);
  return {
    id: r.id,
    staff_id: r.staff_id,
    staff_name: names?.get(r.staff_id) ?? null,
    attendance_id: r.attendance_id,
    clock_in: iso(r.clock_in),
    clock_out: iso(r.clock_out),
    break_minutes: r.break_minutes === null ? null : Number(r.break_minutes),
    reason: r.reason,
    status: r.status === "approved" || r.status === "rejected" ? r.status : "pending",
    source: r.source,
    decided_by: r.decided_by,
    decided_at: iso(r.decided_at),
    decision_note: r.decision_note,
    created_at: iso(r.created_at) as string,
    current: curIn ? { clock_in: curIn, clock_out: iso(r.cur_out) } : null,
  };
}

const SELECT = `SELECT f.id, f.staff_id, f.attendance_id, f.clock_in, f.clock_out, f.break_minutes, f.reason, f.status, f.source, f.decided_by, f.decided_at, f.decision_note, f.created_at, a.clock_in AS cur_in, a.clock_out AS cur_out
  FROM attendance_fixes f LEFT JOIN attendance a ON a.id = f.attendance_id AND a.user_id = f.user_id`;

export async function listFixes(dataId: string, opts: { status?: string | null; staffId?: string | null; limit?: number } = {}): Promise<FixDTO[]> {
  const status = opts.status === "pending" || opts.status === "approved" || opts.status === "rejected" ? opts.status : null;
  const rows = await query<Row>(`${SELECT} WHERE f.user_id = $1 AND ($2::text IS NULL OR f.status = $2) AND ($3::text IS NULL OR f.staff_id = $3) ORDER BY f.created_at DESC LIMIT $4`, [dataId, status, opts.staffId ?? null, Math.min(Math.max(opts.limit ?? 100, 1), 500)]);
  const names = await staffNames(dataId, rows.map((r) => r.staff_id));
  return rows.map((r) => toFix(r, names));
}

export async function getFix(dataId: string, id: string): Promise<FixDTO | null> {
  const r = await queryOne<Row>(`${SELECT} WHERE f.user_id = $1 AND f.id = $2`, [dataId, id]);
  return r ? toFix(r, await staffNames(dataId, [r.staff_id])) : null;
}

async function ownPunch(dataId: string, staffId: string, id: string): Promise<{ clock_in: string; clock_out: string | null }> {
  const a = await queryOne<{ clock_in: string | Date; clock_out: string | Date | null }>(`SELECT clock_in, clock_out FROM attendance WHERE user_id = $1 AND staff_id = $2 AND id = $3`, [dataId, staffId, id]);
  if (!a) throw new WorkforceError(404, "Time entry not found");
  return { clock_in: new Date(a.clock_in).toISOString(), clock_out: a.clock_out ? new Date(a.clock_out).toISOString() : null };
}

export async function requestFix(dataId: string, staffId: string, input: FixInput, meta: { source: "crew" | "kiosk" | "self" | "manual"; actor: string }): Promise<FixDTO> {
  const rl = await rateLimitAsync(`clock:fix:${dataId}:${staffId}`, 10, 86_400_000);
  if (!rl.allowed) throw new WorkforceError(429, "Too many requests today. Ask your manager directly.");
  const staff = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2 AND active = TRUE`, [dataId, staffId]);
  if (!staff) throw new WorkforceError(404, "Staff member not found");
  const existing = input.attendance_id ? await ownPunch(dataId, staffId, input.attendance_id) : null;
  const check = resolveFix(existing, input);
  if (!check.ok) throw new WorkforceError(400, FIX_PROBLEM_TEXT[check.problem]);
  const id = randomUUID();
  await query(
    `INSERT INTO attendance_fixes (id, user_id, staff_id, attendance_id, clock_in, clock_out, break_minutes, reason, source, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [id, dataId, staffId, input.attendance_id ?? null, input.clock_in ?? null, input.clock_out ?? null, input.break_minutes ?? null, input.reason, meta.source, meta.actor]
  );
  await emitEvent(dataId, { type: "attendance.fix_requested", entity: "attendance_fix", entityId: id, data: { staff_id: staffId, source: meta.source } });
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, "Time fix requested", `${(await staffNames(dataId, [staffId])).get(staffId) ?? "A team member"} asked to correct a clock in or clock out time.`]).catch(() => undefined);
  return (await getFix(dataId, id)) as FixDTO;
}

/** Days that an approved pay run already covers cannot be changed behind its back. */
async function assertNotPaid(dataId: string, staffId: string, times: string[]): Promise<void> {
  const tz = await orgTimezone(dataId);
  const days = [...new Set(times.map((t) => localDate(t, tz)))];
  const row = await queryOne<{ number: number }>(
    `SELECT r.number FROM pay_runs r JOIN pay_run_lines l ON l.run_id = r.id AND l.user_id = r.user_id
      WHERE r.user_id = $1 AND l.staff_id = $2 AND r.status = 'approved' AND EXISTS (SELECT 1 FROM unnest($3::text[]) AS d(day) WHERE d.day::date >= r.period_from AND d.day::date <= r.period_to) LIMIT 1`,
    [dataId, staffId, days]
  );
  if (row) throw new WorkforceError(409, `Pay run ${row.number} already covers these dates. Add the difference to the next pay run instead.`);
}

export interface Decider {
  userId: string;
  role: string;
  /** Staff profile of the person deciding, when they have one. */
  staffId: string | null;
}

export async function decideFix(dataId: string, id: string, decision: "approve" | "reject", by: Decider, note?: string | null): Promise<FixDTO> {
  const fix = await queryOne<Row>(`${SELECT} WHERE f.user_id = $1 AND f.id = $2`, [dataId, id]);
  if (!fix) throw new WorkforceError(404, "Request not found");
  if (by.staffId && by.staffId === fix.staff_id && by.role !== "owner") throw new WorkforceError(403, "You cannot decide your own request");
  if (fix.status !== "pending") throw new WorkforceError(409, "This request was already decided");

  if (decision === "reject") {
    const rows = await query<{ id: string }>(`UPDATE attendance_fixes SET status = 'rejected', decided_by = $3, decided_at = NOW(), decision_note = $4 WHERE user_id = $1 AND id = $2 AND status = 'pending' RETURNING id`, [dataId, id, by.userId, note ?? null]);
    if (!rows[0]) throw new WorkforceError(409, "This request was already decided");
  } else {
    const existing = fix.attendance_id ? await ownPunch(dataId, fix.staff_id, fix.attendance_id) : null;
    const check = resolveFix(existing, { clock_in: iso(fix.clock_in), clock_out: iso(fix.clock_out) });
    if (!check.ok) throw new WorkforceError(409, FIX_PROBLEM_TEXT[check.problem]);
    const { clock_in, clock_out } = check.times;
    await assertNotPaid(dataId, fix.staff_id, [clock_in, clock_out, ...(existing ? [existing.clock_in, ...(existing.clock_out ? [existing.clock_out] : [])] : [])]);
    const shiftId = existing ? null : await matchShift(dataId, fix.staff_id, clock_in);
    const newId = randomUUID();
    let outcome: "ok" | "decided" | "overlap" = "ok";
    await withRetry(() =>
      transaction(async (client) => {
        outcome = "ok";
        const won = await client.query(`UPDATE attendance_fixes SET status = 'approved', decided_by = $3, decided_at = NOW(), decision_note = $4, before = $5, attendance_id = COALESCE(attendance_id, $6) WHERE user_id = $1 AND id = $2 AND status = 'pending' RETURNING id`, [
          dataId, id, by.userId, note ?? null, existing ? JSON.stringify(existing) : null, newId,
        ]);
        if (won.rows.length === 0) {
          outcome = "decided";
          return;
        }
        // Serialise approvals for one person on their slot row, so two approved fixes cannot overlap each other.
        await client.query(`INSERT INTO time_clock_open (id, user_id, staff_id) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET updated_at = NOW()`, [`${dataId}|${fix.staff_id}`, dataId, fix.staff_id]);
        const clash = await client.query(`SELECT id FROM attendance WHERE user_id = $1 AND staff_id = $2 AND id <> $3 AND clock_in < $5::timestamptz AND COALESCE(clock_out, NOW()) > $4::timestamptz LIMIT 1`, [dataId, fix.staff_id, fix.attendance_id ?? newId, clock_in, clock_out]);
        if (clash.rows.length > 0) {
          outcome = "overlap";
          throw new WorkforceError(409, "These times overlap another time entry for the same person");
        }
        const attId = fix.attendance_id ?? newId;
        if (fix.attendance_id) {
          await client.query(`UPDATE attendance SET clock_in = $4, clock_out = $5, open_break_id = NULL WHERE user_id = $1 AND staff_id = $2 AND id = $3`, [dataId, fix.staff_id, attId, clock_in, clock_out]);
          await client.query(`UPDATE attendance_breaks SET ended_at = GREATEST(started_at, LEAST(NOW(), $3::timestamptz)), minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (LEAST(NOW(), $3::timestamptz) - started_at)) / 60))::int WHERE user_id = $1 AND attendance_id = $2 AND ended_at IS NULL`, [dataId, attId, clock_out]);
          await releaseOpenSlot(client, dataId, fix.staff_id, attId);
        } else {
          await client.query(`INSERT INTO attendance (id, user_id, staff_id, shift_id, clock_in, clock_out, source, minutes) VALUES ($1, $2, $3, $4, $5, $6, 'fix', 0)`, [attId, dataId, fix.staff_id, shiftId, clock_in, clock_out]);
        }
        if (fix.break_minutes !== null) {
          // The stated break replaces what was recorded for the shift.
          await client.query(`DELETE FROM attendance_breaks WHERE user_id = $1 AND attendance_id = $2`, [dataId, attId]);
          if (Number(fix.break_minutes) > 0) await client.query(`INSERT INTO attendance_breaks (id, user_id, attendance_id, staff_id, started_at, ended_at, minutes, paid) VALUES ($1, $2, $3, $4, $5, $5, $6, FALSE)`, [randomUUID(), dataId, attId, fix.staff_id, clock_in, Number(fix.break_minutes)]);
        }
        const b = await client.query(`SELECT COALESCE(SUM(minutes), 0)::text AS n FROM attendance_breaks WHERE user_id = $1 AND attendance_id = $2 AND paid = FALSE`, [dataId, attId]);
        await client.query(`UPDATE attendance SET minutes = $3 WHERE user_id = $1 AND id = $2`, [dataId, attId, netMinutes(clock_in, clock_out, Number((b.rows[0] as { n: string }).n) || 0)]);
      })
    );
    if ((outcome as string) === "decided") throw new WorkforceError(409, "This request was already decided");
  }
  await emitEvent(dataId, { type: "attendance.fix_decided", entity: "attendance_fix", entityId: id, data: { staff_id: fix.staff_id, decision: decision === "approve" ? "approved" : "rejected" } });
  return (await getFix(dataId, id)) as FixDTO;
}

/**
 * Cron: people still on the clock past the org's limit are flagged once and the
 * manager is told. Hours are never invented: the row stays open until a fix is approved.
 */
export async function sweepMissedPunches(limit = 200): Promise<{ flagged: number }> {
  const rows = await query<{ id: string; user_id: string; staff_id: string }>(
    `UPDATE attendance SET missed_flagged_at = NOW()
      WHERE id IN (SELECT a.id FROM attendance a LEFT JOIN time_clock_settings s ON s.user_id = a.user_id
                    WHERE a.clock_out IS NULL AND a.missed_flagged_at IS NULL AND a.clock_in < NOW() - (COALESCE(s.max_shift_hours, 16) * INTERVAL '1 hour') ORDER BY a.clock_in ASC LIMIT $1)
        AND missed_flagged_at IS NULL AND clock_out IS NULL RETURNING id, user_id, staff_id`,
    [Math.min(Math.max(limit, 1), 1000)]
  );
  for (const r of rows) {
    const name = (await staffNames(r.user_id, [r.staff_id])).get(r.staff_id) ?? "A team member";
    await emitEvent(r.user_id, { type: "attendance.missed_punch", entity: "attendance", entityId: r.id, data: { staff_id: r.staff_id } });
    await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [r.user_id, "Missed clock out", `${name} is still clocked in past the longest shift. Check the time clock.`]).catch(() => undefined);
  }
  return { flagged: rows.length };
}
