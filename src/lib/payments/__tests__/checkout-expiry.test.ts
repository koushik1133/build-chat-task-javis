import { afterEach, describe, expect, it, vi } from "vitest";
import { createRazorpayProvider } from "@/lib/payments/razorpay";
import { createStripeProvider } from "@/lib/payments/stripe";
import { clampExpiry } from "@/lib/storefront/checkout-expiry";

/** Request shapes only: every provider call is answered here. */
const stripe = createStripeProvider(() => ({ secretKey: `rk_test_${"a".repeat(24)}`, webhookSecret: "whsec_test_secret_value" }));
const razorpay = createRazorpayProvider(() => ({ keyId: "rzp_test_abcdef123", keySecret: "razor-secret-value", webhookSecret: "razor-webhook-secret" }));

let sent: Array<{ body: string; idempotency: string | undefined }> = [];
function answer(json: unknown): void {
  sent = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push({ body: String(init.body ?? ""), idempotency: (init.headers as Record<string, string>)["Idempotency-Key"] });
    return new Response(JSON.stringify(json), { status: 200 });
  });
}
afterEach(() => vi.unstubAllGlobals());

const input = { invoiceId: "inv1", amountMinor: 700, currency: "INR", description: "Invoice 7", successUrl: "https://app.test/s", cancelUrl: "https://app.test/c", token: "pay-token" };
const at = new Date("2026-12-22T11:00:00.000Z");
const unix = String(at.getTime() / 1000);

describe("checkout expiry in the provider request", () => {
  it("stripe sends expires_at, and it is part of which checkout this is", async () => {
    answer({ id: "cs_1", url: "https://checkout.stripe.test/cs_1" });
    await stripe.createCheckout(input);
    await stripe.createCheckout({ ...input, expiresAt: at });
    await stripe.createCheckout({ ...input, expiresAt: at });
    await stripe.createCheckout({ ...input, expiresAt: new Date(at.getTime() + 1000) });
    expect(sent.map((s) => new URLSearchParams(s.body).get("expires_at"))).toEqual([null, unix, unix, String(Number(unix) + 1)]);
    const [none, first, again, other] = sent.map((s) => s.idempotency);
    expect(again).toBe(first);
    expect(new Set([none, first, other]).size).toBe(3);
  });

  it("razorpay sends expire_by, with its own reference per expiry", async () => {
    answer({ id: "plink_1", short_url: "https://rzp.test/l" });
    await razorpay.createCheckout(input);
    await razorpay.createCheckout({ ...input, expiresAt: at });
    const [plain, timed] = sent.map((s) => JSON.parse(s.body) as { expire_by?: number; reference_id: string });
    expect(plain.expire_by).toBeUndefined();
    expect(timed.expire_by).toBe(Number(unix));
    expect(timed.reference_id).not.toBe(plain.reference_id);
  });

  it("stays inside each provider's shortest and longest", () => {
    const now = new Date("2026-12-22T10:00:00.500Z");
    const minutes = (limits: { minSeconds: number; maxSeconds: number }, wanted: number) => (clampExpiry(new Date(now.getTime() + wanted * 60_000), limits, now).getTime() - now.getTime()) / 60_000;
    const s = stripe.checkoutLifetime!;
    expect(minutes(s, 5)).toBeGreaterThanOrEqual(30);
    expect(minutes(s, -60)).toBeGreaterThanOrEqual(30);
    expect(minutes(s, 5)).toBeLessThan(32);
    expect(Math.round(minutes(s, 120))).toBe(120);
    expect(minutes(s, 7 * 24 * 60)).toBeLessThan(24 * 60);
    expect(minutes(s, 7 * 24 * 60)).toBeGreaterThan(23 * 60 + 58);
    const r = razorpay.checkoutLifetime!;
    expect(minutes(r, 5)).toBeGreaterThanOrEqual(15);
    expect(minutes(r, 5)).toBeLessThan(17);
    expect(Math.round(minutes(r, 7 * 24 * 60))).toBe(7 * 24 * 60);
  });
});
