/** A part refund typed by hand is credited at the tax rates the order charged, not at their average. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("part refund on an order with two tax rates", () => {
  let org: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg("part-refund-tax");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("gives each rate its own share", async () => {
    const D = org.dataId;
    const { createTaxRate } = await import("@/lib/money/tax-rates");
    const standard = await createTaxRate(D, { name: "Standard", rate_bp: 2000, kind: "vat" });
    const reduced = await createTaxRate(D, { name: "Reduced", rate_bp: 500, kind: "vat" });
    const { createInvoice, insertPaymentRow, recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    const invoice = await createInvoice(D, {
      currency: "USD",
      items: [
        { description: "Mug", qty: 1, unit_minor: 10_000, tax_rate_bp: 0, tax_rate_id: standard.id },
        { description: "Book", qty: 1, unit_minor: 10_000, tax_rate_bp: 0, tax_rate_id: reduced.id },
      ],
    });
    expect(invoice.total_minor).toBe(22_500);
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [invoice.id]);
    const ref = `p-${randomUUID()}`;
    await insertPaymentRow({ invoiceId: invoice.id, provider: "bank", providerRef: ref, amountMinor: 22_500, currency: "USD", status: "succeeded" });
    await recomputeInvoiceStatus(invoice.id);
    const paymentId = (await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider_ref = $2`, [invoice.id, ref]))!.id;

    const route = await import("@/app/api/invoices/[id]/refund/route");
    await api(route.POST, "/x", { json: { paymentId, amount_minor: 4_500, also_credit: true }, params: { id: invoice.id }, expect: 201 });

    const note = (await sqlOne<{ total_minor: string; tax_minor: string; tax_breakdown: string }>(`SELECT total_minor, tax_minor, tax_breakdown FROM credit_notes WHERE invoice_id = $1 AND user_id = $2`, [invoice.id, D]))!;
    expect(Number(note.total_minor)).toBe(4_500);
    expect(Number(note.tax_minor)).toBe(500);
    const byRate = Object.fromEntries((JSON.parse(note.tax_breakdown) as Array<{ rate_id: string; tax_minor: number }>).map((r) => [r.rate_id, r.tax_minor]));
    expect(byRate).toEqual({ [standard.id]: 400, [reduced.id]: 100 });
  });

  it.each([
    ["part", 4_500, 500],
    ["all", 22_500, 2_500],
  ])("credits %s of it at what was charged after a rate is changed", async (_name, amount, tax) => {
    const D = org.dataId;
    const { createTaxRate, updateTaxRate } = await import("@/lib/money/tax-rates");
    const standard = await createTaxRate(D, { name: `Standard ${amount}`, rate_bp: 2000, kind: "vat" });
    const reduced = await createTaxRate(D, { name: `Reduced ${amount}`, rate_bp: 500, kind: "vat" });
    const { createInvoice, insertPaymentRow, recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    const invoice = await createInvoice(D, {
      currency: "USD",
      items: [
        { description: "Mug", qty: 1, unit_minor: 10_000, tax_rate_bp: 0, tax_rate_id: standard.id },
        { description: "Book", qty: 1, unit_minor: 10_000, tax_rate_bp: 0, tax_rate_id: reduced.id },
      ],
    });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [invoice.id]);
    const ref = `p-${randomUUID()}`;
    await insertPaymentRow({ invoiceId: invoice.id, provider: "bank", providerRef: ref, amountMinor: 22_500, currency: "USD", status: "succeeded" });
    await recomputeInvoiceStatus(invoice.id);
    const paymentId = (await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider_ref = $2`, [invoice.id, ref]))!.id;
    await updateTaxRate(D, standard.id, { rate_bp: 2500 });

    const route = await import("@/app/api/invoices/[id]/refund/route");
    await api(route.POST, "/x", { json: { paymentId, amount_minor: amount, also_credit: true }, params: { id: invoice.id }, expect: 201 });

    const note = (await sqlOne<{ total_minor: string; tax_minor: string; tax_breakdown: string }>(`SELECT total_minor, tax_minor, tax_breakdown FROM credit_notes WHERE invoice_id = $1 AND user_id = $2`, [invoice.id, D]))!;
    expect([Number(note.total_minor), Number(note.tax_minor)]).toEqual([amount, tax]);
    // All of it comes back under the same headings it was charged under.
    if (amount === invoice.total_minor) expect(JSON.parse(note.tax_breakdown)).toEqual(invoice.tax_breakdown);
  });

  it("credits a whole invoice by hand at what was charged after a rate is changed", async () => {
    const D = org.dataId;
    const { createTaxRate, updateTaxRate } = await import("@/lib/money/tax-rates");
    const rate = await createTaxRate(D, { name: "By hand", rate_bp: 2000, kind: "vat" });
    const { createInvoice } = await import("@/lib/money/invoices");
    const invoice = await createInvoice(D, { currency: "USD", items: [{ description: "Mug", qty: 1, unit_minor: 10_000, tax_rate_bp: 0, tax_rate_id: rate.id }] });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [invoice.id]);
    await updateTaxRate(D, rate.id, { rate_bp: 2500 });

    const { createCreditNote } = await import("@/lib/money/credit-notes");
    const note = await createCreditNote(D, { invoice_id: invoice.id, issue: true });
    expect([note.total_minor, note.tax_minor]).toEqual([12_000, 2_000]);
  });
});
