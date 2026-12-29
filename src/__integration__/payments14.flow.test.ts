/**
 * Workspace payment accounts end to end. Every provider call is answered by a fake in this file; nothing is run
 * against a live account.
 *   connect (roles, step up, read only check, encrypted, never returned) → webhook secret → choose → pay link →
 *   checkout on the workspace's own keys → signed webhook → tenant isolation, replay, forgery → refunds through the
 *   same account (races, lost answers, returned refunds, dashboard refunds, disputes) → saved cards (memberships,
 *   plans, cards on file, regular gifts) with lost answers and bank confirmation → paid twice: held, refunded or
 *   credited → disconnect.
 */
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, eventsFor, expectEvent, sessionSecurity, setScope, sql, sqlOne, type TestOrg } from "./setup";
import type { AccountDTO, AccountUse } from "@/lib/payments/accounts";
import type { HoldDTO } from "@/lib/payments/holds";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const KEY = { a: `rk_test_${"A".repeat(24)}`, b: `rk_test_${"B".repeat(24)}`, bad: `rk_test_${"X".repeat(24)}` };
const ACCT: Record<string, string> = { [KEY.a]: "acct_A", [KEY.b]: "acct_B" };
const WH = { a: `whsec_${"a".repeat(32)}`, b: `whsec_${"b".repeat(32)}` };

/* ── fake provider ───────────────────────────────────────────────────── */

interface Session { id: string; mode: string; status: string; customer?: string; payment_intent?: string; metadata: Record<string, string>; amount?: number }
interface Intent { id: string; customer: string; amount: number; currency: string; status: string; metadata: Record<string, string> }
interface Refund { id: string; target: string; amount: number; status: string; metadata: Record<string, string> }
class FakeAccount {
  sessions = new Map<string, Session>();
  intents: Intent[] = [];
  refunds: Refund[] = [];
  byKey = new Map<string, unknown>();
  n = 0;
  constructor(public name: string) {}
  id(prefix: string): string {
    this.n += 1;
    return `${prefix}_${this.name}${this.n}`;
  }
}
const accounts = new Map<string, FakeAccount>();
let calls: Array<{ key: string; method: string; path: string; form: Record<string, string>; idem: string | null }> = [];
/** What happens to the next matching call: the answer is lost after (or before) it took effect, or the card acts up. */
let next: { intents?: "lose_answer" | "lose_request" | "requires_action" | "decline" | "processing"; refunds?: "lose_answer" | "lose_request" | "reject"; down?: boolean } = {};

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const u = new URL(String(input));
  if (u.origin !== "https://api.stripe.com") throw new Error(`unexpected network call to ${u.origin}`);
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const key = (headers.Authorization ?? "").replace("Bearer ", "");
  const path = u.pathname.replace("/v1", "");
  const form = Object.fromEntries(init?.method === "POST" ? new URLSearchParams(String(init.body ?? "")) : u.searchParams);
  const idem = headers["Idempotency-Key"] ?? null;
  calls.push({ key, method: init?.method ?? "GET", path, form, idem });
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const acct = accounts.get(key);
  if (!acct) return answer({ error: { message: `Invalid API Key provided: ${key}` } }, 401);
  if (next.down) throw new Error("ECONNRESET");
  const meta = Object.fromEntries(Object.entries(form).flatMap(([k, v]) => { const m = /^metadata\[(.+)\]$/.exec(k); return m ? [[m[1], v]] : []; }));
  if (idem && acct.byKey.has(idem)) return answer(acct.byKey.get(idem));
  const keep = (body: unknown) => { if (idem) acct.byKey.set(idem, body); return answer(body); };

  if (path === "/balance") return answer({ livemode: false });
  if (path === "/account") return answer({ id: ACCT[key], charges_enabled: true, country: "US", settings: { dashboard: { display_name: `Shop ${acct.name}` } } });
  if (path === "/customers" && init?.method === "POST") return keep({ id: acct.id("cus") });
  if (path === "/checkout/sessions" && init?.method === "POST") {
    const s: Session = { id: acct.id("cs"), mode: form.mode, status: "open", customer: form.customer, metadata: meta, amount: Number(form["line_items[0][price_data][unit_amount]"] ?? 0) };
    acct.sessions.set(s.id, s);
    return keep({ id: s.id, url: `https://checkout.stripe.test/${s.id}` });
  }
  const sess = /^\/checkout\/sessions\/(.+)$/.exec(path);
  if (sess) {
    const s = acct.sessions.get(sess[1]);
    if (!s) return answer({ error: { type: "invalid_request_error", code: "resource_missing" } }, 404);
    return answer({ ...s, setup_intent: s.mode === "setup" ? { status: s.status === "complete" ? "succeeded" : "requires_payment_method", payment_method: s.status === "complete" ? `pm_${s.id}` : null } : null });
  }
  if (path.startsWith("/payment_methods/")) return answer({ card: { brand: "visa", last4: "4242" } });
  if (path === "/payment_intents" && init?.method === "POST") {
    const how = next.intents;
    delete next.intents;
    if (how === "lose_request") throw new Error("ETIMEDOUT");
    const status = how === "requires_action" ? "requires_action" : how === "decline" ? "requires_payment_method" : how === "processing" ? "processing" : "succeeded";
    const pi: Intent = { id: acct.id("pi"), customer: form.customer, amount: Number(form.amount), currency: form.currency, status, metadata: meta };
    acct.intents.push(pi);
    if (how === "decline") return answer({ error: { type: "card_error", code: "card_declined", payment_intent: { id: pi.id, status } } }, 402);
    if (idem) acct.byKey.set(idem, { id: pi.id, status });
    if (how === "lose_answer") throw new Error("ECONNRESET");
    return answer({ id: pi.id, status });
  }
  if (path === "/payment_intents") return answer({ data: acct.intents.filter((i) => i.customer === form.customer), has_more: false });
  const cancel = /^\/payment_intents\/(.+)\/cancel$/.exec(path);
  if (cancel) {
    const pi = acct.intents.find((i) => i.id === cancel[1]);
    if (pi && pi.status !== "succeeded") pi.status = "canceled";
    return answer({});
  }
  const one = /^\/payment_intents\/([^/]+)$/.exec(path);
  if (one) {
    const pi = acct.intents.find((i) => i.id === one[1]);
    return pi ? answer(pi) : answer({ error: { type: "invalid_request_error", code: "resource_missing" } }, 404);
  }
  if (path === "/refunds" && init?.method === "POST") {
    const how = next.refunds;
    delete next.refunds;
    if (how === "lose_request") throw new Error("ETIMEDOUT");
    if (how === "reject") return answer({ error: { type: "invalid_request_error", code: "charge_disputed", message: "This charge has been disputed" } }, 400);
    const r: Refund = { id: acct.id("re"), target: form.payment_intent, amount: Number(form.amount), status: "succeeded", metadata: meta };
    acct.refunds.push(r);
    if (idem) acct.byKey.set(idem, { id: r.id, status: r.status });
    if (how === "lose_answer") throw new Error("ECONNRESET");
    return answer({ id: r.id, status: r.status });
  }
  if (path === "/refunds") return answer({ data: acct.refunds.filter((r) => r.target === form.payment_intent) });
  throw new Error(`fake provider has no answer for ${init?.method} ${path}`);
}

const DAY = 86_400_000;
const later = (ms: number) => new Date(Date.now() + ms);

