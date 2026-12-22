import { beforeEach, describe, expect, it, vi } from "vitest";

const hour = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const st = vi.hoisted(() => ({
  sessions: [] as Array<{ id: string; starts_at: string }>,
  held: new Set<string>(),
  claimed: new Set<string>(),
  full: new Set<string>(),
  enrolment: null as null | Record<string, unknown>,
  enrolSeats: [] as Array<{ claim_id?: string; seat_id: string | null; seat_status?: string; starts_at: string }>,
  sql: [] as Array<{ sql: string; params: unknown[] }>,
}));
const db = vi.hoisted(() => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    st.sql.push({ sql, params });
    if (sql.includes("FROM class_sessions WHERE user_id = $1 AND recurrence_id = $2")) return st.sessions;
    if (sql.startsWith("INSERT INTO class_enrolment_seats")) {
      const key = `${params[2]}:${params[3]}`;
      if (st.claimed.has(key)) return [];
      st.claimed.add(key);
      return [{ id: `claim-${key}` }];
    }
    if (sql.startsWith("DELETE FROM class_enrolment_seats")) return [];
    if (sql.startsWith("UPDATE class_enrolments SET status = 'ended'")) return st.enrolment ? [st.enrolment] : [];
    if (sql.includes("FROM class_enrolment_seats es JOIN class_sessions")) return st.enrolSeats.map((r) => ({ claim_id: `claim-${r.seat_id}`, seat_status: "booked", ...r }));
    if (sql.includes("FROM class_enrolments WHERE user_id = $1 AND recurrence_id = $2 AND status = 'active' ORDER BY created_at")) return st.enrolment ? [st.enrolment] : [];
    return [];
  }),
  queryOne: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("FROM recurrences")) return { id: "r1", timezone: "UTC", booking_type_id: "t1" };
    if (sql.includes("FROM crm_contacts")) return { id: "c1", full_name: "Ann", email: "ann@x.test", phone: null };
    if (sql.includes("FROM class_bookings WHERE user_id = $1 AND session_id = $2 AND contact_id")) return st.held.has(String(params[1])) ? { id: "x" } : null;
    if (sql.includes("FROM class_enrolments WHERE user_id = $1 AND recurrence_id = $2 AND contact_id")) return st.enrolment;
    if (sql.includes("COUNT(*)")) return { n: "3" };
    return null;
  }),
  withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  isUndefinedColumn: () => false,
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/calendar/booking", () => ({ upsertBookingContact: vi.fn(async () => ({ id: "c-new", created: true })) }));
const classes = vi.hoisted(() => {
  class ClassError extends Error {
    constructor(public readonly code: string, message: string, public readonly status = 400) {
      super(message);
    }
  }
  return {
    ClassError,
    bookSeat: vi.fn(),
    cancelSeat: vi.fn(),
    getSession: vi.fn(),
  };
});
vi.mock("../classes", () => classes);

import { claimId, enrol, seatEnrolmentsInSession, unenrol } from "../enrolments";

const ROW = () => ({ id: "e1", user_id: "org", recurrence_id: "r1", contact_id: "c1", name: "Ann", email: "ann@x.test", phone: null, from_at: null, to_at: null, status: "active", note: null, created_at: new Date().toISOString() });

beforeEach(() => {
  st.sessions = [{ id: "s1", starts_at: hour(24) }, { id: "s2", starts_at: hour(48) }, { id: "s3", starts_at: hour(72) }];
  st.held = new Set();
  st.claimed = new Set();
  st.full = new Set();
  st.enrolment = ROW();
  st.enrolSeats = [];
  st.sql = [];
  classes.bookSeat.mockReset();
  classes.cancelSeat.mockReset();
  classes.bookSeat.mockImplementation(async (_d: string, sessionId: string) => {
    if (st.full.has(sessionId)) throw new classes.ClassError("full", "This session is full.", 409);
    return { seat: { id: `seat-${sessionId}` } };
  });
  classes.cancelSeat.mockImplementation(async (_d: string, id: string) => ({ id, status: "cancelled" }));
});

