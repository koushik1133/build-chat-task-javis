import { randomUUID } from "crypto";
import { z } from "zod";
import { isUndefinedColumn, query, queryOne } from "@/lib/dsql";
import { externalBusyIntervals } from "@/lib/calsync/busy";
import type { AvailabilityRule, Interval } from "@/lib/calendar/slots";
import type { BookingTypeRow } from "@/lib/calendar/booking";
import { addDays, localMidnightUtc } from "@/lib/workforce/pure";
import { STAFF_MODES, evaluateCandidate, isStaffMode, offeredSlots, staffConflictReason, type OfferedSlot, type ResourceAvailability, type StaffAvailability, type StaffMode } from "./engine";
import { parseStringArray } from "./pure";

/**
 * DB loaders around the pure slot engine: booking-type scheduling config, staff availability
 * (rota, approved leave, assignments), resource allocations, and assignment resolution.
 */

const MS_PER_MIN = 60_000;
const DAY = 86_400_000;

export interface TypeConfig {
  staffMode: StaffMode;
  staffIds: string[];
  capacity: number;
  depositMinor: number | null;
  requiresPayment: boolean;
  noShowFeeMinor: number | null;
  resources: Array<{ resource_id: string; required: boolean }>;
}

export const DEFAULT_TYPE_CONFIG: TypeConfig = { staffMode: "any", staffIds: [], capacity: 1, depositMinor: null, requiresPayment: false, noShowFeeMinor: null, resources: [] };

export const TypeConfigSchema = z
  .object({
    staff_mode: z.enum(STAFF_MODES).optional(),
    staff_ids: z.array(z.string().min(1).max(100)).max(50).optional(),
    capacity: z.number().int().min(1).max(1000).optional(),
    deposit_minor: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
    requires_payment: z.boolean().optional(),
    no_show_fee_minor: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
    resources: z.array(z.object({ resource_id: z.string().min(1).max(100), required: z.boolean().optional() }).strict()).max(20).optional(),
  })
  .strict();
export type TypeConfigInput = z.infer<typeof TypeConfigSchema>;

/** Scheduling config for a booking type. Missing columns (migration not applied yet) read as the defaults. */
export async function loadTypeConfig(dataId: string, typeId: string): Promise<TypeConfig> {
  try {
    const [row, res] = await Promise.all([
      queryOne<{ staff_mode: string | null; staff_ids: string | null; capacity: number | null; deposit_minor: number | null; requires_payment: boolean | null; no_show_fee_minor: number | null }>(
        `SELECT staff_mode, staff_ids, capacity, deposit_minor, requires_payment, no_show_fee_minor FROM booking_types WHERE user_id = $1 AND id = $2`,
        [dataId, typeId]
      ),
      query<{ resource_id: string; required: boolean }>(
        `SELECT r.resource_id, r.required FROM booking_type_resources r WHERE r.user_id = $1 AND r.booking_type_id = $2 ORDER BY r.created_at ASC`,
        [dataId, typeId]
      ),
    ]);
    if (!row) return DEFAULT_TYPE_CONFIG;
    return {
      staffMode: isStaffMode(row.staff_mode) ? row.staff_mode : "any",
      staffIds: parseStringArray(row.staff_ids),
      capacity: Math.max(1, Number(row.capacity ?? 1) || 1),
      depositMinor: row.deposit_minor == null ? null : Number(row.deposit_minor),
      requiresPayment: row.requires_payment === true,
      noShowFeeMinor: row.no_show_fee_minor == null ? null : Number(row.no_show_fee_minor),
      resources: res.map((r) => ({ resource_id: r.resource_id, required: r.required !== false })),
    };
  } catch (err) {
    // Only a database without the scheduling 2.0 schema falls back; a transient error must not turn a staffed type into a plain one.
    if (!notMigrated(err)) throw err;
    return DEFAULT_TYPE_CONFIG;
  }
}

/** Undefined table / column: the migration has not been applied yet. */
function notMigrated(err: unknown): boolean {
  if (isUndefinedColumn(err)) return true;
  const e = err && typeof err === "object" ? (err as { code?: unknown; cause?: { code?: unknown } }) : null;
  return String(e?.code ?? "") === "42P01" || String(e?.cause?.code ?? "") === "42P01";
}

function emptyIfNotMigrated<T>(err: unknown): T[] {
  if (notMigrated(err)) return [];
  throw err;
}

/** True when the type needs the scheduling 2.0 engine (staff, resources or group seats). */
export function isAdvanced(cfg: TypeConfig): boolean {
  return cfg.staffIds.length > 0 || cfg.resources.some((r) => r.required) || cfg.capacity > 1;
}

