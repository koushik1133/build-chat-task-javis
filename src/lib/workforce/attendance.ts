import { randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import type { PoolClient } from "pg";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { netMinutes } from "@/lib/timeclock/pure";
import { staffNames, WorkforceError } from "./staff";
import { attendanceMinutes, ATTENDANCE_SOURCES, shiftMinutes, type AttendanceDTO, localDate, weekStartOf } from "./pure";

/**
 * Attendance: actual clock in/out per staff member. Crew links write here
 * (src/lib/crew.ts) when the token is linked to a staff profile; managers can
 * add manual rows. Each row is matched to the shift it overlaps (if any) so
 * the UI can show scheduled vs actual.
 */

export interface AttendanceRow {
  id: string;
  user_id: string;
  staff_id: string;
  shift_id: string | null;
  clock_in: string | Date;
  clock_out: string | Date | null;
  source: string;
  minutes: number | null;
  created_at: string | Date;
  shift_starts_at?: string | Date | null;
  shift_ends_at?: string | Date | null;
  shift_break?: number | null;
}

const SELECT = `SELECT a.id, a.user_id, a.staff_id, a.shift_id, a.clock_in, a.clock_out, a.source, a.minutes, a.created_at, s.starts_at AS shift_starts_at, s.ends_at AS shift_ends_at, s.break_minutes AS shift_break
  FROM attendance a LEFT JOIN shifts s ON s.id = a.shift_id AND s.user_id = a.user_id`;

const iso = (v: string | Date) => new Date(v).toISOString();

export function toAttendanceDTO(r: AttendanceRow, names?: Map<string, string>): AttendanceDTO {
  const clock_in = iso(r.clock_in);
  const clock_out = r.clock_out ? iso(r.clock_out) : null;
  const minutes = r.minutes === null || r.minutes === undefined ? attendanceMinutes(clock_in, clock_out) : Number(r.minutes);
  const scheduled = r.shift_starts_at && r.shift_ends_at ? shiftMinutes(iso(r.shift_starts_at), iso(r.shift_ends_at), Number(r.shift_break) || 0) : null;
  return {
    id: r.id,
    staff_id: r.staff_id,
    staff_name: names?.get(r.staff_id) ?? null,
    shift_id: r.shift_id,
    clock_in,
    clock_out,
    source: (ATTENDANCE_SOURCES as readonly string[]).includes(r.source) ? (r.source as AttendanceDTO["source"]) : "manual",
    minutes,
    scheduled_minutes: scheduled,
    variance_minutes: minutes !== null && scheduled !== null ? minutes - scheduled : null,
    created_at: iso(r.created_at),
  };
}

const Iso = Timestamp;

export const AttendanceInputSchema = z
  .object({
    staff_id: z.string().trim().min(1).max(100),
    shift_id: z.string().trim().max(100).nullable().optional(),
    clock_in: Iso,
    clock_out: Iso.nullable().optional(),
  })
  .strict();
export type AttendanceInput = z.infer<typeof AttendanceInputSchema>;

/** The shift this person is scheduled for around `at` (±2h tolerance), or null. */
export async function matchShift(dataId: string, staffId: string, at: string): Promise<string | null> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM shifts WHERE user_id = $1 AND staff_id = $2 AND status <> 'cancelled' AND starts_at <= ($3::timestamptz + INTERVAL '2 hours') AND ends_at >= ($3::timestamptz - INTERVAL '2 hours')
      ORDER BY ABS(EXTRACT(EPOCH FROM (starts_at - $3::timestamptz))) ASC LIMIT 1`,
    [dataId, staffId, at]
  ).catch(() => null);
  return row?.id ?? null;
}

export async function listAttendance(dataId: string, opts: { from?: string | null; to?: string | null; staffId?: string | null; limit?: number } = {}): Promise<AttendanceDTO[]> {
  const params: unknown[] = [dataId];
  const where = [`a.user_id = $1`];
  if (opts.from) {
    params.push(opts.from);
    where.push(`a.clock_in >= $${params.length}`);
  }
  if (opts.to) {
    params.push(opts.to);
    where.push(`a.clock_in < $${params.length}`);
  }
  if (opts.staffId) {
    params.push(opts.staffId);
    where.push(`a.staff_id = $${params.length}`);
  }
  params.push(Math.min(Math.max(opts.limit ?? 500, 1), 5000));
  const rows = await query<AttendanceRow>(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY a.clock_in DESC LIMIT $${params.length}`, params);
  const names = await staffNames(dataId, rows.map((r) => r.staff_id));
  return rows.map((r) => toAttendanceDTO(r, names));
}

