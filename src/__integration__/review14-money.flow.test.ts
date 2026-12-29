/**
 * Money review of phase 14. The provider is a fake in this file.
 *   table deposits larger than the bill: back to the payment, once, books exact; races; refusals and lost refunds end in
 *   a gift card the guest can use; several bills; refunded elsewhere; a refunded dish after closing
 *   webhook events that died half way; charges that crossed accounts, each other, or were forgotten; refunds closed by
 *   hand, returned dashboard refunds; what an anonymous form shows; commission and property deposits
 */
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, sessionSecurity, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const K1 = `rk_test_${"P".repeat(24)}`;
const K2 = `rk_test_${"Q".repeat(24)}`;
const WH = `whsec_${"p".repeat(32)}`;

interface Intent { id: string; key: string; customer: string; amount: number; status: string; metadata: Record<string, string> }
interface Refund { id: string; target: string; amount: number; status: string; metadata: Record<string, string> }
const intents: Intent[] = [];
const refunds: Refund[] = [];
const customers: Array<Record<string, string>> = [];
let seq = 0;
let refundMode: "ok" | "reject" | "lose_answer" | "lose_request" = "ok";
let intentMode: "ok" | "lose_request" = "ok";

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const u = new URL(String(input));
  if (u.origin !== "https://api.stripe.com") throw new Error(`unexpected network call to ${u.origin}`);
  const key = ((init?.headers ?? {}) as Record<string, string>).Authorization?.replace("Bearer ", "") ?? "";
  const path = u.pathname.replace("/v1", "");
  const post = init?.method === "POST";
  const form = Object.fromEntries(post ? new URLSearchParams(String(init?.body ?? "")) : u.searchParams);
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (key !== K1 && key !== K2) return answer({ error: { message: "bad key" } }, 401);
  const metadata = Object.fromEntries(Object.entries(form).flatMap(([k, v]) => { const m = /^metadata\[(.+)\]$/.exec(k); return m ? [[m[1], v]] : []; }));
  if (path === "/balance") return answer({ livemode: false });
  if (path === "/account") return answer({ id: key === K1 ? "acct_P" : "acct_Q", charges_enabled: true, country: "US" });
  if (path === "/customers") { customers.push(form); return answer({ id: `cus_${++seq}` }); }
  if (path === "/checkout/sessions" && post) return answer({ id: `cs_${++seq}`, url: `https://checkout.stripe.test/cs_${seq}` });
  if (path === "/payment_intents" && post) {
    if (intentMode === "lose_request") { intentMode = "ok"; throw new Error("ETIMEDOUT"); }
    await new Promise((r) => setTimeout(r, 30));
    const pi: Intent = { id: `pi_${++seq}`, key, customer: form.customer, amount: Number(form.amount), status: "succeeded", metadata };
    intents.push(pi);
    return answer({ id: pi.id, status: pi.status });
  }
  if (path === "/payment_intents") return answer({ data: intents.filter((i) => i.key === key && i.customer === form.customer), has_more: false });
  if (path === "/refunds" && post) {
    if (refundMode === "reject") return answer({ error: { type: "invalid_request_error", code: "charge_disputed", message: "disputed" } }, 400);
    if (refundMode === "lose_request") throw new Error("ETIMEDOUT");
    const r: Refund = { id: `re_${++seq}`, target: form.payment_intent, amount: Number(form.amount), status: "succeeded", metadata };
    refunds.push(r);
    if (refundMode === "lose_answer") throw new Error("ECONNRESET");
    return answer({ id: r.id, status: r.status });
  }
  if (path === "/refunds") return answer({ data: refunds.filter((r) => r.target === form.payment_intent) });
  throw new Error(`fake provider has no answer for ${init?.method} ${path}`);
}

