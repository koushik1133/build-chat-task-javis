import { beforeEach, describe, expect, it, vi } from "vitest";

const st = vi.hoisted(() => ({
  sql: [] as Array<{ sql: string; params: unknown[] }>,
  type: { id: "t1" } as null | { id: string },
  plansFound: 1,
  updated: [] as unknown[],
  subs: [] as Array<{ id: string; plan_id: string }>,
  contacts: [{ id: "c1" }] as Array<{ id: string }>,
  rules: [] as unknown[],
  plans: [] as unknown[],
  missingTable: false,
}));
const db = vi.hoisted(() => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    st.sql.push({ sql, params });
    if (st.missingTable && sql.includes("class_access_rules")) throw Object.assign(new Error('relation "class_access_rules" does not exist'), { code: "42P01" });
    if (sql.includes("FROM membership_plans WHERE user_id = $1 AND id = ANY")) return Array.from({ length: st.plansFound }, (_, i) => ({ id: `p${i}` }));
    if (sql.startsWith("UPDATE class_access_rules")) return st.updated;
    if (sql.includes("FROM crm_contacts")) return st.contacts;
    if (sql.includes("FROM customer_subscriptions")) return st.subs;
    if (sql.includes("FROM class_access_rules")) return st.rules;
    if (sql.includes("FROM membership_plans WHERE user_id = $1 AND active")) return st.plans;
    return [];
  }),
  queryOne: vi.fn(async (sql: string) => (sql.includes("FROM booking_types") ? st.type : null)),
  isUndefinedColumn: () => false,
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("../plans", () => ({
  MembershipError: class MembershipError extends Error {
    constructor(public readonly code: string, message: string, public readonly status = 400) {
      super(message);
    }
  },
}));

import { findMembership, loadAccessRule, publicAccessFor, saveAccessRule } from "../class-access";

beforeEach(() => {
  st.sql = [];
  st.type = { id: "t1" };
  st.plansFound = 1;
  st.updated = [{ id: "r1" }];
  st.subs = [];
  st.contacts = [{ id: "c1" }];
  st.rules = [];
  st.plans = [];
  st.missingTable = false;
});

describe("saveAccessRule", () => {
  it("refuses a class that is not the workspace's", async () => {
    st.type = null;
    await expect(saveAccessRule("org", "nope", { mode: "members_only", plan_ids: [] }, "u")).rejects.toMatchObject({ status: 404 });
  });
  it("refuses plans that are not the workspace's", async () => {
    st.plansFound = 1;
    await expect(saveAccessRule("org", "t1", { mode: "members_only", plan_ids: ["a", "b"] }, "u")).rejects.toMatchObject({ code: "plan_not_found" });
  });
  it("a discount rule needs a percentage and stores it in basis points", async () => {
    await expect(saveAccessRule("org", "t1", { mode: "members_discount", plan_ids: [] }, "u")).rejects.toMatchObject({ status: 422 });
    const r = await saveAccessRule("org", "t1", { mode: "members_discount", plan_ids: [], discount_percent: 12.5 }, "u");
    expect(r.discountBp).toBe(1250);
  });
  it("an open rule forgets plans and discount", async () => {
    const r = await saveAccessRule("org", "t1", { mode: "open", plan_ids: [] }, "u");
    expect(r).toMatchObject({ mode: "open", planIds: [], discountBp: 0 });
  });
  it("creates the rule on first save", async () => {
    st.updated = [];
    await saveAccessRule("org", "t1", { mode: "members_free", plan_ids: [] }, "u");
    expect(st.sql.some((c) => c.sql.startsWith("INSERT INTO class_access_rules"))).toBe(true);
  });
});

describe("loadAccessRule", () => {
  it("reads an open class when nothing is set, or the table is not there yet", async () => {
    expect((await loadAccessRule("org", "t1")).mode).toBe("open");
    st.missingTable = true;
    expect((await loadAccessRule("org", "t1")).mode).toBe("open");
  });
});

describe("findMembership", () => {
  it("is null for an open class without asking the database", async () => {
    expect(await findMembership("org", { mode: "open", planIds: [], discountBp: 0 }, { contactId: "c1" })).toBeNull();
    expect(st.sql).toHaveLength(0);
  });
  it("finds a membership of any plan when none are listed", async () => {
    st.subs = [{ id: "sub1", plan_id: "gold" }];
    expect(await findMembership("org", { mode: "members_only", planIds: [], discountBp: 0 }, { contactId: "c1" })).toEqual({ subscriptionId: "sub1", planId: "gold" });
  });
  it("only counts the plans listed", async () => {
    st.subs = [{ id: "sub1", plan_id: "basic" }, { id: "sub2", plan_id: "gold" }];
    expect(await findMembership("org", { mode: "members_only", planIds: ["gold"], discountBp: 0 }, { contactId: "c1" })).toEqual({ subscriptionId: "sub2", planId: "gold" });
    st.subs = [{ id: "sub1", plan_id: "basic" }];
    expect(await findMembership("org", { mode: "members_only", planIds: ["gold"], discountBp: 0 }, { contactId: "c1" })).toBeNull();
  });
  it("only looks at memberships that give access (not cancelled, paused or expired)", async () => {
    st.subs = [];
    await findMembership("org", { mode: "members_only", planIds: [], discountBp: 0 }, { email: "A@X.test" });
    const q = st.sql.find((c) => c.sql.includes("FROM customer_subscriptions"));
    expect(q?.params[2]).toEqual(["trialing", "active", "past_due"]);
    expect(st.sql.find((c) => c.sql.includes("FROM crm_contacts"))?.params[1]).toBe("a@x.test");
  });
  it("is null when the address matches no contact", async () => {
    st.contacts = [];
    expect(await findMembership("org", { mode: "members_only", planIds: [], discountBp: 0 }, { email: "who@x.test" })).toBeNull();
  });
});

describe("publicAccessFor", () => {
  it("names only public plans and leaves open classes out", async () => {
    st.rules = [
      { booking_type_id: "t1", mode: "members_only", plan_ids: '["gold","secret"]', discount_bp: 0 },
      { booking_type_id: "t2", mode: "open", plan_ids: "[]", discount_bp: 0 },
      { booking_type_id: "t3", mode: "members_discount", plan_ids: "[]", discount_bp: 1500 },
    ];
    st.plans = [
      { id: "gold", name: "Gold", visibility: "public", active: true },
      { id: "secret", name: "Staff only", visibility: "private", active: true },
    ];
    const out = await publicAccessFor("org", ["t1", "t2", "t3"]);
    expect(out.get("t1")).toEqual({ mode: "members_only", planNames: ["Gold"], anyPlan: false, discountPercent: null });
    expect(out.has("t2")).toBe(false);
    expect(out.get("t3")).toMatchObject({ mode: "members_discount", anyPlan: true, discountPercent: 15 });
  });
});
