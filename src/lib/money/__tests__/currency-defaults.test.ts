import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A new invoice, quote, recurring schedule or product with no currency chosen is stored in the workspace's own
 * currency (not USD); a currency picked on the document still wins.
 */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
  withRetry: vi.fn(async <T,>(fn: () => Promise<T>) => fn()),
}));
vi.mock("@/lib/dsql", () => ({ ...db, transaction: vi.fn() }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
vi.mock("@/lib/docs/numbering", () => ({ nextDocNumber: vi.fn(async () => "N-1") }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/inventory/stock", () => ({ consumeForInvoice: vi.fn(async () => undefined), releaseForQuote: vi.fn(async () => undefined) }));
vi.mock("@/lib/payments", () => ({ getProvider: () => ({}) }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: vi.fn(async () => undefined) }));
vi.mock("@/lib/share-tokens", () => ({ issueShareToken: vi.fn(async () => ({ token: "t", path: "/p", url: "https://app.test/p", expiresAt: "2099-01-01T00:00:00Z" })) }));
vi.mock("@/lib/money/settings", () => ({ getBillingSettings: vi.fn(async () => ({ invoice_prefix: "INV", quote_prefix: "Q", default_terms_days: 14, prices_include_tax: false, tax_rounding: "per_line" })) }));
vi.mock("@/lib/money/tax-rates", () => ({ resolveDocumentTotals: vi.fn(async () => ({ subtotal_minor: 500, tax_minor: 0, total_minor: 500, breakdown: [] })) }));
vi.mock("@/lib/money/compliance-meta", () => ({ saveComplianceMeta: vi.fn(async () => undefined) }));
const org = vi.hoisted(() => ({ getOrgSettings: vi.fn(async (_d: string) => ({ locale: "en", currency: "INR", timezone: "UTC" })) }));
vi.mock("@/lib/org-settings", () => org);

import { createInvoice } from "@/lib/money/invoices";
import { createQuote } from "@/lib/money/quotes";
import { createSchedule } from "@/lib/money/recurring";
import { createProduct, ProductInputSchema } from "@/lib/inventory/products";

const items = [{ description: "Work", qty: 1, unit_minor: 500, tax_rate_bp: 0 }];
const insert = (re: RegExp) => db.query.mock.calls.find(([sql]) => re.test(sql))?.[1] as unknown[];

beforeEach(() => {
  db.query.mockReset();
  db.queryOne.mockReset();
  db.query.mockResolvedValue([]);
  db.queryOne.mockResolvedValue(null);
  org.getOrgSettings.mockClear();
});

describe("invoice currency", () => {
  it("starts in the workspace currency when the form sent none", async () => {
    await createInvoice("org1", { items }).catch(() => undefined);
    expect(insert(/INSERT INTO invoices/)[5]).toBe("INR");
  });

  it("keeps the currency the user picked on the document", async () => {
    await createInvoice("org1", { items, currency: "usd" }).catch(() => undefined);
    expect(insert(/INSERT INTO invoices/)[5]).toBe("USD");
  });
});

describe("quote and recurring schedule currency", () => {
  it("default to the workspace currency", async () => {
    await createQuote("org1", { items }).catch(() => undefined);
    expect(insert(/INSERT INTO quotes/)[4]).toBe("INR");
    await createSchedule("org1", { name: "Retainer", items, interval: "month", interval_count: 1, next_run_at: "2099-01-01T00:00:00Z", auto_send: false } as never).catch(() => undefined);
    expect(insert(/INSERT INTO invoice_schedules/)[5]).toBe("INR");
  });

  it("keep an explicit currency", async () => {
    await createQuote("org1", { items, currency: "GBP" }).catch(() => undefined);
    expect(insert(/INSERT INTO quotes/)[4]).toBe("GBP");
  });
});

describe("product currency", () => {
  it("the input schema no longer forces USD", () => {
    const parsed = ProductInputSchema.parse({ name: "Tea" });
    expect(parsed.currency).toBeUndefined();
    expect(ProductInputSchema.parse({ name: "Tea", currency: "gbp" }).currency).toBe("GBP");
  });

  it("is created in the workspace currency, or the one given", async () => {
    await createProduct("org1", ProductInputSchema.parse({ name: "Tea" })).catch(() => undefined);
    expect(insert(/INSERT INTO products/)[9]).toBe("INR");
    db.query.mockClear();
    await createProduct("org1", ProductInputSchema.parse({ name: "Tea", currency: "EUR" })).catch(() => undefined);
    expect(insert(/INSERT INTO products/)[9]).toBe("EUR");
  });
});
