import { beforeEach, describe, expect, it, vi } from "vitest";

const q = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), tableExists: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: q.query, queryOne: q.queryOne }));
vi.mock("@/lib/table-exists", () => ({ tableExists: q.tableExists }));

import { billsDueItems, bookingsTodayItems, dueBackItems, lowStockItems, newLeadItems, quotesWaitingItems, unpaidShopOrderItems, NEEDS_AREA, type NeedsCtx } from "../needs-you";
import { NEEDS_YOU_KINDS, type NeedsYouItem } from "../kpis";

const NOW = "2026-12-21T09:00:00.000Z";
const ctx: NeedsCtx = { dataId: "org-1", nowIso: NOW, currency: "GBP", day: { start: new Date("2026-12-21T00:00:00Z"), end: new Date("2026-12-22T00:00:00Z") }, timezone: "UTC", locale: "en" };

beforeEach(() => {
  q.query.mockReset();
  q.queryOne.mockReset();
  q.tableExists.mockReset().mockResolvedValue(true);
});

const typed = (items: NeedsYouItem[], kind: NeedsYouItem["kind"]) => {
  expect(items.length).toBeGreaterThan(0);
  for (const i of items) {
    expect(i.kind).toBe(kind);
    expect(NEEDS_YOU_KINDS).toContain(i.kind);
    expect(i.id).toBeTruthy();
    expect(i.title).toBeTruthy();
    expect(i.href.startsWith("/")).toBe(true);
  }
};

describe("needs you: new leads", () => {
  it("lists enquiries awaiting a reply and links each to the lead", async () => {
    q.query.mockResolvedValueOnce([
      { id: "l1", data: JSON.stringify({ name: "Ana Diaz", message: "Can you quote a kitchen?" }), created_at: new Date("2026-12-21T06:00:00Z") },
      { id: "l2", data: "not json", created_at: new Date("2026-12-19T09:00:00Z") },
    ]);
    const items = await newLeadItems(ctx);
    typed(items, "lead");
    expect(items[0].title).toBe("New enquiry from Ana Diaz");
    expect(items[0].detail).toContain("3 hours ago");
    expect(items[0].href).toBe("/leads?lead=l1");
    expect(items[1].title).toBe("New enquiry from Someone");
    expect(q.query.mock.calls[0][0]).toMatch(/IN \('new', 'draft_ready'\)/);
    expect(q.query.mock.calls[0][1]).toEqual(["org-1", NOW]);
  });
  it("shows nothing when the table is missing", async () => {
    q.tableExists.mockResolvedValue(false);
    expect(await newLeadItems(ctx)).toEqual([]);
  });
});

describe("needs you: low stock", () => {
  it("is one item naming the lowest products", async () => {
    q.query.mockResolvedValueOnce([{ name: "Oat milk", avail: 0, total: 5 }, { name: "Flat white cups", avail: 4, total: 5 }, { name: "Beans", avail: 6, total: 5 }]);
    const items = await lowStockItems(ctx);
    typed(items, "low_stock");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("5 products are low on stock");
    expect(items[0].detail).toContain("Oat milk (0 left)");
    expect(items[0].detail).toContain("and 2 more");
    expect(items[0].href).toBe("/inventory?low=1");
  });
  it("is empty when nothing is low", async () => {
    q.query.mockResolvedValueOnce([]);
    expect(await lowStockItems(ctx)).toEqual([]);
  });
});

describe("needs you: bills due", () => {
  it("ranks an overdue bill above one due later in the week", async () => {
    q.query.mockResolvedValueOnce([
      { id: "b1", number: "BILL-000001", owing: 12_000, due_at: new Date("2026-12-18T00:00:00Z"), currency: "GBP", supplier_name: "Acme" },
      { id: "b2", number: "BILL-000002", owing: 5_000, due_at: new Date("2026-12-24T09:00:00Z"), currency: null, supplier_name: null },
    ]);
    const items = await billsDueItems(ctx);
    typed(items, "bill");
    expect(items[0].title).toBe("Bill BILL-000001 from Acme overdue");
    expect(items[1].title).toBe("Bill BILL-000002 due in 3 days");
    expect(items[0].rank).toBeLessThan(items[1].rank);
    expect(items[1].href).toBe("/procurement?tab=bills");
    expect(items[0].detail).toContain("120.00");
  });

  it("counts what a debit note has already taken off the bill as paid", async () => {
    q.query.mockResolvedValueOnce([]);
    await billsDueItems(ctx);
    const sql = String(q.query.mock.calls[0][0]);
    expect(sql).toContain("b.total_minor - COALESCE(b.paid_minor, 0) - COALESCE(b.credited_minor, 0)");
    // The filter uses the same figure, so a bill the credit has fully covered is not listed as owing.
    expect(sql).toMatch(/\(b\.total_minor - COALESCE\(b\.paid_minor, 0\) - COALESCE\(b\.credited_minor, 0\)\) > 0/);
  });
});