export class SchedulingConfigError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "SchedulingConfigError";
  }
}

export async function saveTypeConfig(dataId: string, typeId: string, input: TypeConfigInput): Promise<TypeConfig> {
  const type = await queryOne<{ id: string }>(`SELECT id FROM booking_types WHERE user_id = $1 AND id = $2`, [dataId, typeId]);
  if (!type) throw new SchedulingConfigError("Booking type not found", 404);
  if (input.staff_ids && input.staff_ids.length > 0) {
    const found = await query<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, input.staff_ids]);
    if (found.length !== new Set(input.staff_ids).size) throw new SchedulingConfigError("Unknown staff member");
  }
  if (input.resources && input.resources.length > 0) {
    const ids = input.resources.map((r) => r.resource_id);
    const found = await query<{ id: string }>(`SELECT id FROM resources WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, ids]);
    if (found.length !== new Set(ids).size) throw new SchedulingConfigError("Unknown resource");
  }
  const sets: string[] = [];
  const params: unknown[] = [dataId, typeId];
  const set = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (input.staff_mode !== undefined) set("staff_mode", input.staff_mode);
  if (input.staff_ids !== undefined) set("staff_ids", JSON.stringify([...new Set(input.staff_ids)]));
  if (input.capacity !== undefined) set("capacity", input.capacity);
  if (input.deposit_minor !== undefined) set("deposit_minor", input.deposit_minor);
  if (input.requires_payment !== undefined) set("requires_payment", input.requires_payment);
  if (input.no_show_fee_minor !== undefined) set("no_show_fee_minor", input.no_show_fee_minor);
  if (sets.length > 0) await query(`UPDATE booking_types SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2`, params);
  if (input.resources !== undefined) {
    await query(`DELETE FROM booking_type_resources WHERE user_id = $1 AND booking_type_id = $2`, [dataId, typeId]);
    const seen = new Set<string>();
    for (const r of input.resources) {
      if (seen.has(r.resource_id)) continue;
      seen.add(r.resource_id);
      await query(
        `INSERT INTO booking_type_resources (id, user_id, booking_type_id, resource_id, required, created_at) VALUES ($1, $2, $3, $4, $5, NOW())`,
        [randomUUID(), dataId, typeId, r.resource_id, r.required !== false]
      );
    }
  }
  return loadTypeConfig(dataId, typeId);
}

/* ---------- staff availability ---------- */

type Win = { starts_at: string | Date; ends_at: string | Date };
const toI = (r: Win): Interval => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) });

export interface AvailabilityExclude {
  bookingId?: string | null;
  jobId?: string | null;
  /** Further jobs to leave out: the ones made from the booking being moved are the same visit. */
  jobIds?: readonly string[];
  sessionId?: string | null;
}

/**
 * Rota, leave and assignments for each staff member over [from, to].
 * Rota rule: when the org has any live shift in the window the rota is authoritative (people without a
 * covering shift are off); an org that does not publish shifts falls back to calendar rules alone.
 */
export async function loadStaffAvailability(dataId: string, staffIds: readonly string[], from: Date, to: Date, timezone: string, exclude: AvailabilityExclude = {}): Promise<StaffAvailability[]> {
  if (staffIds.length === 0) return [];
  const ids = [...new Set(staffIds)];
  const lo = new Date(from.getTime() - DAY).toISOString();
  const hi = new Date(to.getTime() + DAY).toISOString();
  const none = emptyIfNotMigrated;
  const [shifts, anyShift, leave, bookings, sessions, jobs, load, extra] = await Promise.all([
    query<Win & { staff_id: string }>(
      `SELECT staff_id, starts_at, ends_at FROM shifts WHERE user_id = $1 AND staff_id = ANY($2::text[]) AND status IN ('published','confirmed','swapped') AND starts_at < $4 AND ends_at > $3`,
      [dataId, ids, lo, hi]
    ).catch(none<Win & { staff_id: string }>),
    queryOne<{ ok: number }>(`SELECT 1 AS ok FROM shifts WHERE user_id = $1 AND status IN ('published','confirmed','swapped') AND starts_at < $3 AND ends_at > $2 LIMIT 1`, [dataId, lo, hi]).catch(() => null),
    query<{ staff_id: string; starts_on: string; ends_on: string }>(
      `SELECT staff_id, starts_on::text AS starts_on, ends_on::text AS ends_on FROM leave_requests WHERE user_id = $1 AND staff_id = ANY($2::text[]) AND status = 'approved' AND starts_on <= $4::date AND ends_on >= $3::date`,
      [dataId, ids, lo.slice(0, 10), hi.slice(0, 10)]
    ).catch(none<{ staff_id: string; starts_on: string; ends_on: string }>),
    query<Win & { id: string; staff_id: string }>(
      `SELECT id, staff_id, starts_at, ends_at FROM bookings WHERE user_id = $1 AND staff_id = ANY($2::text[]) AND status = 'confirmed' AND starts_at < $4 AND ends_at > $3`,
      [dataId, ids, lo, hi]
    ).catch(none<Win & { id: string; staff_id: string }>),
    query<Win & { id: string; staff_id: string }>(
      `SELECT id, staff_id, starts_at, ends_at FROM class_sessions WHERE user_id = $1 AND staff_id = ANY($2::text[]) AND status = 'scheduled' AND starts_at < $4 AND ends_at > $3`,
      [dataId, ids, lo, hi]
    ).catch(none<Win & { id: string; staff_id: string }>),
    query<{ id: string; assigned_staff_ids: string; scheduled_start: string; scheduled_end: string }>(
      `SELECT id, assigned_staff_ids, scheduled_start, scheduled_end FROM service_jobs WHERE user_id = $1 AND status IN ('scheduled','en_route','on_site') AND scheduled_start < $3 AND scheduled_end > $2`,
      [dataId, lo, hi]
    ).catch(none<{ id: string; assigned_staff_ids: string; scheduled_start: string; scheduled_end: string }>),
    query<{ staff_id: string; n: string }>(
      `SELECT staff_id, COUNT(*)::text AS n FROM bookings WHERE user_id = $1 AND staff_id = ANY($2::text[]) AND status = 'confirmed' AND starts_at >= $3 GROUP BY staff_id`,
      [dataId, ids, new Date(Date.now() - 30 * DAY).toISOString()]
    ).catch(none<{ staff_id: string; n: string }>),
    // Collective bookings name one person on the row; the others are held through allocations.
    query<Win & { resource_id: string; ref_id: string }>(
      `SELECT resource_id, ref_id, starts_at, ends_at FROM resource_allocations WHERE user_id = $1 AND ref_kind = 'booking' AND resource_id = ANY($2::text[]) AND starts_at < $4 AND ends_at > $3`,
      [dataId, ids.map(staffAllocation), lo, hi]
    ).catch(none<Win & { resource_id: string; ref_id: string }>),
  ]);
  const rota = Boolean(anyShift);
  const loadBy = new Map(load.map((r) => [r.staff_id, Number(r.n)]));
  return ids.map((id) => {
    const busy: Interval[] = [];
    for (const b of bookings) if (b.staff_id === id && b.id !== exclude.bookingId) busy.push(toI(b));
    for (const x of extra) if (x.resource_id === staffAllocation(id) && x.ref_id !== exclude.bookingId) busy.push(toI(x));
    for (const s of sessions) if (s.staff_id === id && s.id !== exclude.sessionId) busy.push(toI(s));
    for (const j of jobs) {
      if (j.id === exclude.jobId || exclude.jobIds?.includes(j.id)) continue;
      if (parseStringArray(j.assigned_staff_ids).includes(id)) busy.push({ start: new Date(j.scheduled_start), end: new Date(j.scheduled_end) });
    }
    return {
      id,
      shifts: rota ? shifts.filter((s) => s.staff_id === id).map(toI) : null,
      leave: leave.filter((l) => l.staff_id === id).map((l) => ({ start: localMidnightUtc(l.starts_on, timezone), end: localMidnightUtc(addDays(l.ends_on, 1), timezone) })),
      busy,
      bookedCount: loadBy.get(id) ?? 0,
    };
  });
}

export interface StaffConflict {
  staff_id: string;
  reason: "off_shift" | "on_leave" | "busy";
}

/** Conflicts for assigning `staffIds` to a window (dispatch board, class sessions). Empty = clear. */
export async function staffConflicts(dataId: string, staffIds: readonly string[], start: Date, end: Date, timezone: string, exclude: AvailabilityExclude = {}): Promise<StaffConflict[]> {
  const avail = await loadStaffAvailability(dataId, staffIds, start, end, timezone, exclude);
  const out: StaffConflict[] = [];
  for (const s of avail) {
    const reason = staffConflictReason({ start, end }, s);
    if (reason) out.push({ staff_id: s.id, reason });
  }
  return out;
}

/* ---------- resources ---------- */

/** Allocation key that holds a person (the second and later members of a collective booking). */
export const staffAllocation = (staffId: string): string => `staff:${staffId}`;

export type AllocationRef = { kind: "booking" | "session" | "job"; id: string };

export async function loadResourceBusy(dataId: string, resourceIds: readonly string[], from: Date, to: Date, exclude?: AllocationRef | null): Promise<Map<string, Interval[]>> {
  const out = new Map<string, Interval[]>(resourceIds.map((id) => [id, []]));
  if (resourceIds.length === 0) return out;
  const rows = await query<Win & { resource_id: string; ref_kind: string; ref_id: string }>(
    `SELECT resource_id, ref_kind, ref_id, starts_at, ends_at FROM resource_allocations WHERE user_id = $1 AND resource_id = ANY($2::text[]) AND starts_at < $4 AND ends_at > $3`,
    [dataId, [...new Set(resourceIds)], new Date(from.getTime() - DAY).toISOString(), new Date(to.getTime() + DAY).toISOString()]
  ).catch(() => [] as Array<Win & { resource_id: string; ref_kind: string; ref_id: string }>);
  for (const r of rows) {
    if (exclude && r.ref_kind === exclude.kind && r.ref_id === exclude.id) continue;
    out.get(r.resource_id)?.push(toI(r));
  }
  return out;
}

export async function resourceConflicts(dataId: string, resourceIds: readonly string[], start: Date, end: Date, exclude?: AllocationRef | null): Promise<string[]> {
  const busy = await loadResourceBusy(dataId, resourceIds, start, end, exclude);
  const s = start.getTime();
  const e = end.getTime();
  return [...busy].filter(([, list]) => list.some((i) => i.start.getTime() < e && i.end.getTime() > s)).map(([id]) => id);
}

/** Replace the allocations held by one booking / session / job. */
export async function setAllocations(dataId: string, ref: AllocationRef, resourceIds: readonly string[], start: Date, end: Date): Promise<void> {
  await query(`DELETE FROM resource_allocations WHERE user_id = $1 AND ref_kind = $2 AND ref_id = $3`, [dataId, ref.kind, ref.id]);
  for (const rid of new Set(resourceIds)) {
    await query(
      `INSERT INTO resource_allocations (id, user_id, resource_id, ref_kind, ref_id, starts_at, ends_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
      [randomUUID(), dataId, rid, ref.kind, ref.id, start.toISOString(), end.toISOString()]
    );
  }
}

