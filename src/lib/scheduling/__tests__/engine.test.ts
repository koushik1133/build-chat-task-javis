import { describe, expect, it } from "vitest";
import { assignStaff, evaluateCandidate, offeredSlots, onShift, pickRoundRobin, simulateRoundRobin, staffConflictReason, staffEligible, type EngineInput, type StaffAvailability } from "@/lib/scheduling/engine";
import type { Interval } from "@/lib/calendar/slots";

const d = (iso: string) => new Date(iso);
const iv = (a: string, b: string): Interval => ({ start: d(a), end: d(b) });
const allWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 9 * 60, end_minute: 17 * 60 }));

function staff(id: string, p: Partial<StaffAvailability> = {}): StaffAvailability {
  return { id, shifts: null, leave: [], busy: [], bookedCount: 0, ...p };
}

function base(p: Partial<EngineInput> = {}): EngineInput {
  return {
    rules: allWeek,
    blocks: [],
    globalBusy: [],
    type: { duration_minutes: 60, buffer_before: 0, buffer_after: 0, min_notice_minutes: 0, max_days_ahead: 30 },
    from: d("2026-03-02T00:00:00Z"),
    to: d("2026-03-03T00:00:00Z"),
    now: d("2026-03-01T00:00:00Z"),
    timezone: "UTC",
    staffMode: "any",
    staff: [],
    resources: [],
    capacity: 1,
    ...p,
  };
}

const starts = (input: EngineInput) => offeredSlots(input).map((s) => s.start.slice(11, 16));

describe("staff eligibility", () => {
  const slot = iv("2026-03-02T10:00:00Z", "2026-03-02T11:00:00Z");
  it("needs a covering shift when a rota exists, ignores it when the org has none", () => {
    expect(onShift(slot, null)).toBe(true);
    expect(onShift(slot, [iv("2026-03-02T09:00:00Z", "2026-03-02T12:00:00Z")])).toBe(true);
    expect(onShift(slot, [iv("2026-03-02T10:30:00Z", "2026-03-02T12:00:00Z")])).toBe(false);
    expect(onShift(slot, [])).toBe(false);
  });
  it("leave and assignments (with buffers) disqualify", () => {
    expect(staffEligible(slot, staff("a", { leave: [iv("2026-03-02T00:00:00Z", "2026-03-03T00:00:00Z")] }))).toBe(false);
    expect(staffConflictReason(slot, staff("a", { leave: [iv("2026-03-02T00:00:00Z", "2026-03-03T00:00:00Z")] }))).toBe("on_leave");
    const busy = staff("a", { busy: [iv("2026-03-02T11:00:00Z", "2026-03-02T12:00:00Z")] });
    expect(staffEligible(slot, busy)).toBe(true);
    expect(staffEligible(slot, busy, { before: 0, after: 15 })).toBe(false);
    expect(staffConflictReason(slot, staff("a", { shifts: [] }))).toBe("off_shift");
  });
});

