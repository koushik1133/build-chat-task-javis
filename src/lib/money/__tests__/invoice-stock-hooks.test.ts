import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>();
const queryOne = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/dsql", () => ({
  query: (...a: [string, unknown[]?]) => query(...a),
  queryOne: (...a: [string, unknown[]?]) => queryOne(...a),
  withRetry: (fn: () => unknown) => fn(),
  transaction: async (fn: (c: { query: (sql: string, p?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<void>) =>
    fn({
      query: async (sql: string, p?: unknown[]) => {
        if (sql.startsWith("UPDATE invoices SET updated_at = updated_at")) return { rows: [{ status: "sent", total_minor: "10000", due_at: null, items: "[]", quote_id: null, paid_minor: "0", paid_at: null, user_id: "org" }] };
        if (sql.startsWith("SELECT")) return { rows: [{ paid: "0", credited: "0", refunded: "0", s: "0" }] };
        return { rows: (await query(sql, p)) ?? [] };
      },
    }),
  isUndefinedColumn: () => false,
}));
const issueStock = vi.fn<(...a: unknown[]) => Promise<unknown[]>>(async () => []);
const returnStock = vi.fn<(...a: unknown[]) => Promise<number>>(async () => 0);
vi.mock("@/lib/inventory/invoice-stock", () => ({
  issueStockForInvoice: (...a: unknown[]) => issueStock(...a),
  returnStockForVoidedInvoice: (...a: unknown[]) => returnStock(...a),
}));
vi.mock("@/lib/inventory/stock", () => ({ consumeForInvoice: vi.fn(async () => []) }));
vi.mock("@/lib/docs/numbering", () => ({ nextDocNumber: vi.fn() }));
vi.mock("@/lib/share-tokens", () => ({ issueShareToken: vi.fn(async () => ({ url: "https://x.test/pay/t", path: "/pay/t" })), hashToken: vi.fn() }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: vi.fn(async () => "ob") }));
vi.mock("@/lib/payments", () => ({ getProvider: vi.fn() }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined), EVENT_TYPES: [] }));
vi.mock("@/lib/money/compliance-meta", () => ({ saveComplianceMeta: vi.fn(async () => undefined) }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => false) }));
vi.mock("@/lib/money/quotes", () => ({ businessName: vi.fn(async () => "Biz"), getQuote: vi.fn() }));
vi.mock("@/lib/money/email-locale", () => ({
  recipientI18n: vi.fn(async () => ({ locale: "en" })),
  emailMoney: () => "$100.00",
  emailDate: () => "1 Jan",
  emailGreeting: () => "Hi",
}));
vi.mock("@/lib/i18n/email", () => ({ renderEmail: () => ({ subject: "s", body: "b" }), emailText: () => "" }));
vi.mock("@/lib/payment-plans/deposits", () => ({ returnDepositsFromInvoice: vi.fn(async () => undefined), applyDepositsToInvoice: vi.fn(async () => 0) }));
vi.mock("@/lib/payment-plans/plans", () => ({ reconcilePlan: vi.fn(async () => undefined) }));

import { sendInvoice, voidInvoice } from "@/lib/money/invoices";

function row(status: string) {
  return {
    id: "inv1", user_id: "org", contact_id: "c1", quote_id: null, number: "INV-1", status, currency: "USD", subtotal_minor: "10000", tax_minor: "0", total_minor: "10000",
    paid_minor: "0", credited_minor: "0", refunded_minor: "0", due_at: null, items: JSON.stringify([{ description: "Widget", qty: 1, unit_minor: 10000, tax_rate_bp: 0, product_id: "p1" }]), notes: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", sent_at: null, paid_at: null, contact_name: "Ada", contact_email: "a@x.test",
  };
}

beforeEach(() => {
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset().mockImplementation(async (sql) => (/FROM invoices i LEFT JOIN crm_contacts/.test(sql) ? row("sent") : null));
  issueStock.mockClear().mockResolvedValue([]);
  returnStock.mockClear().mockResolvedValue(0);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("sending an invoice takes the goods off the shelf", () => {
  it("issues stock for the invoice once it is sent", async () => {
    const out = await sendInvoice("org", "inv1", { to: "a@x.test" });
    expect(out.url).toBe("https://x.test/pay/t");
    expect(issueStock).toHaveBeenCalledTimes(1);
    expect(issueStock).toHaveBeenCalledWith("org", "inv1");
  });

  it("still sends when the stock step fails (the sweep picks it up)", async () => {
    issueStock.mockRejectedValueOnce(new Error("db down"));
    const out = await sendInvoice("org", "inv1", { to: "a@x.test" });
    expect(out.path).toBe("/pay/t");
  });

  it("does not issue stock for an invoice that is void or has no lines", async () => {
    queryOne.mockImplementation(async (sql) => (/FROM invoices i LEFT JOIN crm_contacts/.test(sql) ? row("void") : null));
    await expect(sendInvoice("org", "inv1", { to: "a@x.test" })).rejects.toThrow("Invoice is void");
    expect(issueStock).not.toHaveBeenCalled();
  });
});

describe("voiding an invoice puts the goods back", () => {
  it("returns the stock after the invoice is void", async () => {
    await voidInvoice("org", "inv1");
    expect(returnStock).toHaveBeenCalledTimes(1);
    expect(returnStock).toHaveBeenCalledWith("org", "inv1");
  });

  it("still voids when the stock return fails", async () => {
    returnStock.mockRejectedValueOnce(new Error("db down"));
    await expect(voidInvoice("org", "inv1")).resolves.toBeTruthy();
  });
});