export async function createAttendance(dataId: string, input: AttendanceInput, source: AttendanceDTO["source"] = "manual"): Promise<AttendanceDTO> {
  const staff = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, input.staff_id]);
  if (!staff) throw new WorkforceError(400, "staff_id is not a staff profile");
  if (input.clock_out && new Date(input.clock_out).getTime() <= new Date(input.clock_in).getTime()) throw new WorkforceError(400, "clock_out must be after clock_in");
  let shiftId: string | null;
  if (input.shift_id === undefined) shiftId = await matchShift(dataId, input.staff_id, input.clock_in);
  else if (input.shift_id === null) shiftId = null;
  else {
    const shift = await queryOne<{ id: string }>(`SELECT id FROM shifts WHERE user_id = $1 AND id = $2 AND staff_id = $3`, [dataId, input.shift_id, input.staff_id]);
    if (!shift) throw new WorkforceError(400, "shift_id is not a shift for this staff member");
    shiftId = shift.id;
  }
  const id = randomUUID();
  if (!input.clock_out) {
    // An open row is a clock-in: it goes through the same one-at-a-time claim.
    if (!(await insertOpen(dataId, input.staff_id, { id, shiftId: shiftId ?? null, clockIn: input.clock_in, source }))) throw new WorkforceError(409, "This person is already clocked in");
  } else {
    await query(`INSERT INTO attendance (id, user_id, staff_id, shift_id, clock_in, clock_out, source, minutes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
      id,
      dataId,
      input.staff_id,
      shiftId ?? null,
      input.clock_in,
      input.clock_out ?? null,
      source,
      attendanceMinutes(input.clock_in, input.clock_out ?? null),
    ]);
  }
  const row = await queryOne<AttendanceRow>(`${SELECT} WHERE a.user_id = $1 AND a.id = $2`, [dataId, id]);
  if (!row) throw new WorkforceError(500, "attendance not found after insert");
  return toAttendanceDTO(row, await staffNames(dataId, [row.staff_id]));
}

/** Open (not clocked out) attendance row for a staff member, or null. */
export async function openAttendance(dataId: string, staffId: string): Promise<AttendanceDTO | null> {
  const row = await queryOne<AttendanceRow>(`${SELECT} WHERE a.user_id = $1 AND a.staff_id = $2 AND a.clock_out IS NULL ORDER BY a.clock_in DESC LIMIT 1`, [dataId, staffId]);
  return row ? toAttendanceDTO(row) : null;
}

export async function getAttendance(dataId: string, id: string): Promise<AttendanceDTO | null> {
  const row = await queryOne<AttendanceRow>(`${SELECT} WHERE a.user_id = $1 AND a.id = $2`, [dataId, id]);
  return row ? toAttendanceDTO(row, await staffNames(dataId, [row.staff_id])) : null;
}

/* ─── clock in / out ───────────────────────────────────────────────────── */

const openKey = (dataId: string, staffId: string) => `${dataId}|${staffId}`;

export interface PunchExtras {
  kioskId?: string | null;
  /** JSON of the location outcome (never coordinates). */
  location?: string | null;
}

/**
 * Claim the "on the clock" slot of a person and insert the open attendance row
 * in one transaction. The slot row is what makes two simultaneous clock-ins
 * impossible; a slot left behind by a row that was closed elsewhere is released
 * first. Returns false when the person is already on the clock.
 */
async function insertOpen(dataId: string, staffId: string, row: { id: string; shiftId: string | null; clockIn: string; source: string } & PunchExtras): Promise<boolean> {
  const key = openKey(dataId, staffId);
  // Rows opened before slots existed, or by another path, also count as "on the clock".
  if (await queryOne<{ id: string }>(`SELECT id FROM attendance WHERE user_id = $1 AND staff_id = $2 AND clock_out IS NULL LIMIT 1`, [dataId, staffId])) return false;
  const slot = await queryOne<{ attendance_id: string | null }>(`SELECT attendance_id FROM time_clock_open WHERE id = $1`, [key]);
  if (slot?.attendance_id) {
    // Only a slot whose row was already closed is released: one written by a clock-in that has just committed points at an open row.
    await query(
      `UPDATE time_clock_open SET attendance_id = NULL, updated_at = NOW() WHERE id = $1 AND attendance_id = $2
          AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.user_id = $3 AND a.id = $2 AND a.clock_out IS NULL)`,
      [key, slot.attendance_id, dataId]
    );
  }
  let claimed = false;
  await withRetry(() =>
    transaction(async (client) => {
      claimed = false;
      const won = await client.query(
        `INSERT INTO time_clock_open (id, user_id, staff_id, attendance_id) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET attendance_id = EXCLUDED.attendance_id, updated_at = NOW() WHERE time_clock_open.attendance_id IS NULL RETURNING id`,
        [key, dataId, staffId, row.id]
      );
      if (won.rows.length === 0) return;
      await client.query(
        `INSERT INTO attendance (id, user_id, staff_id, shift_id, clock_in, clock_out, source, minutes, kiosk_id, in_location) VALUES ($1, $2, $3, $4, $5, NULL, $6, NULL, $7, $8)`,
        [row.id, dataId, staffId, row.shiftId, row.clockIn, row.source, row.kioskId ?? null, row.location ?? null]
      );
      claimed = true;
    })
  );
  return claimed;
}

/** Release the slot of a person after their open row was closed. */
export async function releaseOpenSlot(client: Pick<PoolClient, "query">, dataId: string, staffId: string, attendanceId: string): Promise<void> {
  await client.query(`UPDATE time_clock_open SET attendance_id = NULL, updated_at = NOW() WHERE id = $1 AND attendance_id = $2`, [openKey(dataId, staffId), attendanceId]);
}

/** Clock in: one open row per staff member, claimed atomically. Returns null when already clocked in. */
export async function clockInStaff(dataId: string, staffId: string, source: AttendanceDTO["source"] = "crew", extras: PunchExtras = {}): Promise<AttendanceDTO | null> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const shiftId = await matchShift(dataId, staffId, now);
  if (!(await insertOpen(dataId, staffId, { id, shiftId, clockIn: now, source, ...extras }))) return null;
  const row = await queryOne<AttendanceRow>(`${SELECT} WHERE a.user_id = $1 AND a.id = $2`, [dataId, id]);
  return row ? toAttendanceDTO(row) : null;
}

/** Unpaid break minutes recorded against a punch. */
async function unpaidBreakMinutes(client: Pick<PoolClient, "query">, dataId: string, attendanceId: string): Promise<number> {
  const r = await client.query(`SELECT COALESCE(SUM(minutes), 0)::text AS n FROM attendance_breaks WHERE user_id = $1 AND attendance_id = $2 AND paid = FALSE AND ended_at IS NOT NULL`, [dataId, attendanceId]);
  return Number((r.rows[0] as { n: string } | undefined)?.n ?? 0) || 0;
}

/**
 * Close one open punch at `at` (default now): ends a running break, stores the
 * minutes net of unpaid breaks and releases the slot. Returns false when the
 * row was no longer open.
 */
export async function closePunch(client: Pick<PoolClient, "query">, dataId: string, staffId: string, attendanceId: string, opts: { at?: string; location?: string | null } = {}): Promise<boolean> {
  const closed = await client.query(
    `UPDATE attendance SET clock_out = COALESCE($4::timestamptz, NOW()), open_break_id = NULL, out_location = COALESCE($5, out_location)
      WHERE user_id = $1 AND staff_id = $2 AND id = $3 AND clock_out IS NULL RETURNING clock_in, clock_out`,
    [dataId, staffId, attendanceId, opts.at ?? null, opts.location ?? null]
  );
  const r = closed.rows[0] as { clock_in: Date; clock_out: Date } | undefined;
  if (!r) return false;
  await client.query(
    `UPDATE attendance_breaks SET ended_at = GREATEST(started_at, $3::timestamptz), minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM ($3::timestamptz - started_at)) / 60))::int WHERE user_id = $1 AND attendance_id = $2 AND ended_at IS NULL`,
    [dataId, attendanceId, iso(r.clock_out)]
  );
  const unpaid = await unpaidBreakMinutes(client, dataId, attendanceId);
  await client.query(`UPDATE attendance SET minutes = $3 WHERE user_id = $1 AND id = $2`, [dataId, attendanceId, netMinutes(iso(r.clock_in), iso(r.clock_out), unpaid)]);
  await releaseOpenSlot(client, dataId, staffId, attendanceId);
  return true;
}

/** Clock out: closes the open row and fills the minutes. Returns null when nothing was open. */
export async function clockOutStaff(dataId: string, staffId: string, extras: Pick<PunchExtras, "location"> = {}): Promise<AttendanceDTO | null> {
  const open = await query<{ id: string }>(`SELECT id FROM attendance WHERE user_id = $1 AND staff_id = $2 AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 20`, [dataId, staffId]);
  const done: string[] = [];
  await withRetry(() =>
    transaction(async (client) => {
      done.length = 0;
      for (const o of open) if (await closePunch(client, dataId, staffId, o.id, { location: extras.location })) done.push(o.id);
    })
  );
  if (done.length === 0) return null;
  const row = await queryOne<AttendanceRow>(`${SELECT} WHERE a.user_id = $1 AND a.id = $2`, [dataId, done[0]]);
  return row ? toAttendanceDTO(row) : null;
}

/** Attended minutes per staff member per calendar week (Monday Y-M-D of `clock_in` in `timezone`). */
export async function attendedMinutesByStaffAndWeek(dataId: string, from: string, to: string, timezone: string): Promise<Map<string, Record<string, number>>> {
  const rows = await query<{ staff_id: string; clock_in: string | Date; minutes: number | string | null }>(
    `SELECT staff_id, clock_in, minutes FROM attendance WHERE user_id = $1 AND clock_in >= $2 AND clock_in < $3 AND clock_out IS NOT NULL LIMIT 50000`,
    [dataId, from, to]
  );
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const week = weekStartOf(localDate(r.clock_in, timezone));
    const weeks = out.get(r.staff_id) ?? {};
    weeks[week] = (weeks[week] ?? 0) + (Number(r.minutes) || 0);
    out.set(r.staff_id, weeks);
  }
  return out;
}

export async function attendedMinutesByStaff(dataId: string, from: string, to: string): Promise<Map<string, number>> {
  const rows = await query<{ staff_id: string; n: string }>(
    `SELECT staff_id, COALESCE(SUM(minutes), 0)::text AS n FROM attendance WHERE user_id = $1 AND clock_in >= $2 AND clock_in < $3 AND clock_out IS NOT NULL GROUP BY staff_id`,
    [dataId, from, to]
  );
  return new Map(rows.map((r) => [r.staff_id, Number(r.n)]));
}