describe("needs you: bookings today", () => {
  const booking = (name: string, start: string, end: string, total: number) => ({ id: name, name, starts_at: new Date(start), ends_at: new Date(end), notes: null, type_name: null, total });
  it("is one item with the next booking still ahead", async () => {
    q.query.mockResolvedValueOnce([
      booking("Early", "2026-12-21T07:00:00Z", "2026-12-21T08:00:00Z", 4),
      booking("Priya", "2026-12-21T14:30:00Z", "2026-12-21T15:00:00Z", 4),
    ]);
    const items = await bookingsTodayItems(ctx);
    typed(items, "booking");
    expect(items[0].title).toBe("4 bookings today");
    expect(items[0].detail).toContain("Priya");
    expect(items[0].href).toBe("/calendar");
  });
  it("says the day is done once the last booking has ended", async () => {
    q.query.mockResolvedValueOnce([booking("Early", "2026-12-21T07:00:00Z", "2026-12-21T08:00:00Z", 1)]);
    expect((await bookingsTodayItems(ctx))[0].detail).toBe("All done for today");
  });
  it("uses bookings the caller already read instead of asking again", async () => {
    const items = await bookingsTodayItems({ ...ctx, todayBookings: async () => [booking("Sam", "2026-12-21T10:00:00Z", "2026-12-21T11:00:00Z", 1)] });
    expect(items[0].detail).toContain("Sam");
    expect(q.query).not.toHaveBeenCalled();
  });
  it("says nothing on a day with no bookings", async () => {
    q.query.mockResolvedValueOnce([]);
    expect(await bookingsTodayItems(ctx)).toEqual([]);
  });
});

describe("needs you: unpaid shop orders", () => {
  it("counts orders waiting on payment, never till or event orders", async () => {
    q.queryOne.mockResolvedValueOnce({ n: 2, total: 8_400, currency: "GBP" });
    const items = await unpaidShopOrderItems(ctx);
    typed(items, "shop_order");
    expect(items[0].title).toBe("2 shop orders not paid yet");
    expect(items[0].href).toBe("/orders?status=pending_payment");
    expect(q.queryOne.mock.calls[0][0]).toMatch(/NOT IN \('pos', 'events'\)/);
  });
  it("is empty with no unpaid orders", async () => {
    q.queryOne.mockResolvedValueOnce({ n: 0, total: 0, currency: null });
    expect(await unpaidShopOrderItems(ctx)).toEqual([]);
  });
});

describe("needs you: customers due back", () => {
  const row = (id: string, contact: string, name: string, starts: string) => ({ id, contact_id: contact, booking_type_id: "t1", starts_at: starts, rebook_reminded_at: null, full_name: name, email: null, phone: null, service: "Haircut", slug: "haircut", active: true, rebook_after_days: 42, timezone: "UTC" });
  it("is one item counting each customer once and linking to the list", async () => {
    q.query.mockResolvedValueOnce([row("b1", "c1", "Ana", "2026-11-01T10:00:00Z"), row("b2", "c1", "Ana", "2026-11-02T10:00:00Z"), row("b3", "c2", "Ben", "2026-11-03T10:00:00Z")]);
    const items = await dueBackItems(ctx);
    typed(items, "due_back");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("2 customers due back");
    expect(items[0].href).toBe("/calendar#due-back");
    expect(q.query.mock.calls[0][0]).toContain("rebook_reminded_at IS NULL");
  });
  it("is empty when nobody is due", async () => {
    q.query.mockResolvedValueOnce([]);
    expect(await dueBackItems(ctx)).toEqual([]);
  });
});

describe("needs you: quotes waiting for an answer", () => {
  const row = { id: "q1", number: "Q-7", total_minor: "12500", currency: "GBP", valid_until: "2026-12-23T10:00:00Z", sent: "2026-12-16T09:00:00Z", contact_name: "Ana" };
  it("names the customer, the amount, how long it has waited and when it runs out", async () => {
    q.query.mockResolvedValueOnce([row]);
    const items = await quotesWaitingItems(ctx);
    typed(items, "quote");
    expect(items[0]).toMatchObject({ title: "Quote Q-7 waiting for an answer", href: "/billing?quote=q1" });
    expect(items[0].detail).toBe("Ana · £125.00 · sent 5 days ago · runs out in 2 days");
    // One that was invoiced without a recorded answer is not waiting for one.
    expect(String(q.query.mock.calls[0][0])).toMatch(/NOT EXISTS \(SELECT 1 FROM invoices qi WHERE qi\.quote_id = q\.id/);
  });
  it("still works before the last-sent column exists", async () => {
    q.query.mockRejectedValueOnce(new Error('column "last_sent_at" does not exist')).mockResolvedValueOnce([row]);
    expect(await quotesWaitingItems(ctx)).toHaveLength(1);
    expect(String(q.query.mock.calls[1][0])).not.toContain("last_sent_at");
  });
});

describe("needs you: permissions", () => {
  it("each new kind is tied to the area that opens its screen", () => {
    expect(NEEDS_AREA).toEqual({ lead: "leads", low_stock: "billing", bill: "billing", booking: "calendar", shop_order: "billing", due_back: "calendar", quote: "billing" });
  });
});