export async function releaseAllocations(dataId: string, ref: AllocationRef): Promise<void> {
  await query(`DELETE FROM resource_allocations WHERE user_id = $1 AND ref_kind = $2 AND ref_id = $3`, [dataId, ref.kind, ref.id]).catch(() => undefined);
}

export async function moveAllocations(dataId: string, ref: AllocationRef, start: Date, end: Date): Promise<void> {
  await query(`UPDATE resource_allocations SET starts_at = $4, ends_at = $5 WHERE user_id = $1 AND ref_kind = $2 AND ref_id = $3`, [dataId, ref.kind, ref.id, start.toISOString(), end.toISOString()]).catch(() => undefined);
}

/* ---------- slots ---------- */

interface EngineContext {
  timezone: string;
  rules: AvailabilityRule[];
  blocks: Interval[];
  globalBusy: Interval[];
  staff: StaffAvailability[];
  resources: ResourceAvailability[];
  seatsTaken: Record<string, number>;
}

export interface SlotOptions {
  /** `specific` mode (or a staff filter): only this person. */
  staffId?: string | null;
  excludeBookingId?: string | null;
  /** Jobs that are the same visit as the excluded booking. */
  excludeJobIds?: readonly string[];
  /** Skip the owner's synced external calendar (staff-made bookings may override it). */
  skipExternal?: boolean;
}

