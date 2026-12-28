import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * cancelSeat is the one cancel path for the customer's link, staff and the assistant: the time and attendance rules
 * must hold in it, not in the callers.
 */
const state = vi.hoisted(() => ({
  facts: null as null | { status: string; starts_at: string; session_status: string },
  updateRows: [] as unknown[],
  sql: [] as string[],
}));
const db = vi.hoisted(() => {
  const client = {
    query: vi.fn(async (sql: string) => {
      state.sql.push(sql);
      if (sql.startsWith("UPDATE class_bookings")) return { rows: state.updateRows, rowCount: state.updateRows.length };
      return { rows: [], rowCount: 0 };
    }),
  };
  return {
    client,
    query: vi.fn(async () => []),
    queryOne: vi.fn(async (sql: string): Promise<unknown> => {
      if (sql.includes("JOIN class_sessions")) return state.facts;
      return { id: "seat1", status: "booked" };
    }),
    transaction: vi.fn(async (fn: (c: typeof client) => Promise<unknown>) => fn(client)),
    withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    isUndefinedColumn: () => false,
  };
});
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: vi.fn(async () => undefined) }));
vi.mock("@/lib/calendar/booking", () => ({ getBookingType: vi.fn(async () => null), orgTimezone: vi.fn(async () => "UTC"), upsertBookingContact: vi.fn(async () => null) }));
vi.mock("@/lib/i18n/public-server", () => ({ getRecipientI18n: vi.fn(async () => ({ locale: "en", tag: "en-US" })) }));

import { cancelSeat, cancelSeatByToken, ClassError } from "../classes";

const SEAT = { id: "seat1", user_id: "org", session_id: "s1", pack_id: "pack1", name: "Ann", status: "cancelled" };
const future = new Date(Date.now() + 3 * 3_600_000).toISOString();
const past = new Date(Date.now() - 3_600_000).toISOString();
const refundRan = () => state.sql.some((q) => q.startsWith("UPDATE session_packs SET remaining = remaining + 1"));

beforeEach(() => {
  state.sql = [];
  state.updateRows = [SEAT];
  state.facts = { status: "booked", starts_at: future, session_status: "scheduled" };
  db.queryOne.mockClear();
});

describe("cancelSeat", () => {
  it("customer before the class: cancels and the credit goes back", async () => {
    const seat = await cancelSeat("org", "seat1", "Cancelled by the customer", { actor: "customer" });
    expect(seat?.id).toBe("seat1");
    expect(refundRan()).toBe(true);
    // The start time is also decided inside the update, so a class that starts meanwhile is not cancelled.
    expect(state.sql.find((q) => q.startsWith("UPDATE class_bookings"))).toContain("s.starts_at > $3");
  });

  it("customer after the class started: refused, no update, no credit", async () => {
    state.facts = { status: "booked", starts_at: past, session_status: "scheduled" };
    await expect(cancelSeat("org", "seat1", null, { actor: "customer" })).rejects.toMatchObject({ code: "class_started", status: 409 });
    expect(state.sql).toHaveLength(0);
  });

  it("customer on an attended seat: refused", async () => {
    state.facts = { status: "attended", starts_at: future, session_status: "scheduled" };
    await expect(cancelSeat("org", "seat1", null, { actor: "customer" })).rejects.toBeInstanceOf(ClassError);
    expect(state.sql).toHaveLength(0);
  });

  it("customer who loses a race with the start time is refused, not told it worked", async () => {
    state.updateRows = [];
    db.queryOne.mockImplementation(async (sql: string) => (sql.includes("JOIN class_sessions") ? state.facts : { id: "seat1", status: "booked" }));
    await expect(cancelSeat("org", "seat1", null, { actor: "customer" })).rejects.toMatchObject({ code: "class_started" });
    expect(refundRan()).toBe(false);
  });

  it("staff after the class started, no reason: the seat goes but the credit is kept", async () => {
    state.facts = { status: "booked", starts_at: past, session_status: "scheduled" };
    await cancelSeat("org", "seat1", null);
    expect(state.sql.some((q) => q.startsWith("UPDATE class_bookings"))).toBe(true);
    expect(refundRan()).toBe(false);
  });

  it("staff after the class started, with a reason: the credit goes back", async () => {
    state.facts = { status: "booked", starts_at: past, session_status: "scheduled" };
    await cancelSeat("org", "seat1", "Instructor was ill");
    expect(refundRan()).toBe(true);
  });

  it("staff before the class: the credit goes back", async () => {
    await cancelSeat("org", "seat1", null);
    expect(refundRan()).toBe(true);
  });

  it("an already cancelled seat changes nothing and refunds nothing", async () => {
    state.facts = { status: "cancelled", starts_at: past, session_status: "scheduled" };
    await cancelSeat("org", "seat1", null, { actor: "customer" });
    expect(state.sql).toHaveLength(0);
  });

  it("an unknown seat is null", async () => {
    state.facts = null;
    expect(await cancelSeat("org", "nope")).toBeNull();
  });
});

describe("cancelSeatByToken", () => {
  it("is the customer's path: a started class cannot be cancelled with the link", async () => {
    db.queryOne.mockImplementation(async (sql: string) => (sql.includes("cancel_token_hash") ? { id: "seat1", user_id: "org" } : sql.includes("JOIN class_sessions") ? state.facts : null));
    state.facts = { status: "booked", starts_at: past, session_status: "scheduled" };
    await expect(cancelSeatByToken("token")).rejects.toMatchObject({ code: "class_started" });
    expect(refundRan()).toBe(false);
  });
});
