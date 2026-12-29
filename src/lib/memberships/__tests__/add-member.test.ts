import { beforeEach, describe, expect, it, vi } from "vitest";

/** Staff add a member through the same sign-up path: the way of paying decides what happens to the first invoice. */
const st = vi.hoisted(() => ({
  sql: [] as Array<{ sql: string; params: unknown[] }>,
  live: null as null | { id: string },
  open: null as null | { id: string },
  checkout: true,
  subStatus: "incomplete",
  total: 5000,
}));
const db = vi.hoisted(() => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    st.sql.push({ sql, params });
    return [];
  }),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("FROM crm_contacts")) return { id: "c1" };
    if (sql.includes("status IN ('trialing', 'active', 'past_due', 'paused')")) return st.live;
    if (sql.includes("status = 'incomplete'")) return st.open;
    if (sql.includes("trial_ends_at IS NOT NULL")) return null;
    return null;
  }),
}));
vi.mock("@/lib/dsql", () => db);
const lock = vi.hoisted(() => {
  class WorkLockedError extends Error {}
  return { names: [] as string[], busy: null as string | null, WorkLockedError };
});
vi.mock("@/lib/system/work-lock", () => ({
  WorkLockedError: lock.WorkLockedError,
  withWorkLock: async (name: string, work: () => Promise<unknown>) => {
    if (lock.busy && name.startsWith(lock.busy)) throw new lock.WorkLockedError();
    lock.names.push(name);
    return work();
  },
}));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
const inv = vi.hoisted(() => ({
  createPayLink: vi.fn(async () => ({ url: "https://pay.test/x" })),
  recordPayment: vi.fn(async () => ({ status: "paid", duplicate: false })),
  voidInvoice: vi.fn(async () => undefined),
}));
vi.mock("@/lib/money/invoices", () => inv);
vi.mock("@/lib/payments/resolve", () => ({
  capabilities: vi.fn(async () => ({ provider: "simulated", checkout: { supported: st.checkout } })),
  canSaveFor: vi.fn(),
  providerFor: vi.fn(),
}));
vi.mock("@/lib/payments/setups", () => ({ startSetup: vi.fn() }));
vi.mock("@/lib/privacy/consent", () => ({ recordConsent: vi.fn(async () => undefined) }));
const billing = vi.hoisted(() => ({
  claimCharge: vi.fn(async () => ({ charge: { id: "ch1" }, created: true })),
  issueChargeInvoice: vi.fn(async () => ({ invoice: { id: "inv1", total_minor: st.total, currency: "USD" }, adjustmentLeft: 0 })),
  onInvoicePaid: vi.fn(),
}));
vi.mock("../billing", () => billing);
const notify = vi.hoisted(() => ({ notifyMember: vi.fn(async () => true), payUrlFor: vi.fn(async () => (st.checkout ? "https://pay.test/x" : null)) }));
vi.mock("../notify", () => notify);
const plan = vi.hoisted(() => ({
  id: "p1", slug: "gold", name: "Gold", active: true, amount_minor: 5000, setup_fee_minor: 0, currency: "USD", interval: "month", interval_count: 1, trial_days: 14, max_members: null as number | null, allow_quantity: false, user_id: "org",
}));
const seatsUsed = vi.hoisted(() => vi.fn<(planId: string, except?: string | null) => Promise<number>>(async () => 0));
vi.mock("../plans", () => ({
  MembershipError: class MembershipError extends Error {
    constructor(public readonly code: string, message: string, public readonly status = 400) {
      super(message);
    }
  },
  getPlanBySlug: vi.fn(async () => plan),
  getPlanRowById: vi.fn(async (id: string) => (id === "p1" ? plan : null)),
  seatsUsed,
}));
vi.mock("../store", () => ({
  SUB_COLS: "id",
  getSubRow: vi.fn(async () => ({ id: "sub1", status: st.subStatus, user_id: "org", plan_id: "p1", contact_id: "c1" })),
  getSubscription: vi.fn(async () => null),
}));

import { AddMemberSchema, addMember, parseStartDate, subscribe } from "../subscriptions";

const now = new Date("2026-06-10T12:00:00Z");
const base = { plan_id: "p1", contact_id: "c1", quantity: 1 } as const;
const sqls = () => st.sql.map((c) => c.sql);

