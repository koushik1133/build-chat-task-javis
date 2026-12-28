/**
 * Independent review of the phase 16 changes, against a real Postgres.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("phase 16 review", () => {
  let org: TestOrg;
  const D = () => org.dataId;

  beforeAll(async () => {
    org = await createTestOrg("review16");
    setScope(org);
  });
  afterAll(async () => {
    await sql(`DELETE FROM plan_invoices WHERE user_id = $1`, [D()]);
    await cleanupDataIds([org.dataId]);
  });

  const contact = async (name: string) => {
    const [c] = await sql<{ id: string }>(`INSERT INTO crm_contacts (id, user_id, full_name, email) VALUES ($1, $2, $3, $4) RETURNING id`, [randomUUID(), D(), name, `${randomUUID().slice(0, 8)}@example.test`]);
    return c.id;
  };
  const notes = async (invoiceId: string) => (await sql<{ total_minor: string; tax_minor: string }>(`SELECT total_minor, tax_minor FROM credit_notes WHERE invoice_id = $1 AND status <> 'void' ORDER BY created_at`, [invoiceId])).map((n) => [Number(n.total_minor), Number(n.tax_minor)]);

  it("keeps a part refund and a rent-style credit exact after 'prices include tax' is switched", async () => {
    const { createInvoice, recordPayment } = await import("@/lib/money/invoices");
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const { creditDown } = await import("@/lib/property/billing");
    const { updateBillingSettings } = await import("@/lib/money/settings");
    for (const inclusiveThen of [false, true]) {
      await updateBillingSettings(D(), { prices_include_tax: inclusiveThen });
      const sell = async () => {
        const inv = await createInvoice(D(), { currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: inclusiveThen ? 11_000 : 10_000, tax_rate_bp: 1000 }], terms_days: 0 });
        await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
        expect([inv.total_minor, inv.tax_minor]).toEqual([11_000, 1000]);
        return inv;
      };
      const refunded = await sell();
      const paid = await recordPayment({ invoiceId: refunded.id, provider: "cash", providerRef: `cash_${refunded.id}`, amountMinor: 11_000, currency: "USD" });
      expect(paid.status).toBe("paid");
      const credited = await sell();
      await updateBillingSettings(D(), { prices_include_tax: !inclusiveThen });

      const p = await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [refunded.id]);
      await refundPayment(D(), refunded.id, { paymentId: p!.id, amount_minor: 5500, reason: null, also_credit: true } as never);
      expect(await notes(refunded.id)).toEqual([[5500, 500]]);

      await creditDown(D(), credited.id, 5500, 1000, "Stay cancelled");
      expect(await notes(credited.id)).toEqual([[5500, 500]]);
    }
    await updateBillingSettings(D(), { prices_include_tax: false });
  });

  it("credits the unused time once when a plan change is sent twice at the same moment", async () => {
    const plans = await import("@/lib/memberships/plans");
    const subs = await import("@/lib/memberships/subscriptions");
    const monthly = await plans.createPlan(D(), plans.PlanInputSchema.parse({ name: "Monthly twice", amount_minor: 3000, currency: "USD" }));
    const yearly = await plans.createPlan(D(), plans.PlanInputSchema.parse({ name: "Yearly twice", amount_minor: 30_000, currency: "USD", interval: "year" }));
    const added = await subs.addMember(D(), subs.AddMemberSchema.parse({ plan_id: monthly.id, contact_id: await contact("Twice"), payment: "cash" }));
    const change = () => subs.changeSubscription(D(), added.subscription_id, { planSlug: yearly.slug } as never);
    await Promise.allSettled([change(), change()]);
    const charges = await sql<{ total_minor: string }>(`SELECT i.total_minor FROM subscription_charges c JOIN invoices i ON i.id = c.invoice_id WHERE c.subscription_id = $1 ORDER BY c.created_at`, [added.subscription_id]);
    const sub = await sqlOne<{ pending_adjustment_minor: string }>(`SELECT pending_adjustment_minor FROM customer_subscriptions WHERE id = $1`, [added.subscription_id]);
    // One month and one year billed, the year less at most one unused month.
    expect(charges.length).toBe(2);
    expect(Number(charges[1].total_minor) + Number(sub!.pending_adjustment_minor)).toBeGreaterThanOrEqual(27_000);
  });

  it("moving from yearly to monthly carries the unused year forward without chasing the member for money", async () => {
    const plans = await import("@/lib/memberships/plans");
    const subs = await import("@/lib/memberships/subscriptions");
    const monthly = await plans.createPlan(D(), plans.PlanInputSchema.parse({ name: "Down monthly", amount_minor: 3000, currency: "USD" }));
    const yearly = await plans.createPlan(D(), plans.PlanInputSchema.parse({ name: "Down yearly", amount_minor: 30_000, currency: "USD", interval: "year" }));
    const added = await subs.addMember(D(), subs.AddMemberSchema.parse({ plan_id: yearly.id, contact_id: await contact("Down"), payment: "cash" }));
    await subs.changeSubscription(D(), added.subscription_id, { planSlug: monthly.slug } as never);
    const last = await sqlOne<{ total_minor: string; status: string; charge: string }>(`SELECT i.total_minor, i.status, c.status AS charge FROM subscription_charges c JOIN invoices i ON i.id = c.invoice_id WHERE c.subscription_id = $1 ORDER BY c.created_at DESC LIMIT 1`, [added.subscription_id]);
    const sub = await sqlOne<{ status: string; pending_adjustment_minor: string; current_period_end: string }>(`SELECT status, pending_adjustment_minor, current_period_end FROM customer_subscriptions WHERE id = $1`, [added.subscription_id]);
    expect(Number(last!.total_minor)).toBe(0);
    expect(last!.charge).toBe("paid");
    expect(sub!.status).toBe("active");
    expect(Number(sub!.pending_adjustment_minor)).toBeLessThan(-26_000);
  });

  it("bills a backdated tenancy from its start when billing was toggled before it began", async () => {
    const { createProperty, createUnit } = await import("@/lib/property/store");
    const { createLease, runLeaseAction } = await import("@/lib/property/leasing");
    const property = await createProperty(D(), { name: "Review house", kind: "residential" } as never, org.userId);
    const unit = await createUnit(D(), { property_id: property.id, name: "Flat 1", rent_minor: 1000, currency: "USD" } as never);
    const start = new Date(Date.now() - 70 * 86_400_000).toISOString().slice(0, 10);
    const lease = await createLease(D(), { unit_id: unit.id, contact_id: await contact("Tenant"), start_date: start, frequency: "weekly" } as never, org.userId);
    await runLeaseAction(D(), lease.id, { action: "billing", on: false }, org.userId);
    await runLeaseAction(D(), lease.id, { action: "billing", on: true }, org.userId);
    const row = await sqlOne<{ auto_bill_from: string | null }>(`SELECT auto_bill_from::text AS auto_bill_from FROM prop_leases WHERE id = $1`, [lease.id]);
    expect(row!.auto_bill_from).toBeNull();
  });

  it("treats a failed plan checkout that a newer one replaced as replaced", async () => {
    const { startPlanCheckout } = await import("@/lib/plans/checkout");
    const { handlePlanPaymentEvent } = await import("@/lib/plans/webhook");
    const { PLAN_REF_PREFIX } = await import("@/lib/plans/checkout");
    const first = await startPlanCheckout(D(), { planKey: "growth", interval: "year" } as never);
    if (first.scheduled) throw new Error("expected a checkout");
    await sql(`UPDATE plan_invoices SET status = 'failed' WHERE id = $1`, [first.invoiceId]);
    const second = await startPlanCheckout(D(), { planKey: "starter", interval: "month" } as never);
    if (second.scheduled) throw new Error("expected a checkout");
    const pay = (id: string, amount: number, currency: string) => handlePlanPaymentEvent("simulated", { type: "payment.succeeded", eventId: randomUUID(), providerRef: `ref_${id}`, invoiceId: `${PLAN_REF_PREFIX}${id}`, amountMinor: amount, currency, raw: {} });
    expect(await pay(second.invoiceId, second.amountMinor, second.currency)).toMatchObject({ activated: true });
    expect(await pay(first.invoiceId, first.amountMinor, first.currency)).toMatchObject({ activated: false });
    const sub = await sqlOne<{ billing_interval: string }>(`SELECT billing_interval FROM subscriptions WHERE user_id = $1`, [D()]);
    expect(sub!.billing_interval).toBe("month");
    const row = await sqlOne<{ unapplied_reason: string | null }>(`SELECT unapplied_reason FROM plan_invoices WHERE id = $1`, [first.invoiceId]);
    expect(row!.unapplied_reason).toMatch(/replaced/);
  });
});
