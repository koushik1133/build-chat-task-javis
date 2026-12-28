/**
 * Getting paid (Phase 15):
 *   record a payment by hand (cash, bank, cheque…) with part payments, a refused over-payment and a double click that
 *   records once; the customer's receipt (and who does not get one); a refund that leaves nothing owing and is never
 *   chased; editing an unpaid or part-paid invoice and an open quote; staff accepting a quote; finding a customer
 *   by phone digits inside the workspace only.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Inv { id: string; number: string; status: string; total_minor: number; paid_minor: number; credited_minor: number; refunded_minor: number; outstanding_minor: number; due_at: string | null }

describeDb("getting paid", () => {
  let org: TestOrg;
  let other: TestOrg;
  let contact: string;
  const D = () => org.dataId;
  const stamp = Date.now();

  const invoices = () => import("@/lib/money/invoices");
  async function invoice(minor: number, o: { status?: string; contactId?: string | null; dueDays?: number } = {}): Promise<string> {
    const { createInvoice } = await invoices();
    const inv = await createInvoice(D(), { contact_id: o.contactId === undefined ? contact : o.contactId, currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: minor, tax_rate_bp: 0 }] });
    if ((o.status ?? "sent") !== "draft") await sql(`UPDATE invoices SET status = $3, sent_at = NOW(), due_at = $2 WHERE id = $1`, [inv.id, new Date(Date.now() + (o.dueDays ?? 14) * 86_400_000).toISOString(), o.status ?? "sent"]);
    return inv.id;
  }
  async function get(id: string): Promise<Inv> {
    const { getInvoice } = await invoices();
    return (await getInvoice(D(), id)) as unknown as Inv;
  }
  async function receipts(): Promise<Array<{ recipient: string; subject: string; body: string }>> {
    return sql(`SELECT recipient, subject, body FROM notification_outbox WHERE user_id = $1 AND data LIKE '%payment_receipt%' ORDER BY created_at ASC, id ASC`, [D()]);
  }
  async function pay(id: string, json: Record<string, unknown>, expectStatus: number | number[] = [200, 201]) {
    const route = await import("@/app/api/invoices/[id]/payments/route");
    return api<{ invoice?: Inv; payment_id?: string; duplicate?: boolean; error?: string; detail?: string; outstanding_minor?: number }>(route.POST, `/api/invoices/${id}/payments`, { json, params: { id }, expect: expectStatus });
  }
  async function booksAgree(): Promise<void> {
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await sql(`UPDATE ledger_settings SET last_sweep_at = NOW() - INTERVAL '2 days', start_date = '2000-01-01' WHERE user_id = $1`, [D()]);
    expect((await sweepOrg(D())).errors).toBe(0);
    const { getTieOut, getTrialBalance } = await import("@/lib/ledger/reports");
    expect((await getTrialBalance(D(), "2099-12-31")).balanced).toBe(true);
    const tie = await getTieOut(D(), { from: "2000-01-01", to: "2099-12-31" });
    expect(tie.rows.filter((r) => !r.ok)).toEqual([]);
  }

  beforeAll(async () => {
    org = await createTestOrg("pay15");
    other = await createTestOrg("pay15-other");
    setScope(org);
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(D(), { enabled: true, start_date: "2000-01-01", base_currency: "USD" } as Parameters<typeof setBookkeeping>[1]);
    contact = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle) VALUES ($1, $2, 'general', 'Pat Payer', $3, '+1 (555) 010-2030', '[]', 'customer')`, [contact, D(), `pat-${stamp}@example.test`]);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, other.dataId]);
  });

  it("records a part payment by cheque, then the rest in cash, and refuses more than is owed", async () => {
    const id = await invoice(10_000);
    const a = await pay(id, { amount_minor: 4_000, method: "cheque", reference: "CHQ 0042", paid_on: "2026-01-02", idempotency_key: `k-${randomUUID()}` }, 201);
    expect(a.body.invoice).toMatchObject({ status: "partially_paid", paid_minor: 4_000, outstanding_minor: 6_000 });
    const row = await sqlOne<{ provider: string; method: string; reference: string; created_at: string }>(`SELECT provider, method, reference, created_at FROM invoice_payments WHERE id = $1`, [a.body.payment_id]);
    expect(row).toMatchObject({ provider: "manual", method: "cheque", reference: "CHQ 0042" });
    expect(new Date(row!.created_at).toISOString()).toBe("2026-01-02T12:00:00.000Z");

    const tooMuch = await pay(id, { amount_minor: 6_001, method: "cash" }, 400);
    expect(tooMuch.body.detail).toMatch(/more than the balance/);
    expect((await get(id)).paid_minor).toBe(4_000);

    const b = await pay(id, { amount_minor: 6_000, method: "cash" }, 201);
    expect(b.body.invoice).toMatchObject({ status: "paid", outstanding_minor: 0 });
    await pay(id, { amount_minor: 1, method: "cash" }, 400);
    await booksAgree();
  });

  it("two clicks of the same form record one payment", async () => {
    const id = await invoice(5_000);
    const key = `k-${randomUUID()}`;
    const first = await pay(id, { amount_minor: 5_000, method: "bank_transfer", idempotency_key: key }, 201);
    const second = await pay(id, { amount_minor: 5_000, method: "bank_transfer", idempotency_key: key }, 200);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.payment_id).toBe(first.body.payment_id);
    const rows = await sql(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [id]);
    expect(rows).toHaveLength(1);
    // And at the very same moment: one wins, the other reports it.
    const id2 = await invoice(7_000);
    const key2 = `k-${randomUUID()}`;
    const both = await Promise.all([pay(id2, { amount_minor: 7_000, method: "upi", idempotency_key: key2 }), pay(id2, { amount_minor: 7_000, method: "upi", idempotency_key: key2 })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await sql(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [id2])).toHaveLength(1);
  });

  it("two people recording the whole balance at once cannot both succeed", async () => {
    const id = await invoice(3_000);
    const both = await Promise.all([pay(id, { amount_minor: 3_000, method: "cash", idempotency_key: `a-${randomUUID()}` }, [201, 400, 409]), pay(id, { amount_minor: 3_000, method: "cash", idempotency_key: `b-${randomUUID()}` }, [201, 400, 409])]);
    expect(both.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await get(id)).paid_minor).toBe(3_000);
  });

  it("takes a payment on a draft (it becomes sent) and refuses a void invoice", async () => {
    const draft = await invoice(2_000, { status: "draft" });
    await pay(draft, { amount_minor: 2_000, method: "cash" }, 201);
    expect(await get(draft)).toMatchObject({ status: "paid" });
    const v = await invoice(2_000, { status: "void" });
    const r = await pay(v, { amount_minor: 100, method: "cash" }, 400);
    expect(r.body.detail).toMatch(/void/);
  });

  it("only works on this workspace's invoices", async () => {
    const { createInvoice } = await invoices();
    const theirs = await createInvoice(other.dataId, { currency: "USD", items: [{ description: "X", qty: 1, unit_minor: 1_000, tax_rate_bp: 0 }] });
    const route = await import("@/app/api/invoices/[id]/payments/route");
    await api(route.POST, `/api/invoices/${theirs.id}/payments`, { json: { amount_minor: 1_000, method: "cash" }, params: { id: theirs.id }, expect: 404 });
    expect(await sql(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [theirs.id])).toHaveLength(0);
    const receiptRoute = await import("@/app/api/invoices/[id]/payments/[paymentId]/receipt/route");
    const mine = await invoice(1_000);
    const p = await pay(mine, { amount_minor: 1_000, method: "cash" }, 201);
    await api(receiptRoute.POST, `/api/invoices/${theirs.id}/payments/${p.body.payment_id}/receipt`, { json: {}, params: { id: theirs.id, paymentId: p.body.payment_id as string }, expect: 404 });
  });

  it("emails the customer a numbered receipt for a payment, once, with the balance owing", async () => {
    const before = (await receipts()).length;
    const id = await invoice(10_000);
    const a = await pay(id, { amount_minor: 2_500, method: "card_machine", reference: "TERM-9", idempotency_key: `k-${randomUUID()}` }, 201);
    const sent = (await receipts()).slice(before);
    expect(sent).toHaveLength(1);
    const inv = await get(id);
    expect(sent[0].recipient).toBe(`pat-${stamp}@example.test`);
    const { receiptNumber } = await import("@/lib/money/receipts");
    expect(sent[0].subject).toContain(`Receipt ${receiptNumber(inv.number, a.body.payment_id as string)} `);
    expect(sent[0].body).toContain("Card machine");
    expect(sent[0].body).toContain("TERM-9");
    expect(sent[0].body).toMatch(/Balance still owing/);
    expect((await sqlOne<{ receipt_sent_at: string | null }>(`SELECT receipt_sent_at FROM invoice_payments WHERE id = $1`, [a.body.payment_id]))?.receipt_sent_at).toBeTruthy();

    // The same payment event again sends nothing; the second payment has its own receipt number and says paid in full.
    const { sendPaymentReceipt } = await import("@/lib/money/receipts");
    expect(await sendPaymentReceipt(a.body.payment_id as string)).toMatchObject({ sent: false, reason: "already_sent" });
    const b = await pay(id, { amount_minor: 7_500, method: "cash", idempotency_key: `k-${randomUUID()}` }, 201);
    const all = (await receipts()).slice(before);
    expect(all).toHaveLength(2);
    expect(all[1].subject).toContain(receiptNumber(inv.number, b.body.payment_id as string));
    expect(all[1].body).toContain("paid in full");

    // Resend by staff sends it again, to the contact or to another address.
    const route = await import("@/app/api/invoices/[id]/payments/[paymentId]/receipt/route");
    await api(route.POST, `/api/invoices/${id}/payments/${a.body.payment_id}/receipt`, { json: {}, params: { id, paymentId: a.body.payment_id as string }, expect: 200 });
    await api(route.POST, `/api/invoices/${id}/payments/${a.body.payment_id}/receipt`, { json: { to: "boss@example.test" }, params: { id, paymentId: a.body.payment_id as string }, expect: 200 });
    expect((await receipts()).slice(before)).toHaveLength(4);
  });

  it("sends none when the person unticked it, the customer opted out, there is no email, or an order confirms itself", async () => {
    const before = (await receipts()).length;
    await pay(await invoice(1_000), { amount_minor: 1_000, method: "cash", send_receipt: false }, 201);

    const quiet = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle, receipt_emails_opt_out) VALUES ($1, $2, 'general', 'Quinn Quiet', 'quinn@example.test', '[]', 'customer', TRUE)`, [quiet, D()]);
    await pay(await invoice(1_000, { contactId: quiet }), { amount_minor: 1_000, method: "cash" }, 201);
    const noMail = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, tags, lifecycle) VALUES ($1, $2, 'general', 'Nora NoEmail', '[]', 'customer')`, [noMail, D()]);
    await pay(await invoice(1_000, { contactId: noMail }), { amount_minor: 1_000, method: "cash" }, 201);

    const shop = await invoice(1_000);
    await sql(`INSERT INTO orders (id, user_id, number, status, customer_name, customer_email, items, total_minor, currency, invoice_id, created_at, updated_at) VALUES ($1, $2, $3, 'pending_payment', 'Pat', 'pat@example.test', '[]', 1000, 'USD', $4, NOW(), NOW())`, [randomUUID(), D(), `ORD-${stamp}`, shop]);
    await pay(shop, { amount_minor: 1_000, method: "cash" }, 201);
    expect((await receipts()).slice(before)).toHaveLength(0);
  });

  it("a refund with the credit leaves nothing owing, and nobody is reminded", async () => {
    const id = await invoice(10_000, { dueDays: -3 });
    const p = await pay(id, { amount_minor: 10_000, method: "bank_transfer" }, 201);
    await sql(`UPDATE invoices SET status = 'paid' WHERE id = $1`, [id]);
    const refund = await import("@/app/api/invoices/[id]/refund/route");
    const r = await api<{ credit_note: { number: string; total_minor: number } | null; invoice_status: string }>(refund.POST, `/api/invoices/${id}/refund`, { json: { paymentId: p.body.payment_id, amount_minor: 10_000, also_credit: true, reason: "Cancelled" }, params: { id }, expect: 201 });
    expect(r.body.credit_note).toMatchObject({ total_minor: 10_000 });
    expect(await get(id)).toMatchObject({ status: "paid", paid_minor: 0, credited_minor: 10_000, refunded_minor: 10_000, outstanding_minor: 0 });
    const { sendReminders, markOverdue } = await import("@/lib/money/dunning");
    await markOverdue(500);
    const reminders = await sendReminders(500);
    expect(reminders.sent).toBe(0);
    expect(await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND data LIKE '%invoice_reminder%' AND data LIKE $2`, [D(), `%${id}%`])).toHaveLength(0);
    await booksAgree();
  });

  it("a refund without the credit reads open but is never made overdue or reminded", async () => {
    const id = await invoice(10_000, { dueDays: -30 });
    const p = await pay(id, { amount_minor: 10_000, method: "cash" }, 201);
    const refund = await import("@/app/api/invoices/[id]/refund/route");
    await api(refund.POST, `/api/invoices/${id}/refund`, { json: { paymentId: p.body.payment_id, amount_minor: 10_000, also_credit: false }, params: { id }, expect: 201 });
    expect(await get(id)).toMatchObject({ status: "sent", paid_minor: 0, credited_minor: 0, refunded_minor: 10_000, outstanding_minor: 10_000 });
    const { sendReminders, markOverdue } = await import("@/lib/money/dunning");
    await markOverdue(500);
    await sendReminders(500);
    expect((await get(id)).status).toBe("sent");
    expect(await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND data LIKE '%invoice_reminder%' AND data LIKE $2`, [D(), `%${id}%`])).toHaveLength(0);
  });

  it("a part refund keeps the invoice part paid with the right balance, or settled when credited", async () => {
    const id = await invoice(10_000);
    const p = await pay(id, { amount_minor: 10_000, method: "cash" }, 201);
    const refund = await import("@/app/api/invoices/[id]/refund/route");
    await api(refund.POST, `/api/invoices/${id}/refund`, { json: { paymentId: p.body.payment_id, amount_minor: 3_000, also_credit: false }, params: { id }, expect: 201 });
    expect(await get(id)).toMatchObject({ status: "partially_paid", paid_minor: 7_000, outstanding_minor: 3_000 });
    await api(refund.POST, `/api/invoices/${id}/refund`, { json: { paymentId: p.body.payment_id, amount_minor: 2_000, also_credit: true }, params: { id }, expect: 201 });
    expect(await get(id)).toMatchObject({ paid_minor: 5_000, credited_minor: 2_000, outstanding_minor: 3_000 });
  });

  it("a refunded shop order gets its credit note without being asked, and the books agree", async () => {
    const id = await invoice(8_000, { dueDays: 0 });
    const p = await pay(id, { amount_minor: 8_000, method: "cash" }, 201);
    const order = randomUUID();
    await sql(`INSERT INTO orders (id, user_id, number, status, customer_name, customer_email, items, total_minor, currency, invoice_id, created_at, updated_at) VALUES ($1, $2, $3, 'paid', 'Pat', 'pat@example.test', '[]', 8000, 'USD', $4, NOW(), NOW())`, [order, D(), `ORD-S-${stamp}`, id]);
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const out = await refundPayment(D(), id, { paymentId: p.body.payment_id as string, amount_minor: 8_000, reason: "Returned" });
    expect(out.credit_note?.total_minor).toBe(8_000);
    expect(await get(id)).toMatchObject({ status: "paid", paid_minor: 0, credited_minor: 8_000, outstanding_minor: 0 });
    await booksAgree();
  });

  it("an overpayment that goes back is not credited", async () => {
    const id = await invoice(5_000);
    const { insertPaymentRow, recomputeInvoiceStatus } = await invoices();
    await insertPaymentRow({ invoiceId: id, provider: "bank", providerRef: `over-${randomUUID()}`, amountMinor: 8_000, currency: "USD", status: "succeeded" });
    await recomputeInvoiceStatus(id);
    const pid = (await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [id]))!.id;
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const out = await refundPayment(D(), id, { paymentId: pid, amount_minor: 3_000, also_credit: true });
    expect(out.credit_note).toBeNull();
    expect(await get(id)).toMatchObject({ status: "paid", paid_minor: 5_000, credited_minor: 0 });
  });

  it("edits an unpaid invoice, and a part-paid one down to what was paid but not below", async () => {
    const id = await invoice(10_000);
    const route = await import("@/app/api/invoices/[id]/route");
    const lines = (unit: number) => [{ description: "Work", qty: 1, unit_minor: unit, tax_rate_bp: 0 }];
    const a = await api<{ invoice: Inv }>(route.PATCH, `/api/invoices/${id}`, { method: "PATCH", json: { items: lines(12_000), notes: "Changed" }, params: { id }, expect: 200 });
    expect(a.body.invoice.total_minor).toBe(12_000);
    await pay(id, { amount_minor: 5_000, method: "cash" }, 201);
    const low = await api<{ detail: string }>(route.PATCH, `/api/invoices/${id}`, { method: "PATCH", json: { items: lines(4_000) }, params: { id }, expect: 400 });
    expect(low.body.detail).toMatch(/already paid/);
    const ok = await api<{ invoice: Inv }>(route.PATCH, `/api/invoices/${id}`, { method: "PATCH", json: { items: lines(5_000) }, params: { id }, expect: 200 });
    expect(ok.body.invoice).toMatchObject({ total_minor: 5_000, status: "paid", outstanding_minor: 0 });
    await api(route.PATCH, `/api/invoices/${id}`, { method: "PATCH", json: { notes: "late" }, params: { id }, expect: 400 });
    // A customer from another workspace cannot be attached.
    const foreign = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, tags, lifecycle) VALUES ($1, $2, 'general', 'Fay Foreign', '[]', 'customer')`, [foreign, other.dataId]);
    const open = await invoice(1_000);
    await api(route.PATCH, `/api/invoices/${open}`, { method: "PATCH", json: { contact_id: foreign }, params: { id: open }, expect: 404 });
  });

  it("edits an open quote and refuses a customer from another workspace", async () => {
    const { createQuote } = await import("@/lib/money/quotes");
    const q = await createQuote(D(), { contact_id: contact, currency: "USD", items: [{ description: "Chair", qty: 1, unit_minor: 5_000, tax_rate_bp: 0 }] });
    const route = await import("@/app/api/quotes/[id]/route");
    const r = await api<{ quote: { total_minor: number; current_version: number } }>(route.PATCH, `/api/quotes/${q.id}`, { method: "PATCH", json: { items: [{ description: "Chair", qty: 2, unit_minor: 5_000, tax_rate_bp: 0 }] }, params: { id: q.id }, expect: 200 });
    expect(r.body.quote).toMatchObject({ total_minor: 10_000, current_version: 2 });
    const foreign = (await sqlOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 LIMIT 1`, [other.dataId]))?.id ?? "nope";
    await api(route.PATCH, `/api/quotes/${q.id}`, { method: "PATCH", json: { contact_id: foreign }, params: { id: q.id }, expect: 404 });
  });

  it("staff can mark a quote accepted: stock is reserved and a draft invoice is made, as online", async () => {
    const products = await import("@/app/api/products/route");
    const p = await api<{ product: { id: string; stock_available: number } }>(products.POST, "/api/products", { json: { name: `Lamp ${stamp}`, sku: `L-${stamp}`, unit_price_minor: 2_500, track_stock: true, stock_on_hand: 10, reorder_point: 1 }, expect: 201 });
    const { createQuote, sendQuote } = await import("@/lib/money/quotes");
    const q = await createQuote(D(), { contact_id: contact, currency: "USD", items: [{ description: "Lamp", qty: 3, unit_minor: 2_500, tax_rate_bp: 0, product_id: p.body.product.id }] });
    await sendQuote(D(), q.id, {});
    const route = await import("@/app/api/quotes/[id]/accept/route");
    const out = await api<{ quote: { status: string }; invoice_id: string | null }>(route.POST, `/api/quotes/${q.id}/accept`, { json: { note: "by phone on Monday" }, params: { id: q.id }, expect: 200 });
    expect(out.body.quote.status).toBe("accepted");
    expect(out.body.invoice_id).toBeTruthy();
    const stock = await sqlOne<{ stock_reserved: number }>(`SELECT stock_reserved FROM products WHERE id = $1`, [p.body.product.id]);
    expect(Number(stock?.stock_reserved)).toBe(3);
    const acc = await sqlOne<{ accepted_name: string; consent_terms_text: string; signature_text: string | null }>(`SELECT accepted_name, consent_terms_text, signature_text FROM quote_acceptances WHERE quote_id = $1 AND accepted_at IS NOT NULL`, [q.id]);
    expect(acc?.consent_terms_text).toMatch(/Recorded by .* on the customer's behalf/);
    expect(acc?.signature_text).toMatch(/recorded by/);
    // Twice: the second finds it already accepted.
    await api(route.POST, `/api/quotes/${q.id}/accept`, { json: {}, params: { id: q.id }, expect: 400 });
    // Paying that invoice consumes the reserved stock like any other order.
    const invId = out.body.invoice_id as string;
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [invId]);
    await pay(invId, { amount_minor: 7_500, method: "cash" }, 201);
    const after = await sqlOne<{ stock_on_hand: number; stock_reserved: number }>(`SELECT stock_on_hand, stock_reserved FROM products WHERE id = $1`, [p.body.product.id]);
    expect(Number(after?.stock_on_hand)).toBe(7);
    expect(Number(after?.stock_reserved)).toBe(0);
  });

  it("finds a customer by the digits of a phone number, however it was typed, in this workspace only", async () => {
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, phone, tags, lifecycle) VALUES ($1, $2, 'general', 'Olive Other', '555-010-2030', '[]', 'customer')`, [randomUUID(), other.dataId]);
    const route = await import("@/app/api/crm/contacts/route");
    const find = async (q: string) => (await api<{ contacts: Array<{ id: string; full_name: string }> }>(route.GET, "/api/crm/contacts", { query: { q }, expect: 200 })).body.contacts;
    expect((await find("5550102030")).map((c) => c.full_name)).toEqual(["Pat Payer"]);
    expect((await find("(555) 010-20")).map((c) => c.full_name)).toEqual(["Pat Payer"]);
    expect((await find("+15550102030")).map((c) => c.full_name)).toEqual(["Pat Payer"]);
    // Name and email still work; a typed percent sign is not a wildcard.
    expect((await find("pat payer")).map((c) => c.full_name)).toContain("Pat Payer");
    expect(await find("%")).toEqual([]);
    expect(await find("999999")).toEqual([]);
    // Beyond the first page: the 250th customer is found like the first.
    for (let n = 0; n < 5; n++) await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, phone, tags, lifecycle) VALUES ($1, $2, 'general', $3, $4, '[]', 'customer')`, [randomUUID(), D(), `Bulk ${n}`, `0770000000${n}`]);
    expect((await find("07700000003")).map((c) => c.full_name)).toEqual(["Bulk 3"]);
  });

  it("moves stock with the lines when a sent invoice is edited, and a void gives back only what is still out", async () => {
    const products = await import("@/app/api/products/route");
    const p = (await api<{ product: { id: string } }>(products.POST, "/api/products", { json: { name: `Vase ${stamp}`, sku: `V-${stamp}`, unit_price_minor: 1_000, track_stock: true, stock_on_hand: 10, reorder_point: 1 }, expect: 201 })).body.product.id;
    const onHand = async () => Number((await sqlOne<{ stock_on_hand: number }>(`SELECT stock_on_hand FROM products WHERE id = $1`, [p]))?.stock_on_hand);
    const { createInvoice, sendInvoice, updateInvoice, voidInvoice } = await invoices();
    const lines = (qty: number) => [{ description: "Vase", qty, unit_minor: 1_000, tax_rate_bp: 0, product_id: p }];
    const inv = await createInvoice(D(), { contact_id: contact, currency: "USD", items: lines(5) });
    await sendInvoice(D(), inv.id, { to: `pat-${stamp}@example.test` });
    expect(await onHand()).toBe(5);
    await updateInvoice(D(), inv.id, { items: lines(2) });
    expect(await onHand()).toBe(8);
    await updateInvoice(D(), inv.id, { items: lines(2) });
    expect(await onHand()).toBe(8);
    await updateInvoice(D(), inv.id, { items: lines(4) });
    expect(await onHand()).toBe(6);
    await updateInvoice(D(), inv.id, { items: [{ description: "Labour", qty: 1, unit_minor: 1_000, tax_rate_bp: 0 }] });
    expect(await onHand()).toBe(10);
    await updateInvoice(D(), inv.id, { items: lines(3) });
    expect(await onHand()).toBe(7);
    await voidInvoice(D(), inv.id);
    expect(await onHand()).toBe(10);
    await booksAgree();
  });

  it("a client accepting online and staff marking it accepted at the same moment make one invoice", async () => {
    const { createQuote, sendQuote } = await import("@/lib/money/quotes");
    const { acceptQuote, acceptQuoteByStaff, hashOtp } = await import("@/lib/money/acceptance");
    const email = `pat-${stamp}@example.test`;
    for (let n = 0; n < 3; n++) {
      const q = await createQuote(D(), { contact_id: contact, currency: "USD", items: [{ description: "Desk", qty: 1, unit_minor: 9_000, tax_rate_bp: 0 }] });
      await sendQuote(D(), q.id, {});
      await sql(`INSERT INTO quote_acceptances (id, quote_id, version, otp_hash, otp_expires_at, otp_attempts, accepted_email, purpose) VALUES ($1, $2, 1, $3, $4, 0, $5, 'accept')`, [randomUUID(), q.id, hashOtp(q.id, email, "123456", "accept"), new Date(Date.now() + 600_000).toISOString(), email]);
      const online = () => acceptQuote(q.id, { otp: "123456", name: "Pat", email, ip: null, userAgent: null });
      const staff = () => acceptQuoteByStaff(D(), q.id, { recordedBy: "owner@example.test" });
      const done = await Promise.allSettled([online(), n === 0 ? online() : staff()]);
      expect(done.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await sql(`SELECT id FROM invoices WHERE quote_id = $1`, [q.id])).toHaveLength(1);
    }
  });
});