beforeEach(() => {
  st.sql = [];
  st.live = null;
  st.open = null;
  st.checkout = true;
  st.subStatus = "incomplete";
  st.total = 5000;
  inv.recordPayment.mockClear();
  inv.createPayLink.mockClear();
  notify.notifyMember.mockClear();
  billing.issueChargeInvoice.mockClear();
  lock.names = [];
  lock.busy = null;
  plan.max_members = null;
  seatsUsed.mockReset().mockResolvedValue(0);
});

describe("AddMemberSchema", () => {
  it("wants a customer, either picked or typed, and not both", () => {
    expect(AddMemberSchema.safeParse({ ...base, payment: "cash" }).success).toBe(true);
    expect(AddMemberSchema.safeParse({ plan_id: "p1", contact: { name: "Ann", email: "ANN@x.test" }, payment: "invoice" }).success).toBe(true);
    expect(AddMemberSchema.safeParse({ plan_id: "p1", payment: "cash" }).success).toBe(false);
    expect(AddMemberSchema.safeParse({ ...base, contact: { name: "Ann", email: "a@x.test" }, payment: "cash" }).success).toBe(false);
  });
  it("only knows the three ways to pay", () => {
    expect(AddMemberSchema.safeParse({ ...base, payment: "card" }).success).toBe(false);
  });
});

describe("parseStartDate", () => {
  it("accepts real dates within a year either way", () => {
    expect(parseStartDate("2026-06-01", now)?.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(parseStartDate("2025-12-01", now)).not.toBeNull();
  });
  it("refuses impossible dates and dates far away", () => {
    expect(parseStartDate("2026-02-30", now)).toBeNull();
    expect(parseStartDate("2019-01-01", now)).toBeNull();
    expect(parseStartDate("2030-01-01", now)).toBeNull();
  });
});

describe("addMember", () => {
  it("cash: the payment is recorded against the first invoice, with no trial", async () => {
    st.subStatus = "active";
    const out = await addMember("org", { ...base, payment: "cash", reference: "R-12" }, now);
    expect(out.status).toBe("active");
    expect(inv.recordPayment).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: "inv1", provider: "cash", providerRef: "R-12", amountMinor: 5000, currency: "USD" }));
    const insert = st.sql.find((c) => c.sql.startsWith("INSERT INTO customer_subscriptions"));
    expect(insert?.params[4]).toBe("incomplete");
    expect(insert?.params[7]).toBeNull();
    expect(billing.issueChargeInvoice).toHaveBeenCalledWith("org", expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ includePeriod: true }));
  });

  it("invoice: they are active at once and the invoice is emailed", async () => {
    const out = await addMember("org", { ...base, payment: "invoice" }, now);
    expect(out.status).toBe("active");
    expect(inv.recordPayment).not.toHaveBeenCalled();
    expect(notify.notifyMember).toHaveBeenCalledTimes(1);
    expect(sqls().some((q) => q.includes("SET status = 'active', failed_attempts = 1"))).toBe(true);
  });

  it("pay link: they stay incomplete until they pay, and the link is returned", async () => {
    const out = await addMember("org", { ...base, payment: "pay_link" }, now);
    expect(out.status).toBe("incomplete");
    expect(out.pay_url).toBe("https://pay.test/x");
    expect(sqls().some((q) => q.includes("SET status = 'active', failed_attempts = 1"))).toBe(false);
  });

  it("pay link without online payment is refused before anything is created", async () => {
    st.checkout = false;
    await expect(addMember("org", { ...base, payment: "pay_link" }, now)).rejects.toMatchObject({ code: "payments_unavailable" });
    expect(sqls().some((q) => q.startsWith("INSERT INTO customer_subscriptions"))).toBe(false);
  });

  it("cash and invoice work without online payment", async () => {
    st.checkout = false;
    await expect(addMember("org", { ...base, payment: "cash" }, now)).resolves.toBeTruthy();
    await expect(addMember("org", { ...base, payment: "invoice" }, now)).resolves.toBeTruthy();
  });

  it("a customer who is already a member of the plan is not added twice", async () => {
    st.live = { id: "sub0" };
    await expect(addMember("org", { ...base, payment: "cash" }, now)).rejects.toMatchObject({ code: "already_member", status: 409 });
    expect(sqls().some((q) => q.startsWith("INSERT INTO customer_subscriptions"))).toBe(false);
  });

  it("a plan that is not this workspace's is not found", async () => {
    await expect(addMember("org", { ...base, plan_id: "someone-elses", payment: "cash" }, now)).rejects.toMatchObject({ status: 404 });
  });

  it("a back-dated start keeps the start date but bills the period that contains today", async () => {
    await addMember("org", { ...base, payment: "cash", start_date: "2026-05-01" }, now);
    const insert = st.sql.find((c) => c.sql.startsWith("INSERT INTO customer_subscriptions"));
    // Started 1 May, today is 10 June: the period in force is 1 June to 1 July, so no renewal run owes May's invoice again.
    expect(insert?.params[6]).toBe("2026-05-01T00:00:00.000Z");
    expect(insert?.params[12]).toBe("2026-06-01T00:00:00.000Z");
    expect(insert?.params[8]).toBe("2026-07-01T00:00:00.000Z");
    expect(billing.claimCharge).toHaveBeenCalledWith("org", expect.anything(), new Date("2026-06-01T00:00:00.000Z"), new Date("2026-07-01T00:00:00.000Z"), "USD");
  });

  it("a start a year back does not leave the first period in the past", async () => {
    await addMember("org", { ...base, payment: "invoice", start_date: "2025-06-20" }, now);
    const insert = st.sql.find((c) => c.sql.startsWith("INSERT INTO customer_subscriptions"));
    expect(new Date(String(insert?.params[8])).getTime()).toBeGreaterThan(now.getTime());
    expect(new Date(String(insert?.params[12])).getTime()).toBeLessThanOrEqual(now.getTime());
  });

  it("a start today bills the first period from today, as the public page does", async () => {
    await addMember("org", { ...base, payment: "cash", start_date: "2026-06-10" }, now);
    const insert = st.sql.find((c) => c.sql.startsWith("INSERT INTO customer_subscriptions"));
    expect(insert?.params[12]).toBe("2026-06-10T00:00:00.000Z");
    expect(insert?.params[8]).toBe("2026-07-10T00:00:00.000Z");
  });

  it("a free plan needs no payment and starts active", async () => {
    st.total = 0;
    st.subStatus = "active";
    const out = await addMember("org", { ...base, payment: "invoice" }, now);
    expect(out.status).toBe("active");
    expect(inv.recordPayment).not.toHaveBeenCalled();
    expect(notify.notifyMember).not.toHaveBeenCalled();
  });
});

