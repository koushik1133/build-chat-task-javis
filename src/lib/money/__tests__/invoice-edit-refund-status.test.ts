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
        if (sql.startsWith("SELECT")) return { rows: [{ paid: "0", credited: "0", refunded: "0" }] };
        return { rows: (await query(sql, p)) ?? [] };
      },
    }),
  isUndefinedColumn: () => false,
}));
vi.mock("@/lib/inventory/stock", () => ({ consumeForInvoice: vi.fn(async () => []) }));
vi.mock("@/lib/docs/numbering", () => ({ nextDocNumber: vi.fn() }));
vi.mock("@/lib/share-tokens", () => ({ issueShareToken: vi.fn(), hashToken: vi.fn() }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: vi.fn(async () => "ob") }));
vi.mock("@/lib/payments", () => ({ getProvider: vi.fn() }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined), EVENT_TYPES: [] }));
vi.mock("@/lib/money/tax-rates", () => ({
  resolveDocumentTotals: vi.fn(async (_d: string, items: Array<{ qty: number; unit_minor: number }>) => {
    const t = items.reduce((a, i) => a + Math.round(i.qty * i.unit_minor), 0);
    return { subtotal_minor: t, tax_minor: 0, total_minor: t, breakdown: [] };
  }),
}));
vi.mock("@/lib/money/compliance-meta", () => ({ saveComplianceMeta: vi.fn(async () => undefined) }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
vi.mock("@/lib/money/quotes", () => ({ businessName: vi.fn(async () => "Biz"), getQuote: vi.fn() }));

import { deriveStatus, getInvoice, updateInvoice } from "@/lib/money/invoices";
import { isRefundedOpen, shownStatus } from "@/lib/money/credits";
import { markOverdue, sendReminders } from "@/lib/money/dunning";

const DAY = 86_400_000;
const past = new Date(Date.now() - 10 * DAY).toISOString();

describe("an invoice whose payment was refunded", () => {
  it("is open but never late, so nobody is chased for money that was just returned", () => {
    expect(deriveStatus({ status: "paid", total_minor: 1000, paid_minor: 0, credited_minor: 0, refunded_minor: 1000, due_at: past })).toBe("sent");
    expect(deriveStatus({ status: "overdue", total_minor: 1000, paid_minor: 0, credited_minor: 0, refunded_minor: 1000, due_at: past })).toBe("sent");
    // Without a refund the same invoice is simply late.
    expect(deriveStatus({ status: "sent", total_minor: 1000, paid_minor: 0, due_at: past })).toBe("overdue");
  });

  it("is settled when the refund was credited, and partly paid when only part went back", () => {
    expect(deriveStatus({ status: "paid", total_minor: 1000, paid_minor: 0, credited_minor: 1000, refunded_minor: 1000, due_at: past })).toBe("paid");
    expect(deriveStatus({ status: "paid", total_minor: 1000, paid_minor: 600, credited_minor: 0, refunded_minor: 400, due_at: past })).toBe("partially_paid");
    expect(deriveStatus({ status: "paid", total_minor: 1000, paid_minor: 600, credited_minor: 400, refunded_minor: 400, due_at: past })).toBe("paid");
  });

  it("reads as credited when credit settled it, refunded when money went back and nothing credits it", () => {
    expect(shownStatus({ status: "paid", paid_minor: 0, credited_minor: 1000, refunded_minor: 1000 })).toBe("credited");
    expect(shownStatus({ status: "sent", paid_minor: 0, credited_minor: 0, refunded_minor: 1000 })).toBe("refunded");
    expect(shownStatus({ status: "partially_paid", paid_minor: 600, credited_minor: 0, refunded_minor: 400 })).toBe("partially_paid");
    expect(shownStatus({ status: "sent", paid_minor: 0, credited_minor: 0, refunded_minor: 0 })).toBe("sent");
    expect(isRefundedOpen({ status: "void", paid_minor: 0, refunded_minor: 5 })).toBe(false);
  });
});

describe("reminders and the overdue run leave refunded invoices alone", () => {
  beforeEach(() => {
    query.mockReset().mockResolvedValue([]);
    queryOne.mockReset().mockResolvedValue(null);
  });

  it("markOverdue never selects an invoice that has a refund", async () => {
    await markOverdue(10);
    const select = query.mock.calls.map((c) => c[0]).find((sql) => /i\.status IN \('sent', 'partially_paid'\) AND i\.due_at IS NOT NULL/.test(sql));
    expect(select).toMatch(/AND NOT EXISTS \(SELECT 1 FROM invoice_payments rq WHERE rq\.invoice_id = i\.id AND rq\.status = 'succeeded' AND COALESCE\(rq\.refunded_minor, 0\) > 0\)/);
  });

  it("sendReminders never selects an invoice that has a refund", async () => {
    await sendReminders(10);
    const select = query.mock.calls.map((c) => c[0]).find((sql) => /last_reminder_at IS NULL/.test(sql));
    expect(select).toMatch(/AND NOT EXISTS \(SELECT 1 FROM invoice_payments rq WHERE rq\.invoice_id = i\.id/);
  });

  it("neither run touches an invoice behind an online order that is still waiting for payment", async () => {
    await markOverdue(10);
    await sendReminders(10);
    const marks = query.mock.calls.map((c) => c[0]).filter((sql) => /i\.status IN \('sent', 'partially_paid'\) AND i\.due_at IS NOT NULL|last_reminder_at IS NULL/.test(sql));
    expect(marks).toHaveLength(2);
    for (const sql of marks) {
      expect(sql).toMatch(/AND NOT EXISTS \(SELECT 1 FROM orders uo WHERE uo\.user_id = i\.user_id AND uo\.invoice_id = i\.id AND uo\.status = 'pending_payment' AND uo\.channel IS NULL\)/);
    }
  });
});

describe("editing an invoice", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: "inv1", user_id: "org", contact_id: "c1", quote_id: null, number: "INV-1", status: "partially_paid", currency: "USD", subtotal_minor: "10000", tax_minor: "0", total_minor: "10000",
    paid_minor: "4000", credited_minor: "0", refunded_minor: "0", due_at: null, items: JSON.stringify([{ description: "Work", qty: 1, unit_minor: 10000, tax_rate_bp: 0 }]), notes: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", sent_at: "2026-01-01T00:00:00Z", paid_at: null, contact_name: "Ada", contact_email: "a@x.test", ...over,
  });
  const lines = (unit: number) => [{ description: "Work", qty: 1, unit_minor: unit, tax_rate_bp: 0 }];

  beforeEach(() => {
    query.mockReset().mockImplementation(async (sql) => (/^UPDATE invoices SET updated_at = NOW\(\)/.test(sql) ? [{ id: "inv1" }] : []));
    queryOne.mockReset().mockImplementation(async (sql) => {
      if (/FROM invoices i LEFT JOIN crm_contacts/.test(sql)) return row();
      if (/FROM crm_contacts WHERE id/.test(sql)) return { id: "c2" };
      return null;
    });
  });

  it("lets a part-paid invoice change, as long as the total stays at or above what was paid", async () => {
    await updateInvoice("org", "inv1", { items: lines(12_000) });
    const upd = query.mock.calls.find(([sql]) => /^UPDATE invoices SET updated_at = NOW\(\)/.test(sql));
    expect(upd).toBeTruthy();
    // The same statement that saves it refuses when a payment above the new total landed in the meantime.
    expect(upd?.[0]).toMatch(/AND COALESCE\(paid_minor, 0\) <= \$\d+ AND status NOT IN \('void', 'paid'\) RETURNING id/);
    expect(upd?.[1]).toContain(12_000);
    await expect(updateInvoice("org", "inv1", { items: lines(4_000) })).resolves.toBeTruthy();
  });

  it("refuses a total below what was already paid, and says by how much", async () => {
    await expect(updateInvoice("org", "inv1", { items: lines(3_999) })).rejects.toThrow(/less than the .*40\.00.* already paid/);
    expect(query.mock.calls.some(([sql]) => /^UPDATE invoices SET updated_at = NOW\(\)/.test(sql))).toBe(false);
  });

  it("refuses when a payment slipped in between reading and saving", async () => {
    query.mockImplementation(async () => []); // the guarded UPDATE matched no row
    await expect(updateInvoice("org", "inv1", { items: lines(10_000) })).rejects.toThrow(/changed while you were editing/);
  });

  const saved = () => query.mock.calls.find(([sql]) => /^UPDATE invoices SET updated_at = NOW\(\)/.test(sql));

  it("refuses lines made from a version someone else has changed since, before any other check on the total", async () => {
    const opened = (await getInvoice("org", "inv1"))?.lines_version as string;
    const theirs = JSON.stringify([...lines(10_000), ...lines(5_000)]);
    queryOne.mockImplementation(async (sql) => (/FROM invoices i LEFT JOIN crm_contacts/.test(sql) ? row({ items: theirs }) : null));
    // 1 is also below what was paid: the message is still about the lines.
    await expect(updateInvoice("org", "inv1", { items: lines(1), expected_lines_version: opened })).rejects.toThrow(/Someone else changed the lines/);
    expect(saved()).toBeUndefined();
    // Notes on their own never touch the lines.
    await expect(updateInvoice("org", "inv1", { notes: "Thanks", expected_lines_version: opened })).resolves.toBeTruthy();
    expect(saved()?.[0]).not.toContain("items");
  });

  it("saves lines made from the current version, still true after a payment, and only while the stored lines are the ones read", async () => {
    const opened = (await getInvoice("org", "inv1"))?.lines_version as string;
    queryOne.mockImplementation(async (sql) => (/FROM invoices i LEFT JOIN crm_contacts/.test(sql) ? row({ paid_minor: "5000", updated_at: "2026-02-01T00:00:00Z", reminder_count: 2 }) : null));
    await updateInvoice("org", "inv1", { items: lines(12_000), expected_lines_version: opened });
    expect(saved()?.[0]).toMatch(/ AND items IS NOT DISTINCT FROM \$\d+::text AND COALESCE/);
    expect(saved()?.[1]).toContain(row().items);
  });

  it("does not let a paid or void invoice be edited", async () => {
    queryOne.mockImplementation(async () => row({ status: "paid" }));
    await expect(updateInvoice("org", "inv1", { notes: "x" })).rejects.toThrow(/paid and cannot be edited/);
    queryOne.mockImplementation(async () => row({ status: "void" }));
    await expect(updateInvoice("org", "inv1", { notes: "x" })).rejects.toThrow(/void and cannot be edited/);
  });

  it("fixes the currency once money has moved, and the lines once a credit note exists", async () => {
    await expect(updateInvoice("org", "inv1", { currency: "EUR" })).rejects.toThrow(/currency cannot change/);
    queryOne.mockImplementation(async (sql) => (/FROM invoices i LEFT JOIN crm_contacts/.test(sql) ? row({ paid_minor: "0", credited_minor: "500" }) : null));
    await expect(updateInvoice("org", "inv1", { items: lines(10_000) })).rejects.toThrow(/credit note was issued/);
  });

  it("only attaches a customer of this workspace", async () => {
    queryOne.mockImplementation(async (sql) => (/FROM invoices i LEFT JOIN crm_contacts/.test(sql) ? row() : null));
    await expect(updateInvoice("org", "inv1", { contact_id: "someone-elses" })).rejects.toThrow(/Contact not found/);
  });
});
