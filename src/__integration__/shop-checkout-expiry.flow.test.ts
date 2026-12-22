/**
 * The card checkout page for a shop order closes when the order's hold runs out (as far as the provider allows), so it
 * cannot stay payable after the order is cancelled. The provider is a fake in this file.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, sessionSecurity, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const KEY = `rk_test_${"E".repeat(24)}`;
let sessions: Array<{ expiresAt: number | null; idem: string | null }> = [];
let refuse = false;

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const u = new URL(String(input));
  if (u.origin !== "https://api.stripe.com") throw new Error(`unexpected network call to ${u.origin}`);
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (u.pathname === "/v1/balance") return answer({ livemode: false });
  if (u.pathname === "/v1/account") return answer({ id: "acct_E", charges_enabled: true, country: "US" });
  if (u.pathname === "/v1/checkout/sessions" && init?.method === "POST") {
    const form = new URLSearchParams(String(init.body));
    sessions.push({ expiresAt: form.has("expires_at") ? Number(form.get("expires_at")) : null, idem: (init.headers as Record<string, string>)["Idempotency-Key"] ?? null });
    if (refuse) return answer({ error: { type: "invalid_request_error", message: "no" } }, 400);
    return answer({ id: `cs_${sessions.length}_${randomUUID().slice(0, 8)}`, url: "https://checkout.stripe.test/x" });
  }
  throw new Error(`fake provider has no answer for ${u.pathname}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describeDb("shop order checkout expiry", () => {
  let org: TestOrg;

  /** An unpaid shop order placed `minutesAgo`, and its pay link token. */
  const order = async (minutesAgo: number): Promise<{ token: string; created: number; orderId: string }> => {
    const { createInvoice, createPayLink } = await import("@/lib/money/invoices");
    const { insertOrder, linkOrderInvoice } = await import("@/lib/storefront/orders");
    const o = await insertOrder(org.dataId, { customer_name: "Sho Pper", customer_email: "shopper@example.test", items: [{ description: "Mug", qty: 1, unit_minor: 1500, tax_rate_bp: 0 }], subtotal_minor: 1500, tax_minor: 0, shipping_minor: 0, total_minor: 1500, currency: "USD", tax_breakdown: [], consent_marketing: false } as unknown as Parameters<typeof insertOrder>[1]);
    const inv = await createInvoice(org.dataId, { currency: "USD", items: [{ description: "Mug", qty: 1, unit_minor: 1500, tax_rate_bp: 0 }], terms_days: 0 });
    await linkOrderInvoice(org.dataId, o.id, inv.id);
    const createdAt = new Date(Math.floor(Date.now() / 1000) * 1000 - minutesAgo * 60_000);
    await sql(`UPDATE orders SET created_at = $2 WHERE id = $1`, [o.id, createdAt.toISOString()]);
    return { token: (await createPayLink(org.dataId, inv.id)).token, created: createdAt.getTime() / 1000, orderId: o.id };
  };
  const pay = async (token: string, expectStatus: number | number[] = 200) => {
    const route = await import("@/app/api/p/pay/[token]/route");
    return api(route.POST, `/api/p/pay/${token}`, { json: { action: "checkout" }, params: { token }, expect: expectStatus });
  };
  const hold = async (minutes: number) => (await import("@/lib/storefront/settings")).updateStorefront(org.dataId, { settings: { order_hold_minutes: minutes } });
  const now = () => Math.floor(Date.now() / 1000);

  beforeAll(async () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY ||= "integration-only-encryption-key-0123456789";
    vi.stubGlobal("fetch", fakeFetch);
    sessionSecurity.lastAuthAt = Date.now();
    org = await createTestOrg("expiry");
    setScope(org);
    const accounts = await import("@/app/api/payments/accounts/route");
    const one = await import("@/app/api/payments/accounts/[id]/route");
    const id = (await api<{ account: { id: string } }>(accounts.POST, "/x", { json: { provider: "stripe", secret_key: KEY }, expect: 201 })).body.account.id;
    await api(one.POST, "/x", { params: { id }, json: { action: "webhook_secret", webhook_secret: `whsec_${"e".repeat(32)}` }, expect: 200 });
    await api(one.POST, "/x", { params: { id }, json: { action: "activate" }, expect: 200 });
  });
  beforeEach(() => {
    sessions = [];
    refuse = false;
    vi.stubGlobal("fetch", fakeFetch);
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    setScope(null);
    if (org) await cleanupDataIds([org.dataId]);
  });

  it("closes when the hold runs out, the same on a second press", async () => {
    await hold(120);
    const o = await order(10);
    await pay(o.token);
    await sleep(1100);
    await pay(o.token);
    expect(sessions.map((s) => s.expiresAt)).toEqual([o.created + 120 * 60, o.created + 120 * 60]);
    expect(sessions[1].idem).toBe(sessions[0].idem);
  });

  it("uses the provider's shortest when less of the hold is left, and keeps that value", async () => {
    await hold(15);
    const o = await order(5);
    const before = now();
    await pay(o.token);
    await sleep(1100);
    await pay(o.token);
    const [first, second] = sessions;
    expect(first.expiresAt! - before).toBeGreaterThanOrEqual(30 * 60);
    expect(first.expiresAt! - before).toBeLessThan(33 * 60);
    expect(second).toEqual(first);
  });

  it("uses the provider's longest for a hold of several days", async () => {
    await hold(7 * 24 * 60);
    const o = await order(0);
    await pay(o.token);
    const ahead = sessions[0].expiresAt! - now();
    expect(ahead).toBeLessThan(24 * 3600);
    expect(ahead).toBeGreaterThan(23 * 3600);
  });

  it("chooses again after the provider refused to open it", async () => {
    await hold(15);
    const o = await order(5);
    refuse = true;
    await pay(o.token, 503);
    refuse = false;
    await sleep(1100);
    await pay(o.token);
    expect(sessions[1].expiresAt!).toBeGreaterThan(sessions[0].expiresAt!);
  });

  it("leaves an invoice that is not an unpaid shop order alone", async () => {
    const { createInvoice, createPayLink } = await import("@/lib/money/invoices");
    const inv = await createInvoice(org.dataId, { currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: 900, tax_rate_bp: 0 }], terms_days: 14 });
    await pay((await createPayLink(org.dataId, inv.id)).token);
    expect(sessions.map((s) => s.expiresAt)).toEqual([null]);
    expect((await sqlOne<{ checkout_expiry: string | null }>(`SELECT checkout_expiry FROM payment_links WHERE invoice_id = $1`, [inv.id]))?.checkout_expiry).toBeNull();
  });
});
