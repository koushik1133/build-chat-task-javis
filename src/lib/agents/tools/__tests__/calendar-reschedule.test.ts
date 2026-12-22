import { beforeEach, describe, expect, it, vi } from "vitest";

/** The assistant's reschedule goes through the calendar screen's move, and overriding a warning needs a person. */

const rescheduleBooking = vi.fn();

vi.mock("@/lib/dsql", () => ({ query: async () => [], queryOne: async () => null, transaction: async () => undefined, withRetry: async (f: () => unknown) => f() }));
vi.mock("@/lib/calendar/booking", () => {
  class BookingConflictError extends Error {}
  class BookingValidationError extends Error {}
  class BookingMoveWarning extends Error {
    constructor(public readonly warnings: Array<{ message: string }>) {
      super(warnings.map((w) => w.message).join(" "));
    }
  }
  return { BookingConflictError, BookingValidationError, BookingMoveWarning, BOOKING_TYPE_COLS: "", rescheduleBooking: (...a: unknown[]) => rescheduleBooking(...a), describeInstant: (iso: string) => iso };
});

const { getTool, needsApproval } = await import("@/lib/agents/registry");
await import("@/lib/agents/tools/calendar");
const { BookingMoveWarning } = await import("@/lib/calendar/booking");

const tool = () => getTool("calendar.reschedule")!;
const input = (extra: Record<string, unknown> = {}) => tool().input.parse({ booking_id: "b1", starts_at: "2030-01-02T10:00:00Z", ...extra });
const ctx = (autonomy: "auto" | "approve" | "draft", approvedBy?: string) => ({ userId: "org", runId: "r", agentId: null, autonomy, ...(approvedBy ? { approvedBy } : {}) });

beforeEach(() => {
  rescheduleBooking.mockReset();
  rescheduleBooking.mockResolvedValue({ id: "b1", name: "Ana", calendar_id: "c1", starts_at: "2030-01-02T10:00:00Z", ends_at: "2030-01-02T11:00:00Z", job_move: null });
});

describe("calendar.reschedule", () => {
  it("makes the staff move, job included, without forcing", async () => {
    expect((await tool().run(ctx("auto"), input())).ok).toBe(true);
    expect(rescheduleBooking).toHaveBeenCalledTimes(1);
    expect(rescheduleBooking.mock.calls[0]).toEqual(["org", "b1", "2030-01-02T10:00:00Z", "staff", { force: false, moveJob: true, notify: undefined, actor: null }]);
  });

  it("returns the warnings and asks, without moving anything", async () => {
    rescheduleBooking.mockRejectedValue(new BookingMoveWarning([{ code: "on_leave", message: "Sam is on approved leave then." }]));
    const r = await tool().run(ctx("auto"), input());
    expect(r.ok).toBe(false);
    expect(r.error).toContain("Sam is on approved leave then.");
    expect(r.error).toContain("Ask the user");
  });

  it("puts an override in front of a person at every autonomy level, and ignores one nobody approved", async () => {
    for (const level of ["auto", "approve", "draft"] as const) expect(needsApproval(tool(), input({ override: true }), ctx(level))).toBe(true);
    expect(needsApproval(tool(), input(), ctx("auto"))).toBe(false);

    expect((await tool().run(ctx("auto"), input({ override: true }))).ok).toBe(false);
    expect(rescheduleBooking).not.toHaveBeenCalled();
    expect((await tool().run(ctx("auto", "manager"), input({ override: true }))).ok).toBe(true);
    expect(rescheduleBooking.mock.calls[0][4]).toMatchObject({ force: true, actor: "manager" });
  });
});
