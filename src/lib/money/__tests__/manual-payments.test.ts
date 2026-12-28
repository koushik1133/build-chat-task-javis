import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>(async () => null),
}));
vi.mock("@/lib/dsql", () => ({ ...db, isUndefinedColumn: () => false, withRetry: (fn: () => unknown) => fn(), transaction: vi.fn() }));
const inv = vi.hoisted(() => ({ getInvoice: vi.fn<(d: string, id: string) => Promise<unknown>>(), recordPayment: vi.fn(async (_input: Record<string, unknown>) => ({ status: "partially_paid", duplicate: false, paymentId: "pay9" })) }));
vi.mock("@/lib/money/invoices", () => inv);

import { MANUAL_METHODS, ManualPaymentSchema, paymentMoment, providerForMethod, recordManualPayment } from "@/lib/money/manual-payments";
import { cashAccountFor } from "@/lib/ledger/rules";

const invoice = (over: Record<string, unknown> = {}) => ({ id: "inv1", number: "INV-1", status: "sent", currency: "USD", total_minor: 10_000, paid_minor: 0, outstanding_minor: 10_000, contact_email: "ada@example.com", ...over });

beforeEach(() => {
  db.query.mockReset().mockResolvedValue([]);
  db.queryOne.mockReset().mockResolvedValue(null);
  inv.getInvoice.mockReset().mockResolvedValue(invoice());
  inv.recordPayment.mockClear();
});

describe("manual payment methods", () => {
  it("offers cash, bank transfer, cheque, card machine, UPI and other", () => {
    expect([...MANUAL_METHODS]).toEqual(["cash", "bank_transfer", "cheque", "card_machine", "upi", "other"]);
  });

  it("lands every method in the bank or cash account, never a gateway's clearing account", () => {
    for (const m of MANUAL_METHODS) expect(cashAccountFor(providerForMethod(m))).toBe("bank");
  });

  it("validates the request: positive whole amount, a known method, a real date format, no stray keys", () => {
    expect(ManualPaymentSchema.safeParse({ amount_minor: 100, method: "cash" }).success).toBe(true);
    expect(ManualPaymentSchema.safeParse({ amount_minor: 0, method: "cash" }).success).toBe(false);
    expect(ManualPaymentSchema.safeParse({ amount_minor: 1.5, method: "cash" }).success).toBe(false);
    expect(ManualPaymentSchema.safeParse({ amount_minor: 100, method: "bitcoin" }).success).toBe(false);
    expect(ManualPaymentSchema.safeParse({ amount_minor: 100, method: "cash", paid_on: "5 Jan" }).success).toBe(false);
    expect(ManualPaymentSchema.safeParse({ amount_minor: 100, method: "cash", invoice_id: "other" }).success).toBe(false);
    expect(ManualPaymentSchema.safeParse({ amount_minor: 100, method: "cash", idempotency_key: "has space!" }).success).toBe(false);
  });
});

describe("paymentMoment", () => {
  const now = new Date("2026-03-10T09:00:00Z");
  it("is now for today, noon UTC for an earlier day, and nothing for no date", () => {
    expect(paymentMoment(undefined, now)).toBeNull();
    expect(paymentMoment("2026-03-10", now)).toBeNull();
    expect(paymentMoment("2026-03-02", now)?.toISOString()).toBe("2026-03-02T12:00:00.000Z");
  });
  it("refuses a date that is not real or is in the future", () => {
    expect(() => paymentMoment("2026-02-30", now)).toThrow(/not valid/);
    expect(() => paymentMoment("2026-03-20", now)).toThrow(/future/);
  });
});

describe("recordManualPayment", () => {
  it("records a part payment through recordPayment with the books' provider and the person's own method", async () => {
    const r = await recordManualPayment("org1", "inv1", { amount_minor: 4_000, method: "cheque", reference: " CHQ 12 ", idempotency_key: "key-12345678", paid_on: "2026-01-02" });
    expect(r).toMatchObject({ payment_id: "pay9", duplicate: false });
    expect(inv.recordPayment).toHaveBeenCalledTimes(1);
    expect(inv.recordPayment.mock.calls[0][0]).toMatchObject({
      invoiceId: "inv1", provider: "manual", providerRef: "manual:key-12345678", amountMinor: 4_000, currency: "USD", method: "cheque", reference: "CHQ 12", withinBalance: true, receipt: true,
    });
    expect((inv.recordPayment.mock.calls[0][0] as { paidAt: Date }).paidAt.toISOString()).toBe("2026-01-02T12:00:00.000Z");
  });

  it("looks the invoice up inside the workspace only", async () => {
    inv.getInvoice.mockResolvedValue(null);
    await expect(recordManualPayment("org1", "someone-elses", { amount_minor: 100, method: "cash" })).rejects.toThrow(/not found/i);
    expect(inv.getInvoice).toHaveBeenCalledWith("org1", "someone-elses");
    expect(inv.recordPayment).not.toHaveBeenCalled();
  });

  it("refuses more than the balance and a void or settled invoice", async () => {
    await expect(recordManualPayment("org1", "inv1", { amount_minor: 10_001, method: "cash" })).rejects.toThrow(/more than the balance/);
    inv.getInvoice.mockResolvedValue(invoice({ status: "void", outstanding_minor: 0 }));
    await expect(recordManualPayment("org1", "inv1", { amount_minor: 100, method: "cash" })).rejects.toThrow(/void/);
    inv.getInvoice.mockResolvedValue(invoice({ status: "paid", outstanding_minor: 0 }));
    await expect(recordManualPayment("org1", "inv1", { amount_minor: 100, method: "cash" })).rejects.toThrow(/Nothing is owed/);
    expect(inv.recordPayment).not.toHaveBeenCalled();
  });

  it("a double click records one payment: the second submission reports the first", async () => {
    db.queryOne.mockResolvedValueOnce({ id: "pay9" });
    inv.getInvoice.mockResolvedValue(invoice({ status: "paid", outstanding_minor: 0 }));
    const r = await recordManualPayment("org1", "inv1", { amount_minor: 10_000, method: "cash", idempotency_key: "key-12345678" });
    expect(r).toMatchObject({ duplicate: true, payment_id: "pay9" });
    expect(db.queryOne.mock.calls[0][0]).toMatch(/provider_ref = \$2/);
    expect(db.queryOne.mock.calls[0][1]).toEqual(["inv1", "manual:key-12345678"]);
    expect(inv.recordPayment).not.toHaveBeenCalled();
  });

  it("turns a draft that is paid in person into a sent invoice first, without emailing anyone", async () => {
    inv.getInvoice.mockResolvedValue(invoice({ status: "draft" }));
    await recordManualPayment("org1", "inv1", { amount_minor: 100, method: "cash" });
    const promote = db.query.mock.calls.find(([sql]) => /UPDATE invoices SET status = 'sent'/.test(sql));
    expect(promote?.[0]).toMatch(/status = 'draft'/);
    expect(promote?.[1]).toEqual(["inv1", "org1"]);
  });

  it("leaves the receipt out when the person unticked it", async () => {
    await recordManualPayment("org1", "inv1", { amount_minor: 100, method: "upi", send_receipt: false });
    expect(inv.recordPayment.mock.calls[0][0]).toMatchObject({ receipt: false, providerRef: null });
  });
});