describeDb("workspace payment accounts", () => {
  let A: TestOrg;
  let B: TestOrg;
  let accA = "";
  let accB = "";
  let contact = "";
  const fa = () => accounts.get(KEY.a) as FakeAccount;

  const n = async (text: string, params: unknown[]): Promise<number> => Number((await sqlOne<{ n: string }>(text, params))?.n ?? 0);
  const inv = (id: string) => sqlOne<{ status: string; paid_minor: string; total_minor: string }>(`SELECT status, paid_minor, total_minor FROM invoices WHERE id = $1`, [id]);
  const payments = (id: string) => sql<{ id: string; provider: string; provider_ref: string; payment_account_id: string | null; amount_minor: string; refunded_minor: string | null; status: string; refund_ref: string | null }>(`SELECT * FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' ORDER BY created_at`, [id]);
  const invoice = async (org: TestOrg, total: number, opts: { currency?: string; contactId?: string | null } = {}): Promise<string> => {
    const { createInvoice } = await import("@/lib/money/invoices");
    const i = await createInvoice(org.dataId, { contact_id: opts.contactId === undefined ? (org === A ? contact : null) : opts.contactId, currency: opts.currency ?? "USD", items: [{ description: "Work", qty: 1, unit_minor: total, tax_rate_bp: 0 }], terms_days: 14 });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [i.id]);
    return i.id;
  };
  const send = async (accountId: string, secret: string, event: Record<string, unknown>, expectStatus: number | number[] = 200, opts: { at?: number; sig?: string } = {}) => {
    const route = await import("@/app/api/payments/webhook/[provider]/[accountId]/route");
    const raw = JSON.stringify({ livemode: false, ...event });
    const t = opts.at ?? Math.floor(Date.now() / 1000);
    const sig = opts.sig ?? `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
    return (await api<{ ok?: boolean; replay?: boolean; ignored?: boolean; invoiceId?: string; applied?: string; error?: string }>(route.POST, `/api/payments/webhook/stripe/${accountId}`, { text: raw, headers: { "stripe-signature": sig }, params: { provider: "stripe", accountId }, expect: expectStatus })).body;
  };
  const paidEvent = (session: string, invoiceId: string, amount: number, over: Record<string, unknown> = {}) => ({ id: `evt_${randomUUID()}`, type: "checkout.session.completed", data: { object: { id: session, mode: "payment", payment_status: "paid", amount_total: amount, currency: "usd", payment_intent: `pi_of_${session}`, metadata: { invoice_id: invoiceId }, ...over } } });
  /** Open a pay link's checkout as the customer. Returns the session id. */
  const openCheckout = async (org: TestOrg, invoiceId: string, opts: { amountMinor?: number } = {}): Promise<{ session: string; token: string }> => {
    const { createPayLink } = await import("@/lib/money/invoices");
    const link = await createPayLink(org.dataId, invoiceId, opts);
    expect(link.url).toContain("/p/pay/");
    const route = await import("@/app/api/p/pay/[token]/route");
    const r = await api<{ url: string }>(route.POST, `/api/p/pay/${link.token}`, { json: { action: "checkout" }, params: { token: link.token }, expect: 200 });
    return { session: r.body.url.split("/").pop() as string, token: link.token };
  };
  /** Pay an invoice through account A the whole way. */
  const payInvoice = async (total: number): Promise<{ id: string; session: string; paymentId: string }> => {
    const id = await invoice(A, total);
    const { session } = await openCheckout(A, id);
    fa().intents.push({ id: `pi_of_${session}`, customer: "", amount: total, currency: "usd", status: "succeeded", metadata: {} });
    (fa().sessions.get(session) as Session).payment_intent = `pi_of_${session}`;
    await send(accA, WH.a, paidEvent(session, id, total));
    return { id, session, paymentId: (await payments(id))[0].id };
  };
  const completeSetup = async (session: string) => {
    (fa().sessions.get(session) as Session).status = "complete";
    return send(accA, WH.a, { id: `evt_${randomUUID()}`, type: "checkout.session.completed", data: { object: { id: session, mode: "setup" } } });
  };
  const connect = async (key: string, secret: string): Promise<string> => {
    const r = await import("@/app/api/payments/accounts/route");
    const one = await import("@/app/api/payments/accounts/[id]/route");
    const { body } = await api<{ account: AccountDTO }>(r.POST, "/x", { json: { provider: "stripe", secret_key: key }, expect: 201 });
    const id = body.account.id;
    await api(one.POST, "/x", { params: { id }, json: { action: "webhook_secret", webhook_secret: secret }, expect: 200 });
    await api(one.POST, "/x", { params: { id }, json: { action: "activate" }, expect: 200 });
    return id;
  };
  /** Booked by this invoice's payments and refunds on one account. */
  const booked = async (key: string, invoiceId: string): Promise<number> =>
    Number(
      (await sqlOne<{ s: string | null }>(
        `SELECT SUM(l.debit_minor - l.credit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
          WHERE e.user_id = $1 AND a.system_key = $2 AND e.source_kind IN ('payment', 'refund') AND e.source_id IN (SELECT id FROM invoice_payments WHERE invoice_id = $3)`,
        [A.dataId, key, invoiceId]
      ))?.s ?? 0
    );
  const tick = async (ms: number) => (await import("@/lib/payments/cron")).runPaymentsTick(100, later(ms));

  beforeAll(async () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY ||= "integration-only-encryption-key-0123456789";
    accounts.set(KEY.a, new FakeAccount("A"));
    accounts.set(KEY.b, new FakeAccount("B"));
    A = await createTestOrg("payA");
    B = await createTestOrg("payB");
    setScope(A);
    contact = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1,$2,'general','Dana Whitfield','dana@example.test','[]','customer')`, [contact, A.dataId]);
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(A.dataId, { enabled: true, base_currency: "USD", start_date: "2020-01-01" });
  });
  beforeEach(async () => {
    (await import("@/lib/request-limits")).resetRateLimits();
    calls = [];
    next = {};
    sessionSecurity.lastAuthAt = Date.now();
    vi.stubGlobal("fetch", fakeFetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await cleanupDataIds([A.dataId, B.dataId]);
    await sql(`DELETE FROM payment_events WHERE payment_account_id = ANY($1)`, [[accA, accB]]);
  });

  /* ── settings ─────────────────────────────────────────────────────── */

  it("connect: owner or admin, fresh proof, read only check, encrypted, never returned, audited", async () => {
    const r = await import("@/app/api/payments/accounts/route");
    const one = await import("@/app/api/payments/accounts/[id]/route");
    const body = { provider: "stripe", secret_key: KEY.a };
    setScope(null);
    await api(r.GET, "/x", { expect: 401 });
    for (const role of ["viewer", "member", "manager"] as const) {
      setScope(A, { role, userId: "someone" });
      await api(r.POST, "/x", { json: body, expect: 403 });
      await api(r.GET, "/x", { expect: 403 });
    }
    setScope(A, { role: "admin" });
    sessionSecurity.lastAuthAt = Date.now() - DAY;
    expect((await api<{ error: string }>(r.POST, "/x", { json: body, expect: 403 })).body.error).toBe("step_up_required");
    sessionSecurity.lastAuthAt = Date.now();
    expect(calls).toHaveLength(0);

    // Refused keys leave nothing behind, and the answer does not repeat them.
    const refused = await api(r.POST, "/x", { json: { provider: "stripe", secret_key: KEY.bad }, expect: 400 });
    expect(JSON.stringify(refused.body)).not.toContain(KEY.bad);
    await api(r.POST, "/x", { json: { provider: "stripe", secret_key: `pk_test_${"z".repeat(24)}` }, expect: 400 });
    await api(r.POST, "/x", { json: { ...body, account_ref: "acct_evil" }, expect: 400 });
    expect(await n(`SELECT COUNT(*) AS n FROM payment_accounts WHERE user_id = $1`, [A.dataId])).toBe(0);
    // Without the encryption key nothing is stored.
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", "");
    expect((await api<{ error: string }>(r.POST, "/x", { json: body, expect: 503 })).body.error).toBe("encryption_not_configured");
    vi.unstubAllEnvs();

    calls = [];
    const made = await api<{ account: AccountDTO }>(r.POST, "/x", { json: body, expect: 201 });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /balance", "GET /account"]);
    accA = made.body.account.id;
    expect(made.body.account).toMatchObject({ provider: "stripe", mode: "test", account_ref: "acct_A", display_name: "Shop A", status: "needs_webhook", active: false, has_webhook_secret: false });
    expect(made.body.account.webhook_url).toContain(`/api/payments/webhook/stripe/${accA}`);
    await api(one.POST, "/x", { params: { id: accA }, json: { action: "activate" }, expect: 409 });
    await api(one.POST, "/x", { params: { id: accA }, json: { action: "webhook_secret", webhook_secret: "not-a-secret" }, expect: 400 });
    await api(one.POST, "/x", { params: { id: accA }, json: { action: "webhook_secret", webhook_secret: WH.a }, expect: 200 });
    await api(one.POST, "/x", { params: { id: accA }, json: { action: "activate" }, expect: 200 });

    const list = await api<{ accounts: AccountDTO[] }>(r.GET, "/x", { expect: 200 });
    const detail = await api(one.GET, "/x", { params: { id: accA }, expect: 200 });
    const row = await sqlOne<{ credentials: string; webhook_secret: string }>(`SELECT credentials, webhook_secret FROM payment_accounts WHERE id = $1`, [accA]);
    const audit = await sql<{ action: string; diff: string | null }>(`SELECT action, diff FROM audit_log WHERE user_id = $1 AND entity = 'payment_account'`, [A.dataId]);
    for (const text of [JSON.stringify(made.body), JSON.stringify(list.body), JSON.stringify(detail.body), JSON.stringify(row), JSON.stringify(audit)]) {
      expect(text).not.toContain(KEY.a);
      expect(text).not.toContain(WH.a);
    }
    expect(row?.credentials.startsWith("v1:")).toBe(true);
    expect(JSON.stringify(list.body)).not.toContain("credentials");
    expect(audit.map((x) => x.action)).toEqual(expect.arrayContaining(["payment_account.connected", "payment_account.webhook_secret", "payment_account.activate"]));
    await expectEvent(A.dataId, "payment_account.connected", accA);

    // Another workspace cannot see or touch it.
    setScope(B);
    await api(one.GET, "/x", { params: { id: accA }, expect: 404 });
    await api(one.POST, "/x", { params: { id: accA }, json: { action: "activate" }, expect: 404 });
    await api(one.DELETE, "/x", { method: "DELETE", params: { id: accA }, json: { confirm: true }, expect: 404 });
    accB = await connect(KEY.b, WH.b);
    setScope(A);
    // The same account again is the same record, not a second one.
    expect((await api<{ account: AccountDTO }>(r.POST, "/x", { json: body, expect: 201 })).body.account.id).toBe(accA);
    // Keys of another account cannot replace these.
    expect((await api<{ error: string }>(one.POST, "/x", { params: { id: accA }, json: { action: "keys", keys: { provider: "stripe", secret_key: KEY.b } }, expect: 409 })).body.error).toBe("other_account");
  });

  it("nothing falls back to the platform: without an account, production says payments are not set up", async () => {
    const C = await createTestOrg("payC");
    const { createPayLink } = await import("@/lib/money/invoices");
    const { capabilities, providerFor } = await import("@/lib/payments/resolve");
    const id = await invoice(C, 1000, { contactId: null });
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PAYMENTS_PROVIDER", "stripe");
    vi.stubEnv("STRIPE_SECRET_KEY", `sk_test_${"P".repeat(24)}`);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", `whsec_${"p".repeat(32)}`);
    await expect(providerFor(C.dataId)).rejects.toThrow(/not set up/);
    await expect(createPayLink(C.dataId, id)).rejects.toThrow(/not set up/);
    expect(await capabilities(C.dataId)).toMatchObject({ ready: false, checkout: { supported: false, reason: "not_set_up" }, savedMethods: { supported: false }, refund: { supported: false } });
    expect((await providerFor(A.dataId)).accountId).toBe(accA);
    vi.unstubAllEnvs();
    // Outside production the simulated provider still stands in.
    expect((await providerFor(C.dataId)).mode).toBe("simulated");
    expect(calls).toHaveLength(0);
    await cleanupDataIds([C.dataId]);
  });

  /* ── checkout + webhook isolation ─────────────────────────────────── */

  it("pay link: the workspace's own keys, one checkout per link, recorded once by its signed webhook", async () => {
    const id = await invoice(A, 5000);
    const { session, token } = await openCheckout(A, id);
    expect(new Set(calls.map((c) => c.key))).toEqual(new Set([KEY.a]));
    const route = await import("@/app/api/p/pay/[token]/route");
    const again = await api<{ url: string }>(route.POST, "/x", { json: { action: "checkout" }, params: { token }, expect: 200 });
    expect(again.body.url).toContain(session);
    expect(await n(`SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = $1`, [id])).toBe(1);
    // The browser cannot pay it, name a workspace or a price.
    await api(route.POST, "/x", { json: { outcome: "success" }, params: { token }, expect: 400 });
    await api(route.POST, "/x", { json: { action: "checkout", amount_minor: 1 }, params: { token }, expect: 400 });

    const evt = paidEvent(session, id, 5000);
    // Forged, stale, unsigned and other people's signatures.
    await send(accA, WH.b, evt, 401);
    await send(accA, WH.a, evt, 401, { at: Math.floor(Date.now() / 1000) - 3600 });
    await send(accA, WH.a, evt, 401, { sig: "t=1,v1=deadbeef" });
    await send(randomUUID(), WH.a, evt, 404);
    expect((await inv(id))?.status).toBe("sent");

    // A delivery that meets one still being applied is asked to come back, so a crash of the first loses nothing.
    const all = await Promise.all([1, 2, 3].map(() => send(accA, WH.a, evt, [200, 409])));
    expect(all.filter((x) => x.invoiceId === id)).toHaveLength(1);
    expect((await send(accA, WH.a, evt)).replay).toBe(true);
    // Same checkout under a new event id: still one payment.
    await send(accA, WH.a, { ...evt, id: "evt_other" });
    expect(await inv(id)).toMatchObject({ status: "paid", paid_minor: "5000" });
    expect(await payments(id)).toMatchObject([{ provider: "stripe", provider_ref: session, payment_account_id: accA }]);
    const stored = await sql<{ payload: string; provider_event_id: string }>(`SELECT payload, provider_event_id FROM payment_events WHERE payment_account_id = $1`, [accA]);
    expect(stored.every((x) => x.provider_event_id.startsWith(`${accA}:`) && !x.payload.includes("metadata"))).toBe(true);
    const acct = await sqlOne<{ last_event_type: string }>(`SELECT last_event_type FROM payment_accounts WHERE id = $1`, [accA]);
    expect(acct?.last_event_type).toBe("checkout.session.completed");
  });

  it("isolation: account B's signed events never touch workspace A, the platform, or A's idempotency", async () => {
    const id = await invoice(A, 4000);
    const { session } = await openCheckout(A, id);
    const evt = paidEvent(session, id, 4000);
    // B signs, with its own valid secret, an event that names A's invoice and even A's checkout.
    expect((await send(accB, WH.b, evt)).ignored).toBe(true);
    expect((await send(accB, WH.b, paidEvent("cs_made_up", id, 4000))).ignored).toBe(true);
    expect((await inv(id))?.status).toBe("sent");
    // B's use of the event id does not block A's own event.
    expect((await send(accA, WH.a, evt)).invoiceId).toBe(id);
    expect((await inv(id))?.status).toBe("paid");

    // Platform plans and AI credits are out of reach of any tenant event.
    const planId = randomUUID();
    const creditId = randomUUID();
    await sql(`INSERT INTO plan_invoices (id, user_id, subscription_id, kind, plan_key, billing_interval, seats, amount_minor, currency, status, provider, provider_ref) VALUES ($1,$2,$2,'subscribe','pro','month',1,100,'USD','open','stripe','cs_plan_x')`, [planId, B.dataId]);
    await sql(`INSERT INTO ai_credit_purchases (id, user_id, pack_id, credits, amount_minor, currency, provider, provider_ref, status) VALUES ($1,$2,'starter',100,100,'USD','stripe','cs_credit_x','pending')`, [creditId, B.dataId]);
    for (const [s, ref] of [["cs_plan_x", `plan:${planId}`], ["cs_credit_x", `credits:${creditId}`]]) expect((await send(accB, WH.b, paidEvent(s, ref, 100))).ignored).toBe(true);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM plan_invoices WHERE id = $1`, [planId]))?.status).toBe("open");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM ai_credit_purchases WHERE id = $1`, [creditId]))?.status).toBe("pending");
    // Live mode and other accounts' events are not this account's.
    expect((await send(accA, WH.a, { ...paidEvent("cs_z", id, 1), livemode: true })).ignored).toBe(true);
    expect((await send(accA, WH.a, { ...paidEvent("cs_z", id, 1), account: "acct_other" })).ignored).toBe(true);
    // Refunds and disputes that name A's payment, sent to B.
    for (const type of ["refund.created", "charge.dispute.created"]) {
      expect((await send(accB, WH.b, { id: `evt_${randomUUID()}`, type, data: { object: { id: `x_${type}`, payment_intent: `pi_of_${session}`, amount: 4000, currency: "usd", status: "succeeded", metadata: {} } } })).ignored).toBe(true);
    }
    expect((await payments(id))[0].refunded_minor ?? "0").toBe("0");

    // A customer checkout signed with the platform's secret: not accepted for a workspace record.
    const open = await invoice(A, 900);
    const co = await openCheckout(A, open);
    vi.stubEnv("STRIPE_SECRET_KEY", `sk_test_${"P".repeat(24)}`);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", `whsec_${"p".repeat(32)}`);
    const platform = await import("@/app/api/payments/webhook/[provider]/route");
    const raw = JSON.stringify(paidEvent(co.session, open, 900));
    const t = Math.floor(Date.now() / 1000);
    const sig = `t=${t},v1=${createHmac("sha256", `whsec_${"p".repeat(32)}`).update(`${t}.${raw}`).digest("hex")}`;
    const r = await api<{ ignored?: boolean }>(platform.POST, "/api/payments/webhook/stripe", { text: raw, headers: { "stripe-signature": sig }, params: { provider: "stripe" }, expect: 200 });
    expect(r.body.ignored).toBe(true);
    expect((await inv(open))?.status).toBe("sent");
    await sql(`DELETE FROM plan_invoices WHERE id = $1`, [planId]);
    await sql(`DELETE FROM ai_credit_purchases WHERE id = $1`, [creditId]);
  });

  it("payments from before: a checkout on the platform account is refunded there, and only when it names the invoice", async () => {
    const PLATFORM = `sk_test_${"P".repeat(24)}`;
    accounts.set(PLATFORM, new FakeAccount("P"));
    vi.stubEnv("STRIPE_SECRET_KEY", PLATFORM);
    const id = await invoice(A, 2000);
    const fp = accounts.get(PLATFORM) as FakeAccount;
    fp.sessions.set("cs_old", { id: "cs_old", mode: "payment", status: "complete", payment_intent: "pi_old", metadata: { invoice_id: id } });
    fp.sessions.set("cs_foreign", { id: "cs_foreign", mode: "payment", status: "complete", payment_intent: "pi_foreign", metadata: { invoice_id: "someone-else" } });
    const { insertPaymentRow, recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    const { refundPayment } = await import("@/lib/money/credit-notes");
    await insertPaymentRow({ invoiceId: id, provider: "stripe", providerRef: "cs_old", amountMinor: 1000, currency: "USD", status: "succeeded" });
    await insertPaymentRow({ invoiceId: id, provider: "stripe", providerRef: "cs_foreign", amountMinor: 1000, currency: "USD", status: "succeeded" });
    await recomputeInvoiceStatus(id);
    const rows = await payments(id);
    await refundPayment(A.dataId, id, { paymentId: rows.find((x) => x.provider_ref === "cs_old")!.id, amount_minor: 400 });
    expect(fp.refunds).toMatchObject([{ target: "pi_old", amount: 400 }]);
    await expect(refundPayment(A.dataId, id, { paymentId: rows.find((x) => x.provider_ref === "cs_foreign")!.id, amount_minor: 400 })).rejects.toThrow(/no payment for this record/);
    expect(fp.refunds).toHaveLength(1);
    // A payment recorded through the API under a provider's name never reaches that provider.
    const keys = await import("@/app/api/api-keys/route");
    const { key } = (await api<{ key: string }>(keys.POST, "/api/api-keys", { json: { name: "Pay", scopes: ["read:billing", "write:billing"] }, expect: 201 })).body;
    const v1 = await import("@/app/api/v1/invoices/[id]/payments/route");
    const other = await invoice(A, 500);
    // Money in another currency cannot settle it.
    await api(v1.POST, `/api/v1/invoices/${other}/payments`, { params: { id: other }, headers: { authorization: `Bearer ${key}` }, json: { amount_minor: 500, currency: "JPY" }, expect: 422 });
    expect(await payments(other)).toEqual([]);
    await api(v1.POST, `/api/v1/invoices/${other}/payments`, { params: { id: other }, headers: { authorization: `Bearer ${key}` }, json: { amount_minor: 500, provider: "stripe", reference: "pi_foreign" }, expect: 201 });
    const [rec] = await payments(other);
    expect(rec).toMatchObject({ provider: "external_stripe", payment_account_id: null });
    await refundPayment(A.dataId, other, { paymentId: rec.id, amount_minor: 500 });
    expect(fp.refunds).toHaveLength(1);
  });

  /* ── refunds ──────────────────────────────────────────────────────── */

  it("refund: back through the account that took it, even after another one is in use; two at once send one", async () => {
    const { id, session, paymentId } = await payInvoice(6000);
    const { chooseAccount } = await import("@/lib/payments/accounts");
    const { refundPayment } = await import("@/lib/money/credit-notes");
    await chooseAccount(A.dataId, null, "u");
    calls = [];
    // Both must have read the payment before either takes its share, or the second is simply a later refund.
    const invoices = await import("@/lib/money/invoices");
    const read = invoices.listPayments;
    let toRead = 2;
    let bothRead = () => {};
    const gate = new Promise<void>((resolve) => { bothRead = resolve; });
    const spy = vi.spyOn(invoices, "listPayments").mockImplementation(async (invoiceId) => {
      const rows = await read(invoiceId);
      if (--toRead <= 0) bothRead();
      await gate;
      return rows;
    });
    const out = await Promise.allSettled([1, 2].map(() => refundPayment(A.dataId, id, { paymentId, amount_minor: 2500 }))).finally(() => spy.mockRestore());
    expect(out.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(new Set(calls.map((c) => c.key))).toEqual(new Set([KEY.a]));
    const sent = calls.filter((c) => c.method === "POST" && c.path === "/refunds");
    expect(sent).toHaveLength(1);
    expect(sent[0].form).toMatchObject({ payment_intent: `pi_of_${session}`, amount: "2500" });
    expect(await inv(id)).toMatchObject({ paid_minor: "3500", status: "partially_paid" });
    // Its own webhook changes nothing further.
    const r = fa().refunds.at(-1) as Refund;
    await send(accA, WH.a, { id: `evt_${randomUUID()}`, type: "refund.created", data: { object: { id: r.id, payment_intent: r.target, amount: 2500, currency: "usd", status: "succeeded", metadata: r.metadata } } });
    expect((await payments(id))[0].refunded_minor).toBe("2500");
    await chooseAccount(A.dataId, accA, "u");
    // Provider says no: nothing is claimed, and it can be tried again.
    next.refunds = "reject";
    await expect(refundPayment(A.dataId, id, { paymentId, amount_minor: 1000 })).rejects.toThrow(/disputed/);
    expect((await payments(id))[0].refunded_minor).toBe("2500");
    await refundPayment(A.dataId, id, { paymentId, amount_minor: 1000 });
    expect((await payments(id))[0].refunded_minor).toBe("3500");
  });

  it("refund: a lost answer keeps its claim and is never sent twice", async () => {
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const lost = await payInvoice(3000);
    next.refunds = "lose_answer";
    const r = await refundPayment(A.dataId, lost.id, { paymentId: lost.paymentId, amount_minor: 3000 });
    expect(r.refund_ref).toMatch(/^pending_/);
    expect((await payments(lost.id))[0].refunded_minor).toBe("3000");
    await tick(11 * 60_000);
    await Promise.all([tick(30 * 60_000), tick(30 * 60_000)]);
    expect(fa().refunds.filter((x) => x.target === `pi_of_${lost.session}`)).toHaveLength(1);
    expect((await payments(lost.id))[0].refund_ref).toMatch(/^re_/);

    // The request itself was lost: the same key is sent once more.
    const never = await payInvoice(3100);
    next.refunds = "lose_request";
    await refundPayment(A.dataId, never.id, { paymentId: never.paymentId, amount_minor: 100 });
    expect(fa().refunds.filter((x) => x.target === `pi_of_${never.session}`)).toHaveLength(0);
    await tick(11 * 60_000);
    await tick(12 * 60_000);
    expect(fa().refunds.filter((x) => x.target === `pi_of_${never.session}`)).toHaveLength(1);
  });

  /** A shop order paid through account A. */
  const paidShopOrder = async (total: number) => {
    const paid = await payInvoice(total);
    const { insertOrder, linkOrderInvoice, markOrderPaidForInvoice, getOrder } = await import("@/lib/storefront/orders");
    const order = await insertOrder(A.dataId, { customer_name: "Dana", customer_email: "dana@example.test", contact_id: contact, items: [{ description: "Work", qty: 1, unit_minor: total, tax_rate_bp: 0 }], subtotal_minor: total, tax_minor: 0, shipping_minor: 0, total_minor: total, currency: "USD", tax_breakdown: [], consent_marketing: false });
    await linkOrderInvoice(A.dataId, order.id, paid.id);
    await markOrderPaidForInvoice(A.dataId, paid.id);
    return { ...paid, order: (await getOrder(A.dataId, order.id))! };
  };

  it("refund: a request cut off after the money went is finished once: credit note, status, order, one event", async () => {
    const { refundOrder } = await import("@/lib/storefront/orders");
    const shop = await paidShopOrder(4000);
    const invoices = await import("@/lib/money/invoices");
    const spy = vi.spyOn(invoices, "recomputeInvoiceStatus").mockRejectedValue(new Error("process stopped"));
    // Cut off between the credit note and the invoice status. The order cannot be closed by the request either.
    await sql(`UPDATE orders SET status = 'pending_payment' WHERE id = $1`, [shop.order.id]);
    await refundOrder(A.dataId, shop.order, {}).finally(() => spy.mockRestore());
    await sql(`UPDATE orders SET status = 'paid' WHERE id = $1`, [shop.order.id]);
    const events = async () => (await eventsFor(A.dataId, "payment.refunded", shop.id)).length;
    expect(await events()).toBe(0);
    expect(await sqlOne(`SELECT status, followup IS NOT NULL AS left FROM payment_refunds WHERE invoice_id = $1`, [shop.id])).toEqual({ status: "succeeded", left: true });

    await tick(5 * 60_000);
    expect((await inv(shop.id))?.paid_minor).toBe("4000");
    await Promise.all([tick(11 * 60_000), tick(11 * 60_000)]);
    await tick(60 * 60_000);
    expect(await sql(`SELECT total_minor, status FROM credit_notes WHERE invoice_id = $1`, [shop.id])).toEqual([{ total_minor: "4000", status: "applied" }]);
    expect((await inv(shop.id))?.paid_minor).toBe("0");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [shop.order.id]))?.status).toBe("refunded");
    expect(await events()).toBe(1);
    expect(fa().refunds.filter((x) => x.target === `pi_of_${shop.session}`)).toHaveLength(1);
    expect((await payments(shop.id))[0].refund_ref).toMatch(/^re_/);
    expect(await sqlOne(`SELECT followup, followup_tried_at FROM payment_refunds WHERE invoice_id = $1`, [shop.id])).toEqual({ followup: null, followup_tried_at: null });
  });

  it("refund: a request cut off before the amount was recorded is recorded, then sent, once; not when it was refunded another way", async () => {
    const followup = (over: Record<string, unknown> = {}) => JSON.stringify({ claimed: false, credit: true, credit_minor: 1000, note_id: randomUUID(), credit_note_id: null, ...over });
    const open = async (p: { id: string; session: string; paymentId: string }) =>
      sql(
        `INSERT INTO payment_refunds (id, user_id, refund_key, payment_account_id, provider, source_kind, source_id, invoice_id, provider_ref, amount_minor, currency, origin, status, attempts, claimed_at, followup, followup_tried_at, followup_tries)
         VALUES ($1,$2,$3,$4,'stripe','invoice',$5,$6,$7,1000,'USD','app','open',1,NOW(),$8,NOW(),0)`,
        [randomUUID(), A.dataId, `payment:${p.paymentId}:0`, accA, p.paymentId, p.id, `pi_of_${p.session}`, followup()]
      );
    const cut = await payInvoice(1000);
    await open(cut);
    const other = await payInvoice(1000);
    await open(other);
    await sql(`UPDATE invoice_payments SET refunded_minor = 300 WHERE id = $1`, [other.paymentId]);
    await tick(11 * 60_000);
    await tick(40 * 60_000);
    expect((await payments(cut.id))[0]).toMatchObject({ refunded_minor: "1000" });
    expect(fa().refunds.filter((x) => x.target === `pi_of_${cut.session}`)).toHaveLength(1);
    expect(await n(`SELECT COUNT(*) AS n FROM credit_notes WHERE invoice_id = $1`, [cut.id])).toBe(1);
    expect((await payments(other.id))[0]).toMatchObject({ refunded_minor: "300" });
    expect(fa().refunds.filter((x) => x.target === `pi_of_${other.session}`)).toHaveLength(0);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM payment_refunds WHERE invoice_id = $1`, [other.id]))?.status).toBe("failed");
  });

  it("refund: returned later by the bank, made in the provider's dashboard, and disputes are recorded once", async () => {
    const { refundPayment } = await import("@/lib/money/credit-notes");
    const p = await payInvoice(2000);
    await refundPayment(A.dataId, p.id, { paymentId: p.paymentId, amount_minor: 2000 });
    expect((await inv(p.id))?.paid_minor).toBe("0");
    const re = fa().refunds.at(-1) as Refund;
    const failed = { id: `evt_${randomUUID()}`, type: "refund.failed", data: { object: { id: re.id, payment_intent: re.target, amount: 2000, currency: "usd", status: "failed", metadata: re.metadata } } };
    await Promise.all([send(accA, WH.a, failed), send(accA, WH.a, { ...failed, id: `evt_${randomUUID()}` })]);
    expect((await inv(p.id))?.paid_minor).toBe("2000");
    expect((await eventsFor(A.dataId, "payment.refund_failed")).length).toBe(1);
    // The money that came back can be refunded again, from the original payment.
    const back = (await payments(p.id)).find((x) => x.provider_ref.includes("#returned:"));
    await refundPayment(A.dataId, p.id, { paymentId: back!.id, amount_minor: 500 });
    expect(fa().refunds.at(-1)).toMatchObject({ target: `pi_of_${p.session}`, amount: 500 });

    const q = await payInvoice(2000);
    const dash = { id: `evt_${randomUUID()}`, type: "refund.created", data: { object: { id: "re_dashboard", payment_intent: `pi_of_${q.session}`, amount: 700, currency: "usd", status: "succeeded", metadata: {} } } };
    await send(accA, WH.a, dash);
    await send(accA, WH.a, { ...dash, id: `evt_${randomUUID()}`, type: "refund.updated" });
    expect(await inv(q.id)).toMatchObject({ paid_minor: "1300" });

    const dispute = (type: string, status: string) => send(accA, WH.a, { id: `evt_${randomUUID()}`, type, data: { object: { id: "dp_1", payment_intent: `pi_of_${q.session}`, amount: 2000, currency: "usd", status, reason: "fraudulent" } } });
    await dispute("charge.dispute.created", "needs_response");
    await dispute("charge.dispute.closed", "won");
    await dispute("charge.dispute.updated", "needs_response");
    expect(await sql(`SELECT status, invoice_id FROM payment_disputes WHERE payment_account_id = $1`, [accA])).toEqual([{ status: "won", invoice_id: q.id }]);
    expect((await eventsFor(A.dataId, "payment.disputed")).length).toBe(2);
    const act = await import("@/app/api/payments/activity/route");
    const seen = await api<{ disputes: unknown[]; refunds: unknown[] }>(act.GET, "/x", { expect: 200 });
    expect(seen.body.disputes).toHaveLength(1);
    expect(JSON.stringify(seen.body)).not.toContain("pi_of_");
    setScope(B);
    expect((await api<{ disputes: unknown[]; refunds: unknown[] }>(act.GET, "/x", { expect: 200 })).body).toEqual({ refunds: [], disputes: [] });
    setScope(A);

    // The books agree with what the provider holds.
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await sql(`UPDATE ledger_settings SET last_sweep_at = NOW() - INTERVAL '1 hour' WHERE user_id = $1`, [A.dataId]);
    expect((await sweepOrg(A.dataId)).errors).toBe(0);
    expect(await booked("clearing", q.id)).toBe(1300);
    // 2000 in, 2000 out, 2000 back, 500 out.
    expect(await booked("clearing", p.id)).toBe(1500);
  });

  /* ── deposits ─────────────────────────────────────────────────────── */

  it("deposit: own checkout, own webhook, refund through the same account, an unconfirmed refund finishes once", async () => {
    const { requestDeposit, getDeposit, refundDeposit } = await import("@/lib/payment-plans/deposits");
    const { deposit, url } = await requestDeposit(A.dataId, { dedupeKey: `m:${randomUUID()}`, sourceKind: "manual", contactId: contact, label: "Booking", terms: { amount_minor: 1500, currency: "USD", refundable: true, cutoff_hours: 0, hold_minutes: 60 } as never, notify: false });
    const token = (url as string).split("/").pop() as string;
    const route = await import("@/app/api/p/deposit/[token]/route");
    const view = await api<{ deposit: { can_pay: boolean; simulated: boolean } }>(route.GET, "/x", { params: { token }, expect: 200 });
    expect(view.body.deposit).toMatchObject({ can_pay: true, simulated: false });
    const co = await api<{ url: string }>(route.POST, "/x", { params: { token }, json: {}, expect: 200 });
    const session = co.body.url.split("/").pop() as string;
    expect((await send(accB, WH.b, paidEvent(session, `deposit:${deposit.id}`, 1500))).ignored).toBe(true);
    await send(accA, WH.a, paidEvent(session, `deposit:${deposit.id}`, 1500));
    expect((await getDeposit(A.dataId, deposit.id))?.status).toBe("held");
    (fa().sessions.get(session) as Session).payment_intent = `pi_of_${session}`;
    next.refunds = "lose_answer";
    await expect(refundDeposit(A.dataId, deposit.id)).rejects.toMatchObject({ code: "outcome_unknown" });
    expect((await getDeposit(A.dataId, deposit.id))?.status).toBe("refunding");
    await tick(11 * 60_000);
    expect((await getDeposit(A.dataId, deposit.id))?.status).toBe("refunded");
    expect(fa().refunds.filter((x) => x.target === `pi_of_${session}`)).toHaveLength(1);
    expect(await n(`SELECT COUNT(*) AS n FROM deposit_movements WHERE deposit_id = $1 AND kind = 'refunded'`, [deposit.id])).toBe(1);
  });

  /* ── memberships ──────────────────────────────────────────────────── */

  it("membership: card saved on the provider's page, charged on the workspace's account, lost answers never charge twice", async () => {
    const plans = await import("@/app/api/memberships/plans/route");
    const slug = `gold-${randomUUID().slice(0, 8)}`;
    await api(plans.POST, "/x", { json: { name: "Gold", slug, amount_minor: 2500, interval: "month", trial_days: 7 }, expect: 201 });
    const { subscribe } = await import("@/lib/memberships/subscriptions");
    const { billDue } = await import("@/lib/memberships/billing");
    const s = await subscribe(A.dataId, slug, { contact: { name: "Dana Whitfield", email: "dana@example.test" }, quantity: 1, consent: { terms: true } } as never);
    const { issueShareToken } = await import("@/lib/share-tokens");
    const token = (await issueShareToken(A.dataId, "portal", contact, 1)).token;
    const portal = await import("@/app/api/p/portal/[token]/memberships/route");
    const act = (json: Record<string, unknown>, expectStatus = 200) => api<{ url?: string; setup?: string; error?: string; memberships?: Array<{ id: string; canSaveCard: boolean; simulatedPaymentMethod: boolean; hasPaymentMethod: boolean }> }>(portal.POST, "/x", { params: { token }, json: { subscription_id: s.subscription_id, ...json }, expect: expectStatus });
    await act({ action: "update_payment_method", simulate: "ok" }, 409);
    const started = await act({ action: "save_card" });
    expect(started.body.memberships?.[0]).toMatchObject({ canSaveCard: true, simulatedPaymentMethod: false, hasPaymentMethod: false });
    const session = (started.body.url as string).split("/").pop() as string;
    const setup = await sqlOne<{ id: string }>(`SELECT id FROM payment_setups WHERE setup_ref = $1`, [session]);
    // Coming back before the card is saved keeps nothing; a setup of another membership is not found.
    expect((await act({ action: "finish_card", setup: setup!.id })).body.setup).toBe("pending");
    await act({ action: "finish_card", setup: randomUUID() }, 404);
    expect((await sqlOne<{ payment_ref: string | null }>(`SELECT payment_ref FROM customer_subscriptions WHERE id = $1`, [s.subscription_id]))?.payment_ref).toBeNull();
    await completeSetup(session);
    expect((await act({ action: "finish_card", setup: setup!.id })).body.setup).toBe("completed");
    expect(await sqlOne(`SELECT provider, payment_account_id FROM customer_subscriptions WHERE id = $1`, [s.subscription_id])).toEqual({ provider: "stripe", payment_account_id: accA });

    // Two workers: one charge, with the stored account and a stable key.
    const intents = () => fa().intents.filter((i) => i.metadata.charge_key && i.customer.startsWith("cus_A"));
    const before = intents().length;
    const t1 = later(8 * DAY);
    await Promise.all([billDue(500, t1), billDue(500, t1)]);
    expect(intents().length).toBe(before + 1);
    const sub = () => sqlOne<{ status: string; failed_attempts: number; last_invoice_id: string; next_charge_at: string }>(`SELECT status, failed_attempts, last_invoice_id, next_charge_at FROM customer_subscriptions WHERE id = $1`, [s.subscription_id]);
    expect((await payments((await sub())!.last_invoice_id))[0]).toMatchObject({ provider: "stripe", payment_account_id: accA });

    // The answer is lost: not a failed payment, and the next look finds the charge instead of repeating it.
    next.intents = "lose_answer";
    const t2 = new Date(new Date((await sub())!.next_charge_at).getTime() + 1000);
    await billDue(500, t2);
    const mid = await sub();
    expect(mid).toMatchObject({ status: "active", failed_attempts: 0 });
    const { createPayLink } = await import("@/lib/money/invoices");
    await expect(createPayLink(A.dataId, mid!.last_invoice_id)).rejects.toThrow(/being checked/);
    const count = intents().length;
    await billDue(500, new Date(new Date(mid!.next_charge_at).getTime() + 1000));
    expect(intents().length).toBe(count);
    expect((await inv(mid!.last_invoice_id))?.status).toBe("paid");
    expect((await eventsFor(A.dataId, "membership.payment_failed")).length).toBe(0);

    // The bank wants the member: a failure with a link, and the intent is closed.
    next.intents = "requires_action";
    const t3 = new Date(new Date((await sub())!.next_charge_at).getTime() + 1000);
    await billDue(500, t3);
    const late = await sub();
    expect(late).toMatchObject({ status: "past_due", failed_attempts: 1 });
    expect(intents().at(-1)?.status).toBe("canceled");
    const { session: paySession } = await openCheckout(A, late!.last_invoice_id);
    await send(accA, WH.a, paidEvent(paySession, late!.last_invoice_id, 2500));
    expect((await sub())?.status).toBe("active");
  });

  /* ── cards on file ────────────────────────────────────────────────── */

  it("card on file: consent kept from before the provider's page, one charge under a race, bank confirmation goes by invoice", async () => {
    const { requestCard, chargeCard, getMethod } = await import("@/lib/payment-plans/cards");
    const { method, url } = await requestCard(A.dataId, { contactId: contact, maxChargeMinor: 5000, currency: "USD" });
    const token = url.split("/").pop() as string;
    const route = await import("@/app/api/p/card/[token]/route");
    await api(route.POST, "/x", { params: { token }, json: { action: "save" }, expect: 400 });
    const go = await api<{ url: string }>(route.POST, "/x", { params: { token }, json: { action: "save", consent: true }, expect: 200 });
    expect((await getMethod(A.dataId, method.id))?.status).toBe("requested");
    const session = go.body.url.split("/").pop() as string;
    const setup = await sqlOne<{ id: string }>(`SELECT id FROM payment_setups WHERE setup_ref = $1`, [session]);
    // B's webhook cannot finish A's setup, even naming it.
    expect((await send(accB, WH.b, { id: `evt_${randomUUID()}`, type: "checkout.session.completed", data: { object: { id: session, mode: "setup" } } })).ignored).toBe(true);
    (fa().sessions.get(session) as Session).status = "complete";
    const finish = () => api<{ setup: string }>(route.POST, "/x", { params: { token }, json: { action: "finish", setup: setup!.id }, expect: 200 });
    await Promise.all([finish(), finish()]);
    const saved = await sqlOne<{ status: string; consent_text: string; payment_account_id: string; label: string }>(`SELECT status, consent_text, payment_account_id, label FROM saved_payment_methods WHERE id = $1`, [method.id]);
    expect(saved).toMatchObject({ status: "active", payment_account_id: accA, label: "Visa ending 4242" });
    expect(saved?.consent_text).toContain("$50.00");

    const key = randomUUID();
    const before = fa().intents.length;
    const out = await Promise.all([1, 2, 3].map(() => chargeCard(A.dataId, { methodId: method.id, kind: "other", amountMinor: 1000, reason: "agreed fee", actor: "u", requestKey: key })));
    expect(new Set(out.map((c) => c.id)).size).toBe(1);
    expect(fa().intents.length).toBe(before + 1);
    expect((await payments((await sqlOne<{ invoice_id: string }>(`SELECT invoice_id FROM card_charges WHERE id = $1`, [out[0].id]))!.invoice_id))[0].payment_account_id).toBe(accA);

    next.intents = "requires_action";
    const auth = await chargeCard(A.dataId, { methodId: method.id, kind: "other", amountMinor: 700, reason: "agreed fee", actor: "u", requestKey: randomUUID() });
    expect(auth).toMatchObject({ status: "failed", error: "authentication_required" });
    expect(["sent", "overdue"]).toContain((await inv(auth.invoice_id as string))?.status);
    expect(await n(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND data LIKE $2`, [A.dataId, `%${auth.invoice_id}%`])).toBeGreaterThan(0);
    expect((await getMethod(A.dataId, method.id))?.charged_minor).toBe(1000);

    // Removed while an answer is missing: the money is still found.
    next.intents = "lose_answer";
    const lost = await chargeCard(A.dataId, { methodId: method.id, kind: "other", amountMinor: 300, reason: "agreed fee", actor: "u", requestKey: randomUUID() });
    const { removeMethod, resumeCardCharges } = await import("@/lib/payment-plans/cards");
    await removeMethod(A.dataId, method.id, "customer");
    await resumeCardCharges(50, later(11 * 60_000));
    await tick(11 * 60_000);
    await resumeCardCharges(50, later(40 * 60_000));
    expect(await sqlOne(`SELECT status FROM card_charges WHERE id = $1`, [lost.id])).toEqual({ status: "succeeded" });
    expect(await n(`SELECT COUNT(*) AS n FROM payment_charges WHERE user_id = $1 AND status IN ('succeeded', 'failed') AND payment_ref <> ''`, [A.dataId])).toBe(0);
  });

  /* ── payment plans and paying twice ───────────────────────────────── */

  const planWithCard = async (total: number, count: number): Promise<{ invoiceId: string; planId: string; token: string }> => {
    // Sweeps look at every due plan: keep this test's earlier ones out of it.
    await sql(`UPDATE payment_plans SET next_action_at = NULL WHERE user_id = $1`, [A.dataId]);
    const { createPlan } = await import("@/lib/payment-plans/plans");
    const invoiceId = await invoice(A, total);
    const { plan, url } = await createPlan(A.dataId, { invoice_id: invoiceId, count, interval: "month", notify: false }, "u");
    const token = url.split("/").pop() as string;
    const route = await import("@/app/api/p/instalments/[token]/route");
    const go = await api<{ pay_url: string }>(route.POST, "/x", { params: { token }, json: { action: "accept", consent: true, autopay: true, lang: "es" }, expect: 200 });
    const session = go.body.pay_url.split("/").pop() as string;
    expect((await sqlOne<{ status: string }>(`SELECT status FROM payment_plans WHERE id = $1`, [plan.id]))?.status).toBe("proposed");
    const setup = await sqlOne<{ id: string }>(`SELECT id FROM payment_setups WHERE setup_ref = $1`, [session]);
    (fa().sessions.get(session) as Session).status = "complete";
    await api(route.POST, "/x", { params: { token }, json: { action: "finish", setup: setup!.id }, expect: 200 });
    return { invoiceId, planId: plan.id, token };
  };
  const dueOf = async (planId: string, seq: number) => new Date((await sqlOne<{ due_at: string }>(`SELECT due_at FROM payment_plan_instalments WHERE plan_id = $1 AND seq = $2`, [planId, seq]))!.due_at);

  it("plan: agreed on the provider's page in the customer's language, first payment at once, declined first payment agrees to nothing", async () => {
    const { invoiceId, planId } = await planWithCard(9000, 3);
    const p = await sqlOne<{ status: string; consent_text: string; autopay: boolean }>(`SELECT status, consent_text, autopay FROM payment_plans WHERE id = $1`, [planId]);
    expect(p).toMatchObject({ status: "active", autopay: true });
    expect(p?.consent_text).toContain("Acepto pagar");
    expect(await inv(invoiceId)).toMatchObject({ paid_minor: "3000" });
    expect((await payments(invoiceId))[0].payment_account_id).toBe(accA);

    const { createPlan } = await import("@/lib/payment-plans/plans");
    const other = await invoice(A, 4000);
    const { plan, url } = await createPlan(A.dataId, { invoice_id: other, count: 2, interval: "month", notify: false }, "u");
    const token = url.split("/").pop() as string;
    const route = await import("@/app/api/p/instalments/[token]/route");
    const go = await api<{ pay_url: string }>(route.POST, "/x", { params: { token }, json: { action: "accept", consent: true, autopay: true }, expect: 200 });
    const session = go.body.pay_url.split("/").pop() as string;
    const setup = await sqlOne<{ id: string }>(`SELECT id FROM payment_setups WHERE setup_ref = $1`, [session]);
    (fa().sessions.get(session) as Session).status = "complete";
    next.intents = "decline";
    await api(route.POST, "/x", { params: { token }, json: { action: "finish", setup: setup!.id }, expect: 402 });
    expect(await sqlOne(`SELECT status, consent_text, method_id FROM payment_plans WHERE id = $1`, [plan.id])).toEqual({ status: "proposed", consent_text: null, method_id: null });
    expect(await n(`SELECT COUNT(*) AS n FROM saved_payment_methods WHERE user_id = $1 AND purpose = 'payment_plan' AND status = 'active' AND id NOT IN (SELECT method_id FROM payment_plans WHERE user_id = $1 AND method_id IS NOT NULL)`, [A.dataId])).toBe(0);
  });

  it("paid twice: a link paid while a card charge has no outcome is held, then refunded or credited, exactly once", async () => {
    const { runDuePlans, nextPayUrl } = await import("@/lib/payment-plans/plans");
    const { checkOverpayment, listHolds } = await import("@/lib/payments/holds");
    const holdsRoute = await import("@/app/api/payments/holds/[id]/route");

    const done2: string[] = [];
    for (const action of ["refund", "credit"] as const) {
      const { invoiceId, planId } = await planWithCard(8000, 2);
      done2.push(invoiceId);
      // A checkout for the second half is open in the customer's browser.
      const { session } = await openCheckout(A, invoiceId, { amountMinor: 4000 });
      fa().intents.push({ id: `pi_of_${session}`, customer: "", amount: 4000, currency: "usd", status: "succeeded", metadata: {} });
      (fa().sessions.get(session) as Session).payment_intent = `pi_of_${session}`;
      // The card charge of that half goes through, but its answer is lost.
      next.intents = "lose_answer";
      await runDuePlans(500, new Date((await dueOf(planId, 2)).getTime() + 1000));
      expect(await inv(invoiceId)).toMatchObject({ paid_minor: "4000" });
      // No new link and no new checkout while that is open.
      await expect(nextPayUrl(A.dataId, planId)).rejects.toMatchObject({ code: "payment_being_checked" });
      const { createPayLink } = await import("@/lib/money/invoices");
      await expect(createPayLink(A.dataId, invoiceId)).rejects.toThrow(/being checked/);
      // The open checkout is paid: recorded, and marked.
      await send(accA, WH.a, paidEvent(session, invoiceId, 4000));
      expect(await inv(invoiceId)).toMatchObject({ status: "paid", paid_minor: "8000" });
      expect(await sql(`SELECT status FROM payment_holds WHERE invoice_id = $1`, [invoiceId])).toEqual([{ status: "checking" }]);
      await checkOverpayment(A.dataId, invoiceId);
      expect(await sql(`SELECT status FROM payment_holds WHERE invoice_id = $1`, [invoiceId])).toEqual([{ status: "checking" }]);

      // The outcome is found out: 4000 too much.
      await Promise.all([tick(11 * 60_000), tick(11 * 60_000)]);
      expect(await inv(invoiceId)).toMatchObject({ paid_minor: "12000" });
      const held = (await listHolds(A.dataId)).filter((h) => h.invoice_id === invoiceId);
      expect(held).toMatchObject([{ status: "held", amount_minor: 4000 }]);
      expect((await eventsFor(A.dataId, "payment.overpaid", invoiceId)).length).toBe(1);

      setScope(B);
      await api(holdsRoute.POST, "/x", { params: { id: held[0].id }, json: { action }, expect: 404 });
      setScope(A, { role: "viewer", userId: "v" });
      await api(holdsRoute.POST, "/x", { params: { id: held[0].id }, json: { action }, expect: 403 });
      setScope(A);
      const refundsBefore = fa().refunds.length;
      const done = await Promise.all([1, 2].map(() => api<{ hold: HoldDTO }>(holdsRoute.POST, "/x", { params: { id: held[0].id }, json: { action }, expect: [200, 409] })));
      expect(done.filter((d) => d.status === 200)).toHaveLength(1);
      expect(await inv(invoiceId)).toMatchObject({ status: "paid", paid_minor: "8000" });
      if (action === "refund") {
        expect(fa().refunds.length).toBe(refundsBefore + 1);
        expect(fa().refunds.at(-1)).toMatchObject({ amount: 4000 });
      } else {
        expect(fa().refunds.length).toBe(refundsBefore);
        const dep = await sqlOne<{ id: string; status: string; amount_minor: string; payment_account_id: string; contact_id: string }>(`SELECT id, status, amount_minor, payment_account_id, contact_id FROM deposits WHERE user_id = $1 AND dedupe_key = $2`, [A.dataId, `hold:${held[0].id}`]);
        expect(dep).toMatchObject({ status: "held", amount_minor: "4000", payment_account_id: accA, contact_id: contact });
        // It can still go back to the card it came from.
        const { refundDeposit } = await import("@/lib/payment-plans/deposits");
        await refundDeposit(A.dataId, dep!.id);
        expect(fa().refunds.at(-1)).toMatchObject({ amount: 4000 });
      }
      await tick(2 * 3_600_000);
      expect((await listHolds(A.dataId)).filter((h) => h.invoice_id === invoiceId)).toHaveLength(0);
    }
    // The books: what customers owe and what is held for them is back to zero for these.
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await sql(`UPDATE ledger_settings SET last_sweep_at = NOW() - INTERVAL '1 hour' WHERE user_id = $1`, [A.dataId]);
    expect((await sweepOrg(A.dataId)).errors).toBe(0);
    expect((await sweepOrg(A.dataId)).errors).toBe(0);
    for (const id of done2) expect(await booked("ar", id)).toBe(-8000);
    const deposits = await sqlOne<{ s: string | null }>(
      `SELECT SUM(l.debit_minor - l.credit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
        WHERE e.user_id = $1 AND a.system_key = 'customer_deposits' AND e.source_id IN (SELECT m.id FROM deposit_movements m JOIN deposits d ON d.id = m.deposit_id WHERE d.user_id = $1 AND d.dedupe_key LIKE 'hold:%')`,
      [A.dataId]
    );
    expect(Number(deposits?.s)).toBe(0);
  });

  it("a charge that succeeds for an invoice voided meanwhile is held and refunded, once", async () => {
    const { runDuePlans } = await import("@/lib/payment-plans/plans");
    const { invoiceId, planId } = await planWithCard(6000, 2);
    next.intents = "lose_answer";
    await runDuePlans(500, new Date((await dueOf(planId, 2)).getTime() + 1000));
    await sql(`UPDATE invoices SET status = 'void' WHERE id = $1`, [invoiceId]);
    await Promise.all([tick(11 * 60_000), tick(11 * 60_000)]);
    const { listHolds } = await import("@/lib/payments/holds");
    const held = (await listHolds(A.dataId)).filter((h) => h.invoice_id === invoiceId);
    expect(held).toMatchObject([{ status: "held", amount_minor: 3000, reason: "unplaced" }]);
    expect((await inv(invoiceId))?.status).toBe("void");
    const route = await import("@/app/api/payments/holds/[id]/route");
    next.refunds = "reject";
    await api(route.POST, "/x", { params: { id: held[0].id }, json: { action: "refund" }, expect: 502 });
    await api(route.POST, "/x", { params: { id: held[0].id }, json: { action: "refund" }, expect: 200 });
    expect(fa().refunds.at(-1)).toMatchObject({ amount: 3000, target: fa().intents.at(-1)?.id });
    await api(route.POST, "/x", { params: { id: held[0].id }, json: { action: "refund" }, expect: 409 });

    // A checkout paid, or expired, after its invoice was voided: recorded and held, and the provider gets a 200.
    const gone = await invoice(A, 1200);
    const { session } = await openCheckout(A, gone);
    const late = await invoice(A, 1300);
    const other = await openCheckout(A, late);
    await sql(`UPDATE invoices SET status = 'void' WHERE id = ANY($1)`, [[gone, late]]);
    await send(accA, WH.a, paidEvent(session, gone, 1200));
    await send(accA, WH.a, paidEvent(session, gone, 1200));
    await send(accA, WH.a, { id: `evt_${randomUUID()}`, type: "checkout.session.expired", data: { object: { id: other.session, mode: "payment", amount_total: 1300, currency: "usd", metadata: { invoice_id: late } } } });
    expect((await listHolds(A.dataId)).filter((h) => h.invoice_id === gone)).toMatchObject([{ amount_minor: 1200, reason: "unplaced" }]);
    expect((await listHolds(A.dataId)).filter((h) => h.invoice_id === late)).toHaveLength(0);
    expect(await payments(gone)).toHaveLength(1);
  });

  it("paid by link while the charge never reached the provider: nothing is charged, the instalment is ticked off", async () => {
    const { runDuePlans } = await import("@/lib/payment-plans/plans");
    const { invoiceId, planId } = await planWithCard(9000, 3);
    const { session } = await openCheckout(A, invoiceId, { amountMinor: 3000 });
    next.intents = "lose_request";
    const due = new Date((await dueOf(planId, 2)).getTime() + 1000);
    await runDuePlans(500, due);
    await send(accA, WH.a, paidEvent(session, invoiceId, 3000));
    const before = fa().intents.length;
    await runDuePlans(500, new Date(due.getTime() + 2 * 3_600_000));
    expect(fa().intents.length).toBe(before);
    expect(await sql(`SELECT status FROM payment_plan_instalments WHERE plan_id = $1 ORDER BY seq`, [planId])).toEqual([{ status: "paid" }, { status: "paid" }, { status: "scheduled" }]);
    await tick(2 * 3_600_000);
    expect(await sql(`SELECT status FROM payment_holds WHERE invoice_id = $1`, [invoiceId])).toEqual([{ status: "cleared" }]);
    expect((await inv(invoiceId))?.paid_minor).toBe("6000");
  });

  it("a late success reaches its invoice by webhook, once, and only with the right amount", async () => {
    const { runDuePlans } = await import("@/lib/payment-plans/plans");
    const { invoiceId, planId } = await planWithCard(6000, 2);
    next.intents = "lose_answer";
    await runDuePlans(500, new Date((await dueOf(planId, 2)).getTime() + 1000));
    const pi = fa().intents.at(-1) as Intent;
    const evt = (over: Record<string, unknown> = {}) => ({ id: `evt_${randomUUID()}`, type: "payment_intent.succeeded", data: { object: { id: pi.id, amount: 3000, amount_received: 3000, currency: "usd", metadata: pi.metadata, ...over } } });
    expect((await send(accB, WH.b, evt())).ignored).toBe(true);
    expect((await send(accA, WH.a, evt({ amount_received: 1 }))).ignored).toBe(true);
    expect((await inv(invoiceId))?.paid_minor).toBe("3000");
    await Promise.all([send(accA, WH.a, evt()), send(accA, WH.a, evt())]);
    expect(await inv(invoiceId)).toMatchObject({ status: "paid", paid_minor: "6000" });
    await runDuePlans(500, new Date((await dueOf(planId, 2)).getTime() + 2 * 3_600_000));
    await tick(2 * 3_600_000);
    expect(await payments(invoiceId)).toHaveLength(2);
  });

  /* ── fundraising ──────────────────────────────────────────────────── */

  it("giving: one-off through checkout, regular gift through a saved card, refund through the same account", async () => {
    const camp = await import("@/app/api/fundraising/campaigns/route");
    const slug = `roof-${randomUUID().slice(0, 8)}`;
    const made = await api<{ campaign: { id: string } }>(camp.POST, "/x", { json: { title: "New roof", slug, currency: "USD", goal_minor: 100000, status: "active", recurring_options: ["month"], suggested_amounts: [2500], min_amount_minor: 100 }, expect: 201 });
    await sql(`UPDATE fund_campaigns SET status = 'active' WHERE id = $1`, [made.body.campaign.id]);
    const route = await import("@/app/api/give/[org]/[campaign]/donate/route");
    const body = (over: Record<string, unknown>) => ({ amount_minor: 2500, donor: { first_name: "Dora", last_name: "Lee", email: "dora@example.test" }, consent: { recurring_terms: true }, idempotency_key: randomUUID().replace(/-/g, ""), ...over });
    const give = (json: Record<string, unknown>, status = 200) => api<{ status: string; url: string; donation_id: string | null }>(route.POST, "/x", { params: { org: A.slug, campaign: slug }, json, expect: status });
    const once = body({});
    const r = await give(once);
    const again = await give(once);
    expect(again.body.donation_id).toBe(r.body.donation_id);
    const session = r.body.url.split("/").pop() as string;
    const evt = paidEvent(session, `donation:${r.body.donation_id}`, 2500);
    expect((await send(accB, WH.b, evt)).ignored).toBe(true);
    await send(accA, WH.a, evt);
    await send(accA, WH.a, { ...evt, id: `evt_${randomUUID()}` });
    expect(await sqlOne(`SELECT status, provider, payment_account_id FROM fund_donations WHERE id = $1`, [r.body.donation_id])).toEqual({ status: "succeeded", provider: "stripe", payment_account_id: accA });
    expect((await eventsFor(A.dataId, "donation.received")).length).toBe(1);
    (fa().sessions.get(session) as Session).payment_intent = `pi_of_${session}`;
    const { refundDonation } = await import("@/lib/fundraising/donations");
    await Promise.allSettled([1, 2].map(() => refundDonation(A.dataId, r.body.donation_id as string, null)));
    expect(fa().refunds.filter((x) => x.target === `pi_of_${session}`)).toHaveLength(1);

    const reg = await give(body({ recurring: "month" }));
    expect(reg.body.status).toBe("redirect");
    expect(await n(`SELECT COUNT(*) AS n FROM fund_recurring_gifts WHERE user_id = $1`, [A.dataId])).toBe(0);
    const setupSession = reg.body.url.split("/").pop() as string;
    const setup = await sqlOne<{ id: string }>(`SELECT id FROM payment_setups WHERE setup_ref = $1`, [setupSession]);
    (fa().sessions.get(setupSession) as Session).status = "complete";
    const fin = await import("@/app/api/give/[org]/[campaign]/setup/route");
    const finish = () => api<{ status: string }>(fin.POST, "/x", { params: { org: A.slug, campaign: slug }, json: { setup: setup!.id }, expect: 200 });
    await Promise.all([finish(), finish()]);
    const gift = await sqlOne<{ id: string; status: string; payment_account_id: string; next_charge_at: string }>(`SELECT id, status, payment_account_id, next_charge_at FROM fund_recurring_gifts WHERE user_id = $1`, [A.dataId]);
    expect(gift).toMatchObject({ status: "active", payment_account_id: accA });
    const given = () => n(`SELECT COUNT(*) AS n FROM fund_donations WHERE recurring_gift_id = $1 AND status = 'succeeded'`, [gift!.id]);
    expect(await given()).toBe(1);

    // Lost answer: not a failure for the donor, and never charged twice.
    const { chargeDueRecurringGifts } = await import("@/lib/fundraising/recurring");
    next.intents = "lose_answer";
    const t = new Date(new Date(gift!.next_charge_at).getTime() + 1000);
    const count = fa().intents.length;
    await chargeDueRecurringGifts(500, t);
    expect(await sqlOne(`SELECT status, failed_attempts FROM fund_recurring_gifts WHERE id = $1`, [gift!.id])).toEqual({ status: "active", failed_attempts: 0 });
    await Promise.all([chargeDueRecurringGifts(500, new Date(t.getTime() + 31 * 60_000)), tick(40 * 60_000)]);
    await chargeDueRecurringGifts(500, new Date(t.getTime() + 62 * 60_000));
    expect(fa().intents.length).toBe(count + 1);
    expect(await given()).toBe(2);
    const { getRecurringRow } = await import("@/lib/fundraising/recurring");
    expect(new Date((await getRecurringRow(A.dataId, gift!.id))!.next_charge_at as string).getTime()).toBeGreaterThan(t.getTime() + 20 * DAY);
  });

  /* ── capabilities + disconnect ────────────────────────────────────── */

  it("capabilities: what cannot work is not offered, with the reason", async () => {
    const C = await createTestOrg("payR");
    const id = randomUUID();
    const { encryptSecret } = await import("@/lib/secure-store");
    await sql(`INSERT INTO payment_accounts (id, user_id, provider, mode, account_ref, display_name, credentials, webhook_secret, status) VALUES ($1,$2,'razorpay','test','rzp_test_abcdef123','Shop R',$3,$4,'ready')`, [id, C.dataId, encryptSecret(JSON.stringify({ key_id: "rzp_test_abcdef123", key_secret: "razor-secret-value" })), encryptSecret("razor-webhook-secret")]);
    const { chooseAccount } = await import("@/lib/payments/accounts");
    await chooseAccount(C.dataId, id, "u");
    const { capabilities, canSaveFor } = await import("@/lib/payments/resolve");
    expect(await capabilities(C.dataId, "USD")).toMatchObject({ provider: "razorpay", checkout: { supported: true }, savedMethods: { supported: false, reason: "saved_methods_inr_only" } });
    expect((await capabilities(C.dataId, "IQD")).checkout).toEqual({ supported: false, reason: "currency_unsupported" });
    const noPhone = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1,$2,'general','No Phone','np@example.test','[]','customer')`, [noPhone, C.dataId]);
    expect(await canSaveFor(C.dataId, "INR", noPhone)).toEqual({ supported: false, reason: "phone_required" });
    const { requestCard } = await import("@/lib/payment-plans/cards");
    const { url } = await requestCard(C.dataId, { contactId: noPhone, maxChargeMinor: 100, currency: "USD" });
    const token = url.split("/").pop() as string;
    const route = await import("@/app/api/p/card/[token]/route");
    expect((await api<{ card: { can_save: boolean; save_reason: string } }>(route.GET, "/x", { params: { token }, expect: 200 })).body.card).toMatchObject({ can_save: false, save_reason: "saved_methods_inr_only" });
    expect((await api<{ error: string }>(route.POST, "/x", { params: { token }, json: { action: "save", consent: true }, expect: 409 })).body.error).toBe("saved_methods_inr_only");
    const caps = await import("@/app/api/payments/capabilities/route");
    setScope(C, { role: "viewer", userId: "v" });
    const seen = await api(caps.GET, "/api/payments/capabilities?currency=usd", { expect: 200 });
    expect(JSON.stringify(seen.body)).not.toMatch(/rzp_test|razor-/);
    setScope(A);
    await cleanupDataIds([C.dataId]);
  });

  it("disconnect: warns with what is affected, erases the keys, keeps older payments tied to the account, reconnect restores them", async () => {
    const one = await import("@/app/api/payments/accounts/[id]/route");
    const list = await import("@/app/api/payments/accounts/route");
    const paid = await payInvoice(1000);
    const { use } = (await api<{ use: AccountUse }>(one.GET, "/x", { params: { id: accA }, expect: 200 })).body;
    expect(use.memberships).toBeGreaterThan(0);
    expect(use.plans).toBeGreaterThan(0);
    expect(use.gifts).toBe(1);
    await api(one.DELETE, "/x", { method: "DELETE", params: { id: accA }, json: {}, expect: 400 });
    await api(one.DELETE, "/x", { method: "DELETE", params: { id: accA }, json: { confirm: true }, expect: 200 });
    expect(await sqlOne(`SELECT credentials, webhook_secret, status FROM payment_accounts WHERE id = $1`, [accA])).toEqual({ credentials: null, webhook_secret: null, status: "disconnected" });
    await send(accA, WH.a, paidEvent("cs_x", paid.id, 1), 404);
    const { refundPayment } = await import("@/lib/money/credit-notes");
    await expect(refundPayment(A.dataId, paid.id, { paymentId: paid.paymentId, amount_minor: 100 })).rejects.toThrow(/disconnected/);
    expect((await payments(paid.id))[0].refunded_minor ?? "0").toBe("0");

    // A member with a saved card on it is sent a link instead, through whatever account is used then.
    const other = `rk_test_${"C".repeat(24)}`;
    accounts.set(other, new FakeAccount("C"));
    ACCT[other] = "acct_C";
    const accC = await connect(other, WH.a);
    const { chargeableMethod } = await import("@/lib/payment-plans/cards");
    const m = await sqlOne<{ id: string }>(`SELECT id FROM saved_payment_methods WHERE user_id = $1 AND status = 'active' AND payment_account_id = $2 LIMIT 1`, [A.dataId, accA]);
    const method = await chargeableMethod(A.dataId, m!.id);
    const { chargeSavedOnce } = await import("@/lib/payments/charges");
    calls = [];
    expect(await chargeSavedOnce({ dataId: A.dataId, key: randomUUID(), source: { kind: "card", id: "x" }, invoiceId: null, accountId: method!.accountId, providerId: method!.provider, paymentRef: method!.paymentRef, amountMinor: 100, currency: "USD", description: "x" })).toEqual({ outcome: "unavailable", error: "account_disconnected" });
    expect(calls).toHaveLength(0);
    const id = await invoice(A, 800);
    const co = await openCheckout(A, id);
    expect(calls.at(-1)?.key).toBe(other);
    // Account A's secret is also account C's here, but the checkout is C's.
    await send(accC, WH.a, paidEvent(co.session, id, 800));
    expect((await payments(id))[0].payment_account_id).toBe(accC);

    const back = await api<{ account: AccountDTO }>(list.POST, "/x", { json: { provider: "stripe", secret_key: KEY.a }, expect: 201 });
    expect(back.body.account).toMatchObject({ id: accA, status: "needs_webhook", active: false });
    await refundPayment(A.dataId, paid.id, { paymentId: paid.paymentId, amount_minor: 100 });
    expect(fa().refunds.at(-1)).toMatchObject({ target: `pi_of_${paid.session}`, amount: 100 });
  });
});
