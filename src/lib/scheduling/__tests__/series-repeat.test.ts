import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), create: vi.fn(), cancel: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: m.queryOne }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: m.enqueue }));
vi.mock("@/lib/i18n/public-server", () => ({ getRecipientI18n: async () => ({ locale: "en", tag: "en-US" }) }));
vi.mock("@/lib/calendar/booking", () => {
  class BookingConflictError extends Error {}
  class BookingValidationError extends Error {}
  return {
    BookingConflictError, BookingValidationError, createBooking: m.create, cancelBooking: m.cancel, rescheduleBooking: vi.fn(),
    getBooking: async () => ({ id: "b1", booking_type_id: "t1", contact_id: "c1", status: "confirmed", starts_at: "2026-07-01T10:00:00.000Z" }),
    getBookingExtras: async () => new Map(),
    getBookingType: async () => ({ id: "t1", name: "Cut", calendar_id: "cal", duration_minutes: 30 }),
    whenFor: (iso: string) => iso,
  };
});

import { BookingConflictError } from "@/lib/calendar/booking";
import { SeriesInputSchema, cancelSeries, createAppointmentSeries } from "../series";

const NOW = new Date("2026-06-30T00:00:00Z");
const input = (over: Record<string, unknown> = {}) =>
  SeriesInputSchema.parse({ from_booking_id: "b1", booking_type_id: "t1", name: "Ana", email: "ana@example.com", freq: "weekly", start_date: "2026-07-01", start_minute: 600, count: 3, ...over });
const emails = () => m.enqueue.mock.calls.filter(([, n]) => n.channel === "email").map(([, n]) => String(n.body));

beforeEach(() => {
  m.query.mockReset().mockResolvedValue([{ id: "b1" }]);
  m.queryOne.mockReset().mockImplementation(async (sql: string) => (/FROM bookings b/.test(sql) ? { series_id: null, staff_id: null, freq: null, staff_name: null, timezone: "UTC", later: "0" } : { timezone: "UTC" }));
  m.create.mockReset().mockImplementation(async (_d: string, i: { startsAt: Date }) => ({ booking: { id: i.startsAt.toISOString(), booking_type_id: "t1", contact_id: "c1", name: "Ana", email: "ana@example.com", starts_at: i.startsAt.toISOString() } }));
  m.cancel.mockReset().mockResolvedValue(null);
  m.enqueue.mockReset().mockResolvedValue("o1");
});

describe("repeating a visit", () => {
  it("books only what comes after it, skips taken dates and sends one email", async () => {
    m.create.mockRejectedValueOnce(new BookingConflictError());
    const r = await createAppointmentSeries("org", input(), NOW);
    expect(r.skipped).toEqual([{ starts_at: "2026-07-08T10:00:00.000Z", reason: "conflict" }]);
    expect(r.created.map((b) => b.id)).toEqual(["2026-07-15T10:00:00.000Z", "2026-07-22T10:00:00.000Z"]);
    expect(emails()).toHaveLength(1);
    expect(emails()[0]).not.toContain("2026-07-08");
  });
  it("stops when somebody else has just repeated it", async () => {
    m.query.mockResolvedValueOnce([]);
    await expect(createAppointmentSeries("org", input(), NOW)).rejects.toMatchObject({ status: 409 });
    expect(m.create).not.toHaveBeenCalled();
  });
  it("says so when the number asked for runs past two years, and books nothing", async () => {
    await expect(createAppointmentSeries("org", input({ freq: "fortnightly", count: 104 }), NOW)).rejects.toThrow(/up to two years ahead, which is 52 at most/);
    expect(m.create).not.toHaveBeenCalled();
    expect((await createAppointmentSeries("org", input({ count: 104 }), NOW)).created).toHaveLength(104);
  });
  it("cancels this and later visits, not earlier ones, with one email", async () => {
    const row = (id: string, day: string) => ({ id, status: "confirmed", calendar_id: "cal", booking_type_id: "t1", contact_id: "c1", name: "Ana", email: "ana@example.com", starts_at: `2026-07-${day}T10:00:00.000Z` });
    m.query.mockResolvedValue([row("a", "01"), row("b", "08"), row("c", "15")]);
    expect(await cancelSeries("org", "s1", { fromBookingId: "b" })).toEqual({ cancelled: ["b", "c"] });
    expect(m.cancel.mock.calls.every((c) => c[3]?.quiet === true)).toBe(true);
    expect(emails()).toHaveLength(1);
  });
});
