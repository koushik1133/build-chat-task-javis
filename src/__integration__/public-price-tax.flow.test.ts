/** A public price shows what it comes to when the workspace adds tax on top, and agrees with the invoice. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Tax { rates: Array<{ rate_bp: number }> }

describeDb("tax on public prices", () => {
  let org: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg("public-tax");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  const settings = (value: Record<string, unknown>) => sql(`UPDATE organizations SET settings = $2 WHERE owner_user_id = $1`, [org.dataId, JSON.stringify(value)]);

  it("booking and membership pages say what is added, following the setting", async () => {
    const D = org.dataId;
    const { createTaxRate } = await import("@/lib/money/tax-rates");
    const rate = await createTaxRate(D, { name: "Sales tax", rate_bp: 2000, kind: "sales", is_default: true });
    const types = await import("@/app/api/calendar/booking-types/route");
    await api(types.POST, "/api/calendar/booking-types", { json: { name: "Service", slug: "service", duration_minutes: 30, price_minor: 9000, currency: "USD" }, expect: 201 });
    const { PlanInputSchema, createPlan } = await import("@/lib/memberships/plans");
    const plan = await createPlan(D, PlanInputSchema.parse({ name: "Club", amount_minor: 5000, currency: "USD", interval: "month", tax_rate_id: rate.id }));

    const book = await import("@/app/api/book/[org]/[type]/route");
    const join = await import("@/app/api/join/[org]/[plan]/route");
    const booking = () => api<{ type: { priceMinor: number; tax: Tax | null } }>(book.GET, `/api/book/${org.slug}/service`, { params: { org: org.slug, type: "service" }, expect: 200 });
    const joinPage = () => api<{ plan: { tax: Tax | null; tax_included: boolean } }>(join.GET, `/api/join/${org.slug}/${plan.slug}`, { params: { org: org.slug, plan: plan.slug }, expect: 200 });
    const { priceWithTax } = await import("@/lib/money/public-tax.shared");

    const added = (await booking()).body.type;
    expect(priceWithTax(added.priceMinor, added.tax as never)).toBe(10_800);
    const joined = (await joinPage()).body.plan;
    expect(joined.tax?.rates.map((r) => r.rate_bp)).toEqual([2000]);
    expect(joined.tax_included).toBe(false);

    const { createInvoice } = await import("@/lib/money/invoices");
    const invoice = await createInvoice(D, { currency: "USD", items: [{ description: "Service", qty: 1, unit_minor: 9000, tax_rate_bp: 2000, tax_rate_id: rate.id }] });
    expect(invoice.total_minor).toBe(10_800);

    await settings({ prices_include_tax: true });
    expect((await booking()).body.type.tax).toBeNull();
    const inclusive = (await joinPage()).body.plan;
    expect(inclusive).toMatchObject({ tax: null, tax_included: true });
  });
});
