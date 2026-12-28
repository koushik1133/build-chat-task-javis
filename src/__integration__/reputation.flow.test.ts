/**
 * Reputation and flexible payments end-to-end.
 *
 *  - deposits: rules (401/403/foreign ids), public booking → pay link → held (a liability in the ledger) → completed
 *    visit → invoice shows it as already paid; cancel cutoff, no show, hold expiry, late money, void, refund and
 *    apply races.
 *  - payment plans: consent, declined first payment agrees to nothing, concurrent workers charge once, retries →
 *    default, manual link for one instalment, early payoff, cancel, portal isolation.
 *  - cards on file: stored consent, limit enforced under a race, one no show fee per appointment, removal.
 *  - text to pay: opt outs.
 *  - reviews: idempotent sync and import, one ticket per low rating, one reply under a race, consent + cap races for
 *    requests, the same public page for everyone, private feedback once, wall.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, eventsFor, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));
vi.mock("@/lib/llm/metering", async (orig) => ({ ...(await orig<typeof import("@/lib/llm/metering")>()), meteredComplete: vi.fn(async () => "Thank you for telling us.") }));

const DAY = 86_400_000;
const HOUR = 3_600_000;

describeDb("reputation and flexible payments", () => {
  let A: TestOrg;
  let B: TestOrg;
  let contact = "";
  let typeId = "";
  let typeSlug = "";
  let calendarId = "";

  const n = async (text: string, params: unknown[]): Promise<number> => Number((await sqlOne<{ n: string }>(text, params))?.n ?? 0);
  const ledger = async (key: string): Promise<number> => {
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await sql(`UPDATE ledger_settings SET last_sweep_at = NOW() - INTERVAL '1 hour' WHERE user_id = $1`, [A.dataId]);
    const r = await sweepOrg(A.dataId);
    expect(r.errors).toBe(0);
    const row = await sqlOne<{ s: string | null }>(
      `SELECT SUM(l.debit_minor - l.credit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id WHERE e.user_id = $1 AND a.system_key = $2`,
      [A.dataId, key]
    );
    return Number(row?.s ?? 0);
  };
  const deposit = (id: string) => sqlOne<{ status: string; applied_minor: string; refunded_minor: string; forfeited_minor: string; invoice_id: string | null }>(`SELECT status, applied_minor, refunded_minor, forfeited_minor, invoice_id FROM deposits WHERE id = $1`, [id]);
  const newContact = async (name: string, extra: { email?: string | null; phone?: string | null } = {}): Promise<string> => {
    const id = crypto.randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle) VALUES ($1,$2,'general',$3,$4,$5,'[]','customer')`, [id, A.dataId, name, extra.email === undefined ? `${id.slice(0, 8)}@example.test` : extra.email, extra.phone ?? null]);
    return id;
  };
  let slot = 0;
  const book = async (startsInHours: number) => {
    const { createBooking } = await import("@/lib/calendar/booking");
    slot += 1;
    return createBooking(A.dataId, { bookingTypeId: typeId, contactId: contact, name: "Dana", email: "dana@example.test", startsAt: new Date(Date.now() + startsInHours * HOUR + slot * 2 * HOUR), source: "public", ignoreRules: true });
  };
  const depositFor = async (bookingId: string) => (await sqlOne<{ id: string }>(`SELECT id FROM deposits WHERE user_id = $1 AND source_kind = 'booking' AND source_id = $2`, [A.dataId, bookingId]))?.id ?? "";
  const pay = async (id: string) => {
    const { markDepositPaid } = await import("@/lib/payment-plans/deposits");
    return markDepositPaid(A.dataId, id, { provider: "simulated", providerRef: `sim_${id.slice(0, 12)}` });
  };
  const invoice = async (totalMinor: number, contactId = contact, send = true): Promise<string> => {
    const { createInvoice } = await import("@/lib/money/invoices");
    const inv = await createInvoice(A.dataId, { contact_id: contactId, currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: totalMinor, tax_rate_bp: 0 }], terms_days: 14 });
    if (send) await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    return inv.id;
  };
  const inv = (id: string) => sqlOne<{ status: string; paid_minor: string; reminder_count: number; due_at: string | null }>(`SELECT status, paid_minor, reminder_count, due_at FROM invoices WHERE id = $1`, [id]);

  beforeAll(async () => {
    A = await createTestOrg("repA");
    B = await createTestOrg("repB");
    setScope(A);
    contact = await newContact("Dana Whitfield", { email: "dana@example.test", phone: "+15550102030" });
    const { ensureDefaultCalendar, replaceRules } = await import("@/lib/calendar/booking");
    const cal = await ensureDefaultCalendar(A.dataId);
    calendarId = cal.id;
    await replaceRules(cal.id, [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })));
    const r = await import("@/app/api/calendar/booking-types/route");
    const t = await api<{ type: { id: string; slug: string } }>(r.POST, "/api/calendar/booking-types", { json: { name: "Consult", duration_minutes: 30, price_minor: 8000, currency: "USD", min_notice_minutes: 0, max_days_ahead: 60, calendar_id: calendarId }, expect: 201 });
    typeId = t.body.type.id;
    typeSlug = t.body.type.slug;
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(A.dataId, { enabled: true, base_currency: "USD", start_date: "2020-01-01" });
  });
  afterAll(async () => {
    await cleanupDataIds([A.dataId, B.dataId]);
  });

  /* ── deposits ─────────────────────────────────────────────────────── */

  it("rules: permissions, validation and ids of another org", async () => {
    const r = await import("@/app/api/payment-plans/rules/route");
    const good = { target_kind: "booking_type", target_id: typeId, deposit_mode: "percent", percent_bp: 2500, refundable: true, cutoff_hours: 24, hold_minutes: 60, card_on_file: true, max_charge_minor: 3000 };
    setScope(null);
    await api(r.PUT, "/api/payment-plans/rules", { method: "PUT", json: good, expect: 401 });
    setScope(A, { role: "viewer", userId: "itest-viewer" });
    await api(r.PUT, "/api/payment-plans/rules", { method: "PUT", json: good, expect: 403 });
    setScope(B);
    await api(r.PUT, "/api/payment-plans/rules", { method: "PUT", json: good, expect: 404 });
    setScope(A);
    await api(r.PUT, "/api/payment-plans/rules", { method: "PUT", json: { ...good, percent_bp: undefined }, expect: 400 });
    await api(r.PUT, "/api/payment-plans/rules", { method: "PUT", json: { ...good, extra: 1 }, expect: 400 });
    await api(r.PUT, "/api/payment-plans/rules", { method: "PUT", json: good, expect: 200 });
  });

  it("public booking asks for the deposit and the card; paying holds it as a liability", async () => {
    const r = await import("@/app/api/book/[org]/[type]/route");
    const params = { org: A.slug, type: typeSlug };
    const info = await api<{ type: { deposit: { amountMinor: number }; card: { maxMinor: number } }; slots: string[] }>(r.GET, `/api/book/${A.slug}/${typeSlug}`, { params, expect: 200 });
    expect(info.body.type.deposit.amountMinor).toBe(2000);
    expect(info.body.type.card.maxMinor).toBe(3000);
    const made = await api<{ booking: { id: string }; depositUrl: string; cardUrl: string }>(r.POST, `/api/book/${A.slug}/${typeSlug}`, { params, json: { name: "Dana", email: "dana@example.test", startsAt: info.body.slots[200] }, expect: 201 });
    expect(made.body.depositUrl).toContain("/p/deposit/");
    expect(made.body.cardUrl).toContain("/p/card/");
    const token = made.body.depositUrl.split("/").pop() as string;
    const p = await import("@/app/api/p/deposit/[token]/route");
    await api(p.GET, "/api/p/deposit/nope", { params: { token: "nope" }, expect: 404 });
    expect((await api<{ deposit: { status: string; amount_minor: number } }>(p.GET, `/api/p/deposit/${token}`, { params: { token }, expect: 200 })).body.deposit).toMatchObject({ status: "pending", amount_minor: 2000 });
    await api(p.POST, `/api/p/deposit/${token}`, { params: { token }, json: { amount_minor: 1 }, expect: 400 });
    await api(p.POST, `/api/p/deposit/${token}`, { params: { token }, json: { outcome: "failure" }, expect: 200 });
    const id = await depositFor(made.body.booking.id);
    expect((await deposit(id))?.status).toBe("pending");
    await api(p.POST, `/api/p/deposit/${token}`, { params: { token }, json: { outcome: "success" }, expect: 200 });
    await api(p.POST, `/api/p/deposit/${token}`, { params: { token }, json: { outcome: "success" }, expect: 409 });
    expect((await deposit(id))?.status).toBe("held");
    expect(await ledger("customer_deposits")).toBe(-2000);
    expect(await ledger("clearing")).toBe(2000);
    expect(await ledger("revenue")).toBe(0);
    await eventsFor(A.dataId, "deposit.paid").then((e) => expect(e.length).toBe(1));

    // Visit done → a draft invoice that shows the deposit as paid once it is sent.
    const { setBookingStatus } = await import("@/lib/calendar/booking");
    await Promise.all([setBookingStatus(A.dataId, made.body.booking.id, "completed"), setBookingStatus(A.dataId, made.body.booking.id, "completed")]);
    expect(await n(`SELECT COUNT(*) AS n FROM invoices WHERE user_id = $1`, [A.dataId])).toBe(1);
    const invoiceId = (await deposit(id))?.invoice_id as string;
    const { sendInvoice } = await import("@/lib/money/invoices");
    await sendInvoice(A.dataId, invoiceId, { to: "dana@example.test" });
    expect(Number((await inv(invoiceId))?.paid_minor)).toBe(2000);
    expect((await inv(invoiceId))?.status).toBe("partially_paid");
    const { getInvoiceById } = await import("@/lib/money/invoices");
    const { toPublicInvoice } = await import("@/lib/money/public");
    const pub = await toPublicInvoice((await getInvoiceById(invoiceId))!, A.dataId);
    expect(pub).toMatchObject({ deposit_minor: 2000, paid_minor: 2000, total_minor: 8000 });
    expect(await ledger("customer_deposits")).toBe(0);
    expect(await ledger("revenue")).toBe(-8000);
    expect(await ledger("ar")).toBe(6000);

    // Void gives the deposit back to the customer's account.
    const { voidInvoice } = await import("@/lib/money/invoices");
    await voidInvoice(A.dataId, invoiceId);
    expect(await deposit(id)).toMatchObject({ status: "held", applied_minor: "0", invoice_id: null });
    expect(await ledger("customer_deposits")).toBe(-2000);
    expect(await ledger("ar")).toBe(0);
    const { refundDeposit } = await import("@/lib/payment-plans/deposits");
    await refundDeposit(A.dataId, id, { reason: "test" });
    expect(await ledger("customer_deposits")).toBe(0);
    expect(await ledger("clearing")).toBe(0);
  });

  it("races: one payment, one application, one refund", async () => {
    const b = await book(400);
    const id = await depositFor(b.booking.id);
    const paid = await Promise.all([pay(id), pay(id), pay(id)]);
    expect(paid.filter((x) => x.first)).toHaveLength(1);
    expect(await n(`SELECT COUNT(*) AS n FROM deposit_movements WHERE deposit_id = $1 AND kind = 'received'`, [id])).toBe(1);

    const invoiceId = await invoice(1500);
    await sql(`UPDATE deposits SET invoice_id = $2 WHERE id = $1`, [id, invoiceId]);
    const { applyDepositsToInvoice, refundDeposit } = await import("@/lib/payment-plans/deposits");
    const { createPayLink } = await import("@/lib/money/invoices");
    await Promise.all([applyDepositsToInvoice(A.dataId, invoiceId), applyDepositsToInvoice(A.dataId, invoiceId), applyDepositsToInvoice(A.dataId, invoiceId)]);
    expect(await n(`SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = $1 AND provider = 'deposit'`, [invoiceId])).toBe(1);
    expect(await inv(invoiceId)).toMatchObject({ status: "paid", paid_minor: "1500" });
    await expect(createPayLink(A.dataId, invoiceId)).rejects.toThrow(/paid/);
    expect(await deposit(id)).toMatchObject({ status: "held", applied_minor: "1500" });

    const results = await Promise.allSettled([refundDeposit(A.dataId, id, { reason: "rest" }), refundDeposit(A.dataId, id, { reason: "rest" }), refundDeposit(A.dataId, id, { amountMinor: 400, reason: "part" })]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const after = await deposit(id);
    expect(Number(after?.applied_minor) + Number(after?.refunded_minor) + Number(after?.forfeited_minor)).toBeLessThanOrEqual(2000);
    expect(await n(`SELECT COALESCE(SUM(amount_minor), 0) AS n FROM deposit_movements WHERE deposit_id = $1 AND kind = 'refunded'`, [id])).toBe(Number(after?.refunded_minor));
    const { forfeitDeposit } = await import("@/lib/payment-plans/deposits");
    if (after?.status === "held") await forfeitDeposit(A.dataId, id, { reason: "rest" });
  });

  it("cancel terms: outside the cutoff refunds, inside keeps it, a no show keeps it, staff cancelling refunds", async () => {
    const { cancelBookingByToken, cancelBooking, setBookingStatus } = await import("@/lib/calendar/booking");
    const before = await ledger("customer_deposits");
    const income = await ledger("other_income");
    const early = await book(600);
    const d1 = await depositFor(early.booking.id);
    await pay(d1);
    await cancelBookingByToken(early.cancelToken);
    expect((await deposit(d1))?.status).toBe("refunded");
    slot = 0;
    const late = await book(2);
    const d2 = await depositFor(late.booking.id);
    await pay(d2);
    await cancelBookingByToken(late.cancelToken);
    expect(await deposit(d2)).toMatchObject({ status: "forfeited", forfeited_minor: "2000" });
    slot = 2;
    const noShow = await book(2);
    const d3 = await depositFor(noShow.booking.id);
    await pay(d3);
    await setBookingStatus(A.dataId, noShow.booking.id, "no_show");
    expect((await deposit(d3))?.status).toBe("forfeited");
    slot = 4;
    const staff = await book(2);
    const d4 = await depositFor(staff.booking.id);
    await pay(d4);
    await cancelBooking(A.dataId, staff.booking.id, "We are closed");
    expect((await deposit(d4))?.status).toBe("refunded");
    expect(await ledger("customer_deposits")).toBe(before);
    expect((await ledger("other_income")) - income).toBe(-4000);
    // Posting again changes nothing.
    expect((await ledger("other_income")) - income).toBe(-4000);
    slot = 20;
  });

  it("an unpaid hold frees the time; money that comes late is held and flagged", async () => {
    const { sweepDeposits } = await import("@/lib/payment-plans/deposits");
    const b = await book(700);
    const id = await depositFor(b.booking.id);
    await sweepDeposits(500, new Date(Date.now() + 2 * HOUR));
    expect((await deposit(id))?.status).toBe("expired");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [b.booking.id]))?.status).toBe("cancelled");
    const r = await pay(id);
    expect(r).toMatchObject({ first: true, late: true });
    expect((await deposit(id))?.status).toBe("held");
    expect(await n(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND subject = 'A deposit arrived late'`, [A.dataId])).toBe(1);
    const route = await import("@/app/api/payment-plans/deposits/[id]/route");
    setScope(B);
    await api(route.POST, `/api/payment-plans/deposits/${id}`, { params: { id }, json: { action: "refund", reason: "not mine" }, expect: 404 });
    setScope(A, { role: "viewer", userId: "itest-viewer" });
    await api(route.POST, `/api/payment-plans/deposits/${id}`, { params: { id }, json: { action: "refund", reason: "viewer" }, expect: 403 });
    setScope(A);
    await api(route.POST, `/api/payment-plans/deposits/${id}`, { params: { id }, json: { action: "refund" }, expect: 400 });
    await api(route.POST, `/api/payment-plans/deposits/${id}`, { params: { id }, json: { action: "refund", reason: "Booking was released" }, expect: 200 });
    expect((await deposit(id))?.status).toBe("refunded");
  });

  it("quote: accepted with a deposit, the paid deposit sits on the invoice it belongs to", async () => {
    const { saveRule } = await import("@/lib/payment-plans/rules");
    const productId = crypto.randomUUID();
    await sql(`INSERT INTO products (id, user_id, name, kind, unit_price_minor, currency) VALUES ($1,$2,'Survey','service',10000,'USD')`, [productId, A.dataId]);
    await saveRule(A.dataId, { target_kind: "service", target_id: productId, deposit_mode: "percent", percent_bp: 5000, refundable: false, cutoff_hours: 0, hold_minutes: 60, card_on_file: false });
    const { quoteTerms, deleteRule } = await import("@/lib/payment-plans/rules");
    const items = [{ description: "Survey", qty: 2, unit_minor: 10000, tax_rate_bp: 0, product_id: productId }, { description: "Other", qty: 1, unit_minor: 3000, tax_rate_bp: 0 }];
    expect(await quoteTerms(A.dataId, { id: "q", currency: "USD", total_minor: 23000, items })).toMatchObject({ amount_minor: 10000, refundable: false });
    const { createQuote, getQuote } = await import("@/lib/money/quotes");
    const q = await createQuote(A.dataId, { contact_id: contact, currency: "USD", items });
    await saveRule(A.dataId, { target_kind: "quote", target_id: q.id, deposit_mode: "fixed", amount_minor: 4000, refundable: true, cutoff_hours: 0, hold_minutes: 60, card_on_file: false });
    const { createInvoiceFromQuote, sendInvoice } = await import("@/lib/money/invoices");
    const i = await createInvoiceFromQuote(A.dataId, q.id);
    const { requestQuoteDeposit } = await import("@/lib/payment-plans/hooks");
    const url = await requestQuoteDeposit(A.dataId, (await getQuote(A.dataId, q.id))!, i.id, "dana@example.test");
    expect(url).toContain("/p/deposit/");
    expect(await requestQuoteDeposit(A.dataId, (await getQuote(A.dataId, q.id))!, i.id, "dana@example.test")).toBeNull();
    const d = await sqlOne<{ id: string; amount_minor: string }>(`SELECT id, amount_minor FROM deposits WHERE user_id = $1 AND source_kind = 'quote' AND source_id = $2`, [A.dataId, q.id]);
    expect(Number(d?.amount_minor)).toBe(4000);
    await pay(d!.id);
    expect((await deposit(d!.id))?.status).toBe("held");
    await sendInvoice(A.dataId, i.id);
    expect(Number((await inv(i.id))?.paid_minor)).toBe(4000);
    expect((await deposit(d!.id))?.status).toBe("applied");
    expect(await deleteRule(A.dataId, "service", productId)).toBe(true);
  });

  /* ── payment plans ────────────────────────────────────────────────── */

  it("plan: created once per invoice, agreed with consent, a declined first payment agrees to nothing", async () => {
    const invoiceId = await invoice(10_000);
    const route = await import("@/app/api/payment-plans/route");
    const body = { invoice_id: invoiceId, count: 3, interval: "month" };
    setScope(B);
    await api(route.POST, "/api/payment-plans", { json: body, expect: 404 });
    setScope(A, { role: "viewer", userId: "itest-viewer" });
    await api(route.POST, "/api/payment-plans", { json: body, expect: 403 });
    setScope(A);
    await api(route.POST, "/api/payment-plans", { json: { ...body, total_minor: 1 }, expect: 400 });
    const made = await Promise.all([api<{ url?: string }>(route.POST, "/api/payment-plans", { json: body, expect: [201, 409] }), api<{ url?: string }>(route.POST, "/api/payment-plans", { json: body, expect: [201, 409] })]);
    expect(made.map((m) => m.status).sort()).toEqual([201, 409]);
    const token = (made.find((m) => m.status === 201)!.body.url as string).split("/").pop() as string;
    const p = await import("@/app/api/p/instalments/[token]/route");
    const view = await api<{ plan: { instalments: Array<{ amount_minor: number }>; consent_text: string; status: string } }>(p.GET, `/api/p/instalments/${token}`, { params: { token }, query: { lang: "es" }, expect: 200 });
    expect(view.body.plan.instalments.map((i) => i.amount_minor)).toEqual([3334, 3333, 3333]);
    expect(view.body.plan.consent_text).toContain("Acepto pagar");
    await api(p.POST, `/api/p/instalments/${token}`, { params: { token }, json: { action: "accept", autopay: true }, expect: 400 });
    await api(p.POST, `/api/p/instalments/${token}`, { params: { token }, json: { action: "accept", consent: false, autopay: true }, expect: 400 });
    await api(p.POST, `/api/p/instalments/${token}`, { params: { token }, json: { action: "accept", consent: true, autopay: true, simulate: "decline" }, expect: 402 });
    const planRow = await sqlOne<{ id: string; status: string; consent_text: string | null; method_id: string | null }>(`SELECT id, status, consent_text, method_id FROM payment_plans WHERE invoice_id = $1`, [invoiceId]);
    expect(planRow).toMatchObject({ status: "proposed", consent_text: null, method_id: null });
    expect(await n(`SELECT COUNT(*) AS n FROM saved_payment_methods WHERE user_id = $1 AND purpose = 'payment_plan' AND status = 'active'`, [A.dataId])).toBe(0);
    expect(Number((await inv(invoiceId))?.paid_minor)).toBe(0);

    const ok = await Promise.all([1, 2].map(() => api<{ plan: { status: string } }>(p.POST, `/api/p/instalments/${token}`, { params: { token }, json: { action: "accept", consent: true, autopay: true, lang: "es", simulate: "ok" }, expect: [200, 409] })));
    expect(ok.filter((o) => o.status === 200)).toHaveLength(1);
    const after = await sqlOne<{ status: string; consent_text: string; consent_at: string; autopay: boolean }>(`SELECT status, consent_text, consent_at, autopay FROM payment_plans WHERE id = $1`, [planRow!.id]);
    expect(after?.status).toBe("active");
    expect(after?.consent_text).toContain("Acepto pagar");
    expect(await inv(invoiceId)).toMatchObject({ status: "partially_paid", paid_minor: "3334", reminder_count: 99 });

    // Reminder three days before, then one charge on the day however many workers run.
    const { runDuePlans } = await import("@/lib/payment-plans/plans");
    const due2 = new Date((await sqlOne<{ due_at: string }>(`SELECT due_at FROM payment_plan_instalments WHERE plan_id = $1 AND seq = 2`, [planRow!.id]))!.due_at);
    await runDuePlans(500, new Date(due2.getTime() - 2 * DAY));
    expect(await n(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND data LIKE '%payment_plan_reminder%' AND data LIKE $2`, [A.dataId, `%${planRow!.id}%`])).toBe(1);
    const at = new Date(due2.getTime() + HOUR);
    await Promise.all([runDuePlans(500, at), runDuePlans(500, at), runDuePlans(500, at)]);
    await runDuePlans(500, at);
    expect(Number((await inv(invoiceId))?.paid_minor)).toBe(6667);
    expect(await n(`SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded'`, [invoiceId])).toBe(2);

    // Interrupted after the provider answered: the same key is repeated and nothing is charged twice.
    const third = await sqlOne<{ id: string; due_at: string }>(`SELECT id, due_at FROM payment_plan_instalments WHERE plan_id = $1 AND seq = 3`, [planRow!.id]);
    await sql(`UPDATE payment_plan_instalments SET status = 'processing', charge_minor = 3333 WHERE id = $1`, [third!.id]);
    const { recordPayment } = await import("@/lib/money/invoices");
    await recordPayment({ invoiceId, provider: "simulated", providerRef: `simch_${`${third!.id}:0`.slice(0, 24)}`, amountMinor: 3333, currency: "USD" });
    await runDuePlans(500, new Date(new Date(third!.due_at).getTime() + HOUR));
    expect(await inv(invoiceId)).toMatchObject({ status: "paid", paid_minor: "10000" });
    expect((await sqlOne<{ status: string }>(`SELECT status FROM payment_plans WHERE id = $1`, [planRow!.id]))?.status).toBe("completed");
    expect(await n(`SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded'`, [invoiceId])).toBe(3);
    // The card was only for this plan.
    expect(await n(`SELECT COUNT(*) AS n FROM saved_payment_methods WHERE user_id = $1 AND purpose = 'payment_plan' AND payment_ref IS NOT NULL`, [A.dataId])).toBe(0);
  });

  it("plan: declines are retried on schedule, then handed back to ordinary reminders; a payment revives it", async () => {
    const { acceptPlan, createPlan, getPlan, runDuePlans } = await import("@/lib/payment-plans/plans");
    const invoiceId = await invoice(6000);
    const { plan } = await createPlan(A.dataId, { invoice_id: invoiceId, count: 2, interval: "week", notify: false }, "u");
    await acceptPlan(A.dataId, plan.id, { autopay: true, simulate: "ok" });
    await sql(`UPDATE saved_payment_methods SET payment_ref = 'simpm_decline_x' WHERE id = (SELECT method_id FROM payment_plans WHERE id = $1)`, [plan.id]);
    const due = new Date((await getPlan(A.dataId, plan.id))!.instalments[1].due_at);
    let t = new Date(due.getTime() + HOUR);
    for (const expected of ["past_due", "past_due", "past_due", "defaulted"]) {
      await runDuePlans(500, t);
      const p = (await getPlan(A.dataId, plan.id))!;
      expect(p.status).toBe(expected);
      if (p.next_action_at) t = new Date(new Date(p.next_action_at).getTime() + 1000);
    }
    expect(Number((await inv(invoiceId))?.reminder_count)).toBe(0);
    expect((await getPlan(A.dataId, plan.id))!.instalments[1].attempts).toBe(4);
    expect((await eventsFor(A.dataId, "payment_plan.instalment_failed")).length).toBe(4);
    const { createPayLink } = await import("@/lib/money/invoices");
    const link = await createPayLink(A.dataId, invoiceId);
    const payRoute = await import("@/app/api/p/pay/[token]/route");
    await api(payRoute.POST, `/api/p/pay/${link.token}`, { json: { outcome: "success" }, params: { token: link.token }, expect: 200 });
    expect((await getPlan(A.dataId, plan.id))?.status).toBe("completed");
  });

  it("plan without a saved card: the link collects exactly one instalment", async () => {
    const { acceptPlan, createPlan, getPlan } = await import("@/lib/payment-plans/plans");
    const invoiceId = await invoice(9000);
    const { plan } = await createPlan(A.dataId, { invoice_id: invoiceId, count: 3, interval: "month", notify: false }, "u");
    const r = await acceptPlan(A.dataId, plan.id, { autopay: false });
    const token = (r.pay_url as string).split("/").pop() as string;
    const payRoute = await import("@/app/api/p/pay/[token]/route");
    expect((await api<{ outstanding_minor: number }>(payRoute.GET, `/api/p/pay/${token}`, { params: { token }, expect: 200 })).body.outstanding_minor).toBe(3000);
    await api(payRoute.POST, `/api/p/pay/${token}`, { json: { outcome: "success" }, params: { token }, expect: 200 });
    const p = (await getPlan(A.dataId, plan.id))!;
    expect(p.instalments.map((i) => i.status)).toEqual(["paid", "scheduled", "scheduled"]);
    expect(p.paid_minor).toBe(3000);

    // Cancel: what was paid stays, ordinary terms are back, a new plan can be made.
    const route = await import("@/app/api/payment-plans/[id]/route");
    await api(route.POST, `/api/payment-plans/${plan.id}`, { params: { id: plan.id }, json: { action: "cancel", reason: "asked" }, expect: 200 });
    expect((await getPlan(A.dataId, plan.id))?.status).toBe("cancelled");
    expect(Number((await inv(invoiceId))?.paid_minor)).toBe(3000);
    await createPlan(A.dataId, { invoice_id: invoiceId, count: 2, interval: "week", notify: false }, "u");
  });

  it("early payoff charges the rest once, and the portal only shows and touches its own customer", async () => {
    const { acceptPlan, createPlan, getPlan, payOffPlan } = await import("@/lib/payment-plans/plans");
    const other = await newContact("Other Person");
    const invoiceId = await invoice(8000);
    const { plan } = await createPlan(A.dataId, { invoice_id: invoiceId, count: 4, interval: "month", notify: false }, "u");
    await acceptPlan(A.dataId, plan.id, { autopay: true, simulate: "ok" });
    const { issueShareToken } = await import("@/lib/share-tokens");
    const mine = (await issueShareToken(A.dataId, "portal", contact, 1)).token;
    const theirs = (await issueShareToken(A.dataId, "portal", other, 1)).token;
    const route = await import("@/app/api/p/portal/[token]/payments/route");
    const seen = await api<{ plans: Array<{ id: string }> }>(route.GET, "/x", { params: { token: mine }, expect: 200 });
    expect(seen.body.plans.some((x) => x.id === plan.id)).toBe(true);
    expect((await api<{ plans: unknown[]; deposits: unknown[]; cards: unknown[] }>(route.GET, "/x", { params: { token: theirs }, expect: 200 })).body).toMatchObject({ plans: [], deposits: [], cards: [] });
    await api(route.POST, "/x", { params: { token: theirs }, json: { action: "pay_off", id: plan.id }, expect: 404 });
    const out = await Promise.allSettled([payOffPlan(A.dataId, plan.id), payOffPlan(A.dataId, plan.id), api(route.POST, "/x", { params: { token: mine }, json: { action: "pay_off", id: plan.id }, expect: [200, 409] })]);
    expect(out.some((o) => o.status === "fulfilled")).toBe(true);
    expect(await inv(invoiceId)).toMatchObject({ status: "paid", paid_minor: "8000" });
    expect(await n(`SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded'`, [invoiceId])).toBe(2);
    expect((await getPlan(A.dataId, plan.id))?.status).toBe("completed");
  });

  /* ── cards on file ────────────────────────────────────────────────── */

  it("card on file: consent stored, limit and once-per-visit enforced under races, removal", async () => {
    const b = await book(900);
    const other = await book(950);
    const row = await sqlOne<{ id: string }>(`SELECT id FROM saved_payment_methods WHERE user_id = $1 AND booking_id = $2`, [A.dataId, b.booking.id]);
    const id = row!.id;
    const { chargeCard } = await import("@/lib/payment-plans/cards");
    await expect(chargeCard(A.dataId, { methodId: id, kind: "no_show", amountMinor: 100, reason: "missed", actor: "u" })).rejects.toThrow(/on file/);
    const { issueShareToken } = await import("@/lib/share-tokens");
    const token = (await issueShareToken(A.dataId, "card_request", id, 1)).token;
    const p = await import("@/app/api/p/card/[token]/route");
    await api(p.POST, "/x", { params: { token }, json: { action: "save" }, expect: 400 });
    await api(p.POST, "/x", { params: { token }, json: { action: "save", consent: true, consent_text: "mine" }, expect: 400 });
    await api(p.POST, "/x", { params: { token }, json: { action: "save", consent: true, simulate: "ok" }, expect: 200 });
    await api(p.POST, "/x", { params: { token }, json: { action: "save", consent: true, simulate: "ok" }, expect: 409 });
    const saved = await sqlOne<{ consent_text: string; consent_at: string; status: string }>(`SELECT consent_text, consent_at, status FROM saved_payment_methods WHERE id = $1`, [id]);
    expect(saved?.status).toBe("active");
    expect(saved?.consent_text).toContain("$30.00");

    const route = await import("@/app/api/payment-plans/cards/[id]/route");
    const charge = (json: Record<string, unknown>, expectStatus: number | number[]) => api<{ charge?: { status: string; invoice_id: string }; error?: string }>(route.POST, "/x", { params: { id }, json, expect: expectStatus });
    setScope(B);
    await charge({ action: "charge", kind: "no_show", amount_minor: 1000, reason: "missed visit" }, 404);
    setScope(A, { role: "viewer", userId: "itest-viewer" });
    await charge({ action: "charge", kind: "no_show", amount_minor: 1000, reason: "missed visit" }, 403);
    setScope(A);
    await charge({ action: "charge", kind: "no_show", amount_minor: 1000 }, 400);
    expect((await charge({ action: "charge", kind: "no_show", amount_minor: 3001, reason: "missed visit" }, 409)).body.error).toBe("over_limit");
    const fees = await Promise.all([1, 2, 3].map(() => charge({ action: "charge", kind: "no_show", amount_minor: 1000, reason: "missed visit" }, [201, 409])));
    expect(fees.filter((f) => f.status === 201)).toHaveLength(1);
    const invoiceId = fees.find((f) => f.status === 201)!.body.charge!.invoice_id;
    expect(await inv(invoiceId)).toMatchObject({ status: "paid", paid_minor: "1000" });
    // 2000 left: two of three concurrent 900 charges at most.
    const more = await Promise.all([1, 2, 3].map((k) => charge({ action: "charge", kind: "other", amount_minor: 900, reason: `agreed fee ${k}`, request_key: `race-key-${k}` }, [201, 409])));
    expect(more.filter((f) => f.status === 201)).toHaveLength(2);
    expect(await n(`SELECT charged_minor AS n FROM saved_payment_methods WHERE id = $1`, [id])).toBe(2800);
    // A repeat of the same request is the same charge.
    const winner = more.findIndex((f) => f.status === 201) + 1;
    const repeat = await charge({ action: "charge", kind: "other", amount_minor: 900, reason: `agreed fee ${winner}`, request_key: `race-key-${winner}` }, 201);
    expect(repeat.body.charge?.status).toBe("succeeded");
    expect(await n(`SELECT charged_minor AS n FROM saved_payment_methods WHERE id = $1`, [id])).toBe(2800);
    // The same key with another amount is refused, not answered with the first charge as if it were this one.
    expect((await charge({ action: "charge", kind: "other", amount_minor: 100, reason: "agreed fee", request_key: `race-key-${winner}` }, 409)).body.error).toBe("request_reused");
    expect(await n(`SELECT charged_minor AS n FROM saved_payment_methods WHERE id = $1`, [id])).toBe(2800);
    // Two tabs or two devices, each with its own key, send the same fee at once: it goes through once, and the others
    // are told which charge already took it.
    const tabs = await Promise.all([1, 2, 3].map((k) => charge({ action: "charge", kind: "other", amount_minor: 50, reason: "Lost key", request_key: `tab-key-${k}` }, [201, 409])));
    expect(tabs.filter((f) => f.status === 201)).toHaveLength(1);
    const firstId = (tabs.find((f) => f.status === 201)!.body.charge as unknown as { id: string }).id;
    for (const refused of tabs.filter((f) => f.status === 409)) expect(refused.body).toMatchObject({ error: "repeat_charge", previous: { id: firstId, amount_minor: 50 } });
    expect(await n(`SELECT charged_minor AS n FROM saved_payment_methods WHERE id = $1`, [id])).toBe(2850);
    // Other spacing and capitals are still the same reason.
    expect((await charge({ action: "charge", kind: "other", amount_minor: 50, reason: "  lost   KEY ", request_key: "tab-key-4" }, 409)).body.error).toBe("repeat_charge");
    // Saying yes charges it again; two saying yes to the same question at once still charge it once.
    const yes = await Promise.all([5, 6].map((k) => charge({ action: "charge", kind: "other", amount_minor: 50, reason: "Lost key", request_key: `tab-key-${k}`, confirm_repeat_of: firstId }, [201, 409])));
    expect(yes.map((f) => f.status).sort()).toEqual([201, 409]);
    expect(await n(`SELECT charged_minor AS n FROM saved_payment_methods WHERE id = $1`, [id])).toBe(2900);
    expect((await sql(`SELECT id FROM audit_log WHERE user_id = $1 AND action = 'card.charge'`, [A.dataId])).length).toBeGreaterThanOrEqual(3);

    // A declined card gives the amount back and leaves no money record.
    const oid = (await sqlOne<{ id: string }>(`SELECT id FROM saved_payment_methods WHERE user_id = $1 AND booking_id = $2`, [A.dataId, other.booking.id]))!.id;
    const { saveRequestedCard, resumeCardCharges } = await import("@/lib/payment-plans/cards");
    await saveRequestedCard(A.dataId, oid, { simulate: "decline" });
    const declined = await chargeCard(A.dataId, { methodId: oid, kind: "no_show", amountMinor: 500, reason: "missed", actor: "u" });
    expect(declined.status).toBe("failed");
    expect(await n(`SELECT charged_minor AS n FROM saved_payment_methods WHERE id = $1`, [oid])).toBe(0);
    expect((await inv(declined.invoice_id as string))?.status).toBe("void");
    expect((await resumeCardCharges(10, new Date(Date.now() + DAY))).resumed).toBe(0);

    // The customer removes the card in the portal; it can never be charged again.
    const portal = await import("@/app/api/p/portal/[token]/payments/route");
    const mine = (await issueShareToken(A.dataId, "portal", contact, 1)).token;
    await api(portal.POST, "/x", { params: { token: mine }, json: { action: "remove_card", id }, expect: 200 });
    expect(await sqlOne(`SELECT status, payment_ref FROM saved_payment_methods WHERE id = $1`, [id])).toMatchObject({ status: "removed", payment_ref: null });
    await charge({ action: "charge", kind: "other", amount_minor: 100, reason: "too late" }, 409);

    // Simulated cards are refused in production.
    vi.stubEnv("NODE_ENV", "production");
    await expect(chargeCard(A.dataId, { methodId: oid, kind: "no_show", amountMinor: 500, reason: "missed", actor: "u" })).rejects.toThrow(/Simulated/);
    vi.unstubAllEnvs();
  });

  it("text to pay: sends the link, refuses opt outs", async () => {
    const invoiceId = await invoice(2500);
    const route = await import("@/app/api/invoices/[id]/text-pay/route");
    setScope(B);
    await api(route.POST, "/x", { method: "POST", params: { id: invoiceId }, expect: 404 });
    setScope(A);
    await api(route.POST, "/x", { method: "POST", params: { id: invoiceId }, expect: 200 });
    const sms = await sqlOne<{ body: string; recipient: string }>(`SELECT body, recipient FROM notification_outbox WHERE user_id = $1 AND channel = 'sms' AND data LIKE '%invoice_text_to_pay%'`, [A.dataId]);
    expect(sms?.body).toContain("/p/pay/");
    expect(sms?.recipient).toBe("+15550102030");
    await sql(`INSERT INTO contact_optouts (id, user_id, phone, channel) VALUES ($1,$2,'+1 (555) 010-2030','sms')`, [crypto.randomUUID(), A.dataId]);
    expect((await api<{ error: string }>(route.POST, "/x", { method: "POST", params: { id: invoiceId }, expect: 409 })).body.error).toBe("opted_out");
    const noPhone = await newContact("No Phone");
    const i2 = await invoice(100, noPhone);
    await api(route.POST, "/x", { method: "POST", params: { id: i2 }, expect: 400 });
  });

  /* ── reviews ──────────────────────────────────────────────────────── */

  it("reviews: sync and import are idempotent, a low rating opens one ticket", async () => {
    const { connectSimulated, syncSource } = await import("@/lib/reputation/sources");
    const s = await connectSimulated(A.dataId);
    const two = await Promise.all([syncSource(A.dataId, s.id), syncSource(A.dataId, s.id)]);
    expect(two[0].created + two[1].created).toBe(4);
    expect((await syncSource(A.dataId, s.id)).created).toBe(0);
    expect(await n(`SELECT COUNT(*) AS n FROM tickets WHERE user_id = $1 AND subject LIKE 'Low review%'`, [A.dataId])).toBe(1);
    const { alertIfLow } = await import("@/lib/reputation/reviews");
    const low = await sqlOne<{ id: string }>(`SELECT id FROM reputation_reviews WHERE user_id = $1 AND rating = 2`, [A.dataId]);
    await sql(`UPDATE reputation_reviews SET alert_state = NULL WHERE id = $1`, [low!.id]);
    await Promise.all([alertIfLow(A.dataId, low!.id), alertIfLow(A.dataId, low!.id), alertIfLow(A.dataId, low!.id)]);
    expect(await n(`SELECT COUNT(*) AS n FROM tickets WHERE user_id = $1 AND subject LIKE 'Low review%'`, [A.dataId])).toBe(2);

    const route = await import("@/app/api/reputation/import/route");
    const csv = `Date,Reviewer,Stars,Comment\n2026-01-05,Ana B,5,"Great, really"\n2026-01-06,Ben,9,x\n2026-01-07,Cy,4/5,`;
    setScope(A, { role: "viewer", userId: "itest-viewer" });
    await api(route.POST, "/x", { json: { csv }, expect: 403 });
    setScope(A);
    expect((await api<{ result: { created: number; errors: unknown[] } }>(route.POST, "/x", { json: { csv, dry_run: true }, expect: 200 })).body.result).toMatchObject({ created: 0 });
    expect((await api<{ result: { created: number; errors: unknown[] } }>(route.POST, "/x", { json: { csv }, expect: 200 })).body.result).toMatchObject({ created: 2, duplicates: 0 });
    expect((await api<{ result: { created: number } }>(route.POST, "/x", { json: { csv }, expect: 200 })).body.result).toMatchObject({ created: 0, duplicates: 2 });
    const sum = await import("@/app/api/reputation/summary/route");
    const out = await api<{ summary: { total: number; trend: unknown[] } }>(sum.GET, "/x", { expect: 200 });
    expect(out.body.summary.total).toBe(6);
    expect(out.body.summary.trend).toHaveLength(12);
  });

  it("replies: drafts publish nothing, approval posts exactly once and needs edit rights", async () => {
    const route = await import("@/app/api/reputation/reviews/[id]/route");
    const id = (await sqlOne<{ id: string }>(`SELECT id FROM reputation_reviews WHERE user_id = $1 AND rating = 4 AND source_kind = 'simulated'`, [A.dataId]))!.id;
    const call = (json: Record<string, unknown>, expectStatus: number | number[]) => api<{ review: { reply_status: string; reply_draft: string | null; reply_text: string | null; reply_by_ai: boolean } }>(route.POST, "/x", { params: { id }, json, expect: expectStatus });
    setScope(B);
    await call({ action: "draft" }, 404);
    setScope(A, { role: "viewer", userId: "itest-viewer" });
    await call({ action: "approve", text: "Hello there" }, 403);
    setScope(A);
    const draft = await call({ action: "draft" }, 200);
    expect(draft.body.review).toMatchObject({ reply_status: "draft", reply_text: null, reply_by_ai: true });
    const { meteredComplete } = await import("@/lib/llm/metering");
    const messages = vi.mocked(meteredComplete).mock.calls[0][2] as Array<{ role: string; content: string }>;
    expect(messages[1].content).toContain("<<<UNTRUSTED:review_text:");
    const { getTool } = await import("@/lib/agents/registry");
    await import("@/lib/agents/tools/reputation");
    expect(getTool("reputation.draft_reply")?.scope).toBe("read");
    const posts = await Promise.all([1, 2, 3].map(() => call({ action: "approve", text: "Thank you, Marcus." }, [200, 409])));
    expect(posts.filter((p) => p.status === 200)).toHaveLength(1);
    expect((await eventsFor(A.dataId, "review.reply_posted")).length).toBe(1);
    expect(await sqlOne(`SELECT reply_status, reply_text, reply_approved_by FROM reputation_reviews WHERE id = $1`, [id])).toMatchObject({ reply_status: "posted", reply_text: "Thank you, Marcus.", reply_approved_by: A.userId });
  });

  it("requests: consent, one per customer per cap period under a race, the same page for everyone", async () => {
    const { createCampaign, dispatchDueRequests, processReviewRequests, scheduleRequest, getCampaign } = await import("@/lib/reputation/campaigns");
    const base = { name: "After work", trigger_event: "invoice.paid" as const, channel: "email" as const, delay_hours: 0, frequency_cap_days: 90, active: true };
    await expect(createCampaign(A.dataId, base)).rejects.toThrow(/public review link/);
    const settings = await import("@/app/api/reputation/settings/route");
    await api(settings.PUT, "/x", { method: "PUT", json: { public_review_url: "http://insecure.test" }, expect: 400 });
    await api(settings.PUT, "/x", { method: "PUT", json: { public_review_url: "https://reviews.example.test/us" }, expect: 200 });
    const c1 = await createCampaign(A.dataId, base);
    const c2 = await createCampaign(A.dataId, { ...base, name: "Second" });
    const happy = await newContact("Happy One");
    const unhappy = await newContact("Unhappy One");
    const silent = await newContact("No Consent");
    const { recordConsent } = await import("@/lib/privacy/consent");
    for (const id of [happy, unhappy]) await recordConsent(A.dataId, { kind: "contact", id }, "marketing_email", "granted", "manual", {});
    const now = new Date();
    const full = async (id: string) => ({ ...(await getCampaign(A.dataId, id))!, user_id: A.dataId });
    const jobs: Array<[string, string]> = [[happy, "e1"], [happy, "e2"], [unhappy, "e3"], [silent, "e4"]];
    for (const [cid, e] of jobs) {
      expect(await scheduleRequest(await full(c1.id), { kind: "invoice", id: e, contactId: cid }, now)).toBe(true);
      expect(await scheduleRequest(await full(c1.id), { kind: "invoice", id: e, contactId: cid }, now)).toBe(false);
      await scheduleRequest(await full(c2.id), { kind: "invoice", id: e, contactId: cid }, now);
    }
    const later = new Date(now.getTime() + 1000);
    await Promise.all([dispatchDueRequests(500, later), dispatchDueRequests(500, later), dispatchDueRequests(500, later)]);
    const sent = await sql<{ contact_id: string; id: string }>(`SELECT contact_id, id FROM review_requests WHERE user_id = $1 AND status = 'sent'`, [A.dataId]);
    expect(sent.map((s) => s.contact_id).sort()).toEqual([happy, unhappy].sort());
    expect(await n(`SELECT COUNT(*) AS n FROM review_requests WHERE user_id = $1 AND contact_id = $2 AND skip_reason = 'no_consent'`, [A.dataId, silent])).toBe(2);
    expect(await n(`SELECT COUNT(*) AS n FROM review_requests WHERE user_id = $1 AND contact_id = $2 AND skip_reason = 'frequency_cap'`, [A.dataId, happy])).toBe(3);
    expect(await n(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND data LIKE '%review_request%'`, [A.dataId])).toBe(2);

    const { issueShareToken } = await import("@/lib/share-tokens");
    const p = await import("@/app/api/p/review/[token]/route");
    const pages: unknown[] = [];
    for (const s of sent) {
      const token = (await issueShareToken(A.dataId, "review", s.id, 1)).token;
      await api(p.POST, "/x", { params: { token }, json: { action: "feedback", message: "The visit was late and nobody called." }, expect: 200 });
      await api(p.POST, "/x", { params: { token }, json: { action: "feedback", message: "again" }, expect: 200 });
      await api(p.POST, "/x", { params: { token }, json: { action: "feedback", message: "x", rating: 1 }, expect: 400 });
      pages.push((await api<{ page: unknown }>(p.GET, "/x", { params: { token }, expect: 200 })).body.page);
    }
    // Private complaints never take the public link away.
    expect(pages[0]).toMatchObject({ public_url: "https://reviews.example.test/us", feedback_sent: true });
    expect(pages[1]).toEqual(pages[0]);
    expect(await n(`SELECT COUNT(*) AS n FROM review_feedback WHERE user_id = $1`, [A.dataId])).toBe(2);
    await api(p.GET, "/x", { params: { token: "nope" }, expect: 404 });

    // Events feed the queue: a paid invoice schedules one request per campaign.
    await processReviewRequests(1000);
    const invoiceId = await invoice(700, unhappy);
    const { recordPayment } = await import("@/lib/money/invoices");
    await recordPayment({ invoiceId, provider: "cash", providerRef: null, amountMinor: 700, currency: "USD" });
    await vi.waitFor(async () => expect((await eventsFor(A.dataId, "invoice.paid")).some((e) => (e as { entity_id?: string }).entity_id === invoiceId)).toBe(true), { timeout: 4000 });
    await processReviewRequests(1000, new Date(Date.now() + 60_000));
    expect(await n(`SELECT COUNT(*) AS n FROM review_requests WHERE user_id = $1 AND entity_id = $2`, [A.dataId, invoiceId])).toBe(2);
  });

  it("wall: picked reviews, the average of all of them, never sample reviews", async () => {
    const { publicWall } = await import("@/lib/reputation/reviews");
    await sql(`UPDATE reputation_reviews SET show_on_wall = TRUE WHERE user_id = $1 AND rating >= 5`, [A.dataId]);
    const wall = await publicWall(A.dataId);
    expect(wall?.items).toHaveLength(1);
    expect(wall?.items[0]).toMatchObject({ author_name: "Ana B.", rating: 5 });
    expect(wall).toMatchObject({ count: 2, average: 4.5 });
    const route = await import("@/app/api/public/testimonials/[org]/route");
    const res = await api<{ reviews: { count: number } }>(route.GET, "/x", { params: { org: A.slug }, expect: 200 });
    expect(res.body.reviews.count).toBe(2);
    expect(await publicWall(B.dataId)).toMatchObject({ items: [], count: 0 });
  });

  it("public API lists reviews, deposits and plans for its own org only", async () => {
    const { createApiKey } = await import("@/lib/api-keys");
    const keyOf = async (org: TestOrg, scopes: string[]) => (await createApiKey(org.dataId, "t", scopes)).key;
    const reviews = await import("@/app/api/v1/reviews/route");
    const deposits = await import("@/app/api/v1/deposits/route");
    const plans = await import("@/app/api/v1/payment-plans/route");
    const one = await import("@/app/api/v1/payment-plans/[id]/route");
    await api(reviews.GET, "/api/v1/reviews", { expect: 401 });
    const a = await keyOf(A, ["read:crm", "read:billing"]);
    const crm = await keyOf(A, ["read:crm"]);
    const b = await keyOf(B, ["read:crm", "read:billing"]);
    const h = (k: string) => ({ headers: { authorization: `Bearer ${k}` } });
    expect((await api<{ data: unknown[] }>(reviews.GET, "/api/v1/reviews?limit=2", { ...h(a), expect: 200 })).body.data).toHaveLength(2);
    await api(deposits.GET, "/api/v1/deposits", { ...h(crm), expect: 403 });
    expect((await api<{ data: unknown[] }>(deposits.GET, "/api/v1/deposits", { ...h(a), expect: 200 })).body.data.length).toBeGreaterThan(3);
    const list = await api<{ data: Array<{ id: string; instalments: unknown[] }> }>(plans.GET, "/api/v1/payment-plans?status=completed", { ...h(a), expect: 200 });
    expect(list.body.data[0].instalments.length).toBeGreaterThan(1);
    await api(one.GET, "/x", { ...h(b), params: { id: list.body.data[0].id }, expect: 404 });
    expect((await api<{ data: unknown[] }>(plans.GET, "/api/v1/payment-plans", { ...h(b), expect: 200 })).body.data).toEqual([]);
  });
});
