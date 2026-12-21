import { beforeEach, describe, expect, it, vi } from "vitest";

/** At booking the order is membership, then a pack credit, then the class's own payment rule. */
const st = vi.hoisted(() => ({
  sql: [] as Array<{ sql: string; params: unknown[] }>,
  rule: { mode: "open", planIds: [] as string[], discountBp: 0 },
  member: null as null | { subscriptionId: string; planId: string },
  credit: null as null | string,
  requiresPayment: false,
}));
const session = { id: "s1", user_id: "org", booking_type_id: "t1", starts_at: new Date(Date.now() + 86_400_000).toISOString(), ends_at: new Date(Date.now() + 90_000_000).toISOString(), capacity: 10, booked_count: 1, waitlist_count: 0, status: "scheduled", recurrence_id: null };
const db = vi.hoisted(() => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    st.sql.push({ sql, params });
    if (sql.startsWith("UPDATE class_sessions SET booked_count = booked_count + 1")) return [{ id: "s1" }];
    return [];
  }),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("FROM crm_contacts")) return { id: "c1" };
    if (sql.includes("FROM class_sessions")) return session;
    if (sql.includes("FROM class_bookings WHERE id")) return { id: "seat-new", status: "booked", email: null, name: "Ann", contact_id: "c1", session_id: "s1", pack_id: null };
    return null;
  }),
  transaction: vi.fn(),
  withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  isUndefinedColumn: () => false,
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: vi.fn(async () => undefined) }));
vi.mock("@/lib/i18n/public-server", () => ({ getRecipientI18n: vi.fn(async () => ({ locale: "en", tag: "en-US" })) }));
vi.mock("@/lib/money/invoices", () => ({ createInvoice: vi.fn() }));
vi.mock("@/lib/memberships/plans", () => ({ orgSlugFor: vi.fn(async () => "org") }));
vi.mock("@/lib/calendar/booking", () => ({ getBookingType: vi.fn(async () => null), orgTimezone: vi.fn(async () => "UTC"), upsertBookingContact: vi.fn(async () => ({ id: "c1", created: false })) }));
vi.mock("../availability", () => ({
  loadTypeConfig: vi.fn(async () => ({ requiresPayment: st.requiresPayment })),
  releaseAllocations: vi.fn(),
  resourceConflicts: vi.fn(),
  setAllocations: vi.fn(),
  staffConflicts: vi.fn(),
}));
const packs = vi.hoisted(() => ({
  REFUND_CREDIT_SQL: "x",
  consumeCredit: vi.fn(async () => st.credit),
  consumeCreditForEmail: vi.fn(async () => st.credit),
  refundCredit: vi.fn(),
}));
vi.mock("../packs", () => packs);
vi.mock("@/lib/memberships/class-access", () => ({ loadAccessRule: vi.fn(async () => st.rule), findMembership: vi.fn(async () => st.member) }));

import { bookSeat } from "../classes";

const seat = (over: Record<string, unknown> = {}) => bookSeat("org", "s1", { name: "Ann", email: null, contactId: "c1", source: "manual", ...over } as never);
const insert = () => st.sql.find((c) => c.sql.startsWith("INSERT INTO class_bookings"));
const note = () => st.sql.find((c) => c.sql.startsWith("UPDATE class_bookings SET subscription_id"));

beforeEach(() => {
  st.sql = [];
  st.rule = { mode: "open", planIds: [], discountBp: 0 };
  st.member = null;
  st.credit = null;
  st.requiresPayment = false;
  packs.consumeCredit.mockClear();
  packs.consumeCreditForEmail.mockClear();
});