async function loadContext(type: BookingTypeRow, cfg: TypeConfig, from: Date, to: Date, opts: SlotOptions): Promise<EngineContext> {
  const dataId = type.user_id;
  const lo = new Date(from.getTime() - DAY).toISOString();
  const hi = new Date(to.getTime() + DAY).toISOString();
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE id = $1`, [type.calendar_id]);
  const timezone = cal?.timezone ?? "UTC";
  let staffIds = cfg.staffIds;
  if (opts.staffId) staffIds = cfg.staffIds.includes(opts.staffId) ? [opts.staffId] : [];
  const requiredResources = cfg.resources.filter((r) => r.required).map((r) => r.resource_id);
  const [rules, blocks, unassigned, external, staff, resBusy, seats] = await Promise.all([
    query<AvailabilityRule>(`SELECT weekday, start_minute, end_minute FROM availability_rules WHERE calendar_id = $1 ORDER BY weekday, start_minute`, [type.calendar_id]),
    query<Win>(`SELECT starts_at, ends_at FROM calendar_blocks WHERE calendar_id = $1 AND starts_at < $3 AND ends_at > $2`, [type.calendar_id, lo, hi]),
    query<Win & { id: string }>(
      `SELECT id, starts_at, ends_at FROM bookings WHERE calendar_id = $1 AND status = 'confirmed' AND staff_id IS NULL AND (booking_type_id IS NULL OR booking_type_id <> $4 OR $5::int <= 1) AND starts_at < $3 AND ends_at > $2`,
      [type.calendar_id, lo, hi, type.id, cfg.capacity]
    ),
    opts.skipExternal ? Promise.resolve([] as Interval[]) : externalBusyIntervals(dataId, new Date(lo), new Date(hi)).catch(() => [] as Interval[]),
    loadStaffAvailability(dataId, staffIds, from, to, timezone, { bookingId: opts.excludeBookingId, jobIds: opts.excludeJobIds }),
    loadResourceBusy(dataId, requiredResources, from, to, opts.excludeBookingId ? { kind: "booking", id: opts.excludeBookingId } : null),
    cfg.capacity > 1
      ? query<{ starts_at: string | Date; n: string }>(
          `SELECT starts_at, COUNT(*)::text AS n FROM bookings WHERE user_id = $1 AND booking_type_id = $2 AND status = 'confirmed' AND starts_at >= $3 AND starts_at < $4 GROUP BY starts_at`,
          [dataId, type.id, lo, hi]
        )
      : Promise.resolve([] as Array<{ starts_at: string | Date; n: string }>),
  ]);
  const seatsTaken: Record<string, number> = {};
  for (const s of seats) seatsTaken[new Date(s.starts_at).toISOString()] = Number(s.n);
  return {
    timezone,
    rules,
    blocks: blocks.map(toI),
    globalBusy: [...unassigned.filter((b) => b.id !== opts.excludeBookingId).map(toI), ...external],
    staff,
    resources: requiredResources.map((id) => ({ id, required: true, busy: resBusy.get(id) ?? [] })),
    seatsTaken,
  };
}

/** A type configured with staff but filtered down to nobody can never be booked. */
function unsatisfiable(cfg: TypeConfig, ctx: EngineContext): boolean {
  return cfg.staffIds.length > 0 && ctx.staff.length === 0;
}

/** Open slots for a scheduling-2.0 booking type, with the staff / resources each would use. */
export async function advancedSlots(type: BookingTypeRow, cfg: TypeConfig, from: Date, to: Date, now = new Date(), opts: SlotOptions = {}): Promise<{ timezone: string; slots: OfferedSlot[] }> {
  const ctx = await loadContext(type, cfg, from, to, opts);
  if (unsatisfiable(cfg, ctx)) return { timezone: ctx.timezone, slots: [] };
  const slots = offeredSlots({ rules: ctx.rules, blocks: ctx.blocks, globalBusy: ctx.globalBusy, type, from, to, now, timezone: ctx.timezone, staffMode: cfg.staffMode, staff: ctx.staff, resources: ctx.resources, capacity: cfg.capacity, seatsTaken: ctx.seatsTaken });
  return { timezone: ctx.timezone, slots };
}

/**
 * Resolve who/what would serve a booking at `start`, or null when nothing qualifies.
 * `ignoreRules` (staff-made bookings) skips weekly rules and notice windows but never clashes.
 */
export async function resolveAssignment(type: BookingTypeRow, cfg: TypeConfig, start: Date, opts: SlotOptions & { now?: Date; ignoreRules?: boolean } = {}): Promise<OfferedSlot | null> {
  const end = new Date(start.getTime() + type.duration_minutes * MS_PER_MIN);
  const ctx = await loadContext(type, cfg, start, end, opts);
  if (unsatisfiable(cfg, ctx)) return null;
  if (opts.ignoreRules) {
    return evaluateCandidate(start, { blocks: ctx.blocks, globalBusy: ctx.globalBusy, type, staffMode: cfg.staffMode, staff: ctx.staff, resources: ctx.resources, capacity: cfg.capacity, seatsTaken: ctx.seatsTaken });
  }
  const slots = offeredSlots({
    rules: ctx.rules, blocks: ctx.blocks, globalBusy: ctx.globalBusy, type,
    from: new Date(start.getTime() - 1), to: new Date(end.getTime() + 1), now: opts.now ?? new Date(), timezone: ctx.timezone,
    staffMode: cfg.staffMode, staff: ctx.staff, resources: ctx.resources, capacity: cfg.capacity, seatsTaken: ctx.seatsTaken,
  });
  return slots.find((s) => s.start === start.toISOString()) ?? null;
}
