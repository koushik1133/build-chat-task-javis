import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { orgTimezone } from "@/lib/calendar/booking";
import { emitEvent } from "@/lib/events/bus";
import { clockInStaff, clockOutStaff } from "@/lib/workforce/attendance";
import { localDate, localMidnightUtc } from "@/lib/workforce/pure";
import { WorkforceError } from "@/lib/workforce/staff";
import { evaluateLocation, locationGate, netMinutes, type ClockPolicy, type ClockState, type LocationFix, type LocationOutcome } from "./pure";
import { verifyClockPin } from "./pins";
import { getClockSettings, hasLocationConsent, setLocationConsent, type ClockSettings } from "./settings";

/**
 * The one place a person clocks in, clocks out or takes a break, whatever they
 * use: the shared kiosk, their crew link or their own login. Attendance rows
 * are what payroll reads, so nothing else needs to know how a punch was made.
 */

export type PunchVia = "kiosk" | "crew" | "self";
export type PunchAction = "clock_in" | "clock_out" | "break_start" | "break_end";

export interface PunchInput {
  pin?: string | null;
  location?: LocationFix | null;
  /** The person read the notice and agreed to a location check for this punch and later ones. */
  location_consent?: boolean;
  kiosk?: { id: string; site_label: string | null } | null;
}

/** Punch refused by the location rule; carries a stable code for translated screens. */
export class ClockLocationError extends WorkforceError {
  constructor(public readonly code: "location_required" | "outside_site" | "consent_required") {
    super(
      422,
      code === "outside_site" ? "You are not at a work site. Ask your manager if this is wrong." : code === "consent_required" ? "Read the location notice and agree to it first." : "This workplace checks your location when you clock in. Share it, or ask your manager to add the time for you.",
      { code }
    );
  }
}

export async function activeStaff(dataId: string, staffId: string): Promise<{ id: string; display_name: string }> {
  const s = await queryOne<{ id: string; display_name: string }>(`SELECT id, display_name FROM staff_profiles WHERE user_id = $1 AND id = $2 AND active = TRUE`, [dataId, staffId]);
  if (!s) throw new WorkforceError(404, "Staff member not found");
  return s;
}

export async function clockPolicy(dataId: string, staffId: string, via: PunchVia, settings?: ClockSettings): Promise<ClockPolicy> {
  const s = settings ?? (await getClockSettings(dataId));
  const usesLocation = via !== "kiosk" && s.location_mode !== "off";
  return {
    pin_required: via === "kiosk" || (via === "crew" && s.crew_pin_required),
    location_mode: usesLocation ? s.location_mode : "off",
    location_notice: usesLocation ? s.location_notice : "",
    location_consented: usesLocation ? await hasLocationConsent(dataId, staffId, s.location_notice) : false,
  };
}