describe("enrol", () => {
  it("seats the customer in every session still to come, spending no credit and sending no email", async () => {
    const r = await enrol("org", { recurrence_id: "r1", contact_id: "c1" }, "staff1");
    expect(r.seated).toBe(3);
    expect(r.skipped).toEqual([]);
    expect(classes.bookSeat).toHaveBeenCalledTimes(3);
    expect(classes.bookSeat).toHaveBeenCalledWith("org", "s1", expect.objectContaining({ source: "enrolment", waivePayment: true, quiet: true, enrolmentId: "e1", contactId: "c1" }));
  });

  it("a full session is skipped and reported, its claim released so the next sweep tries again", async () => {
    st.full.add("s2");
    const r = await enrol("org", { recurrence_id: "r1", contact_id: "c1" }, "staff1");
    expect(r.seated).toBe(2);
    expect(r.skipped).toEqual([{ session_id: "s2", starts_at: st.sessions[1].starts_at, reason: "full" }]);
    expect(st.sql.some((c) => c.sql.startsWith("DELETE FROM class_enrolment_seats"))).toBe(true);
  });

  it("running it again seats nobody twice: the claim row decides", async () => {
    await enrol("org", { recurrence_id: "r1", contact_id: "c1" }, "staff1");
    classes.bookSeat.mockClear();
    const again = await enrol("org", { recurrence_id: "r1", contact_id: "c1" }, "staff1");
    expect(again.seated).toBe(0);
    expect(classes.bookSeat).not.toHaveBeenCalled();
  });

  it("two enrolments of the same customer fight for one claim per session, so a double press cannot seat them twice", async () => {
    await enrol("org", { recurrence_id: "r1", contact_id: "c1" }, "staff1");
    const first = st.sql.filter((c) => c.sql.startsWith("INSERT INTO class_enrolment_seats")).map((c) => c.params[0]);
    st.sql = [];
    st.enrolment = { ...ROW(), id: "e2" };
    st.claimed = new Set();
    await enrol("org", { recurrence_id: "r1", contact_id: "c1" }, "staff1");
    const second = st.sql.filter((c) => c.sql.startsWith("INSERT INTO class_enrolment_seats")).map((c) => c.params[0]);
    expect(first).toHaveLength(3);
    expect(second).toEqual(first);
    // A different customer in the same session has a claim of their own.
    expect(claimId("s1", "c1")).not.toBe(claimId("s1", "c2"));
    expect(claimId("s1", "c1")).not.toBe(claimId("s2", "c1"));
  });

  it("when two requests enrol the same customer at once, the later row is ended and the earlier one is used", async () => {
    const older = { ...ROW(), id: "older" };
    db.queryOne
      .mockResolvedValueOnce({ id: "r1", timezone: "UTC", booking_type_id: "t1" } as never) // the series
      .mockResolvedValueOnce({ id: "c1", full_name: "Ann", email: "ann@x.test", phone: null } as never) // the customer
      .mockResolvedValueOnce(null as never) // nobody enrolled yet when this request looked
      .mockResolvedValueOnce(older as never); // but the other request's row is there when it looks again
    st.sql = [];
    const r = await enrol("org", { recurrence_id: "r1", contact_id: "c1" }, "staff1");
    const inserted = st.sql.find((c) => c.sql.startsWith("INSERT INTO class_enrolments"));
    const ended = st.sql.find((c) => c.sql.startsWith("UPDATE class_enrolments SET status = 'ended'"));
    expect(ended?.params).toEqual(["org", inserted?.params[0]]);
    expect(r.enrolment.id).toBe("older");
    expect(classes.bookSeat).toHaveBeenCalledWith("org", "s1", expect.objectContaining({ enrolmentId: "older" }));
  });

  it("a session where they already hold a seat (booked by hand) is left alone", async () => {
    st.held.add("s1");
    const r = await enrol("org", { recurrence_id: "r1", contact_id: "c1" }, "staff1");
    expect(r.seated).toBe(2);
    expect(classes.bookSeat).not.toHaveBeenCalledWith("org", "s1", expect.anything());
  });

  it("only asks for sessions in the series, scheduled and still to come", async () => {
    await enrol("org", { recurrence_id: "r1", contact_id: "c1", from_date: "2026-01-01", to_date: "2026-03-01" }, "staff1");
    const q = st.sql.find((c) => c.sql.includes("FROM class_sessions WHERE user_id = $1 AND recurrence_id = $2"));
    expect(q?.sql).toContain("status = 'scheduled' AND starts_at > $3");
  });

  it("narrowing the dates of an enrolled customer gives back the seats now outside them", async () => {
    st.enrolSeats = [
      { seat_id: "inside", starts_at: "2099-02-10T10:00:00.000Z" },
      { seat_id: "outside", starts_at: "2099-03-20T10:00:00.000Z" },
    ];
    await enrol("org", { recurrence_id: "r1", contact_id: "c1", to_date: "2099-02-28" }, "staff1");
    expect(classes.cancelSeat.mock.calls.map((c) => c[1])).toEqual(["outside"]);
  });

  it("refuses an end date before the start date", async () => {
    await expect(enrol("org", { recurrence_id: "r1", contact_id: "c1", from_date: "2026-03-01", to_date: "2026-01-01" }, "s")).rejects.toMatchObject({ code: "invalid_dates" });
  });
});

