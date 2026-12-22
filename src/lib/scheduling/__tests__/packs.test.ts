import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ sql: [] as Array<{ sql: string; params: unknown[] }>, failGated: false, packs: [] as unknown[], insertedInvoice: null as null | Record<string, unknown> }));
const db = vi.hoisted(() => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.sql.push({ sql, params });
    if (calls.failGated && sql.includes("hold_until_paid")) throw Object.assign(new Error('column "hold_until_paid" does not exist'), { code: "42703" });
    if (sql.startsWith("SELECT") && sql.includes("FROM session_packs")) return calls.packs;
    if (sql.startsWith("UPDATE session_packs SET remaining")) return [{ id: "pack1" }];
    return [];
  }),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("FROM crm_contacts")) return { id: "c1" };
    if (sql.includes("FROM session_packs")) return { id: "pack1", total: 5, remaining: 5 };
    return null;
  }),
  withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  isUndefinedColumn: (e: unknown) => (e as { code?: string } | null)?.code === "42703",
}));
vi.mock("@/lib/dsql", () => db);
const invoices = vi.hoisted(() => ({
  createInvoice: vi.fn(async (_d: string, input: Record<string, unknown>) => {
    calls.insertedInvoice = input;
    return { id: "inv1" };
  }),
  getInvoice: vi.fn(),
  recordPayment: vi.fn(),
}));
vi.mock("@/lib/money/invoices", () => invoices);
const tax = vi.hoisted(() => ({ rates: [{ id: "gst", is_default: true }, { id: "vat", is_default: false }] as Array<{ id: string; is_default: boolean }> }));
vi.mock("@/lib/money/tax-rates", () => ({ listTaxRates: vi.fn(async () => tax.rates) }));

import { consumeCredit, createPack } from "../packs";

const pack = (over: Record<string, unknown> = {}) => ({ id: "pack1", user_id: "org", contact_id: "c1", booking_type_id: null, name: "p", total: 5, remaining: 5, expires_at: null, invoice_id: "inv1", product_id: null, ...over });

beforeEach(() => {
  calls.sql = [];
  calls.failGated = false;
  calls.packs = [pack()];
  calls.insertedInvoice = null;
});

describe("a pack waiting for payment", () => {
  it("is only picked and only spent when its invoice is paid or the owner released it", async () => {
    expect(await consumeCredit("org", "c1", null)).toBe("pack1");
    const pick = calls.sql.find((c) => c.sql.startsWith("SELECT"));
    const spend = calls.sql.find((c) => c.sql.startsWith("UPDATE session_packs SET remaining"));
    for (const c of [pick, spend]) {
      expect(c?.sql).toContain("hold_until_paid IS NOT TRUE");
      expect(c?.sql).toContain("i.status = 'paid'");
    }
  });

  it("still works on a database that has not got the column yet", async () => {
    calls.failGated = true;
    expect(await consumeCredit("org", "c1", null)).toBe("pack1");
    expect(calls.sql.at(-1)?.sql).not.toContain("hold_until_paid");
  });
});

describe("createPack", () => {
  it("puts the chosen tax rate on the invoice line and holds the credits until it is paid", async () => {
    await createPack("org", { contact_id: "c1", sessions: 5, price_minor: 5000, tax_rate_id: "vat" });
    const item = (calls.insertedInvoice?.items as Array<Record<string, unknown>>)[0];
    expect(item).toMatchObject({ unit_minor: 5000, tax_rate_id: "vat" });
    // The hold is part of the insert itself, so no moment exists in which the credits are spendable unpaid.
    const insert = calls.sql.find((c) => c.sql.startsWith("INSERT INTO session_packs"));
    expect(insert?.sql).toContain("hold_until_paid");
    expect(calls.sql.some((c) => c.sql.includes("SET hold_until_paid = TRUE"))).toBe(false);
  });

  it("still sells the pack on a database without the hold column", async () => {
    calls.failGated = true;
    await createPack("org", { contact_id: "c1", sessions: 5, price_minor: 5000 });
    const inserts = calls.sql.filter((c) => c.sql.startsWith("INSERT INTO session_packs"));
    expect(inserts).toHaveLength(2);
    expect(inserts[1].sql).not.toContain("hold_until_paid");
  });

  it("uses the workspace default rate when none is chosen, and none when told so", async () => {
    await createPack("org", { contact_id: "c1", sessions: 5, price_minor: 5000 });
    expect((calls.insertedInvoice?.items as Array<Record<string, unknown>>)[0].tax_rate_id).toBe("gst");
    await createPack("org", { contact_id: "c1", sessions: 5, price_minor: 5000, tax_rate_id: null });
    expect((calls.insertedInvoice?.items as Array<Record<string, unknown>>)[0].tax_rate_id).toBeUndefined();
  });

  it("refuses a tax rate that is not the workspace's", async () => {
    await expect(createPack("org", { contact_id: "c1", sessions: 5, price_minor: 5000, tax_rate_id: "other-orgs-rate" })).rejects.toMatchObject({ status: 404 });
  });

  it("lets the owner release the credits at once", async () => {
    await createPack("org", { contact_id: "c1", sessions: 5, price_minor: 5000, release_before_paid: true });
    expect(calls.sql.find((c) => c.sql.startsWith("INSERT INTO session_packs"))?.sql).not.toContain("hold_until_paid");
  });

  it("a free grant makes no invoice and waits for nothing", async () => {
    await createPack("org", { contact_id: "c1", sessions: 3 });
    expect(invoices.createInvoice).not.toHaveBeenCalled();
    expect(calls.sql.some((c) => c.sql.includes("hold_until_paid"))).toBe(false);
  });

  it("turns a number of days into an expiry date", async () => {
    await createPack("org", { contact_id: "c1", sessions: 3, valid_days: 30 }, new Date("2026-01-01T00:00:00Z"));
    const insert = calls.sql.find((c) => c.sql.startsWith("INSERT INTO session_packs"));
    expect(insert?.params[6]).toBe("2026-01-31T00:00:00.000Z");
  });

  it("refuses an expiry date and a number of days together", async () => {
    await expect(createPack("org", { contact_id: "c1", sessions: 3, valid_days: 30, expires_at: "2026-02-01T00:00:00Z" })).rejects.toMatchObject({ status: 422 });
  });
});