/** What a person may see about their own time. */
export async function clockState(dataId: string, staffId: string): Promise<ClockState> {
  const staff = await activeStaff(dataId, staffId);
  const tz = await orgTimezone(dataId);
  const now = new Date();
  const dayStart = localMidnightUtc(localDate(now.toISOString(), tz), tz).toISOString();
  const [rows, breaks, pending] = await Promise.all([
    query<{ id: string; clock_in: string | Date; clock_out: string | Date | null; minutes: number | null; open_break_id: string | null }>(
      `SELECT id, clock_in, clock_out, minutes, open_break_id FROM attendance WHERE user_id = $1 AND staff_id = $2 AND clock_in >= NOW() - INTERVAL '14 days' ORDER BY clock_in DESC LIMIT 40`,
      [dataId, staffId]
    ),
    query<{ id: string; attendance_id: string; started_at: string | Date; ended_at: string | Date | null; minutes: number | null; paid: boolean }>(
      `SELECT id, attendance_id, started_at, ended_at, minutes, paid FROM attendance_breaks WHERE user_id = $1 AND staff_id = $2 AND started_at >= NOW() - INTERVAL '14 days' LIMIT 400`,
      [dataId, staffId]
    ),
    queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM attendance_fixes WHERE user_id = $1 AND staff_id = $2 AND status = 'pending'`, [dataId, staffId]),
  ]);
  const iso = (v: string | Date) => new Date(v).toISOString();
  const open = rows.find((r) => !r.clock_out) ?? null;
  const breakMinutes = (attId: string, unpaidOnly: boolean) =>
    breaks.filter((b) => b.attendance_id === attId && (!unpaidOnly || !b.paid)).reduce((n, b) => n + (b.ended_at ? Number(b.minutes) || 0 : Math.max(0, Math.round((now.getTime() - new Date(b.started_at).getTime()) / 60_000))), 0);
  const openBreak = open?.open_break_id ? breaks.find((b) => b.id === open.open_break_id && !b.ended_at) ?? null : null;
  const today = rows.reduce((n, r) => {
    if (iso(r.clock_in) < dayStart) return n;
    return n + (r.clock_out ? Number(r.minutes) || 0 : netMinutes(r.clock_in, now, breakMinutes(r.id, true)));
  }, 0);
  return {
    staff: { id: staff.id, name: staff.display_name },
    clocked_in_at: open ? iso(open.clock_in) : null,
    attendance_id: open?.id ?? null,
    on_break_since: openBreak ? iso(openBreak.started_at) : null,
    break_minutes: open ? breakMinutes(open.id, false) : 0,
    today_minutes: today,
    pending_fixes: Number(pending?.n ?? 0),
    recent: rows.slice(0, 10).map((r) => ({ id: r.id, clock_in: iso(r.clock_in), clock_out: r.clock_out ? iso(r.clock_out) : null, minutes: r.minutes === null ? null : Number(r.minutes) })),
  };
}

/** Check the PIN and location rules for a punch. Returns what to store about the location (null = nothing). */
async function gate(dataId: string, staffId: string, via: PunchVia, action: PunchAction, input: PunchInput): Promise<string | null> {
  const settings = await getClockSettings(dataId);
  const policy = await clockPolicy(dataId, staffId, via, settings);
  if (policy.pin_required) await verifyClockPin(dataId, staffId, input.pin);
  if (via === "kiosk") return input.kiosk?.site_label ? JSON.stringify({ result: "kiosk", site: input.kiosk.site_label, distance_m: null }) : null;
  if (policy.location_mode === "off" || action === "break_start" || action === "break_end") return null;
  let outcome: LocationOutcome = { result: "not_shared", site: null, distance_m: null };
  if (input.location) {
    if (!policy.location_consented) {
      if (input.location_consent !== true) throw new ClockLocationError("consent_required");
      await setLocationConsent(dataId, staffId, settings.location_notice, true);
    }
    outcome = evaluateLocation(input.location, settings.sites);
  }
  // Nobody is kept on the clock by the location rule: only clocking in can be refused.
  const decision = action === "clock_in" ? locationGate(policy.location_mode, outcome) : { allow: true as const };
  if (!decision.allow) throw new ClockLocationError(decision.code);
  return JSON.stringify(outcome);
}

/** Clock in, clock out, start or end a break. Throws WorkforceError (409 when the state does not allow it). */
export async function punch(dataId: string, staffId: string, action: PunchAction, via: PunchVia, input: PunchInput = {}): Promise<ClockState> {
  // The PIN check comes first: the shared screen must not tell an unknown person from a wrong PIN.
  const location = await gate(dataId, staffId, via, action, input);
  await activeStaff(dataId, staffId);
  if (action === "clock_in") {
    const row = await clockInStaff(dataId, staffId, via, { kioskId: input.kiosk?.id ?? null, location });
    if (!row) throw new WorkforceError(409, "Already clocked in.");
    await emitEvent(dataId, { type: "attendance.clocked_in", entity: "attendance", entityId: row.id, data: { staff_id: staffId, via } });
  } else if (action === "clock_out") {
    const row = await clockOutStaff(dataId, staffId, { location });
    if (!row) throw new WorkforceError(409, "Not clocked in.");
    await emitEvent(dataId, { type: "attendance.clocked_out", entity: "attendance", entityId: row.id, data: { staff_id: staffId, via, minutes: row.minutes } });
  } else if (action === "break_start") {
    await startBreak(dataId, staffId);
  } else {
    await endBreak(dataId, staffId);
  }
  return clockState(dataId, staffId);
}

async function startBreak(dataId: string, staffId: string): Promise<void> {
  const { paid_breaks } = await getClockSettings(dataId);
  const id = randomUUID();
  let attId: string | null = null;
  await withRetry(() =>
    transaction(async (client) => {
      attId = null;
      const r = await client.query(`UPDATE attendance SET open_break_id = $3 WHERE user_id = $1 AND staff_id = $2 AND clock_out IS NULL AND open_break_id IS NULL RETURNING id`, [dataId, staffId, id]);
      const row = r.rows[0] as { id: string } | undefined;
      if (!row) return;
      attId = row.id;
      await client.query(`INSERT INTO attendance_breaks (id, user_id, attendance_id, staff_id, started_at, paid) VALUES ($1, $2, $3, $4, NOW(), $5)`, [id, dataId, row.id, staffId, paid_breaks]);
    })
  );
  if (!attId) {
    const open = await queryOne<{ id: string }>(`SELECT id FROM attendance WHERE user_id = $1 AND staff_id = $2 AND clock_out IS NULL LIMIT 1`, [dataId, staffId]);
    throw new WorkforceError(409, open ? "Already on a break." : "Not clocked in.");
  }
}

async function endBreak(dataId: string, staffId: string): Promise<void> {
  let ended = false;
  await withRetry(() =>
    transaction(async (client) => {
      ended = false;
      const open = await client.query(`SELECT id, open_break_id FROM attendance WHERE user_id = $1 AND staff_id = $2 AND clock_out IS NULL AND open_break_id IS NOT NULL LIMIT 1`, [dataId, staffId]);
      const row = open.rows[0] as { id: string; open_break_id: string } | undefined;
      if (!row) return;
      const r = await client.query(
        `UPDATE attendance_breaks SET ended_at = NOW(), minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (NOW() - started_at)) / 60))::int WHERE user_id = $1 AND id = $2 AND ended_at IS NULL RETURNING id`,
        [dataId, row.open_break_id]
      );
      await client.query(`UPDATE attendance SET open_break_id = NULL WHERE user_id = $1 AND id = $2 AND open_break_id = $3`, [dataId, row.id, row.open_break_id]);
      ended = r.rows.length > 0;
    })
  );
  if (!ended) throw new WorkforceError(409, "Not on a break.");
}

export interface OnClock {
  attendance_id: string;
  staff_id: string;
  name: string;
  clock_in: string;
  on_break: boolean;
  source: string;
  location: LocationOutcome | { result: "kiosk"; site: string; distance_m: null } | null;
  overdue: boolean;
}

/** Everyone on the clock right now, for managers. */
export async function whoIsIn(dataId: string): Promise<OnClock[]> {
  const { max_shift_hours } = await getClockSettings(dataId);
  const rows = await query<{ id: string; staff_id: string; display_name: string; clock_in: string | Date; open_break_id: string | null; source: string; in_location: string | null }>(
    `SELECT a.id, a.staff_id, s.display_name, a.clock_in, a.open_break_id, a.source, a.in_location FROM attendance a JOIN staff_profiles s ON s.id = a.staff_id AND s.user_id = a.user_id
      WHERE a.user_id = $1 AND a.clock_out IS NULL ORDER BY a.clock_in ASC LIMIT 500`,
    [dataId]
  );
  return rows.map((r) => {
    let location: OnClock["location"] = null;
    try {
      location = r.in_location ? (JSON.parse(r.in_location) as OnClock["location"]) : null;
    } catch {
      location = null;
    }
    return { attendance_id: r.id, staff_id: r.staff_id, name: r.display_name, clock_in: new Date(r.clock_in).toISOString(), on_break: Boolean(r.open_break_id), source: r.source, location, overdue: Date.now() - new Date(r.clock_in).getTime() > max_shift_hours * 3_600_000 };
  });
}
