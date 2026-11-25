/**
 * Regressions found by the Phase 12/13 correctness review: every module lands in
 * the books exactly once, till recovery, kits at the till, late ticket payments,
 * group / collective appointments, booking races, pack credits, job parts, recurring
 * gifts, annual receipts, claim thresholds in the policy currency, depreciation catch-up.
 */
import { randomUUID } from "crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const iso = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const today = new Date().toISOString().slice(0, 10);

describeDb("phase 12/13 correctness review", () => {
  let org: TestOrg;
  let registerId = "";
  let sessionId = "";

  beforeAll(async () => {
    org = await createTestOrg("review13");
    setScope(org);
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(org.dataId, { enabled: true, base_currency: "USD", start_date: "2020-01-01" });
    const { createRegister } = await import("@/lib/pos/registers");
    const r = await createRegister(org.dataId, { name: "Till", currency: "USD", settings: { oversell: "block", void_approval_minor: 1_000_000 } } as Parameters<typeof createRegister>[1]);
    registerId = r.id;
    const { openSession } = await import("@/lib/pos/sessions");
    sessionId = (await openSession(org.dataId, { register_id: registerId, opening_float_minor: 0 }, org.dataId)).id;
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  async function sweep() {
    const { sweepOrg } = await import("@/lib/ledger/posting");
    return sweepOrg(org.dataId);
  }
  async function bal(key: string): Promise<number> {
    const r = await sqlOne<{ b: string | null }>(
      `SELECT SUM(l.base_debit_minor - l.base_credit_minor) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.user_id = $1 AND a.system_key = $2 AND e.status IN ('posted', 'reversed')`,
      [org.dataId, key]
    );
    return Number(r?.b ?? 0);
  }
  async function booksBalance() {
    const { getBalanceSheet, getTrialBalance, getTieOut } = await import("@/lib/ledger/reports");
    expect((await getBalanceSheet(org.dataId, "2099-12-31")).balanced).toBe(true);
    expect((await getTrialBalance(org.dataId, "2099-12-31")).balanced).toBe(true);
    const tie = await getTieOut(org.dataId, { from: "2020-01-01", to: "2099-12-31" });
    expect(tie.rows.filter((r) => !r.ok)).toEqual([]);
  }
  const actor = () => ({ userId: org.dataId, role: "owner" });

  it("till sales, refunds and voids reach the books once and tie out", async () => {
    const { completeSale, refundSale, voidSale } = await import("@/lib/pos/sales");
    const line = { name: "Coffee", unit_minor: 1000, tax_rate_bp: 1000, qty: 2 };
    const a = await completeSale(org.dataId, actor(), { register_id: registerId, client_uuid: randomUUID(), lines: [line], tip_minor: 100, tenders: [{ method: "external", amount_minor: 800 }, { method: "cash", amount_minor: 5000 }] });
    expect(a.sale.total_minor).toBe(2300);
    const b = await completeSale(org.dataId, actor(), { register_id: registerId, client_uuid: randomUUID(), lines: [line], tenders: [{ method: "cash", amount_minor: 2200 }] });
    await sweep();
    expect(await bal("cash_drawer")).toBe(1500 + 2200);
    expect(await bal("clearing")).toBe(800);
    expect(await bal("revenue")).toBe(-4000);
    expect(await bal("tax_payable")).toBe(-400);
    await refundSale(org.dataId, actor(), a.sale.id, { lines: [{ line: 0, qty: 1 }] });
    await voidSale(org.dataId, actor(), b.sale.id, {});
    await sweep();
    const again = await sweep();
    expect(again.posted).toBe(0);
    expect((await bal("cash_drawer")) + (await bal("clearing"))).toBe(2300 - 1100);
    expect(await bal("tax_payable")).toBe(-100);
    const { backfillLedger } = await import("@/lib/ledger/posting");
    let cursor: string | null = null;
    let posted = 0;
    for (let i = 0; i < 20; i++) {
      const r: { posted: number; cursor: string | null; done: boolean } = await backfillLedger(org.dataId, { from: "2020-01-01", cursor, limit: 50 });
      posted += r.posted;
      cursor = r.cursor;
      if (r.done) break;
    }
    expect(posted).toBe(0);
    await booksBalance();
  });

  it("donations post on receipt and reverse on refund", async () => {
    const before = await bal("revenue");
    const cid = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Dora', 'dora@example.test', '[]', 'lead')`, [cid, org.dataId]);
    const { recordStaffDonation, refundDonation } = await import("@/lib/fundraising/donations");
    const d = await recordStaffDonation(org.dataId, { contact_id: cid, amount_minor: 5000, currency: "USD", method: "cheque" });
    await sweep();
    expect((await bal("revenue")) - before).toBe(-5000);
    await refundDonation(org.dataId, d.id, "test");
    await sweep();
    await sweep();
    expect((await bal("revenue")) - before).toBe(0);
    await booksBalance();
  });

  it("a voided invoice keeps its payment and refund in the books, and can be issued again", async () => {
    const { createInvoice, recordPayment, voidInvoice } = await import("@/lib/money/invoices");
    const inv = await createInvoice(org.dataId, { currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: 10_000, tax_rate_bp: 0 }] });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW(), updated_at = NOW() WHERE id = $1`, [inv.id]);
    const bank = await bal("bank");
    await recordPayment({ invoiceId: inv.id, provider: "manual", providerRef: null, amountMinor: 4000, currency: "USD" });
    await sweep();
    // Refunded and voided between two ticks.
    await sql(`UPDATE invoice_payments SET refunded_minor = amount_minor, refunded_at = NOW() WHERE invoice_id = $1`, [inv.id]);
    const { recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    await recomputeInvoiceStatus(inv.id);
    await voidInvoice(org.dataId, inv.id);
    await sweep();
    expect(await bal("bank")).toBe(bank);
    expect(await bal("ar")).toBe(0);
    await booksBalance();
    await sql(`UPDATE invoices SET status = 'sent', updated_at = NOW() WHERE id = $1`, [inv.id]);
    await sweep();
    await sweep();
    expect(await bal("ar")).toBe(10_000);
    await booksBalance();
    await voidInvoice(org.dataId, inv.id);
    await sweep();
    expect(await bal("ar")).toBe(0);
  });

  it("more than one page of rows inside the overlap window is not skipped or re-read for ever", async () => {
    const start = Date.now() - 60 * 60_000;
    const values = Array.from({ length: 320 }, (_, i) => `('${randomUUID()}', '${org.dataId}', 'general', 100, 'USD', 0, NOW(), FALSE, '${new Date(start + i).toISOString()}')`).join(",");
    await sql(`INSERT INTO expenses (id, user_id, category, amount_minor, currency, tax_minor, spent_at, billable, created_at) VALUES ${values}`);
    await sql(`UPDATE ledger_settings SET last_sweep_at = $2 WHERE user_id = $1`, [org.dataId, new Date(start).toISOString()]);
    await sweep();
    await sweep();
    const n = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1 AND source_kind = 'expense'`, [org.dataId]);
    expect(Number(n?.n)).toBe(320);
  }, 60_000);

  it("depreciation catches up missed months once and posts to the books", async () => {
    const { createAsset, runDepreciationAll } = await import("@/lib/assets/assets");
    const { addMonths, previousPeriodKey } = await import("@/lib/assets/pure");
    const last = previousPeriodKey();
    const asset = await createAsset(org.dataId, { name: "Lathe", purchase_date: `${addMonths(last, -4)}-01`, cost_minor: 12_000, currency: "USD", salvage_minor: 0, useful_life_months: 12, method: "straight_line", attachment_ids: [] });
    // Registered three months ago: the month before that and everything since is due, nothing earlier.
    await sql(`UPDATE assets SET created_at = $2 WHERE id = $1`, [asset.id, `${addMonths(last, -2)}-10T00:00:00Z`]);
    await runDepreciationAll();
    await runDepreciationAll();
    const rows = await sql<{ period_key: string; amount_minor: string }>(`SELECT period_key, amount_minor FROM asset_depreciation WHERE asset_id = $1 ORDER BY period_key`, [asset.id]);
    expect(rows.map((r) => r.period_key)).toEqual([-3, -2, -1, 0].map((n) => addMonths(last, n)));
    await sweep();
    expect(await bal("exp_depreciation")).toBe(rows.reduce((a, r) => a + Number(r.amount_minor), 0));
    expect(await bal("accumulated_depreciation")).toBe(-(await bal("exp_depreciation")));
    await booksBalance();
  });

  it("a till sale left processing is undone, its uuid can be rung up again and the session can close", async () => {
    const { createProduct } = await import("@/lib/inventory/products");
    const { adjustStock } = await import("@/lib/inventory/stock");
    const { issueGiftCard, getGiftCard, redeemGiftCard } = await import("@/lib/engagement/giftcards");
    const { completeSale } = await import("@/lib/pos/sales");
    const p = await createProduct(org.dataId, { name: "Mug", sku: "MUG13", kind: "product", unit: "each", unit_price_minor: 500, cost_minor: 200, currency: "USD", tax_rate_bp: 0, track_stock: true, stock_on_hand: 5, reorder_point: 0, active: true });
    const { card } = await issueGiftCard(org.dataId, { amountMinor: 1000, currency: "USD", issuedVia: "manual", sendEmail: false });
    const saleId = randomUUID();
    const uuid = randomUUID();
    await sql(`INSERT INTO pos_sales (id, user_id, register_id, session_id, status, currency, client_uuid, updated_at) VALUES ($1, $2, $3, $4, 'processing', 'USD', $5, NOW() - INTERVAL '20 minutes')`, [saleId, org.dataId, registerId, sessionId, uuid]);
    await adjustStock(org.dataId, p.id, { kind: "consume", qty: 2, ref_kind: "pos_sale", ref_id: saleId });
    await redeemGiftCard(org.dataId, card.id, 600, { refKind: "pos_sale", refId: `${saleId}:${card.id}:x` });
    const res = await completeSale(org.dataId, actor(), { register_id: registerId, client_uuid: uuid, lines: [{ product_id: p.id, qty: 1 }], tenders: [{ method: "cash", amount_minor: 500 }] });
    expect(res.duplicate).toBe(false);
    expect((await getGiftCard(org.dataId, card.id))?.balance_minor).toBe(1000);
    const stock = await sqlOne<{ stock_on_hand: number }>(`SELECT stock_on_hand FROM products WHERE id = $1`, [p.id]);
    expect(Number(stock?.stock_on_hand)).toBe(4);
  });

  it("a kit sold at the till takes, returns and voids its components", async () => {
    const { createProduct } = await import("@/lib/inventory/products");
    const { completeSale, refundSale } = await import("@/lib/pos/sales");
    const mk = (name: string, track: boolean) => createProduct(org.dataId, { name, sku: `${name}13`, kind: "product", unit: "each", unit_price_minor: 2000, cost_minor: 500, currency: "USD", tax_rate_bp: 0, track_stock: track, stock_on_hand: track ? 10 : 0, reorder_point: 0, active: true });
    const comp = await mk("Candle", true);
    const kit = await mk("Giftbox", false);
    const bomId = randomUUID();
    await sql(`UPDATE products SET is_kit = TRUE WHERE id = $1`, [kit.id]);
    await sql(`INSERT INTO boms (id, user_id, product_id, name, output_qty, status, kind) VALUES ($1, $2, $3, 'Gift box', 1, 'active', 'phantom')`, [bomId, org.dataId, kit.id]);
    await sql(`INSERT INTO bom_lines (id, user_id, bom_id, component_product_id, qty, optional, sort) VALUES ($1, $2, $3, $4, 3, FALSE, 0)`, [randomUUID(), org.dataId, bomId, comp.id]);
    const onHand = async () => Number((await sqlOne<{ n: number }>(`SELECT stock_on_hand AS n FROM products WHERE id = $1`, [comp.id]))?.n);
    const { sale } = await completeSale(org.dataId, actor(), { register_id: registerId, client_uuid: randomUUID(), lines: [{ product_id: kit.id, qty: 2 }], tenders: [{ method: "cash", amount_minor: 4000 }] });
    expect(await onHand()).toBe(4);
    await refundSale(org.dataId, actor(), sale.id, { lines: [{ line: 0, qty: 1 }], restock: true });
    expect(await onHand()).toBe(7);
    await expect(completeSale(org.dataId, actor(), { register_id: registerId, client_uuid: randomUUID(), lines: [{ product_id: kit.id, qty: 3 }], tenders: [{ method: "cash", amount_minor: 6000 }] })).rejects.toMatchObject({ code: "insufficient_stock" });
    expect(await onHand()).toBe(7);
  });

  it("a ticket paid after its hold lapsed is fulfilled when seats are free, refunded when they are not", async () => {
    const store = await import("@/lib/ticketing/store");
    const { publishEvent } = await import("@/lib/ticketing/lifecycle");
    const { createHold } = await import("@/lib/ticketing/holds");
    const { checkoutHold } = await import("@/lib/ticketing/checkout");
    const { runTicketingSweep } = await import("@/lib/ticketing/cron");
    const { applyPaymentEvent } = await import("@/lib/money/invoices");
    const ev = await store.createEvent(org.dataId, { title: "Late Show", starts_at: iso(48), ends_at: iso(50), capacity: 1, currency: "USD" });
    const type = await store.createTicketType(org.dataId, ev.id, { name: "GA", price_minor: 1000, quantity: 1 });
    await publishEvent(org.dataId, ev.id);
    const buy = async (email: string) => {
      const e = (await store.getEvent(org.dataId, ev.id))!;
      const h = await createHold(org.dataId, e, { lines: [{ ticket_type_id: type.id, qty: 1 }] });
      const c = await checkoutHold(org.dataId, e, { hold_token: h.token, name: "Buyer", email });
      return c.order;
    };
    const lapse = async (orderId: string) => {
      await sql(`UPDATE ticket_holds SET expires_at = NOW() - INTERVAL '1 minute' WHERE order_id = $1`, [orderId]);
      await runTicketingSweep();
    };
    const pay = async (orderId: string, ref: string) => {
      const o = await sqlOne<{ invoice_id: string }>(`SELECT invoice_id FROM orders WHERE id = $1`, [orderId]);
      return applyPaymentEvent("simulated", { eventId: ref, type: "payment.succeeded", providerRef: ref, invoiceId: o!.invoice_id, amountMinor: 1000, currency: "USD" } as Parameters<typeof applyPaymentEvent>[1]);
    };
    const first = await buy("first@example.test");
    await lapse(first.id);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [first.id]))?.status).toBe("cancelled");
    const second = await buy("second@example.test");
    await pay(second.id, "late-2");
    // Seat gone: first buyer's late money goes straight back.
    await pay(first.id, "late-1");
    const o1 = await sqlOne<{ status: string; invoice_id: string }>(`SELECT status, invoice_id FROM orders WHERE id = $1`, [first.id]);
    expect(o1?.status).toBe("cancelled");
    const p1 = await sqlOne<{ amount_minor: string; refunded_minor: string }>(`SELECT amount_minor, refunded_minor FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded'`, [o1!.invoice_id]);
    expect(Number(p1?.refunded_minor)).toBe(Number(p1?.amount_minor));
    expect((await sqlOne<{ status: string }>(`SELECT status FROM invoices WHERE id = $1`, [o1!.invoice_id]))?.status).toBe("void");
    expect(Number((await sqlOne<{ seats_taken: number }>(`SELECT seats_taken FROM ticketed_events WHERE id = $1`, [ev.id]))?.seats_taken)).toBe(1);

    await store.updateEvent(org.dataId, ev.id, { capacity: 2 });
    await store.updateTicketType(org.dataId, type.id, { quantity: 2 });
    const third = await buy("third@example.test");
    await lapse(third.id);
    await pay(third.id, "late-3");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [third.id]))?.status).toBe("paid");
    expect(await sql(`SELECT id FROM event_tickets WHERE order_id = $1 AND status = 'valid'`, [third.id])).toHaveLength(1);
    await sweep();
    await sweep();
    expect(await bal("ar")).toBe(0);
    await booksBalance();
  });

  it("appointments: racing bookings, group hand-over and collective staff", async () => {
    const cal = await import("@/app/api/calendar/route");
    const { api } = await import("./setup");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    const bt = await import("@/app/api/calendar/booking-types/route");
    const mk = async (slug: string) => (await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: slug, slug, duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 })).body.type.id;
    const plain = await mk("plain13");
    const group = await mk("group13");
    const panel = await mk("panel13");
    const { createStaff, StaffInputSchema } = await import("@/lib/workforce/staff");
    const s1 = (await createStaff(org.dataId, StaffInputSchema.parse({ display_name: "Ann" }))).id;
    const s2 = (await createStaff(org.dataId, StaffInputSchema.parse({ display_name: "Bob" }))).id;
    const { saveTypeConfig, resolveAssignment, loadTypeConfig } = await import("@/lib/scheduling/availability");
    const { createBooking, cancelBooking, getBookingType, rescheduleBooking, BookingConflictError } = await import("@/lib/calendar/booking");
    const at = (d: number, h: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + d, h, 0, 0));
    const book = (typeId: string, start: Date, name: string) => createBooking(org.dataId, { bookingTypeId: typeId, name, startsAt: start, source: "public" } as Parameters<typeof createBooking>[1]);

    const race = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => book(plain, at(3, 9), `R${i}`)));
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(race.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof BookingConflictError)).toBe(true);

    await saveTypeConfig(org.dataId, group, { capacity: 3, staff_ids: [s1], staff_mode: "any" });
    const g1 = await book(group, at(4, 9), "G1");
    const g2 = await book(group, at(4, 9), "G2");
    await cancelBooking(org.dataId, g1.booking.id);
    expect((await sqlOne<{ staff_id: string | null }>(`SELECT staff_id FROM bookings WHERE id = $1`, [g2.booking.id]))?.staff_id).toBe(s1);
    const g3 = await book(group, at(4, 9), "G3");
    await rescheduleBooking(org.dataId, g3.booking.id, at(5, 9), "staff");
    expect((await sqlOne<{ staff_id: string | null }>(`SELECT staff_id FROM bookings WHERE id = $1`, [g3.booking.id]))?.staff_id).toBe(s1);

    await saveTypeConfig(org.dataId, panel, { staff_ids: [s1, s2], staff_mode: "collective" });
    const p = await book(panel, at(6, 9), "P");
    const type = await getBookingType(org.dataId, panel);
    const cfg = await loadTypeConfig(org.dataId, panel);
    const solo = await mk("solo13");
    await saveTypeConfig(org.dataId, solo, { staff_ids: [s2], staff_mode: "any" });
    await expect(book(solo, at(6, 9), "S")).rejects.toBeInstanceOf(BookingConflictError);
    await cancelBooking(org.dataId, p.booking.id);
    expect(await resolveAssignment(type!, cfg, at(6, 9))).not.toBeNull();
  }, 30_000);

  it("a series moved across a clock change keeps its wall-clock time", async () => {
    const { zonedParts, zonedToUtc } = await import("@/lib/calendar/slots");
    const { createAppointmentSeries, rescheduleSeries } = await import("@/lib/scheduling/series");
    const type = await sqlOne<{ id: string; calendar_id: string }>(`SELECT id, calendar_id FROM booking_types WHERE user_id = $1 AND slug = 'plain13'`, [org.dataId]);
    await sql(`UPDATE calendars SET timezone = 'Europe/London' WHERE id = $1`, [type!.calendar_id]);
    // Last Sunday of March 2099 is the 29th: the second occurrence is after the change, the shift of one week crosses it for the first.
    const s = await createAppointmentSeries(org.dataId, { booking_type_id: type!.id, name: "Dst", freq: "weekly", start_date: "2099-03-23", start_minute: 9 * 60, count: 2 } as Parameters<typeof createAppointmentSeries>[1]);
    expect(s.created).toHaveLength(2);
    const r = await rescheduleSeries(org.dataId, s.seriesId, s.created[0].id, zonedToUtc(2099, 3, 30, 10 * 60, "Europe/London").toISOString());
    expect(r.skipped).toEqual([]);
    const rows = await sql<{ starts_at: string }>(`SELECT starts_at FROM bookings WHERE series_id = $1 ORDER BY starts_at`, [s.seriesId]);
    expect(rows.map((x) => zonedParts(new Date(x.starts_at), "Europe/London").hour)).toEqual([10, 10]);
    await sql(`UPDATE calendars SET timezone = 'UTC' WHERE id = $1`, [type!.calendar_id]);
  });

  it("a cancelled class gives each credit back exactly once", async () => {
    const { createSession, bookSeat, cancelSeat, cancelSession } = await import("@/lib/scheduling/classes");
    const { createPack } = await import("@/lib/scheduling/packs");
    const type = await sqlOne<{ id: string }>(`SELECT id FROM booking_types WHERE user_id = $1 AND slug = 'plain13'`, [org.dataId]);
    const c = await sqlOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND email = 'dora@example.test'`, [org.dataId]);
    const pack = await createPack(org.dataId, { contact_id: c!.id, sessions: 3 });
    const mk = (h: number) => createSession(org.dataId, { booking_type_id: type!.id, starts_at: iso(24 * 20 + h), capacity: 5 } as Parameters<typeof createSession>[1]);
    const one = await mk(0);
    const two = await mk(3);
    const a = await bookSeat(org.dataId, one.id, { name: "Dora", contactId: c!.id, source: "manual" });
    await bookSeat(org.dataId, two.id, { name: "Dora", contactId: c!.id, source: "manual" });
    const left = async () => Number((await sqlOne<{ remaining: number }>(`SELECT remaining FROM session_packs WHERE id = $1`, [pack.id]))?.remaining);
    expect(await left()).toBe(1);
    await Promise.all([cancelSeat(org.dataId, a.seat.id), cancelSeat(org.dataId, a.seat.id), cancelSession(org.dataId, one.id)]);
    expect(await left()).toBe(2);
    await cancelSession(org.dataId, two.id);
    await cancelSession(org.dataId, two.id);
    expect(await left()).toBe(3);
  });

  it("paying a job's invoice does not take its parts a second time", async () => {
    const { createProduct } = await import("@/lib/inventory/products");
    const { adjustStock, consumeForInvoice } = await import("@/lib/inventory/stock");
    const p = await createProduct(org.dataId, { name: "Valve", sku: "VALVE13", kind: "product", unit: "each", unit_price_minor: 900, cost_minor: 300, currency: "USD", tax_rate_bp: 0, track_stock: true, stock_on_hand: 10, reorder_point: 0, active: true });
    const { createInvoice } = await import("@/lib/money/invoices");
    const inv = await createInvoice(org.dataId, { currency: "USD", items: [{ description: "Valve", qty: 3, unit_minor: 900, tax_rate_bp: 0, product_id: p.id }] });
    const { createJob } = await import("@/lib/scheduling/jobs");
    const job = await createJob(org.dataId, { title: "Fix" } as Parameters<typeof createJob>[1], null);
    await sql(`UPDATE service_jobs SET invoice_id = $2 WHERE id = $1`, [job.id, inv.id]);
    await adjustStock(org.dataId, p.id, { kind: "consume", qty: 2, ref_kind: "service_job", ref_id: job.id });
    await consumeForInvoice(org.dataId, inv.id, inv.items);
    await consumeForInvoice(org.dataId, inv.id, inv.items);
    // 2 on the job, the missing 1 on the invoice.
    expect(Number((await sqlOne<{ n: number }>(`SELECT stock_on_hand AS n FROM products WHERE id = $1`, [p.id]))?.n)).toBe(7);
  });

  it("recurring gifts: a refunded period does not block the next one; annual receipts page past the limit", async () => {
    const { createRecurringGift, chargeGiftNow, actOnRecurring } = await import("@/lib/fundraising/recurring");
    const { refundDonation } = await import("@/lib/fundraising/donations");
    const { getProvider } = await import("@/lib/payments");
    const c = await sqlOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND email = 'dora@example.test'`, [org.dataId]);
    const prov = getProvider("simulated");
    const { customerRef } = await prov.createCustomer({ contactId: c!.id, email: "dora@example.test", name: "Dora" });
    const { paymentRef } = await prov.attachPaymentMethod({ customerRef, simulate: "ok" });
    const start = new Date(Date.now() - 60_000);
    const made = await createRecurringGift(org.dataId, { contactId: c!.id, campaignId: null, fundId: null, pageId: null, amountMinor: 1500, coverFees: false, currency: "USD", interval: "month", provider: "simulated", customerRef, paymentRef, template: { donor_name: "Dora", donor_email: "dora@example.test", anonymous: false, gift_aid: null, donor_tax_id: null }, startAt: start });
    const gift = made!.gift;
    const first = await chargeGiftNow(org.dataId, gift.id);
    expect(first.outcome).toBe("succeeded");
    // Crash before the period moved on, then staff refund the gift.
    await sql(`UPDATE fund_recurring_gifts SET next_charge_at = $2, period_start = $2 WHERE id = $1`, [gift.id, start.toISOString()]);
    await refundDonation(org.dataId, (first as { donation: { id: string } }).donation.id, null);
    expect((await chargeGiftNow(org.dataId, gift.id)).outcome).toBe("skipped");
    const g = await sqlOne<{ next_charge_at: string | Date; status: string }>(`SELECT next_charge_at, status FROM fund_recurring_gifts WHERE id = $1`, [gift.id]);
    expect(new Date(g!.next_charge_at).getTime()).toBeGreaterThan(Date.now());
    // A cancelled gift stays cancelled whatever an in-flight charge does.
    await actOnRecurring(org.dataId, gift.id, "cancel");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM fund_recurring_gifts WHERE id = $1`, [gift.id]))?.status).toBe("cancelled");

    const { recordStaffDonation } = await import("@/lib/fundraising/donations");
    const { issueAnnualReceipts } = await import("@/lib/fundraising/receipts");
    for (let i = 0; i < 3; i++) {
      const id = randomUUID();
      await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, tags, lifecycle) VALUES ($1, $2, 'general', $3, '[]', 'lead')`, [id, org.dataId, `Donor ${i}`]);
      await recordStaffDonation(org.dataId, { contact_id: id, amount_minor: 100, currency: "USD", method: "cash" });
    }
    const year = new Date().getUTCFullYear();
    const r1 = await issueAnnualReceipts(org.dataId, year, { limit: 2, email: false });
    const r2 = await issueAnnualReceipts(org.dataId, year, { limit: 2, email: false });
    const r3 = await issueAnnualReceipts(org.dataId, year, { limit: 2, email: false });
    expect([r1.issued, r2.issued, r3.issued]).toEqual([2, 1, 0]);
  });

  it("claim thresholds compare in the policy currency, and approved lines left unposted are posted once", async () => {
    await sql(`INSERT INTO fx_rates (id, user_id, base, quote, rate, as_of) VALUES ($1, $2, 'EUR', 'USD', '2', NOW())`, [randomUUID(), org.dataId]);
    const { getPolicy } = await import("@/lib/spend/people");
    const { createClaim, addItem, submitClaim, decideClaim } = await import("@/lib/spend/store");
    const { postPendingClaims } = await import("@/lib/spend/cron");
    const pol = await getPolicy(org.dataId);
    const cfg = { ...pol.config, currency: "USD", approval: { ...pol.config.approval, finance_approval: false, escalations: [{ above_minor: 15_000, approver_user_ids: ["boss"] }] } };
    const policyRoute = await import("@/app/api/spend/policy/route");
    const { api } = await import("./setup");
    await api(policyRoute.PUT, "/api/spend/policy", { method: "PUT", json: { config: cfg }, expect: 200 });
    const owner = { staffId: null, claimantUserId: "claimant-1", source: "app" as const, actorId: "claimant-1" };
    const claim = await createClaim(org.dataId, { title: "Trip", currency: "EUR" }, owner);
    await addItem(org.dataId, claim.id, { kind: "expense", spent_on: today, merchant: "Hotel", category: cfg.categories[0].key, amount_minor: 10_000, tax_minor: 0, billable: false, receipt_attachment_id: null } as Parameters<typeof addItem>[2]);
    await submitClaim(org.dataId, claim.id, "claimant-1");
    const boss = { userId: org.dataId, role: "owner", canEditBilling: true, staffId: null };
    // EUR 100 is USD 200: over the USD 150 threshold.
    expect((await decideClaim(org.dataId, claim.id, { decision: "approve", rejected_items: [] }, boss)).result).toBe("advanced");
    expect((await decideClaim(org.dataId, claim.id, { decision: "approve", rejected_items: [] }, boss)).result).toBe("approved");
    await sql(`DELETE FROM expenses WHERE user_id = $1 AND ref_kind = 'expense_claim' AND ref_id = $2`, [org.dataId, claim.id]);
    await sql(`UPDATE expense_claim_items SET expense_id = NULL WHERE claim_id = $1`, [claim.id]);
    await sql(`UPDATE expense_claims SET posted_at = NULL, approved_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [claim.id]);
    expect((await postPendingClaims()).posted).toBeGreaterThanOrEqual(1);
    await postPendingClaims();
    expect(await sql(`SELECT id FROM expenses WHERE user_id = $1 AND ref_kind = 'expense_claim' AND ref_id = $2`, [org.dataId, claim.id])).toHaveLength(1);
  });
});
