/**
 * A staff refund carries a one-time key: sent again after a lost answer it gets the first result back, and no second
 * refund goes out. Invoice, shop order, return and both kinds of deposit, through the routes the screens call.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

type Body = { error?: string; detail?: string } & Record<string, unknown>;

describeDb("one refund per request key", () => {
  let org: TestOrg;
  let contact: string;
  const D = () => org.dataId;

  async function invoice(minor: number): Promise<string> {
    const { createInvoice } = await import("@/lib/money/invoices");
    const inv = await createInvoice(D(), { contact_id: contact, currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: minor, tax_rate_bp: 0 }] });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW(), due_at = NOW() + INTERVAL '14 days' WHERE id = $1`, [inv.id]);
    return inv.id;
  }
  async function pay(invoiceId: string, minor: number, provider = "bank"): Promise<string> {
    const { insertPaymentRow, recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    const ref = `p-${randomUUID()}`;
    await insertPaymentRow({ invoiceId, provider, providerRef: ref, amountMinor: minor, currency: "USD", status: "succeeded" });
    await recomputeInvoiceStatus(invoiceId);
    return (await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider_ref = $2`, [invoiceId, ref]))!.id;
  }
  async function refunded(invoiceId: string): Promise<number> {
    return Number((await sqlOne<{ n: string }>(`SELECT COALESCE(SUM(refunded_minor), 0) AS n FROM invoice_payments WHERE invoice_id = $1`, [invoiceId]))!.n);
  }
  async function order(invoiceId: string, minor: number): Promise<string> {
    const id = randomUUID();
    await sql(`INSERT INTO orders (id, user_id, number, status, customer_name, customer_email, items, total_minor, currency, invoice_id, created_at, updated_at) VALUES ($1, $2, $3, 'paid', 'Pat', 'pat@example.test', '[]', $4, 'USD', $5, NOW(), NOW())`, [id, D(), `ORD-${id.slice(0, 8)}`, minor, invoiceId]);
    return id;
  }

  beforeAll(async () => {
    org = await createTestOrg("refund-key");
    setScope(org);
    contact = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Pat Payer', $3, '[]', 'customer')`, [contact, D(), `pat-${contact}@example.test`]);
  });
  afterAll(async () => {
    await cleanupDataIds([D()]);
  });

  it("invoice: the same key replays the first result; a new key is a new refund", async () => {
    const id = await invoice(10_000);
    const paymentId = await pay(id, 10_000);
    const route = await import("@/app/api/invoices/[id]/refund/route");
    const send = (json: Record<string, unknown>, status: number | number[] = 201) => api<Body>(route.POST, `/api/invoices/${id}/refund`, { json: { paymentId, also_credit: false, ...json }, params: { id }, expect: status });

    const key = randomUUID();
    const first = await send({ amount_minor: 3_000, request_key: key });
    const again = await send({ amount_minor: 3_000, request_key: key });
    expect(again.body).toEqual(first.body);
    expect(again.res.headers.get("Idempotent-Replay")).toBe("true");
    expect(await refunded(id)).toBe(3_000);

    const changed = await send({ amount_minor: 4_000, request_key: key }, 409);
    expect(changed.body.error).toBe("refund_key_used");
    expect(await refunded(id)).toBe(3_000);

    await send({ amount_minor: 1_000, request_key: randomUUID() });
    expect(await refunded(id)).toBe(4_000);
  });

  it("invoice: a try that moved no money frees the key, and two at once refund once", async () => {
    const id = await invoice(10_000);
    const paymentId = await pay(id, 10_000);
    const route = await import("@/app/api/invoices/[id]/refund/route");
    const send = (json: Record<string, unknown>, status: number | number[]) => api<Body>(route.POST, `/api/invoices/${id}/refund`, { json: { paymentId, also_credit: false, ...json }, params: { id }, expect: status });

    const key = randomUUID();
    await send({ amount_minor: 99_000, request_key: key }, 400);
    await send({ amount_minor: 2_000, request_key: key }, 201);
    expect(await refunded(id)).toBe(2_000);

    const twin = randomUUID();
    const both = await Promise.all([1, 2].map(() => send({ amount_minor: 2_000, request_key: twin }, [201, 409])));
    expect(both.map((r) => r.status)).toContain(201);
    expect(await refunded(id)).toBe(4_000);
  });

  it("shop order: the same key refunds once", async () => {
    const inv = await invoice(8_000);
    await pay(inv, 8_000);
    const id = await order(inv, 8_000);
    const route = await import("@/app/api/orders/[id]/refund/route");
    const json = { amount_minor: 2_000, request_key: randomUUID() };
    const first = await api<Body>(route.POST, `/api/orders/${id}/refund`, { json, params: { id }, expect: 201 });
    const again = await api<Body>(route.POST, `/api/orders/${id}/refund`, { json, params: { id }, expect: 201 });
    expect(again.body).toEqual(first.body);
    expect(await refunded(inv)).toBe(2_000);
  });

  it("shop order: a refund that stopped half way keeps its key and says money already went back", async () => {
    const inv = await invoice(8_000);
    await pay(inv, 5_000);
    await sql(`UPDATE invoice_payments SET created_at = NOW() - INTERVAL '1 day' WHERE invoice_id = $1`, [inv]);
    // Settled from a security deposit: this one can never be refunded from here.
    await pay(inv, 3_000, "security_deposit");
    const id = await order(inv, 8_000);
    const route = await import("@/app/api/orders/[id]/refund/route");
    const json = { amount_minor: 8_000, request_key: randomUUID() };
    const first = await api<Body>(route.POST, `/api/orders/${id}/refund`, { json, params: { id }, expect: 409 });
    expect(first.body).toMatchObject({ error: "refund_needs_checking" });
    expect(first.body.detail).toMatch(/already refunded/);
    const again = await api<Body>(route.POST, `/api/orders/${id}/refund`, { json, params: { id }, expect: 409 });
    expect(again.body).toEqual(first.body);
    expect(await refunded(inv)).toBe(5_000);
  });

  it("return: the same key replays the first answer", async () => {
    const inv = await invoice(6_000);
    await pay(inv, 6_000);
    const orderId = await order(inv, 6_000);
    const id = randomUUID();
    await sql(`INSERT INTO return_requests (id, user_id, order_id, contact_id, status, items, resolution) VALUES ($1, $2, $3, $4, 'received', '[]', 'refund')`, [id, D(), orderId, contact]);
    const route = await import("@/app/api/shipping/returns/[id]/route");
    const json = { action: "refund", resolution: "refund", amount_minor: 1_500, request_key: randomUUID() };
    const first = await api<Body>(route.POST, `/api/shipping/returns/${id}`, { json, params: { id }, expect: 200 });
    const again = await api<Body>(route.POST, `/api/shipping/returns/${id}`, { json, params: { id }, expect: 200 });
    expect(again.body).toEqual(first.body);
    expect(again.res.headers.get("Idempotent-Replay")).toBe("true");
    expect(await refunded(inv)).toBe(1_500);
  });

  it("deposit held for a customer: the same key refunds part of it once", async () => {
    const { requestDeposit, recordManualDeposit, getDeposit } = await import("@/lib/payment-plans/deposits");
    const { deposit } = await requestDeposit(D(), { dedupeKey: `k:${randomUUID()}`, sourceKind: "manual", contactId: contact, label: "Booking", terms: { amount_minor: 1_000, currency: "USD", refundable: true, cutoff_hours: 0, hold_minutes: 60 }, notify: false } as Parameters<typeof requestDeposit>[1]);
    await recordManualDeposit(D(), deposit.id, "bank");
    const route = await import("@/app/api/payment-plans/deposits/[id]/route");
    const json = { action: "refund", amount_minor: 400, reason: "Changed plans", request_key: randomUUID() };
    const first = await api<Body>(route.POST, `/api/payment-plans/deposits/${deposit.id}`, { json, params: { id: deposit.id }, expect: 200 });
    const again = await api<Body>(route.POST, `/api/payment-plans/deposits/${deposit.id}`, { json, params: { id: deposit.id }, expect: 200 });
    expect(again.body).toEqual(first.body);
    expect(await getDeposit(D(), deposit.id)).toMatchObject({ refunded_minor: 400 });
  });

  it("property deposit: the same key releases once, by bank and back to the online payment", async () => {
    const { ensureDeposit, getDeposit } = await import("@/lib/property/deposits");
    const d = (await ensureDeposit(D(), { refKind: "lease", refId: randomUUID(), contactId: contact, currency: "USD", amountMinor: 9_000, dueDate: new Date().toISOString().slice(0, 10), label: "Deposit", send: false }))!;
    await pay(d.invoice_id as string, 9_000, "simulated");
    const route = await import("@/app/api/property/deposits/[id]/route");
    for (const method of ["bank", "provider"]) {
      const json = { kind: "refund", method, amount_minor: 2_000, note: "Part back", request_key: randomUUID() };
      const first = await api<Body>(route.POST, `/api/property/deposits/${d.id}`, { json, params: { id: d.id }, expect: 201 });
      const again = await api<Body>(route.POST, `/api/property/deposits/${d.id}`, { json, params: { id: d.id }, expect: 201 });
      expect(again.body).toEqual(first.body);
    }
    expect(await getDeposit(D(), d.id)).toMatchObject({ released_minor: 4_000, held_minor: 5_000 });
  });
});
