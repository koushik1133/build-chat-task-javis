import { createHmac } from "crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fromProviderMinor, toProviderMinor } from "@/lib/payments/currency";
import { PaymentProviderError } from "@/lib/payments/errors";
import { checkRazorpayKeys, createRazorpayProvider, parseRazorpayEvent } from "@/lib/payments/razorpay";
import { checkStripeKey, createStripeProvider, parseStripeEvent } from "@/lib/payments/stripe";

/** Every provider call is mocked: nothing here talks to a payment provider. */
const KEY = `rk_test_${"a".repeat(24)}`;
const stripe = createStripeProvider(() => ({ secretKey: KEY, webhookSecret: "whsec_test_secret_value" }));
const razorpay = createRazorpayProvider(() => ({ keyId: "rzp_test_abcdef123", keySecret: "razor-secret-value", webhookSecret: "razor-webhook-secret" }));

interface Call { method: string; url: string; path: string; headers: Record<string, string>; form: Record<string, string>; json: Record<string, unknown> | null }
let calls: Call[] = [];
type Answer = { status?: number; body: unknown } | Error;
function answers(...list: Answer[]): void {
  calls = [];
  const queue = [...list];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const body = typeof init.body === "string" ? init.body : "";
    const headers = init.headers as Record<string, string>;
    const isJson = headers["Content-Type"] === "application/json";
    calls.push({ method: init.method ?? "GET", url, path: `${u.pathname}${u.search}`, headers, form: isJson ? {} : Object.fromEntries(new URLSearchParams(body)), json: isJson && body ? (JSON.parse(body) as Record<string, unknown>) : null });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected call ${url}`);
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  });
}
afterEach(() => vi.unstubAllGlobals());
const outcome = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => (e instanceof PaymentProviderError ? `${e.outcome}:${e.code}` : String(e)));

describe("minor units", () => {
  it("converts zero, two and three decimal currencies for each provider and never rounds", () => {
    expect(toProviderMinor("stripe", 1234, "USD")).toBe(1234);
    expect(toProviderMinor("stripe", 500, "JPY")).toBe(500);
    expect(toProviderMinor("stripe", 12340, "KWD")).toBe(12340);
    expect(() => toProviderMinor("stripe", 12345, "KWD")).toThrow(/end in 0/);
    // Two decimals at Stripe, none in the app, whole amounts only.
    expect(toProviderMinor("stripe", 5, "UGX")).toBe(500);
    expect(toProviderMinor("razorpay", 5, "UGX")).toBe(5);
    expect(toProviderMinor("razorpay", 99990, "BHD")).toBe(99990);
    expect(() => toProviderMinor("razorpay", 99991, "BHD")).toThrow();
    expect(() => toProviderMinor("stripe", 100, "IQD")).toThrow(/not supported/);
    expect(() => toProviderMinor("stripe", 0, "USD")).toThrow();
    expect(() => toProviderMinor("stripe", 1.5, "USD")).toThrow();
    for (const [p, c, a] of [["stripe", "USD", 1234], ["stripe", "JPY", 500], ["stripe", "KWD", 12340], ["stripe", "UGX", 5], ["razorpay", "INR", 999]] as const) {
      expect(fromProviderMinor(p, toProviderMinor(p, a, c), c)).toBe(a);
    }
  });

  it("webhook amounts come back in our own minor units", () => {
    const evt = (currency: string, amount_total: number) => parseStripeEvent(JSON.stringify({ id: "evt_1", type: "checkout.session.completed", data: { object: { id: "cs_1", mode: "payment", payment_status: "paid", amount_total, currency, metadata: { invoice_id: "i" }, payment_intent: "pi_9" } } }));
    expect(evt("jpy", 500).event).toMatchObject({ amountMinor: 500, currency: "JPY", paymentId: "pi_9", invoiceId: "i" });
    expect(evt("ugx", 500).event?.amountMinor).toBe(5);
    expect(evt("kwd", 12340).event?.amountMinor).toBe(12340);
  });
});

describe("stripe requests", () => {
  it("checkout: exact form, version, idempotency key and no pay token in the metadata", async () => {
    answers({ body: { id: "cs_1", url: "https://checkout.stripe.test/cs_1" } });
    await expect(stripe.createCheckout({ invoiceId: "inv1", amountMinor: 700, currency: "JPY", description: "Invoice 7", successUrl: "https://app.test/s", cancelUrl: "https://app.test/c", token: "secret-pay-token" })).resolves.toEqual({ url: "https://checkout.stripe.test/cs_1", providerRef: "cs_1" });
    expect(calls[0].url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(calls[0].headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0].headers["Stripe-Version"]).toBe("2024-06-20");
    expect(calls[0].headers["Idempotency-Key"]).toMatch(/^checkout:[0-9a-f]{64}$/);
    expect(calls[0].form).toEqual({
      mode: "payment", success_url: "https://app.test/s", cancel_url: "https://app.test/c", client_reference_id: "inv1", "metadata[invoice_id]": "inv1", "payment_intent_data[metadata][invoice_id]": "inv1",
      "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "jpy", "line_items[0][price_data][unit_amount]": "700", "line_items[0][price_data][product_data][name]": "Invoice 7",
    });
    expect(JSON.stringify(calls[0])).not.toContain("secret-pay-token");
  });

  it("customer, setup and attach: the card is only taken from a completed setup of that customer", async () => {
    answers({ body: { id: "cus_1" } }, { body: { id: "cs_s", url: "https://checkout.stripe.test/s" } });
    expect((await stripe.createCustomer({ contactId: "c1", email: "a@example.test", name: "Ann" })).customerRef).toBe("cus_1");
    expect(calls[0].form).toEqual({ name: "Ann", email: "a@example.test", "metadata[contact_id]": "c1" });
    await stripe.createSetupCheckout({ customerRef: "cus_1", successUrl: "https://a/s", cancelUrl: "https://a/c", setupId: "set1", currency: "USD", customer: { name: "Ann", email: null, phone: null } });
    expect(calls[1].form).toEqual({ mode: "setup", customer: "cus_1", "payment_method_types[0]": "card", success_url: "https://a/s", cancel_url: "https://a/c", client_reference_id: "setup:set1", "metadata[setup_id]": "set1", "setup_intent_data[metadata][setup_id]": "set1" });
    expect(calls[1].headers["Idempotency-Key"]).toBe("setup:set1");

    const session = (over: Record<string, unknown> = {}) => ({ id: "cs_s", mode: "setup", status: "complete", customer: "cus_1", setup_intent: { status: "succeeded", payment_method: "pm_1" }, ...over });
    answers({ body: session() }, { body: { id: "pm_1", card: { brand: "visa", last4: "4242" } } });
    await expect(stripe.attachPaymentMethod({ customerRef: "cus_1", setupRef: "cs_s" })).resolves.toEqual({ paymentRef: "cus_1:pm_1", label: "Visa ending 4242" });
    expect(calls.map((c) => c.path)).toEqual(["/v1/checkout/sessions/cs_s?expand%5B0%5D=setup_intent", "/v1/payment_methods/pm_1"]);
    for (const over of [{ customer: "cus_2" }, { status: "open" }, { mode: "payment" }, { setup_intent: { status: "requires_action", payment_method: "pm_1" } }]) {
      answers({ body: session(over) });
      expect(await outcome(stripe.attachPaymentMethod({ customerRef: "cus_1", setupRef: "cs_s" }))).toBe("rejected:setup_incomplete");
    }
  });

  const charge = (extra: Record<string, unknown> = {}) => stripe.chargeSaved({ paymentRef: "cus_1:pm_1", amountMinor: 1500, currency: "USD", invoiceId: "inv1", description: "Membership", idempotencyKey: "k:1", ...extra });

  it("off session charge: exact request; success", async () => {
    answers({ body: { id: "pi_1", status: "succeeded" } });
    await expect(charge()).resolves.toEqual({ status: "succeeded", providerRef: "pi_1", error: null });
    expect(calls[0].url).toBe("https://api.stripe.com/v1/payment_intents");
    expect(calls[0].headers["Idempotency-Key"]).toBe("charge:k:1");
    expect(calls[0].form).toEqual({ amount: "1500", currency: "usd", customer: "cus_1", payment_method: "pm_1", "payment_method_types[0]": "card", off_session: "true", confirm: "true", description: "Membership", "metadata[invoice_id]": "inv1", "metadata[charge_key]": "k:1" });
  });

  it("a decline is a failed result and the intent is closed", async () => {
    answers({ status: 402, body: { error: { type: "card_error", code: "card_declined", decline_code: "insufficient_funds", message: "no", payment_intent: { id: "pi_2", status: "requires_payment_method" } } } }, { body: { id: "pi_2", status: "canceled" } });
    await expect(charge()).resolves.toEqual({ status: "failed", providerRef: "pi_2", error: "insufficient_funds" });
    expect(calls[1]).toMatchObject({ method: "POST", path: "/v1/payment_intents/pi_2/cancel" });
  });

  it("requires_action is a failure the customer completes by link, and is cancelled so it can never go through later", async () => {
    answers({ body: { id: "pi_3", status: "requires_action" } }, { body: {} });
    await expect(charge()).resolves.toEqual({ status: "failed", providerRef: "pi_3", error: "authentication_required" });
    expect(calls[1].path).toBe("/v1/payment_intents/pi_3/cancel");
    answers({ status: 402, body: { error: { type: "card_error", code: "authentication_required", payment_intent: { id: "pi_4", status: "requires_payment_method" } } } }, { body: {} });
    await expect(charge()).resolves.toMatchObject({ status: "failed", error: "authentication_required" });
  });

  it("timeouts, 5xx, 429, 409, processing and idempotency conflicts are unknown, never a decline; bad keys send nothing", async () => {
    const cases: Array<[Answer, string]> = [
      [new Error("socket hang up"), "unknown:network"],
      [{ status: 500, body: {} }, "unknown:http_500"],
      [{ status: 429, body: {} }, "unknown:http_429"],
      [{ status: 409, body: {} }, "unknown:http_409"],
      [{ body: { id: "pi_5", status: "processing" } }, "unknown:pending"],
      [{ status: 400, body: { error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters" } } }, "unknown:idempotency_conflict"],
      [{ status: 401, body: { error: { message: `Invalid API Key provided: ${KEY}` } } }, "not_sent:account_rejected"],
    ];
    for (const [a, want] of cases) {
      answers(a);
      expect(await outcome(charge())).toBe(want);
    }
  });

  it("resuming looks the charge up by its key before charging", async () => {
    answers({ body: { data: [{ id: "pi_0", status: "succeeded", metadata: { charge_key: "other" } }, { id: "pi_7", status: "succeeded", metadata: { charge_key: "k:1" } }], has_more: false } });
    await expect(charge({ resume: true })).resolves.toEqual({ status: "succeeded", providerRef: "pi_7", error: null });
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toMatch(/^\/v1\/payment_intents\?customer=cus_1&limit=100&created%5Bgte%5D=\d+$/);
    answers({ body: { data: [], has_more: false } }, { body: { id: "pi_8", status: "succeeded" } });
    await expect(charge({ resume: true })).resolves.toMatchObject({ providerRef: "pi_8" });
  });

  it("refund: resolves the payment behind a checkout, partial amount, stable key; a lost refund is found again", async () => {
    answers({ body: { id: "cs_1", payment_intent: "pi_1" } }, { body: { id: "re_1", status: "succeeded" } });
    await expect(stripe.refund({ providerRef: "cs_1", amountMinor: 300, currency: "USD", invoiceId: "inv1", idempotencyKey: "r1:0" })).resolves.toEqual({ refundRef: "re_1", status: "succeeded" });
    expect(calls[1]).toMatchObject({ method: "POST", path: "/v1/refunds", form: { payment_intent: "pi_1", amount: "300", reason: "requested_by_customer", "metadata[refund_key]": "r1:0", "metadata[reference]": "inv1" } });
    expect(calls[1].headers["Idempotency-Key"]).toBe("refund:r1:0");
    answers({ body: { data: [{ id: "re_9", status: "pending", metadata: { refund_key: "r1:0" } }] } });
    await expect(stripe.refund({ providerRef: "pi_1#returned:x", amountMinor: 300, currency: "USD", invoiceId: "inv1", idempotencyKey: "r1:0", resume: true })).resolves.toEqual({ refundRef: "re_9", status: "pending" });
    expect(calls[0].path).toBe("/v1/refunds?payment_intent=pi_1&limit=100");
    answers({ status: 400, body: { error: { type: "invalid_request_error", code: "charge_already_refunded", message: "already" } } });
    expect(await outcome(stripe.refund({ providerRef: "pi_1", amountMinor: 1, currency: "USD", invoiceId: "i", idempotencyKey: "x" }))).toBe("rejected:charge_already_refunded");
  });

  it("key check reads only, names the account when it may, and never repeats the key", async () => {
    answers({ body: { livemode: false } }, { body: { id: "acct_1", charges_enabled: true, country: "GB", settings: { dashboard: { display_name: "Shop" } } } });
    await expect(checkStripeKey(KEY)).resolves.toEqual({ accountRef: "acct_1", displayName: "Shop", mode: "test", country: "GB", ready: true });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /v1/balance", "GET /v1/account"]);
    answers({ body: { livemode: false } }, { status: 403, body: { error: {} } });
    await expect(checkStripeKey(KEY)).resolves.toMatchObject({ accountRef: null });
    answers({ body: { livemode: true } });
    expect(await outcome(checkStripeKey(KEY))).toBe("rejected:mode_mismatch");
    expect(await outcome(checkStripeKey("pk_test_abcdefghijk"))).toBe("rejected:key_invalid");
    answers({ status: 400, body: { error: { code: "x", message: `bad ${KEY}` } } });
    const err = await checkStripeKey(KEY).catch((e: unknown) => e as Error);
    expect(String((err as Error).message)).not.toContain(KEY);
  });

  it("events: setup, charge, refund and dispute signals", () => {
    const parse = (type: string, object: Record<string, unknown>, extra: Record<string, unknown> = {}) => parseStripeEvent(JSON.stringify({ id: "evt", type, livemode: false, data: { object }, ...extra }));
    expect(parse("checkout.session.completed", { id: "cs_s", mode: "setup" }).signal).toEqual({ kind: "setup", setupRef: "cs_s" });
    expect(parse("payment_intent.succeeded", { id: "pi_1", amount: 900, amount_received: 900, currency: "usd", metadata: { charge_key: "k" } }).signal).toEqual({ kind: "charge", chargeKey: "k", status: "succeeded", providerRef: "pi_1", amountMinor: 900, currency: "USD", error: null });
    // A payment intent we did not start (a checkout's) is not a charge of ours.
    expect(parse("payment_intent.succeeded", { id: "pi_1", amount: 900, currency: "usd", metadata: {} }).signal).toBeUndefined();
    expect(parse("refund.updated", { id: "re_1", payment_intent: "pi_1", amount: 100, currency: "usd", status: "failed", metadata: { refund_key: "a:0" }, failure_reason: "lost_or_stolen_card" }).signal).toMatchObject({ kind: "refund", status: "failed", refundKey: "a:0", error: "lost_or_stolen_card" });
    expect(parse("charge.dispute.created", { id: "dp_1", payment_intent: "pi_1", amount: 100, currency: "usd", status: "needs_response", reason: "fraudulent", evidence_details: { due_by: 1_700_000_000 } }).signal).toMatchObject({ kind: "dispute", status: "open", dueAt: "2023-11-14T22:13:20.000Z" });
    expect(parse("charge.dispute.closed", { id: "dp_1", payment_intent: "pi_1", amount: 100, currency: "usd", status: "lost" }).signal).toMatchObject({ status: "lost" });
    expect(parse("customer.created", { id: "cus" }, { account: "acct_9" })).toMatchObject({ ok: true, eventId: "evt", accountRef: "acct_9", livemode: false });
  });
});

describe("razorpay requests", () => {
  const basic = `Basic ${Buffer.from("rzp_test_abcdef123:razor-secret-value").toString("base64")}`;
  const link = { invoiceId: "inv1", amountMinor: 5000, currency: "INR", description: "Invoice", successUrl: "https://a/s", cancelUrl: "https://a/c", token: "tok-secret" };

  it("payment link: unique reference, no partial payment, and a second click opens the same link", async () => {
    answers({ body: { id: "plink_1", short_url: "https://rzp.test/1" } });
    await expect(razorpay.createCheckout(link)).resolves.toEqual({ url: "https://rzp.test/1", providerRef: "plink_1" });
    expect(calls[0].headers.Authorization).toBe(basic);
    expect(calls[0].json).toEqual({ amount: 5000, currency: "INR", accept_partial: false, description: "Invoice", reference_id: expect.stringMatching(/^pl_[0-9a-f]{34}$/) as string, callback_url: "https://a/s", callback_method: "get", notes: { invoice_id: "inv1" } });
    const reference = calls[0].json?.reference_id as string;
    expect(reference.length).toBeLessThanOrEqual(40);
    answers({ status: 400, body: { error: { code: "BAD_REQUEST_ERROR", description: "reference_id already exists" } } }, { body: { payment_links: [{ id: "plink_1", short_url: "https://rzp.test/1", status: "created", reference_id: reference }] } });
    await expect(razorpay.createCheckout(link)).resolves.toMatchObject({ providerRef: "plink_1" });
    expect(calls[1].path).toBe(`/v1/payment_links?reference_id=${reference}`);
  });

  it("saved cards: INR only, a phone number, a registration link, and a confirmed token", async () => {
    expect(razorpay.supports("savedMethods", "USD")).toEqual({ supported: false, reason: "saved_methods_inr_only" });
    expect(razorpay.supports("savedMethods", "INR").supported).toBe(true);
    expect(razorpay.supports("checkout", "IQD").reason).toBe("currency_unsupported");
    expect(await outcome(razorpay.createCustomer({ contactId: "c", email: null, name: "Ann" }))).toBe("not_sent:phone_required");
    answers({ body: { id: "cust_1" } }, { body: { id: "inv_1", short_url: "https://rzp.test/auth" } });
    await razorpay.createCustomer({ contactId: "c", email: "a@example.test", name: "Ann", phone: "+919999999999" });
    expect(calls[0].json).toEqual({ name: "Ann", email: "a@example.test", contact: "+919999999999", fail_existing: "0", notes: { contact_id: "c" } });
    const setup = { customerRef: "cust_1", successUrl: "https://a/s", cancelUrl: "https://a/c", setupId: "s1", currency: "INR", customer: { name: "Ann", email: null, phone: "+919999999999" }, maxMinor: 250_000 };
    await razorpay.createSetupCheckout(setup);
    expect(calls[1].path).toBe("/v1/subscription_registration/auth_links");
    expect(calls[1].json).toMatchObject({ type: "link", amount: 100, currency: "INR", subscription_registration: { method: "card", max_amount: 250_000 }, notes: { setup_id: "s1" } });
    expect(await outcome(razorpay.createSetupCheckout({ ...setup, currency: "USD" }))).toBe("not_sent:saved_methods_inr_only");

    answers({ body: { status: "paid", payment_id: "pay_a" } }, { body: { id: "pay_a", customer_id: "cust_1", token_id: "token_1" } }, { body: { recurring: true, recurring_details: { status: "confirmed" }, card: { network: "Visa", last4: "1111" } } }, { body: { id: "rfnd_1" } });
    await expect(razorpay.attachPaymentMethod({ customerRef: "cust_1", setupRef: "inv_1" })).resolves.toEqual({ paymentRef: "cust_1:token_1", label: "Visa ending 1111" });
    expect(calls.map((c) => c.path)).toEqual(["/v1/invoices/inv_1", "/v1/payments/pay_a", "/v1/customers/cust_1/tokens/token_1", "/v1/payments/pay_a/refund"]);
    answers({ body: { status: "paid", payment_id: "pay_a" } }, { body: { id: "pay_a", customer_id: "cust_1", token_id: "token_1" } }, { body: { recurring: true, recurring_details: { status: "initiated" } } });
    expect(await outcome(razorpay.attachPaymentMethod({ customerRef: "cust_1", setupRef: "inv_1" }))).toBe("rejected:setup_incomplete");
  });

  const charge = () => razorpay.chargeSaved({ paymentRef: "cust_1:token_1", amountMinor: 5000, currency: "INR", invoiceId: "inv1", description: "Plan", idempotencyKey: "k1" });

  it("recurring charge: an order found by our own receipt makes it repeatable", async () => {
    answers({ body: { items: [] } }, { body: { id: "order_1" } }, { body: { email: "a@example.test", contact: "+91" } }, { body: { razorpay_payment_id: "pay_1" } }, { body: { id: "pay_1", status: "captured" } });
    await expect(charge()).resolves.toEqual({ status: "succeeded", providerRef: "pay_1", error: null });
    expect(calls[0].path).toMatch(/^\/v1\/orders\?receipt=chg_[0-9a-f]{34}&count=1$/);
    const receipt = (calls[1].json?.receipt as string) ?? "";
    expect(calls[1].json).toEqual({ amount: 5000, currency: "INR", receipt, payment_capture: 1, notes: { charge_key: "k1", invoice_id: "inv1" } });
    expect(calls[3].json).toEqual({ email: "a@example.test", contact: "+91", amount: 5000, currency: "INR", order_id: "order_1", customer_id: "cust_1", token: "token_1", recurring: "1", description: "Plan", notes: { charge_key: "k1", invoice_id: "inv1" } });

    // Seen before: the payment of that order is the answer, nothing is charged.
    answers({ body: { items: [{ id: "order_1", receipt, amount: 5000 }] } }, { body: { items: [{ id: "pay_0", status: "failed" }, { id: "pay_1", status: "captured" }] } });
    await expect(charge()).resolves.toMatchObject({ status: "succeeded", providerRef: "pay_1" });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    answers({ body: { items: [{ id: "order_1", receipt, amount: 5000 }] } }, { body: { items: [{ id: "pay_1", status: "created" }] } });
    expect(await outcome(charge())).toBe("unknown:pending");
    answers({ body: { items: [] } }, { body: { id: "order_1" } }, { body: {} }, { status: 400, body: { error: { code: "BAD_REQUEST_ERROR", reason: "payment_failed", description: "no" } } });
    await expect(charge()).resolves.toEqual({ status: "failed", providerRef: "", error: "payment_failed" });
  });

  it("refund with an idempotency header, found again by its note", async () => {
    answers({ body: { payments: [{ payment_id: "pay_1", status: "captured" }] } }, { body: { id: "rfnd_1", status: "processed" } });
    await expect(razorpay.refund({ providerRef: "plink_1", amountMinor: 100, currency: "INR", invoiceId: "inv1", idempotencyKey: "r:0" })).resolves.toEqual({ refundRef: "rfnd_1", status: "succeeded" });
    expect(calls[1]).toMatchObject({ path: "/v1/payments/pay_1/refund", json: { amount: 100, speed: "normal", notes: { refund_key: "r:0", reference: "inv1" } } });
    expect(calls[1].headers["X-Refund-Idempotency"]).toMatch(/^rf_[0-9a-f]{34}$/);
    answers({ body: { items: [{ id: "rfnd_1", status: "processed", notes: { refund_key: "r:0" } }] } });
    await expect(razorpay.refund({ providerRef: "pay_1", amountMinor: 100, currency: "INR", invoiceId: "inv1", idempotencyKey: "r:0", resume: true })).resolves.toMatchObject({ refundRef: "rfnd_1" });
    expect(calls).toHaveLength(1);
  });

  it("events: replay protection uses the signed body, and a link payment is counted once", async () => {
    const body = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: "plink_1", notes: { invoice_id: "i" }, currency: "INR" } }, payment: { entity: { id: "pay_1", amount: 5000, currency: "INR" } } } });
    expect(parseRazorpayEvent(body, "header-a").eventId).toBe(parseRazorpayEvent(body, "header-b").eventId);
    expect(parseRazorpayEvent(body, "").event).toMatchObject({ type: "payment.succeeded", providerRef: "plink_1", invoiceId: "i", amountMinor: 5000, paymentId: "pay_1" });
    const captured = parseRazorpayEvent(JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_1", amount: 5000, currency: "INR", notes: { invoice_id: "i" } } } } }), "");
    expect(captured.event).toBeUndefined();
    expect(captured.signal).toBeUndefined();
    const sig = createHmac("sha256", "razor-webhook-secret").update(body).digest("hex");
    expect((await razorpay.verifyWebhook(body, new Headers({ "x-razorpay-signature": sig }))).ok).toBe(true);
    expect((await razorpay.verifyWebhook(`${body} `, new Headers({ "x-razorpay-signature": sig }))).ok).toBe(false);
  });

  it("key check is one read call", async () => {
    answers({ body: { items: [] } });
    await expect(checkRazorpayKeys("rzp_live_abcdef123", "razor-secret-value")).resolves.toMatchObject({ mode: "live", accountRef: "rzp_live_abcdef123" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "GET", path: "/v1/payments?count=1" });
    expect(await outcome(checkRazorpayKeys("nope", "razor-secret-value"))).toBe("rejected:key_invalid");
  });
});