describe("membership at booking", () => {
  it("members only: a non-member is refused with a clear code, and the seat count is handed back", async () => {
    st.rule = { mode: "members_only", planIds: [], discountBp: 0 };
    await expect(seat()).rejects.toMatchObject({ code: "members_only", status: 403 });
    expect(insert()).toBeUndefined();
    expect(st.sql.some((c) => c.sql.includes("booked_count = GREATEST(booked_count - 1, 0)"))).toBe(true);
  });

  it("members only: a member is seated with no credit spent, and the membership is noted on the seat", async () => {
    st.rule = { mode: "members_only", planIds: [], discountBp: 0 };
    st.member = { subscriptionId: "sub1", planId: "gold" };
    st.credit = "pack-1";
    const r = await seat();
    expect(r.packId).toBeNull();
    expect(packs.consumeCredit).not.toHaveBeenCalled();
    expect(note()?.params).toEqual(["org", expect.any(String), "sub1", null, null]);
  });

  it("members only: staff may still seat someone by choosing to waive it", async () => {
    st.rule = { mode: "members_only", planIds: [], discountBp: 0 };
    await expect(seat({ waivePayment: true })).resolves.toBeTruthy();
  });

  it("a pay-first class is covered by the membership before any pack is looked at", async () => {
    st.rule = { mode: "members_free", planIds: [], discountBp: 0 };
    st.requiresPayment = true;
    st.member = { subscriptionId: "sub1", planId: "gold" };
    st.credit = "pack-1";
    const r = await seat();
    expect(r.packId).toBeNull();
    expect(packs.consumeCredit).not.toHaveBeenCalled();
  });

  it("a pay-first class: a non-member falls back to a pack credit", async () => {
    st.rule = { mode: "members_free", planIds: [], discountBp: 0 };
    st.requiresPayment = true;
    st.credit = "pack-1";
    const r = await seat();
    expect(r.packId).toBe("pack-1");
    expect(note()).toBeUndefined();
  });

  it("a pay-first class: a non-member with no credit still has to pay", async () => {
    st.rule = { mode: "members_free", planIds: [], discountBp: 0 };
    st.requiresPayment = true;
    await expect(seat()).rejects.toMatchObject({ code: "payment_required", status: 402 });
  });

  it("discount: a member keeps the pack rule but the seat carries the discount", async () => {
    st.rule = { mode: "members_discount", planIds: [], discountBp: 2000 };
    st.member = { subscriptionId: "sub1", planId: "gold" };
    st.credit = "pack-1";
    const r = await seat();
    expect(r.packId).toBe("pack-1");
    expect(note()?.params).toEqual(["org", expect.any(String), "sub1", 2000, null]);
  });

  it("a public booking with no confirmed address is never treated as a member", async () => {
    st.rule = { mode: "members_only", planIds: [], discountBp: 0 };
    st.member = { subscriptionId: "sub1", planId: "gold" };
    await expect(seat({ source: "public", email: "ann@x.test" })).rejects.toMatchObject({ code: "members_only" });
  });

  it("a public booking with a confirmed address is recognised", async () => {
    st.rule = { mode: "members_only", planIds: [], discountBp: 0 };
    st.member = { subscriptionId: "sub1", planId: "gold" };
    await expect(seat({ source: "public", email: "ann@x.test", provenEmail: "ann@x.test" })).resolves.toBeTruthy();
  });

  it("an enrolment seat spends nothing and sends no per-session email", async () => {
    st.rule = { mode: "members_only", planIds: [], discountBp: 0 };
    st.requiresPayment = true;
    st.credit = "pack-1";
    const r = await seat({ source: "enrolment", waivePayment: true, enrolmentId: "e1", quiet: true, email: "ann@x.test" });
    expect(r.packId).toBeNull();
    expect(packs.consumeCredit).not.toHaveBeenCalled();
    expect(packs.consumeCreditForEmail).not.toHaveBeenCalled();
    expect(note()?.params).toEqual(["org", expect.any(String), null, null, "e1"]);
  });

  it("an open class behaves exactly as before: a credit is used when the person holds one", async () => {
    st.credit = "pack-1";
    const r = await seat();
    expect(r.packId).toBe("pack-1");
    expect(note()).toBeUndefined();
  });
});
