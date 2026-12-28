/**
 * Scheduling 2.0 slot engine — pure, no DB, no I/O.
 *
 * Extends the calendar slot arithmetic (`@/lib/calendar/slots`) with staff
 * assignment, shared resources and group capacity. A slot is offered only when
 *   - the calendar's weekly rules, notice window and horizon allow it,
 *   - no calendar-wide busy time (blocks, unassigned bookings, external busy) clashes,
 *   - a qualifying staff member is on shift, not on leave and free (or all of them, for `collective`),
 *   - every required resource is free,
 * with buffers applied to every clash test. Group types (capacity > 1) count seats.
 */
import { listSlots, wouldClash, type AvailabilityRule, type Buffers, type Interval, type SlotType } from "@/lib/calendar/slots";

export const STAFF_MODES = ["any", "specific", "round_robin", "collective"] as const;
export type StaffMode = (typeof STAFF_MODES)[number];

export function isStaffMode(v: unknown): v is StaffMode {
  return typeof v === "string" && (STAFF_MODES as readonly string[]).includes(v);
}

export interface StaffAvailability {
  id: string;
  /** Rota windows. `null` = the org does not run a rota, so the calendar rules alone decide. */
  shifts: Interval[] | null;
  /** Approved leave. */
  leave: Interval[];
  /** Bookings, class sessions and jobs already assigned to this person. */
  busy: Interval[];
  /** Load used by round-robin: confirmed assignments in the fairness window. */
  bookedCount: number;
}

export interface ResourceAvailability {
  id: string;
  required: boolean;
  busy: Interval[];
}

export interface EngineInput {
  rules: AvailabilityRule[];
  blocks: Interval[];
  /** Busy time that blocks everyone: unassigned bookings on the calendar, external calendar busy. */
  globalBusy: Interval[];
  type: SlotType;
  from: Date;
  to: Date;
  now: Date;
  timezone: string;
  stepMinutes?: number;
  staffMode: StaffMode;
  /** Qualifying staff in configured order. Empty = the type has no staff requirement. */
  staff: StaffAvailability[];
  resources: ResourceAvailability[];
  /** 1 = private appointment; >1 = group. */
  capacity: number;
  /** Seats already taken per slot start (ISO) for this type — group types only. */
  seatsTaken?: Record<string, number>;
}

export interface OfferedSlot {
  start: string;
  /** Staff who would take the booking (one for any/specific/round_robin, all for collective, none when unstaffed). */
  staffIds: string[];
  resourceIds: string[];
  seatsLeft: number;
}

const MS_PER_MIN = 60_000;

/** True when at least one rota window fully covers the candidate. */
export function onShift(candidate: Interval, shifts: Interval[] | null): boolean {
  if (shifts === null) return true;
  const s = candidate.start.getTime();
  const e = candidate.end.getTime();
  return shifts.some((w) => w.start.getTime() <= s && w.end.getTime() >= e);
}

/** A staff member qualifies when on shift, not on leave and free (buffers padded around the candidate). */
export function staffEligible(candidate: Interval, staff: StaffAvailability, buffers: Buffers = { before: 0, after: 0 }): boolean {
  if (!onShift(candidate, staff.shifts)) return false;
  if (wouldClash(candidate, staff.leave)) return false;
  return !wouldClash(candidate, staff.busy, buffers);
}

/** Why a staff member cannot take a window — used by dispatch conflict checks. */
export function staffConflictReason(candidate: Interval, staff: StaffAvailability, buffers: Buffers = { before: 0, after: 0 }): "off_shift" | "on_leave" | "busy" | null {
  if (!onShift(candidate, staff.shifts)) return "off_shift";
  if (wouldClash(candidate, staff.leave)) return "on_leave";
  if (wouldClash(candidate, staff.busy, buffers)) return "busy";
  return null;
}

/** Round-robin: the least-booked eligible person; ties resolve by configured order (stable, so load evens out). */
export function pickRoundRobin<T extends { id: string; bookedCount: number }>(eligible: readonly T[]): T | null {
  let best: T | null = null;
  for (const s of eligible) {
    if (!best || s.bookedCount < best.bookedCount) best = s;
  }
  return best;
}

/** Resolve the staff assignment for one candidate, or null when the mode cannot be satisfied. */
export function assignStaff(candidate: Interval, mode: StaffMode, staff: readonly StaffAvailability[], buffers: Buffers): string[] | null {
  if (staff.length === 0) return [];
  const eligible = staff.filter((s) => staffEligible(candidate, s, buffers));
  if (mode === "collective") return eligible.length === staff.length ? staff.map((s) => s.id) : null;
  if (eligible.length === 0) return null;
  if (mode === "round_robin") {
    const pick = pickRoundRobin(eligible);
    return pick ? [pick.id] : null;
  }
  return [eligible[0].id];
}

/** Evaluate one candidate start against every constraint except rules/notice (see `offeredSlots`). */
export function evaluateCandidate(start: Date, input: Omit<EngineInput, "rules" | "from" | "to" | "now" | "timezone" | "stepMinutes">): OfferedSlot | null {
  const duration = Math.max(1, Math.floor(input.type.duration_minutes));
  const candidate: Interval = { start, end: new Date(start.getTime() + duration * MS_PER_MIN) };
  const buffers: Buffers = { before: input.type.buffer_before ?? 0, after: input.type.buffer_after ?? 0 };
  const capacity = Math.max(1, Math.floor(input.capacity || 1));
  const iso = start.toISOString();

  if (wouldClash(candidate, input.blocks)) return null;

  const taken = capacity > 1 ? Math.max(0, input.seatsTaken?.[iso] ?? 0) : 0;
  if (taken > 0) {
    // An existing group at this start already holds its staff and resources; only seats matter.
    return taken < capacity ? { start: iso, staffIds: [], resourceIds: [], seatsLeft: capacity - taken } : null;
  }

  if (wouldClash(candidate, input.globalBusy, buffers)) return null;
  const staffIds = assignStaff(candidate, input.staffMode, input.staff, buffers);
  if (staffIds === null) return null;
  const required = input.resources.filter((r) => r.required);
  for (const r of required) {
    if (wouldClash(candidate, r.busy, buffers)) return null;
  }
  return { start: iso, staffIds, resourceIds: required.map((r) => r.id), seatsLeft: capacity };
}

/** Enumerate offered slots between `from` and `to`. */
export function offeredSlots(input: EngineInput): OfferedSlot[] {
  // Rules, notice, horizon and DST handling come from the base engine; blocks are re-tested without buffers below.
  const candidates = listSlots({
    rules: input.rules,
    existing: [],
    blocks: [],
    type: { ...input.type, buffer_before: 0, buffer_after: 0 },
    from: input.from,
    to: input.to,
    now: input.now,
    timezone: input.timezone,
    stepMinutes: input.stepMinutes,
  });
  const out: OfferedSlot[] = [];
  for (const iso of candidates) {
    const slot = evaluateCandidate(new Date(iso), input);
    if (slot) out.push(slot);
  }
  return out;
}

/**
 * Simulate sequential round-robin bookings (pure helper for fairness tests and capacity planning):
 * each pick increments the chosen person's load.
 */
export function simulateRoundRobin(staffIds: readonly string[], bookings: number, initial: Record<string, number> = {}): Record<string, number> {
  const load = staffIds.map((id) => ({ id, bookedCount: initial[id] ?? 0 }));
  for (let i = 0; i < bookings; i++) {
    const pick = pickRoundRobin(load);
    if (!pick) break;
    pick.bookedCount += 1;
  }
  return Object.fromEntries(load.map((l) => [l.id, l.bookedCount]));
}