describe("a plan with a limited number of members", () => {
  const join = () => subscribe("org", "gold", { contact: { name: "Ann", email: "ann@x.test" }, quantity: 1, consent: { terms: true } }, {}, now);
  const created = () => sqls().some((q) => q.startsWith("INSERT INTO customer_subscriptions"));

  it("counts again under the plan's lock, so the last place taken a moment ago is refused", async () => {
    plan.max_members = 1;
    seatsUsed.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(join()).rejects.toMatchObject({ code: "plan_full", status: 409 });
    expect(lock.names).toEqual(["membership-seats:org:p1"]);
    seatsUsed.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(addMember("org", { ...base, payment: "cash" }, now)).rejects.toMatchObject({ code: "plan_full" });
    expect(created()).toBe(false);
  });

  it("takes the plan's lock before the customer's, and leaves the customer's own unpaid sign-up out of the count", async () => {
    plan.max_members = 1;
    await addMember("org", { ...base, payment: "cash" }, now);
    expect(lock.names).toEqual(["membership-seats:org:p1", "membership:org:p1:c1"]);
    expect(seatsUsed.mock.calls).toEqual([["p1", "c1"], ["p1", "c1"]]);
  });

  it("answers busy, not an error, when others hold the lock too long", async () => {
    plan.max_members = 5;
    lock.busy = "membership-seats:";
    await expect(join()).rejects.toMatchObject({ code: "busy", status: 409 });
    await expect(addMember("org", { ...base, payment: "cash" }, now)).rejects.toMatchObject({ code: "busy", status: 409 });
    lock.busy = "membership:";
    await expect(addMember("org", { ...base, payment: "cash" }, now)).rejects.toMatchObject({ code: "already_member" });
    expect(created()).toBe(false);
  });

  it("a plan without a limit takes no seat lock", async () => {
    await join();
    expect(lock.names).toEqual([]);
    expect(seatsUsed).not.toHaveBeenCalled();
  });
});