describe("offeredSlots", () => {
  it("offers only hours where a qualifying staff member is on shift and free", () => {
    const a = staff("a", { shifts: [iv("2026-03-02T09:00:00Z", "2026-03-02T12:00:00Z")], busy: [iv("2026-03-02T10:00:00Z", "2026-03-02T11:00:00Z")] });
    expect(starts(base({ staff: [a] }))).toEqual(["09:00", "11:00"]);
    const out = offeredSlots(base({ staff: [a] }));
    expect(out[0].staffIds).toEqual(["a"]);
  });

  it("any mode falls back to the next free person; collective needs everyone", () => {
    const a = staff("a", { busy: [iv("2026-03-02T09:00:00Z", "2026-03-02T17:00:00Z")] });
    const b = staff("b", { busy: [iv("2026-03-02T09:00:00Z", "2026-03-02T10:00:00Z")] });
    const any = offeredSlots(base({ staff: [a, b] }));
    expect(any.map((s) => s.start.slice(11, 16))).toEqual(["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00"]);
    expect(any.every((s) => s.staffIds[0] === "b")).toBe(true);
    const c = staff("c");
    const collective = offeredSlots(base({ staff: [b, c], staffMode: "collective" }));
    expect(collective[0].start.slice(11, 16)).toBe("10:00");
    expect(collective[0].staffIds).toEqual(["b", "c"]);
  });

  it("every required resource must be free; optional ones are ignored", () => {
    const room = { id: "room", required: true, busy: [iv("2026-03-02T09:00:00Z", "2026-03-02T15:00:00Z")] };
    const optional = { id: "proj", required: false, busy: [iv("2026-03-02T00:00:00Z", "2026-03-03T00:00:00Z")] };
    const out = offeredSlots(base({ resources: [room, optional] }));
    expect(out.map((s) => s.start.slice(11, 16))).toEqual(["15:00", "16:00"]);
    expect(out[0].resourceIds).toEqual(["room"]);
  });

  it("applies buffers to staff, resources and global busy time", () => {
    const type = { duration_minutes: 60, buffer_before: 30, buffer_after: 30, min_notice_minutes: 0, max_days_ahead: 30 };
    const out = starts(base({ type, globalBusy: [iv("2026-03-02T12:00:00Z", "2026-03-02T13:00:00Z")], stepMinutes: 30 }));
    expect(out).not.toContain("11:00");
    expect(out).not.toContain("13:00");
    expect(out).toContain("10:30");
    expect(out).toContain("13:30");
  });

  it("respects min notice and max advance windows", () => {
    const type = { duration_minutes: 60, buffer_before: 0, buffer_after: 0, min_notice_minutes: 120, max_days_ahead: 1 };
    const out = starts(base({ type, now: d("2026-03-02T10:30:00Z") }));
    expect(out[0]).toBe("13:00");
    const far = offeredSlots(base({ type, now: d("2026-02-20T00:00:00Z") }));
    expect(far).toHaveLength(0);
  });

  it("blocks close the slot even for group types with seats left", () => {
    const blocks = [iv("2026-03-02T09:00:00Z", "2026-03-02T10:00:00Z")];
    expect(starts(base({ blocks, capacity: 5, seatsTaken: { "2026-03-02T09:00:00.000Z": 2 } }))[0]).toBe("10:00");
  });
});

describe("group capacity", () => {
  it("counts seats: an existing group start stays open until it is full", () => {
    const input = base({ capacity: 3, seatsTaken: { "2026-03-02T09:00:00.000Z": 2, "2026-03-02T10:00:00.000Z": 3 } });
    const out = offeredSlots(input);
    const nine = out.find((s) => s.start === "2026-03-02T09:00:00.000Z");
    expect(nine?.seatsLeft).toBe(1);
    expect(out.find((s) => s.start === "2026-03-02T10:00:00.000Z")).toBeUndefined();
    expect(out.find((s) => s.start === "2026-03-02T11:00:00.000Z")?.seatsLeft).toBe(3);
  });
  it("a started group is not blocked by its own instructor being busy with it", () => {
    const a = staff("a", { busy: [iv("2026-03-02T09:00:00Z", "2026-03-02T10:00:00Z")] });
    const slot = evaluateCandidate(d("2026-03-02T09:00:00Z"), { ...base({ staff: [a], capacity: 4, seatsTaken: { "2026-03-02T09:00:00.000Z": 1 } }) });
    expect(slot?.seatsLeft).toBe(3);
  });
});

describe("round robin", () => {
  it("picks the least-booked eligible person, ties by configured order", () => {
    expect(pickRoundRobin([{ id: "a", bookedCount: 3 }, { id: "b", bookedCount: 1 }, { id: "c", bookedCount: 1 }])?.id).toBe("b");
    expect(pickRoundRobin([])).toBeNull();
  });
  it("evens out load over many bookings", () => {
    const load = simulateRoundRobin(["a", "b", "c"], 30, { a: 5 });
    expect(load.a + load.b + load.c).toBe(35);
    expect(Math.max(...Object.values(load)) - Math.min(...Object.values(load))).toBeLessThanOrEqual(1);
  });
  it("skips busy people even when they are least loaded", () => {
    const slot = iv("2026-03-02T10:00:00Z", "2026-03-02T11:00:00Z");
    const a = staff("a", { bookedCount: 0, busy: [slot] });
    const b = staff("b", { bookedCount: 4 });
    const c = staff("c", { bookedCount: 2 });
    expect(assignStaff(slot, "round_robin", [a, b, c], { before: 0, after: 0 })).toEqual(["c"]);
  });
  it("a type configured with staff but nobody eligible offers nothing", () => {
    const busyAll = staff("a", { busy: [iv("2026-03-02T00:00:00Z", "2026-03-03T00:00:00Z")] });
    expect(offeredSlots(base({ staff: [busyAll], staffMode: "round_robin" }))).toHaveLength(0);
  });
});