describe("a session added later", () => {
  it("seats everyone enrolled in it", async () => {
    classes.getSession.mockResolvedValue({ id: "s9", recurrence_id: "r1" });
    st.sessions = [{ id: "s9", starts_at: hour(96) }];
    const r = await seatEnrolmentsInSession("org", "s9");
    expect(r.seated).toBe(1);
    expect(classes.bookSeat).toHaveBeenCalledWith("org", "s9", expect.objectContaining({ enrolmentId: "e1" }));
  });

  it("does nothing for a session that is not part of a series", async () => {
    classes.getSession.mockResolvedValue({ id: "s9", recurrence_id: null });
    expect((await seatEnrolmentsInSession("org", "s9")).seated).toBe(0);
    expect(classes.bookSeat).not.toHaveBeenCalled();
  });
});

describe("unenrol", () => {
  it("removes seats of sessions still to come and keeps the ones that already started", async () => {
    st.enrolSeats = [
      { seat_id: "past-seat", starts_at: hour(-48) },
      { seat_id: "now-seat", starts_at: hour(-1) },
      { seat_id: "future-1", starts_at: hour(24) },
      { seat_id: "future-2", starts_at: hour(48) },
    ];
    const r = await unenrol("org", "e1", "staff1");
    expect(r.removed).toBe(2);
    expect(r.kept).toBe(2);
    expect(classes.cancelSeat.mock.calls.map((c) => c[1])).toEqual(["future-1", "future-2"]);
  });

  it("lets go of the claim with the seat, so enrolling the same customer again seats them again", async () => {
    st.enrolSeats = [{ seat_id: "future-1", starts_at: hour(24) }];
    await unenrol("org", "e1", "staff1");
    const del = st.sql.find((c) => c.sql.startsWith("DELETE FROM class_enrolment_seats"));
    expect(del?.params).toEqual(["org", "claim-future-1"]);
  });

  it("does not count a seat staff had already cancelled, and drops a claim that never got a seat", async () => {
    st.enrolSeats = [
      { seat_id: "gone", seat_status: "cancelled", starts_at: hour(24) },
      { claim_id: "orphan", seat_id: null, starts_at: hour(48) },
    ];
    const r = await unenrol("org", "e1", "staff1");
    expect(r.removed).toBe(0);
    expect(classes.cancelSeat).not.toHaveBeenCalled();
    expect(st.sql.filter((c) => c.sql.startsWith("DELETE FROM class_enrolment_seats")).map((c) => c.params[1])).toEqual(["claim-gone", "orphan"]);
  });

  it("ends the enrolment first, so nothing new is seated while seats are removed", async () => {
    await unenrol("org", "e1", "staff1");
    expect(st.sql[0].sql).toContain("SET status = 'ended'");
  });

  it("ending it twice removes nothing the second time", async () => {
    st.enrolment = null;
    db.queryOne.mockResolvedValueOnce(null as never);
    await expect(unenrol("org", "e1", "staff1")).rejects.toMatchObject({ code: "not_found" });
    expect(classes.cancelSeat).not.toHaveBeenCalled();
  });
});