describeDb("money review 14", () => {
  let A: TestOrg;
  let acc1 = "";
  let acc2 = "";
  let contact = "";
  let registerId = "";
  let beer = "";
  const tables: string[] = [];
  const later = (ms: number) => new Date(Date.now() + ms);
  const inv = (id: string) => sqlOne<{ status: string; paid_minor: string; total_minor: string }>(`SELECT status, paid_minor, total_minor FROM invoices WHERE id = $1`, [id]);
  const invoice = async (total: number): Promise<string> => {
    const { createInvoice } = await import("@/lib/money/invoices");
    const i = await createInvoice(A.dataId, { contact_id: contact, currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: total, tax_rate_bp: 0 }], terms_days: 14 });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [i.id]);
    return i.id;
  };
  const webhook = async (event: Record<string, unknown>, status: number | number[] = 200) => {
    const route = await import("@/app/api/payments/webhook/[provider]/[accountId]/route");
    const raw = JSON.stringify({ livemode: false, ...event });
    const t = Math.floor(Date.now() / 1000);
    return (await api<{ applied?: string; replay?: boolean; invoiceId?: string; error?: string }>(route.POST, "/x", { text: raw, headers: { "stripe-signature": `t=${t},v1=${createHmac("sha256", WH).update(`${t}.${raw}`).digest("hex")}` }, params: { provider: "stripe", accountId: acc1 }, expect: status })).body;
  };
  const connect = async (key: string): Promise<string> => {
    const { connectAccount, setWebhookSecret, chooseAccount } = await import("@/lib/payments/accounts");
    const a = await connectAccount(A.dataId, { provider: "stripe", secret_key: key }, { actor: A.userId });
    await setWebhookSecret(A.dataId, a.id, WH);
    await chooseAccount(A.dataId, a.id, A.userId);
    return a.id;
  };
  const setup = async (entity: string, json: Record<string, unknown>): Promise<string> => {
    const r = await import("@/app/api/restaurant/setup/[entity]/route");
    return (await api<{ record: { id: string } }>(r.POST, "/x", { json, params: { entity }, expect: 201 })).body.record.id;
  };

  let slot = 0;
  /** A guest with a paid deposit, seated at a table of their own. */
  const seated = async (over: { email?: string; provider?: string } = {}) => {
    await free();
    const { book } = await import("@/lib/restaurant/reservations");
    const { recordPayment } = await import("@/lib/money/invoices");
    const { openTab } = await import("@/lib/restaurant/tabs");
    const when = new Date(Math.ceil(Date.now() / 900_000) * 900_000 + 900_000).toISOString();
    const email = over.email ?? `guest${++slot}@example.test`;
    const r = (await book(A.dataId, { name: "Gia Guest", email, party: 2, starts_at: when, client_uuid: randomUUID() }, { source: "online", now: new Date(Date.now() - 60_000) })).reservation;
    const row = await sqlOne<{ deposit_invoice_id: string }>(`SELECT deposit_invoice_id FROM rest_reservations WHERE id = $1`, [r.id]);
    const invoiceId = String(row?.deposit_invoice_id);
    const pi = `pi_dep${++seq}`;
    await recordPayment({ invoiceId, provider: over.provider ?? "stripe", providerRef: over.provider ? `ref-${seq}` : pi, amountMinor: 2000, currency: "USD", accountId: over.provider ? null : acc1 });
    const tab = await openTab(A.dataId, null, { kind: "dine_in", table_ids: r.table_ids, reservation_id: r.id, client_uuid: randomUUID(), force: true });
    return { reservation: r, email, invoiceId, pi, tabId: tab.id };
  };
  const order = async (tabId: string, qty: number, seat?: number) => {
    const { addItems } = await import("@/lib/restaurant/tabs");
    return addItems(A.dataId, null, tabId, { lines: [{ item_id: beer, qty, ...(seat ? { seat } : {}) }], client_uuid: randomUUID(), fire: "all" });
  };
  const actor = () => ({ userId: A.userId, role: "owner" as const, ip: null });
  const pay = async (billId: string) => {
    const { payBill, quoteBill } = await import("@/lib/restaurant/bills");
    const q = await quoteBill(A.dataId, billId, {});
    return payBill(A.dataId, actor(), billId, { tenders: q.due_minor > 0 ? [{ method: "external", amount_minor: q.due_minor }] : [] });
  };
  const payWhole = async (tabId: string) => {
    const { splitTab } = await import("@/lib/restaurant/tabs");
    const t = await splitTab(A.dataId, tabId, { mode: "whole" });
    return pay(t.bills.find((b) => b.status === "open")?.id as string);
  };
  const free = async () => {
    await sql(`UPDATE rest_tables SET status = 'free', tab_id = NULL WHERE user_id = $1 AND id IN (SELECT t.id FROM rest_tables t LEFT JOIN rest_tabs b ON b.id = t.tab_id WHERE t.user_id = $1 AND COALESCE(b.status, 'closed') <> 'open')`, [A.dataId]);
    await sql(`DELETE FROM rest_table_claims WHERE user_id = $1`, [A.dataId]);
  };
  const state = (id: string) =>
    sqlOne<{ deposit_status: string; card_status: string; balance: string; card_id: string }>(`SELECT r.deposit_status, g.status AS card_status, g.balance_minor AS balance, g.id AS card_id FROM rest_reservations r JOIN gift_cards g ON g.id = r.deposit_card_id WHERE r.id = $1`, [id]);
  const returnRows = (id: string) => sql<{ id: string; status: string; amount_minor: string; error: string | null }>(`SELECT id, status, amount_minor, error FROM rest_deposit_returns WHERE reservation_id = $1 ORDER BY created_at`, [id]);
  const sentFor = (pi: string) => refunds.filter((r) => r.target === pi).reduce((s, r) => s + r.amount, 0);
  const booked = async (): Promise<Record<string, number>> => {
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await Promise.all([sweepOrg(A.dataId), sweepOrg(A.dataId)]);
    const rows = await sql<{ k: string; s: string }>(`SELECT COALESCE(a.system_key, a.subtype) AS k, SUM(l.credit_minor - l.debit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id WHERE e.user_id = $1 AND e.status <> 'draft' GROUP BY 1`, [A.dataId]);
    return Object.fromEntries(rows.map((r) => [r.k, Number(r.s)]));
  };
  const diff = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, (b[k] ?? 0) - (a[k] ?? 0)] as const).filter(([, v]) => v !== 0));
  const cardMail = (email: string) => sql<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%"gift_card"%'`, [A.dataId, email]);

  beforeAll(async () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY ||= "integration-only-encryption-key-0123456789";
    vi.stubGlobal("fetch", fakeFetch);
    sessionSecurity.lastAuthAt = Date.now();
    A = await createTestOrg("money14");
    setScope(A);
    contact = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle) VALUES ($1,$2,'general','Private Person','private@example.test','+15550009999','[]','customer')`, [contact, A.dataId]);
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(A.dataId, { enabled: true, base_currency: "USD", start_date: "2020-01-01" });
    acc2 = await connect(K2);
    acc1 = await connect(K1);
    const { createProduct } = await import("@/lib/inventory/products");
    const p = await createProduct(A.dataId, { name: "Beer", sku: `MB-${randomUUID().slice(0, 6)}`, kind: "product", unit: "each", unit_price_minor: 600, cost_minor: 0, currency: "USD", tax_rate_bp: 0, track_stock: false, stock_on_hand: 0, reorder_point: 0, active: true });
    const reg = await import("@/app/api/pos/registers/route");
    registerId = (await api<{ register: { id: string } }>(reg.POST, "/x", { json: { name: "Till", currency: "USD" }, expect: 201 })).body.register.id;
    const s = await import("@/app/api/pos/sessions/route");
    await api(s.POST, "/x", { json: { register_id: registerId, opening_float_minor: 0 }, expect: 201 });
    const st = await import("@/app/api/restaurant/settings/route");
    await api(st.PATCH, "/x", { method: "PATCH", json: { register_id: registerId, online: true, services: [{ name: "Always", days: [0, 1, 2, 3, 4, 5, 6], start_min: 0, end_min: 1439 }], slot_minutes: 15, min_notice_min: 0, deposit_mode: "flat", deposit_minor: 2000, deposit_min_party: 1 }, expect: 200 });
    const area = await setup("areas", { name: "Room" });
    for (let i = 1; i <= 6; i++) tables.push(await setup("tables", { name: `T${i}`, seats: 2, area_id: area }));
    const menu = await setup("menus", { name: "Menu" });
    const section = await setup("sections", { name: "Drinks", menu_id: menu });
    beer = await setup("items", { section_id: section, product_id: p.id, name: "Beer", course: 1 });
  });
  beforeEach(async () => {
    refundMode = "ok";
    intentMode = "ok";
    vi.stubGlobal("fetch", fakeFetch);
    await free();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    vi.unstubAllGlobals();
    await cleanupDataIds([A.dataId]);
    await sql(`DELETE FROM payment_events WHERE payment_account_id = ANY($1)`, [[acc1, acc2]]);
  });

  /* ── table deposits ───────────────────────────────────────────────── */

  it("a deposit larger than the bill: the rest goes back to the payment once, the books lose exactly that liability", async () => {
    const g = await seated();
    await order(g.tabId, 2);
    const before = await booked();
    await payWhole(g.tabId);
    expect(sentFor(g.pi)).toBe(800);
    expect(refunds.filter((r) => r.target === g.pi)).toHaveLength(1);
    expect(await state(g.reservation.id)).toMatchObject({ deposit_status: "applied", card_status: "redeemed", balance: "0" });
    expect(await returnRows(g.reservation.id)).toMatchObject([{ status: "returned", amount_minor: "800" }]);
    // The deposit's invoice stays paid, so nobody asks the guest for the 8.00 again.
    expect(await inv(g.invoiceId)).toMatchObject({ status: "paid", paid_minor: "2000" });
    // 12.00 of beer sold from 20.00 held; 8.00 left through the provider. No income beyond the sale.
    expect(diff(before, await booked())).toEqual({ gift_card_liability: -2000, revenue: 1200, clearing: 800 });
    const { sweepDepositReturns } = await import("@/lib/restaurant/deposit-returns");
    await Promise.all([1, 2, 3].map(() => sweepDepositReturns(50, later(3_600_000))));
    expect(sentFor(g.pi)).toBe(800);
    expect(await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%deposit_refunded%'`, [A.dataId, g.email])).toHaveLength(1);
    expect(await cardMail(g.email)).toHaveLength(0);
  });

  it("closing at the same moment, from several places, sends one refund", async () => {
    const g = await seated();
    await order(g.tabId, 1);
    await payWhole(g.tabId);
    // A second one whose close and sweeps all race.
    const h = await seated();
    await order(h.tabId, 1);
    const { splitTab } = await import("@/lib/restaurant/tabs");
    const { returnLeftoverDeposits, sweepDepositReturns } = await import("@/lib/restaurant/deposit-returns");
    const bill = (await splitTab(A.dataId, h.tabId, { mode: "whole" })).bills.find((b) => b.status === "open")?.id as string;
    const results = await Promise.allSettled([pay(bill), pay(bill), pay(bill)]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    await Promise.all([...[1, 2, 3].map(() => returnLeftoverDeposits(A.dataId, h.tabId)), ...[1, 2].map(() => sweepDepositReturns(50, later(2 * 60_000)))]);
    expect(sentFor(h.pi)).toBe(1400);
    expect(sentFor(g.pi)).toBe(1400);
    expect((await returnRows(h.reservation.id)).map((r) => r.status)).toEqual(["returned"]);
  });

  it("two bills on one tab: the deposit is used bill by bill, only what is left at the end goes back", async () => {
    const g = await seated();
    await order(g.tabId, 1, 1);
    await order(g.tabId, 1, 2);
    const { splitTab } = await import("@/lib/restaurant/tabs");
    const bills = (await splitTab(A.dataId, g.tabId, { mode: "seat" })).bills.filter((b) => b.status === "open");
    expect(bills).toHaveLength(2);
    await pay(bills[0].id);
    expect(sentFor(g.pi)).toBe(0);
    expect(await state(g.reservation.id)).toMatchObject({ balance: "1400", card_status: "active" });
    await pay(bills[1].id);
    expect(sentFor(g.pi)).toBe(800);
    expect(await state(g.reservation.id)).toMatchObject({ balance: "0", deposit_status: "applied" });
  });

  it("the provider refuses: the guest is emailed a code that works, staff are told, the books are as before", async () => {
    const g = await seated();
    await order(g.tabId, 2);
    const before = await booked();
    refundMode = "reject";
    await payWhole(g.tabId);
    expect(sentFor(g.pi)).toBe(0);
    expect(await state(g.reservation.id)).toMatchObject({ deposit_status: "credit", card_status: "active", balance: "800" });
    expect(await returnRows(g.reservation.id)).toMatchObject([{ status: "credited" }]);
    expect(await inv(g.invoiceId)).toMatchObject({ status: "paid", paid_minor: "2000" });
    const mails = await cardMail(g.email);
    expect(mails).toHaveLength(1);
    const code = /[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}/.exec(mails[0].body)?.[0] as string;
    const { findUsableCard } = await import("@/lib/engagement/giftcards");
    expect(await findUsableCard(A.dataId, code)).toMatchObject({ id: (await state(g.reservation.id))?.card_id, balance_minor: 800 });
    expect(await sql(`SELECT id FROM notifications WHERE user_id = $1 AND title = 'A table deposit could not be refunded' AND body LIKE '%emailed%'`, [A.dataId])).toHaveLength(1);
    // Only the sale happened: the card still owes the rest.
    expect(diff(before, await booked())).toEqual({ gift_card_liability: -1200, revenue: 1200 });
    // It is the guest's now: no sweep takes it away again, even when the provider would accept.
    refundMode = "ok";
    const { sweepDepositReturns } = await import("@/lib/restaurant/deposit-returns");
    await sweepDepositReturns(50, later(3_600_000));
    expect(sentFor(g.pi)).toBe(0);
    expect(await cardMail(g.email)).toHaveLength(1);
  });

  it("a lost answer is settled without a second refund; one that never arrived ends in a gift card", async () => {
    const { runPaymentsTick } = await import("@/lib/payments/cron");
    const g = await seated();
    await order(g.tabId, 2);
    refundMode = "lose_answer";
    await payWhole(g.tabId);
    expect(sentFor(g.pi)).toBe(800);
    refundMode = "ok";
    await runPaymentsTick(100, later(20 * 60_000));
    await runPaymentsTick(100, later(40 * 60_000));
    expect(sentFor(g.pi)).toBe(800);
    expect(await inv(g.invoiceId)).toMatchObject({ status: "paid", paid_minor: "2000" });
    expect(await state(g.reservation.id)).toMatchObject({ deposit_status: "applied", balance: "0" });

    const h = await seated();
    await order(h.tabId, 2);
    refundMode = "lose_request";
    await payWhole(h.tabId);
    expect(await state(h.reservation.id)).toMatchObject({ balance: "0" });
    refundMode = "reject";
    await Promise.all([runPaymentsTick(100, later(60 * 60_000)), runPaymentsTick(100, later(60 * 60_000))]);
    expect(sentFor(h.pi)).toBe(0);
    expect(await state(h.reservation.id)).toMatchObject({ deposit_status: "credit", card_status: "active", balance: "800" });
    expect(await cardMail(h.email)).toHaveLength(1);
    expect(await inv(h.invoiceId)).toMatchObject({ status: "paid", paid_minor: "2000" });

    // Went out and bounced days later.
    const k = await seated();
    await order(k.tabId, 2);
    refundMode = "ok";
    await payWhole(k.tabId);
    const re = refunds.find((r) => r.target === k.pi) as Refund;
    const bounced = { type: "refund.failed", data: { object: { id: re.id, payment_intent: k.pi, status: "failed", amount: 800, currency: "usd", metadata: re.metadata } } };
    await webhook({ id: `evt_${randomUUID()}`, ...bounced });
    await webhook({ id: `evt_${randomUUID()}`, ...bounced });
    expect(await state(k.reservation.id)).toMatchObject({ deposit_status: "credit", card_status: "active", balance: "800" });
    expect(await cardMail(k.email)).toHaveLength(1);
    expect(await inv(k.invoiceId)).toMatchObject({ status: "paid", paid_minor: "2000" });
  });

  it("a process that died at any step is finished by the sweep, once", async () => {
    const { sweepDepositReturns } = await import("@/lib/restaurant/deposit-returns");
    const g = await seated();
    await order(g.tabId, 2);
    await payWhole(g.tabId);
    // Died after the card was debited, after its payment was written, after the claim on the payment (the provider had answered).
    for (const status of ["claimed", "held", "refunding"] as const) {
      const row = (await returnRows(g.reservation.id))[0];
      if (status !== "refunding") await sql(`UPDATE invoice_payments SET refunded_minor = 0, refund_ref = NULL WHERE invoice_id = $1 AND provider = 'stripe'`, [g.invoiceId]);
      await sql(`UPDATE rest_deposit_returns SET status = $2, open_key = $3, claimed_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [row.id, status, g.reservation.id]);
      await Promise.all([sweepDepositReturns(), sweepDepositReturns()]);
      expect((await returnRows(g.reservation.id)).map((r) => r.status)).toEqual(["returned"]);
      expect(sentFor(g.pi)).toBe(800);
      expect(await inv(g.invoiceId)).toMatchObject({ status: "paid", paid_minor: "2000" });
      expect(await sqlOne(`SELECT refunded_minor FROM invoice_payments WHERE invoice_id = $1 AND provider = 'stripe'`, [g.invoiceId])).toEqual({ refunded_minor: "800" });
      expect(await state(g.reservation.id)).toMatchObject({ balance: "0" });
    }
  });

  it("paid in cash: a gift card instead; refunded on the invoice: the bill cannot have it too; a refunded dish goes back as well", async () => {
    const c = await seated({ provider: "cash" });
    await order(c.tabId, 1);
    await payWhole(c.tabId);
    expect(await state(c.reservation.id)).toMatchObject({ deposit_status: "credit", balance: "1400" });
    expect(await cardMail(c.email)).toHaveLength(1);

    const g = await seated();
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const p = await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider = 'stripe'`, [g.invoiceId]);
    await refundPayment(A.dataId, g.invoiceId, { paymentId: p?.id as string, amount_minor: 1500, reason: "by hand" });
    await order(g.tabId, 2);
    const { splitTab } = await import("@/lib/restaurant/tabs");
    const { quoteBill } = await import("@/lib/restaurant/bills");
    const bill = (await splitTab(A.dataId, g.tabId, { mode: "whole" })).bills.find((b) => b.status === "open")?.id as string;
    expect(await quoteBill(A.dataId, bill, {})).toMatchObject({ deposit_minor: 500, due_minor: 700 });
    await pay(bill);
    expect(sentFor(g.pi)).toBe(1500);

    const h = await seated();
    await order(h.tabId, 2);
    const paid = await payWhole(h.tabId);
    expect(sentFor(h.pi)).toBe(800);
    const { refundSale } = await import("@/lib/pos/sales");
    await refundSale(A.dataId, actor(), paid.sale.id, { lines: [{ line: 0, qty: 1 }] } as Parameters<typeof refundSale>[3]);
    const { sweepDepositReturns } = await import("@/lib/restaurant/deposit-returns");
    await Promise.all([sweepDepositReturns(50, later(5 * 60_000)), sweepDepositReturns(50, later(5 * 60_000))]);
    expect(sentFor(h.pi)).toBe(1400);
    expect(await state(h.reservation.id)).toMatchObject({ balance: "0" });
    expect((await returnRows(h.reservation.id)).map((r) => [r.status, r.amount_minor])).toEqual([["returned", "800"], ["returned", "600"]]);
  });

  /* ── webhooks ─────────────────────────────────────────────────────── */

  it("an event whose process died is applied when the provider sends it again, and only then", async () => {
    const id = await invoice(5000);
    const eventId = `evt_${randomUUID()}`;
    const evt = { id: eventId, type: "checkout.session.completed", data: { object: { id: `cs_x${++seq}`, mode: "payment", payment_status: "paid", amount_total: 5000, currency: "usd", payment_intent: `pi_x${seq}`, metadata: { invoice_id: id } } } };
    const key = `${acc1}:${eventId}`;
    await sql(`INSERT INTO payment_events (id, provider, provider_event_id, payload, payment_account_id, state, processed_at) VALUES ($1, 'stripe', $2, '{}', $3, 'open', NOW())`, [randomUUID(), key, acc1]);
    // Still being applied, as far as anyone can tell: come back later.
    expect((await webhook(evt, 409)).error).toBe("in_progress");
    expect((await inv(id))?.status).toBe("sent");
    await sql(`UPDATE payment_events SET processed_at = NOW() - INTERVAL '10 minutes' WHERE provider_event_id = $1`, [key]);
    const all = await Promise.all([1, 2, 3].map(() => webhook(evt, [200, 409])));
    expect(all.filter((x) => x.invoiceId === id)).toHaveLength(1);
    expect(await inv(id)).toMatchObject({ status: "paid", paid_minor: "5000" });
    expect((await webhook(evt)).replay).toBe(true);
    // Died between writing the payment and updating the invoice.
    await sql(`UPDATE invoices SET status = 'sent', paid_minor = 0 WHERE id = $1`, [id]);
    await sql(`UPDATE payment_events SET state = 'open', processed_at = NOW() - INTERVAL '10 minutes' WHERE provider_event_id = $1`, [key]);
    await webhook(evt);
    expect(await inv(id)).toMatchObject({ status: "paid", paid_minor: "5000" });
  });

  it("a refund made in the dashboard that bounces counts again, once", async () => {
    const id = await invoice(3000);
    const { recordPayment } = await import("@/lib/money/invoices");
    await recordPayment({ invoiceId: id, provider: "stripe", providerRef: `pi_d${++seq}`, amountMinor: 3000, currency: "USD", accountId: acc1 });
    const pi = `pi_d${seq}`;
    const re = { id: `re_d${seq}`, payment_intent: pi, amount: 1000, currency: "usd", metadata: {} };
    const send = (type: string, status: string) => webhook({ id: `evt_${randomUUID()}`, type, data: { object: { ...re, status } } });
    await Promise.all([send("refund.created", "pending"), send("refund.updated", "pending")]);
    expect(await inv(id)).toMatchObject({ status: "partially_paid", paid_minor: "2000" });
    await send("refund.failed", "failed");
    await send("refund.failed", "failed");
    expect(await inv(id)).toMatchObject({ status: "paid", paid_minor: "3000" });
  });

  /* ── charges ──────────────────────────────────────────────────────── */

  const charge = async (over: Partial<Parameters<(typeof import("@/lib/payments/charges"))["chargeSavedOnce"]>[0]> & { invoiceId: string; key: string }) => {
    const { chargeSavedOnce } = await import("@/lib/payments/charges");
    return chargeSavedOnce({ dataId: A.dataId, source: { kind: "membership", id: randomUUID() }, accountId: acc1, providerId: "stripe", paymentRef: "cus_1:pm_1", amountMinor: 4000, currency: "USD", description: "x", ...over });
  };

  it("two different charges for one invoice at the same moment never both go out", async () => {
    for (let round = 0; round < 4; round++) {
      const id = await invoice(4000);
      const before = intents.length;
      const keys = [randomUUID(), randomUUID(), randomUUID()];
      const res = await Promise.all(keys.map((key) => charge({ invoiceId: id, key })));
      expect(intents.length - before).toBeLessThanOrEqual(1);
      expect(res.filter((r) => r.outcome === "succeeded").length).toBeLessThanOrEqual(1);
      for (const r of res) expect(["succeeded", "busy"]).toContain(r.outcome);
      // Nothing is stuck: the next try goes through.
      if (!res.some((r) => r.outcome === "succeeded")) expect((await charge({ invoiceId: id, key: keys[0] })).outcome).toBe("succeeded");
    }
  });

  it("a lost charge is asked for where it was made, even after the card moved to another account", async () => {
    const id = await invoice(4000);
    const key = randomUUID();
    const lost: Intent = { id: `pi_l${++seq}`, key: K2, customer: "cus_old", amount: 4000, status: "succeeded", metadata: { charge_key: key } };
    intents.push(lost);
    await sql(`INSERT INTO payment_charges (id, user_id, charge_key, payment_account_id, provider, source_kind, source_id, invoice_id, payment_ref, amount_minor, currency, status, attempts) VALUES ($1,$2,$3,$4,'stripe','membership',$5,$6,'cus_old:pm_old',4000,'USD','unknown',1)`, [randomUUID(), A.dataId, key, acc2, randomUUID(), id]);
    const before = intents.length;
    // The customer saved a new card, on account 1. The money is already in account 2.
    expect(await charge({ invoiceId: id, key, paymentRef: "cus_new:pm_new" })).toMatchObject({ outcome: "succeeded", accountId: acc2, providerRef: lost.id });
    expect(intents.length).toBe(before);

    // Nothing there yet: not charged elsewhere before it is certain, then charged once on the new card.
    const key2 = randomUUID();
    const id2 = await invoice(4000);
    await sql(`INSERT INTO payment_charges (id, user_id, charge_key, payment_account_id, provider, source_kind, source_id, invoice_id, payment_ref, amount_minor, currency, status, attempts) VALUES ($1,$2,$3,$4,'stripe','membership',$5,$6,'cus_old:pm_old',4000,'USD','unknown',1)`, [randomUUID(), A.dataId, key2, acc2, randomUUID(), id2]);
    expect((await charge({ invoiceId: id2, key: key2, paymentRef: "cus_new:pm_new" })).outcome).toBe("unknown");
    expect(intents.length).toBe(before);
    await sql(`UPDATE payment_charges SET claimed_at = NULL, created_at = NOW() - INTERVAL '2 hours' WHERE charge_key = $1`, [key2]);
    expect(await charge({ invoiceId: id2, key: key2, paymentRef: "cus_new:pm_new" })).toMatchObject({ outcome: "succeeded", accountId: acc1 });
    expect(intents.length).toBe(before + 1);
    expect(intents.at(-1)).toMatchObject({ key: K1, customer: "cus_new" });
  });

  it("a card taken off file is never charged by a retry", async () => {
    const id = await invoice(4000);
    const key = randomUUID();
    intentMode = "lose_request";
    expect((await charge({ invoiceId: id, key })).outcome).toBe("unknown");
    const before = intents.length;
    const again = async () => {
      await sql(`UPDATE payment_charges SET claimed_at = NULL WHERE charge_key = $1`, [key]);
      return charge({ invoiceId: id, key, paymentRef: "" });
    };
    expect((await again()).outcome).toBe("unknown");
    await sql(`UPDATE payment_charges SET created_at = NOW() - INTERVAL '2 hours' WHERE charge_key = $1`, [key]);
    expect(await again()).toEqual({ outcome: "failed", error: "card_removed" });
    expect(intents.length).toBe(before);
  });

  it("charged, then the process died: the invoice hears of it from the sweep or the webhook, once", async () => {
    const { settleUnknownCharges } = await import("@/lib/payments/charges");
    const id = await invoice(4000);
    const key = randomUUID();
    const res = await charge({ invoiceId: id, key });
    expect(res.outcome).toBe("succeeded");
    expect((await inv(id))?.paid_minor).toBe("0");
    await Promise.all([settleUnknownCharges(50, later(20 * 60_000)), settleUnknownCharges(50, later(20 * 60_000))]);
    expect(await inv(id)).toMatchObject({ status: "paid", paid_minor: "4000" });

    const id2 = await invoice(4000);
    const key2 = randomUUID();
    const res2 = await charge({ invoiceId: id2, key: key2 });
    const pi = res2.outcome === "succeeded" ? res2.providerRef : "";
    for (let i = 0; i < 2; i++) await webhook({ id: `evt_${randomUUID()}`, type: "payment_intent.succeeded", data: { object: { id: pi, amount_received: 4000, currency: "usd", metadata: { charge_key: key2 } } } });
    expect(await inv(id2)).toMatchObject({ status: "paid", paid_minor: "4000" });
  });

  it("a gift whose charge is confirmed late keeps the account that took it", async () => {
    const { settleCharge, chargeByKey } = await import("@/lib/payments/charges");
    const donation = randomUUID();
    await sql(`INSERT INTO fund_donations (id, user_id, donor_name, amount_minor, fee_minor, fee_covered, total_minor, net_minor, currency, method, provider, status, source, anonymous, idempotency_key) VALUES ($1,$2,'D',2500,0,FALSE,2500,2500,'USD','card','stripe','pending','web',FALSE,$3)`, [donation, A.dataId, randomUUID()]);
    const key = `${donation}:1`;
    await sql(`INSERT INTO payment_charges (id, user_id, charge_key, payment_account_id, provider, source_kind, source_id, invoice_id, payment_ref, amount_minor, currency, status, attempts) VALUES ($1,$2,$3,$4,'stripe','donation',$5,NULL,'cus_1:pm_1',2500,'USD','unknown',1)`, [randomUUID(), A.dataId, key, acc1, donation]);
    const row = await chargeByKey(A.dataId, acc1, key);
    await settleCharge(row as NonNullable<typeof row>, { status: "succeeded", providerRef: "pi_gift" });
    expect(await sqlOne(`SELECT status, provider_ref, payment_account_id FROM fund_donations WHERE id = $1`, [donation])).toEqual({ status: "succeeded", provider_ref: "pi_gift", payment_account_id: acc1 });
  });

  it("too much came in: looked at from several places at once it is held once, and not given back after a refund by hand", async () => {
    const { checkOverpayment, resolveHold } = await import("@/lib/payments/holds");
    const { refundPayment } = await import("@/lib/money/credit-notes");
    for (let round = 0; round < 4; round++) {
      const id = await invoice(4000);
      const { insertPaymentRow, recomputeInvoiceStatus } = await import("@/lib/money/invoices");
      for (const ref of [`pi_o${++seq}`, `pi_o${++seq}`]) await insertPaymentRow({ invoiceId: id, provider: "stripe", providerRef: ref, amountMinor: 4000, currency: "USD", status: "succeeded", accountId: acc1 });
      await recomputeInvoiceStatus(id);
      await Promise.all([1, 2, 3, 4].map(() => checkOverpayment(A.dataId, id)));
      const held = await sql<{ id: string; payment_id: string; amount_minor: string }>(`SELECT id, payment_id, amount_minor FROM payment_holds WHERE invoice_id = $1 AND status = 'held'`, [id]);
      expect(held).toMatchObject([{ amount_minor: "4000" }]);
      // Somebody refunds the other payment on the invoice itself.
      const other = await sqlOne<{ id: string; provider_ref: string }>(`SELECT id, provider_ref FROM invoice_payments WHERE invoice_id = $1 AND id <> $2`, [id, held[0].payment_id]);
      await refundPayment(A.dataId, id, { paymentId: other?.id as string, amount_minor: 4000, reason: "twice" });
      const sent = refunds.length;
      await expect(resolveHold(A.dataId, held[0].id, "refund", A.userId)).rejects.toMatchObject({ code: "not_overpaid" });
      expect(refunds.length).toBe(sent);
    }
  });

  /* ── refunds back to a gift card or a deposit ─────────────────────── */

  it("money back to a gift card or a deposit is written with the payment: both or neither, and once", async () => {
    const gc = await import("@/lib/engagement/giftcards");
    const { applyGiftCardToInvoice } = await import("@/lib/engagement/discounts");
    const { requestDeposit, markDepositPaid, applyDepositsToInvoice, returnDepositPayment } = await import("@/lib/payment-plans/deposits");
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const paymentOf = async (invoiceId: string) => (await sqlOne<{ id: string; provider_ref: string; refunded_minor: string | null }>(`SELECT id, provider_ref, refunded_minor FROM invoice_payments WHERE invoice_id = $1`, [invoiceId]))!;
    const refundedOf = async (invoiceId: string) => Number((await paymentOf(invoiceId)).refunded_minor ?? 0);
    const refuse = async () => { throw new Error("claim refused"); };

    const { card } = await gc.issueGiftCard(A.dataId, { amountMinor: 3000, currency: "USD", issuedVia: "storefront", sendEmail: false });
    const byCard = await invoice(3000);
    await applyGiftCardToInvoice(A.dataId, byCard, card);
    const dep = (await requestDeposit(A.dataId, { dedupeKey: `t:${randomUUID()}`, sourceKind: "manual", contactId: contact, label: "Deposit", terms: { amount_minor: 3000, currency: "USD", refundable: true, cutoff_hours: 0, hold_minutes: 60 }, notify: false })).deposit;
    await markDepositPaid(A.dataId, dep.id, { provider: "stripe", providerRef: `pi_g${++seq}`, accountId: acc1 });
    const byDeposit = await invoice(3000);
    await sql(`UPDATE deposits SET invoice_id = $2 WHERE id = $1`, [dep.id, byDeposit]);
    await applyDepositsToInvoice(A.dataId, byDeposit);
    const balance = async () => (await gc.getGiftCard(A.dataId, card.id))?.balance_minor;
    const applied = async () => Number((await sqlOne<{ applied_minor: string }>(`SELECT applied_minor FROM deposits WHERE id = $1`, [dep.id]))?.applied_minor);
    expect([await balance(), await applied()]).toEqual([0, 3000]);

    // The payment cannot be claimed: nothing moves.
    const cardPay = await paymentOf(byCard);
    const depPay = await paymentOf(byDeposit);
    await expect(gc.refundGiftCardPayment(A.dataId, cardPay.provider_ref, 1000, byCard, 0, refuse)).rejects.toThrow("claim refused");
    await expect(returnDepositPayment(A.dataId, depPay.provider_ref, 1000, 1000, refuse)).rejects.toThrow("claim refused");
    expect([await balance(), await applied()]).toEqual([0, 3000]);

    // The money cannot be moved (its ledger row is taken): the payment is not marked as refunded.
    const blocker = randomUUID();
    await sql(`INSERT INTO gift_card_ledger (id, user_id, gift_card_id, kind, amount_minor, balance_after, ref_kind, ref_id) VALUES ($1,$2,$3,'refund',0,0,'invoice_refund',$4)`, [blocker, A.dataId, card.id, `${byCard}:${cardPay.provider_ref}:0`]);
    await expect(refundPayment(A.dataId, byCard, { paymentId: cardPay.id, amount_minor: 1000 })).rejects.toThrow(/already refunded/);
    expect([await balance(), await refundedOf(byCard)]).toEqual([0, 0]);
    await sql(`DELETE FROM gift_card_ledger WHERE id = $1`, [blocker]);

    // At the same moment: whatever was accepted is on the card and on the payment, the same amount on both.
    for (const [invoiceId, pay, back] of [[byCard, cardPay, balance], [byDeposit, depPay, async () => 3000 - (await applied())]] as const) {
      const out = await Promise.allSettled([1, 2].map(() => refundPayment(A.dataId, invoiceId, { paymentId: pay.id, amount_minor: 2000 })));
      expect(out.filter((o) => o.status === "fulfilled")).toHaveLength(1);
      expect([await back(), await refundedOf(invoiceId)]).toEqual([2000, 2000]);
      await refundPayment(A.dataId, invoiceId, { paymentId: pay.id, amount_minor: 1000 });
      expect([await back(), await refundedOf(invoiceId)]).toEqual([3000, 3000]);
      // The rows that carried the rest of the work are gone.
      expect(await sql(`SELECT id FROM payment_refunds WHERE invoice_id = $1`, [invoiceId])).toEqual([]);
    }
  });

  /* ── refunds settled by a person ──────────────────────────────────── */

  it("a deposit refund settled by a person is never sent again by the sweep", async () => {
    const { markDepositPaid, refundDeposit, requestDeposit, resolveStuckRefund } = await import("@/lib/payment-plans/deposits");
    const { runPaymentsTick } = await import("@/lib/payments/cron");
    for (const answer of ["refunded", "not_refunded"] as const) {
      const pi = `pi_s${++seq}`;
      const d = (await requestDeposit(A.dataId, { dedupeKey: `t:${randomUUID()}`, sourceKind: "manual", contactId: contact, label: "Deposit", terms: { amount_minor: 1000, currency: "USD", refundable: true, cutoff_hours: 0, hold_minutes: 60 }, notify: false })).deposit;
      await markDepositPaid(A.dataId, d.id, { provider: "stripe", providerRef: pi, accountId: acc1 });
      refundMode = "lose_request";
      await expect(refundDeposit(A.dataId, d.id, {})).rejects.toThrow(/not confirmed/);
      await sql(`UPDATE deposits SET op_at = NULL WHERE id = $1`, [d.id]);
      refundMode = "ok";
      // While it is being sent, nobody can settle it by hand.
      await sql(`UPDATE payment_refunds SET claimed_at = NOW() WHERE source_id = $1`, [d.id]);
      await expect(resolveStuckRefund(A.dataId, d.id, answer)).rejects.toMatchObject({ code: "busy" });
      await sql(`UPDATE payment_refunds SET claimed_at = NULL WHERE source_id = $1`, [d.id]);
      await resolveStuckRefund(A.dataId, d.id, answer);
      await runPaymentsTick(100, later(30 * 60_000));
      expect(sentFor(pi)).toBe(0);
      if (answer === "not_refunded") {
        await refundDeposit(A.dataId, d.id, {});
        await runPaymentsTick(100, later(60 * 60_000));
        expect(sentFor(pi)).toBe(1000);
      }
      expect(await sqlOne(`SELECT status, refunded_minor FROM deposits WHERE id = $1`, [d.id])).toEqual({ status: "refunded", refunded_minor: "1000" });
    }
  });

  /* ── others ───────────────────────────────────────────────────────── */

  it("an anonymous form never sends a stored customer's name or phone to the provider's page", async () => {
    const { startSetup } = await import("@/lib/payments/setups");
    const before = customers.length;
    await startSetup(A.dataId, { purpose: "gift", targetId: randomUUID(), contactId: contact, typed: { name: "Someone Else", email: "private@example.test", phone: null }, currency: "USD", returnUrl: "https://app.test/give/x/y" });
    expect(customers.length).toBe(before + 1);
    expect(JSON.stringify(customers.at(-1))).not.toContain("+15550009999");
    expect(JSON.stringify(customers.at(-1))).not.toContain("Private Person");
  });

  it("commission: money paid twice and given back once takes nothing back; a real refund does", async () => {
    const { recordPayment } = await import("@/lib/money/invoices");
    const { accrueOrg } = await import("@/lib/sales/commissions");
    const id = await invoice(10_000);
    await recordPayment({ invoiceId: id, provider: "bank", providerRef: "one", amountMinor: 10_000, currency: "USD" });
    const entry = randomUUID();
    await sql(`INSERT INTO sales_commission_entries (id, user_id, source_key, kind, plan_id, member_user_id, invoice_id, base_minor, currency, period_key, earned_at) VALUES ($1,$2,$3,'earn',$4,'rep',$5,10000,'USD','2026-01',NOW())`, [entry, A.dataId, `earn:${id}:p`, randomUUID(), id]);
    await recordPayment({ invoiceId: id, provider: "bank", providerRef: "two", amountMinor: 10_000, currency: "USD" });
    await sql(`UPDATE invoice_payments SET refunded_minor = 10000, refunded_at = NOW() - INTERVAL '1 hour' WHERE invoice_id = $1 AND provider_ref = 'two'`, [id]);
    expect((await accrueOrg(A.dataId)).clawed).toBe(0);
    await sql(`UPDATE invoice_payments SET refunded_minor = 2500, refunded_at = NOW() - INTERVAL '1 hour' WHERE invoice_id = $1 AND provider_ref = 'one'`, [id]);
    await Promise.all([accrueOrg(A.dataId), accrueOrg(A.dataId)]);
    expect(await sql(`SELECT base_minor::int AS b FROM sales_commission_entries WHERE ref_entry_id = $1`, [entry])).toEqual([{ b: -2500 }]);
  });

  it("property deposit: money refunded on its invoice cannot be handed back a second time", async () => {
    const { ensureDeposit, releaseDeposit, getDeposit } = await import("@/lib/property/deposits");
    const { recordPayment } = await import("@/lib/money/invoices");
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const d = await ensureDeposit(A.dataId, { refKind: "lease", refId: randomUUID(), contactId: contact, currency: "USD", amountMinor: 9000, dueDate: new Date().toISOString().slice(0, 10), label: "Deposit", send: false });
    const pi = `pi_p${++seq}`;
    await recordPayment({ invoiceId: d?.invoice_id as string, provider: "stripe", providerRef: pi, amountMinor: 9000, currency: "USD", accountId: acc1 });
    const p = await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [d?.invoice_id]);
    await refundPayment(A.dataId, d?.invoice_id as string, { paymentId: p?.id as string, amount_minor: 4000, reason: "on the invoice" });
    await expect(releaseDeposit(A.dataId, d?.id as string, { amount_minor: 9000, kind: "refund", method: "bank", note: "end of lease" }, A.userId)).rejects.toMatchObject({ code: "not_enough_held" });
    await releaseDeposit(A.dataId, d?.id as string, { amount_minor: 2000, kind: "refund", method: "provider", note: "end of lease" }, A.userId);
    expect(sentFor(pi)).toBe(6000);
    await Promise.allSettled([1, 2].map(() => releaseDeposit(A.dataId, d?.id as string, { amount_minor: 3000, kind: "refund", method: "bank", note: "end of lease" }, A.userId)));
    expect(await getDeposit(A.dataId, d?.id as string)).toMatchObject({ received_minor: 5000, released_minor: 5000, held_minor: 0 });
  });
});
