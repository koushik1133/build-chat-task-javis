/**
 * Money and upgrade fixes against a real Postgres: what store credit, sold gift cards, ticket refunds, plan changes,
 * packs and plan payments do to the books, and what an upgraded database is left alone about.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, waitForRows, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

type Line = { description: string; qty: number; unit_minor: number; tax_rate_bp: number; product_id?: string };

describeDb("money and upgrade fixes", () => {
  let org: TestOrg;
  const D = () => org.dataId;

  beforeAll(async () => {
    org = await createTestOrg("auditfix");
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

  async function paidOrder(lines: Line[]) {
    const { insertOrder, linkOrderInvoice, markOrderPaidForInvoice, getOrder } = await import("@/lib/storefront/orders");
    const { createInvoice, recordPayment } = await import("@/lib/money/invoices");
    const net = lines.reduce((s, l) => s + l.qty * l.unit_minor, 0);
    const tax = lines.reduce((s, l) => s + Math.round((l.qty * l.unit_minor * l.tax_rate_bp) / 10_000), 0);
    const contactId = await contact("Buyer");
    const order = await insertOrder(D(), { customer_name: "Buyer", customer_email: "buyer@example.test", contact_id: contactId, items: lines, subtotal_minor: net, tax_minor: tax, shipping_minor: 0, total_minor: net + tax, currency: "USD", tax_breakdown: [], consent_marketing: false });
    const inv = await createInvoice(D(), { contact_id: contactId, currency: "USD", items: lines, terms_days: 0 });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    await linkOrderInvoice(D(), order.id, inv.id);
    await recordPayment({ invoiceId: inv.id, provider: "cash", providerRef: `cash_${order.id}`, amountMinor: net + tax, currency: "USD" });
    await markOrderPaidForInvoice(D(), inv.id);
    return { order: (await getOrder(D(), order.id))!, invoiceId: inv.id, contactId };
  }
  const notes = (invoiceId: string) => sql<{ total_minor: string; tax_minor: string }>(`SELECT total_minor, tax_minor FROM credit_notes WHERE invoice_id = $1 AND status <> 'void' ORDER BY created_at`, [invoiceId]);
  const payment = (invoiceId: string) => sqlOne<{ id: string; refunded_minor: string; store_credit_minor: string | null }>(`SELECT id, refunded_minor, store_credit_minor FROM invoice_payments WHERE invoice_id = $1`, [invoiceId]);

  it("a return paid as store credit credits the returned line at its own tax and leaves less to refund", async () => {
    const { createReturnRequest, decideReturn, markReturnReceived, refundReturn } = await import("@/lib/shipping/returns");
    const { refundOrder, getOrder } = await import("@/lib/storefront/orders");
    const { order, invoiceId } = await paidOrder([
      { description: "Book", qty: 1, unit_minor: 1000, tax_rate_bp: 0 },
      { description: "Mug", qty: 1, unit_minor: 1000, tax_rate_bp: 1000 },
    ]);
    await sql(`UPDATE orders SET shipping_address = $2 WHERE id = $1`, [order.id, JSON.stringify({ line1: "1 Road", city: "Town", postal_code: "1000", country: "US" })]);
    const ret = await createReturnRequest(D(), order.id, { reason: "Chipped", items: [{ description: "Mug", qty: 1 }], resolution: "store_credit" } as never, { source: "staff" });
    await decideReturn(D(), ret.id, "approve");
    await markReturnReceived(D(), ret.id);
    await refundReturn(D(), ret.id, { resolution: "store_credit" });

    expect((await notes(invoiceId)).map((n) => [Number(n.total_minor), Number(n.tax_minor)])).toEqual([[1100, 100]]);
    expect(await payment(invoiceId)).toMatchObject({ refunded_minor: expect.anything() });
    expect(Number((await payment(invoiceId))!.refunded_minor)).toBe(1100);
    expect(Number((await payment(invoiceId))!.store_credit_minor)).toBe(1100);
    const card = await sqlOne<{ balance_minor: string; issued_via: string }>(
      `SELECT c.balance_minor, c.issued_via FROM gift_cards c JOIN gift_card_ledger l ON l.gift_card_id = c.id WHERE l.user_id = $1 AND l.ref_id = $2`,
      [D(), `storecredit:return:${ret.id}`]
    );
    expect([Number(card?.balance_minor), card?.issued_via]).toEqual([1100, "store_credit"]);

    // Only what was not given back as credit is left.
    expect(await refundOrder(D(), (await getOrder(D(), order.id))!, {})).toBe(1000);
    expect((await notes(invoiceId)).reduce((s, n) => s + Number(n.total_minor), 0)).toBe(2100);
  });

  it("store credit given before the upgrade is counted before anything more is paid back", async () => {
    const { issueGiftCard } = await import("@/lib/engagement/giftcards");
    const { refundOrder } = await import("@/lib/storefront/orders");
    const { order, invoiceId } = await paidOrder([{ description: "Lamp", qty: 2, unit_minor: 1000, tax_rate_bp: 0 }]);
    // As the old version left it: a card issued for the return, nothing on the payment and no credit note.
    const returnId = randomUUID();
    await sql(`INSERT INTO return_requests (id, user_id, order_id, status, reason, items, resolution, refund_minor) VALUES ($1, $2, $3, 'closed', 'x', '[]', 'store_credit', 1000)`, [returnId, D(), order.id]);
    await issueGiftCard(D(), { amountMinor: 1000, currency: "USD", issuedVia: "manual", refId: `credit:return:${returnId}` });

    expect(await refundOrder(D(), order, {})).toBe(1000);
    expect(Number((await payment(invoiceId))!.refunded_minor)).toBe(2000);
    expect((await notes(invoiceId)).reduce((s, n) => s + Number(n.total_minor), 0)).toBe(2000);
  });

  it("credits and part refunds use the tax rate the invoice was made with, not today's", async () => {
    const { createTaxRate, updateTaxRate } = await import("@/lib/money/tax-rates");
    const { createInvoice, recordPayment } = await import("@/lib/money/invoices");
    const { createCreditNote, refundPayment } = await import("@/lib/money/credit-notes");
    const rate = await createTaxRate(D(), { name: "Changing rate", rate_bp: 2000 } as never);
    const sell = async () => {
      const inv = await createInvoice(D(), { currency: "USD", items: [{ description: "Work", qty: 2, unit_minor: 1000, tax_rate_bp: 0, tax_rate_id: rate.id }], terms_days: 0 });
      await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
      expect(inv.tax_minor).toBe(400);
      return inv;
    };
    const credited = await sell();
    const refunded = await sell();
    await recordPayment({ invoiceId: refunded.id, provider: "cash", providerRef: `cash_${refunded.id}`, amountMinor: 2400, currency: "USD" });
    await updateTaxRate(D(), rate.id, { rate_bp: 500 } as never);

    await createCreditNote(D(), { invoice_id: credited.id, items: [{ description: "One hour not done", qty: 1, unit_minor: 1000, tax_rate_bp: 0, tax_rate_id: rate.id }], issue: true } as never);
    expect((await notes(credited.id)).map((n) => [Number(n.total_minor), Number(n.tax_minor)])).toEqual([[1200, 200]]);

    await refundPayment(D(), refunded.id, { paymentId: (await payment(refunded.id))!.id, amount_minor: 1200, reason: null, also_credit: true } as never);
    expect((await notes(refunded.id)).map((n) => [Number(n.total_minor), Number(n.tax_minor)])).toEqual([[1200, 200]]);
  });

  it("refunding the sale of a gift card voids the unused card, and a spent part cannot be refunded", async () => {
    const { createProduct } = await import("@/lib/inventory/products");
    const { onPaidForEngagement } = await import("@/lib/engagement/listeners");
    const { redeemGiftCard } = await import("@/lib/engagement/giftcards");
    const { refundOrder, cancelOrder, getOrder } = await import("@/lib/storefront/orders");
    const product = await createProduct(D(), { name: "Gift card 50", sku: null, kind: "product", unit: "each", unit_price_minor: 5000, cost_minor: 0, currency: "USD", tax_rate_bp: 0, track_stock: false, stock_on_hand: 0, reorder_point: 0, active: true, is_gift_card: true } as never);
    const sell = async () => {
      const sale = await paidOrder([{ description: "Gift card 50", qty: 1, unit_minor: 5000, tax_rate_bp: 0, product_id: product.id }]);
      await onPaidForEngagement(D(), sale.invoiceId);
      const card = await sqlOne<{ id: string }>(`SELECT gift_card_id AS id FROM gift_card_ledger WHERE user_id = $1 AND kind = 'issue' AND ref_id LIKE $2`, [D(), `inv:${sale.invoiceId}:%`]);
      return { ...sale, cardId: card!.id };
    };
    const balance = async (id: string) => Number((await sqlOne<{ balance_minor: string }>(`SELECT balance_minor FROM gift_cards WHERE id = $1`, [id]))!.balance_minor);

    const unused = await sell();
    expect(await balance(unused.cardId)).toBe(5000);
    expect(await refundOrder(D(), unused.order, {})).toBe(5000);
    expect(await balance(unused.cardId)).toBe(0);

    const spent = await sell();
    await redeemGiftCard(D(), spent.cardId, 2000, { refKind: "test", refId: randomUUID() });
    await expect(cancelOrder(D(), spent.order.id, {})).rejects.toThrow(/already been used/);
    expect(await refundOrder(D(), (await getOrder(D(), spent.order.id))!, { amount_minor: 3000 })).toBe(3000);
    expect(await balance(spent.cardId)).toBe(0);
  });

  it("the same gift card pays an invoice again after it was refunded", async () => {
    const { issueGiftCard } = await import("@/lib/engagement/giftcards");
    const { applyGiftCardToInvoice } = await import("@/lib/engagement/discounts");
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const { createInvoice, getInvoice } = await import("@/lib/money/invoices");
    const { card } = await issueGiftCard(D(), { amountMinor: 1000, currency: "USD", issuedVia: "manual" });
    const inv = await createInvoice(D(), { currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: 1000, tax_rate_bp: 0 }], terms_days: 0 });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    expect((await applyGiftCardToInvoice(D(), inv.id, card)).applied).toBe(1000);
    await refundPayment(D(), inv.id, { paymentId: (await payment(inv.id))!.id, amount_minor: 1000, reason: null, also_credit: false } as never);
    expect((await getInvoice(D(), inv.id))!.outstanding_minor).toBe(1000);

    expect((await applyGiftCardToInvoice(D(), inv.id, card)).applied).toBe(1000);
    expect((await getInvoice(D(), inv.id))!.outstanding_minor).toBe(0);
    expect(Number((await sqlOne<{ balance_minor: string }>(`SELECT balance_minor FROM gift_cards WHERE id = $1`, [card.id]))!.balance_minor)).toBe(0);
  });

  it("a session pack whose invoice was credited instead of paid cannot be used", async () => {
    const { createPack, consumeCredit, recordPackPayment } = await import("@/lib/scheduling/packs");
    const { createCreditNote } = await import("@/lib/money/credit-notes");
    const c = await contact("Pack holder");
    const pack = await createPack(D(), { contact_id: c, sessions: 3, price_minor: 4000, tax_rate_id: null });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [pack.invoice_id]);
    await createCreditNote(D(), { invoice_id: pack.invoice_id, issue: true } as never);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM invoices WHERE id = $1`, [pack.invoice_id]))?.status).toBe("paid");
    expect(await consumeCredit(D(), c, null)).toBeNull();

    const other = await contact("Paying holder");
    const paid = await createPack(D(), { contact_id: other, sessions: 3, price_minor: 4000, tax_rate_id: null });
    await recordPackPayment(D(), paid.id, { method: "cash" });
    expect(await consumeCredit(D(), other, null)).toBe(paid.id);
  });

  it("moving a member from monthly to yearly bills a new year, less the unused month", async () => {
    const plans = await import("@/lib/memberships/plans");
    const subs = await import("@/lib/memberships/subscriptions");
    const monthly = await plans.createPlan(D(), plans.PlanInputSchema.parse({ name: "Monthly", amount_minor: 3000, currency: "USD" }));
    const yearly = await plans.createPlan(D(), plans.PlanInputSchema.parse({ name: "Yearly", amount_minor: 30_000, currency: "USD", interval: "year" }));
    const added = await subs.addMember(D(), subs.AddMemberSchema.parse({ plan_id: monthly.id, contact_id: await contact("Member"), payment: "cash" }));

    const out = await subs.changeSubscription(D(), added.subscription_id, { planSlug: yearly.slug } as never);
    expect(out.new_period).toBe(true);
    expect(out.proration_minor).toBeLessThan(-2900);
    expect(out.proration_minor).toBeGreaterThanOrEqual(-3000);
    const sub = await sqlOne<{ current_period_start: string; current_period_end: string }>(`SELECT current_period_start, current_period_end FROM customer_subscriptions WHERE id = $1`, [added.subscription_id]);
    const days = (new Date(sub!.current_period_end).getTime() - new Date(sub!.current_period_start).getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(360);
    const charge = await sqlOne<{ total_minor: string }>(`SELECT i.total_minor FROM subscription_charges c JOIN invoices i ON i.id = c.invoice_id WHERE c.subscription_id = $1 ORDER BY c.created_at DESC LIMIT 1`, [added.subscription_id]);
    expect(Number(charge!.total_minor)).toBe(30_000 + out.proration_minor);
  });

  it("a plan payment on a replaced checkout is kept on the invoice and reported", async () => {
    const { handlePlanPaymentEvent } = await import("@/lib/plans/webhook");
    const { PLAN_REF_PREFIX } = await import("@/lib/plans/checkout");
    const id = randomUUID();
    await sql(`INSERT INTO plan_invoices (id, user_id, subscription_id, kind, plan_key, amount_minor, currency, status, provider) VALUES ($1, $2, $2, 'subscribe', 'pro', 2900, 'USD', 'void', 'stripe')`, [id, D()]);
    const evt = { type: "payment.succeeded" as const, eventId: randomUUID(), providerRef: `cs_${id}`, invoiceId: id, amountMinor: 2900, currency: "USD", raw: {} };
    // The provider echoes back our reference for the invoice.
    evt.invoiceId = `${PLAN_REF_PREFIX}${id}`;
    const out = await handlePlanPaymentEvent("stripe", evt);
    expect(out).toMatchObject({ activated: false });
    const row = await sqlOne<{ status: string; unapplied_reason: string | null }>(`SELECT status, unapplied_reason FROM plan_invoices WHERE id = $1`, [id]);
    expect(row).toMatchObject({ status: "paid", unapplied_reason: "it was made on an old checkout page that had been replaced" });
  });

  it("a website enquiry is saved as new", async () => {
    const siteId = randomUUID();
    await sql(`INSERT INTO sites (id, user_id) VALUES ($1, $2)`, [siteId, D()]);
    const route = await import("@/app/api/leads/[siteId]/route");
    await api(route.POST, `/api/leads/${siteId}`, { json: { name: "Lee", email: "lee@example.test" }, params: { siteId }, expect: 200 });
    const rows = await waitForRows<{ status: string }>(`SELECT status FROM site_leads WHERE site_id = $1`, [siteId]);
    expect(rows[0].status).toBe("new");
  });

  it("unpaid orders placed before the upgrade are not cancelled by the sweep", async () => {
    const { insertOrder, getOrder } = await import("@/lib/storefront/orders");
    const { sweepAbandonedOrders } = await import("@/lib/storefront/abandoned-orders");
    const make = async () => {
      const o = await insertOrder(D(), { customer_name: "Slow", customer_email: "slow@example.test", items: [{ description: "Thing", qty: 1, unit_minor: 500, tax_rate_bp: 0 }], subtotal_minor: 500, tax_minor: 0, shipping_minor: 0, total_minor: 500, currency: "USD", tax_breakdown: [], consent_marketing: false });
      await sql(`UPDATE orders SET created_at = NOW() - INTERVAL '60 days' WHERE id = $1`, [o.id]);
      return o.id;
    };
    const old = await make();
    await sql(`UPDATE orders SET auto_expire = NULL WHERE id = $1`, [old]);
    const recent = await make();
    await sweepAbandonedOrders({ owners: 500, perOwner: 100 });
    expect((await getOrder(D(), old))?.status).toBe("pending_payment");
    expect((await getOrder(D(), recent))?.status).toBe("cancelled");
  });

  it("appointments of jobs finished earlier are marked done, and running it twice changes nothing more", async () => {
    const file = readFileSync(join(process.cwd(), "aws/phase16/money-and-upgrade.sql"), "utf8").replace(/--[^\n]*/g, "");
    const backfill = file.split(";").map((s) => s.trim()).find((s) => s.startsWith("UPDATE bookings"))!;
    const book = async (...jobs: string[]) => {
      const id = randomUUID();
      await sql(`INSERT INTO bookings (id, user_id, calendar_id, name, starts_at, ends_at) VALUES ($1, $2, 'cal', 'A', NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days')`, [id, D()]);
      for (const status of jobs) await sql(`INSERT INTO service_jobs (id, user_id, number, title, priority, status, assigned_staff_ids, checklist, parts, labour_minutes, booking_id, created_at, updated_at) VALUES ($1, $2, $1, 'Job', 'normal', $3, '[]', '[]', '[]', 0, $4, NOW(), NOW())`, [randomUUID(), D(), status, id]);
      return id;
    };
    const done = await book("completed", "cancelled");
    const open = await book("completed", "scheduled");
    const none = await book();
    await sql(backfill);
    await sql(backfill);
    const status = async (id: string) => (await sqlOne<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [id]))?.status;
    expect([await status(done), await status(open), await status(none)]).toEqual(["completed", "confirmed", "confirmed"]);
  });

  it("the public stay price includes tax and the visitor levy", async () => {
    const p = await import("@/app/api/property/properties/route");
    const u = await import("@/app/api/property/units/route");
    const property = (await api<{ property: { id: string } }>(p.POST, "/api/property/properties", { json: { name: "House" }, expect: 201 })).body.property;
    await api(u.POST, "/api/property/units", { json: { property_id: property.id, name: "Room", max_guests: 2, stays_enabled: true, nightly_minor: 10_000, weekend_minor: 10_000, stay_tax_bp: 1000, guest_levy_minor: 100 }, expect: 201 });
    const { listStayUnits } = await import("@/lib/property/public");
    const [unit] = await listStayUnits(D());
    expect(unit.nightly_with_tax_minor).toBe(11_100);
  });

  it("an event ticket refunded or cancelled credits the sale and frees the seat", async () => {
    const events = await import("@/app/api/ticketing/events/route");
    const types = await import("@/app/api/ticketing/events/[id]/ticket-types/route");
    const publish = await import("@/app/api/ticketing/events/[id]/status/route");
    const hold = await import("@/app/api/ticketing/public/[org]/[slug]/hold/route");
    const checkout = await import("@/app/api/ticketing/public/[org]/[slug]/checkout/route");
    const pay = await import("@/app/api/p/pay/[token]/route");
    const iso = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    const ev = (await api<{ event: { id: string; slug: string } }>(events.POST, "/api/ticketing/events", { json: { title: "Audit night", starts_at: iso(48), ends_at: iso(50), timezone: "Europe/London", capacity: 10, currency: "USD" }, expect: 201 })).body.event;
    const type = (await api<{ ticket_type: { id: string } }>(types.POST, "x", { json: { name: "Seat", price_minor: 1500, quantity: 10 }, params: { id: ev.id }, expect: 201 })).body.ticket_type;
    await api(publish.POST, "x", { json: { action: "publish" }, params: { id: ev.id }, expect: 200 });
    const params = { org: org.slug, slug: ev.slug };
    const buy = async (email: string) => {
      const held = (await api<{ hold_token: string }>(hold.POST, "x", { json: { lines: [{ ticket_type_id: type.id, qty: 1 }] }, params, expect: 201 })).body;
      const done = (await api<{ order: { number: string }; pay_url: string }>(checkout.POST, "x", { json: { hold_token: held.hold_token, name: "Ann", email, attendees: { [type.id]: [{ name: "Ann", email }] } }, params, expect: 201 })).body;
      const token = done.pay_url.split("/p/pay/")[1].split("?")[0];
      await api(pay.POST, "x", { json: { outcome: "success" }, params: { token }, expect: 200 });
      const order = (await sqlOne<{ id: string; invoice_id: string }>(`SELECT id, invoice_id FROM orders WHERE user_id = $1 AND number = $2`, [D(), done.order.number]))!;
      const [ticket] = await waitForRows<{ id: string }>(`SELECT id FROM event_tickets WHERE user_id = $1 AND holder_email = $2`, [D(), email]);
      return { ...order, ticketId: ticket.id };
    };
    const seats = async () => Number((await sqlOne<{ seats_taken: number }>(`SELECT seats_taken FROM ticketed_events WHERE id = $1`, [ev.id]))!.seats_taken);

    const one = await buy("one@example.test");
    const two = await buy("two@example.test");
    expect(await seats()).toBe(2);

    const { refundTicket } = await import("@/lib/ticketing/tickets");
    await refundTicket(D(), one.ticketId);
    expect((await notes(one.invoice_id)).map((n) => Number(n.total_minor))).toEqual([1500]);

    // A ticket refunded before the upgrade has no credit; the scheduled catch-up writes it, once.
    const { catchUpRefunds } = await import("@/lib/money/credit-notes");
    await sql(`DELETE FROM credit_notes WHERE invoice_id = $1`, [one.invoice_id]);
    await catchUpRefunds(500);
    await catchUpRefunds(500);
    expect((await notes(one.invoice_id)).map((n) => Number(n.total_minor))).toEqual([1500]);

    const orders = await import("@/app/api/orders/[id]/route");
    await api(orders.PATCH, "x", { method: "PATCH", json: { status: "cancelled" }, params: { id: two.id }, expect: 200 });
    expect((await notes(two.invoice_id)).map((n) => Number(n.total_minor))).toEqual([1500]);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM event_tickets WHERE id = $1`, [two.ticketId]))?.status).not.toBe("valid");
    expect(await seats()).toBe(0);
  });

  it("time logged on a legal case at the same moment is all kept, and a typing mistake is refused", async () => {
    const legal = await import("@/app/api/domains/legal/route");
    const post = (json: object, status: number) => api<{ case: { id: string }; error?: string }>(legal.POST, "/api/domains/legal", { json, expect: status });
    const { id } = (await post({ action: "create_case", case_name: "A v B", client_name: "A", case_type: "civil" }, 200)).body.case;
    await Promise.all(Array.from({ length: 10 }, (_, i) => post({ action: "log_billing", case_id: id, hours: i + 1, rate: "150", description: `Entry ${i + 1}` }, 200)));
    for (const bad of [{ hours: "abc" }, { hours: 0 }, { hours: "" }, { hours: 5000 }, { rate: -1 }, { rate: "x" }]) {
      await post({ action: "log_billing", case_id: id, hours: 1, rate: 100, ...bad }, 400);
    }
    await post({ action: "log_billing", case_id: randomUUID(), hours: 1, rate: 100 }, 404);
    const row = await sqlOne<{ billing_log: string }>(`SELECT billing_log FROM legal_cases WHERE id = $1`, [id]);
    const log = JSON.parse(row!.billing_log) as Array<{ hours: number; rate: number }>;
    expect(log.map((e) => e.hours).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(log.every((e) => e.rate === 150)).toBe(true);
  });
});
