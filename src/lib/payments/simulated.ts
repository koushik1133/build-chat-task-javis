import { createHmac, timingSafeEqual } from "crypto";
import type { PaymentProvider, VerifyWebhookResult } from "./types";

/**
 * Simulated provider: no money moves. Checkout is our own /p/pay/<token>
 * page, and "webhooks" are signed with HMAC-SHA256 over the raw body using
 * PAYMENTS_SIMULATED_SECRET (falls back to CRON_SECRET) so the internal
 * simulate-success call goes through the same verified path as a real one.
 */

export function simulatedSecret(): string | null {
  const s = process.env.PAYMENTS_SIMULATED_SECRET?.trim() || process.env.CRON_SECRET?.trim();
  return s || null;
}

export function signSimulatedBody(rawBody: string, secret = simulatedSecret()): string {
  if (!secret) throw new Error("PAYMENTS_SIMULATED_SECRET (or CRON_SECRET) is not set");
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

export function verifySimulatedWebhook(rawBody: string, headers: Headers, secret = simulatedSecret()): VerifyWebhookResult {
  if (!secret) return { ok: false, error: "simulated secret not configured" };
  const provided = headers.get("x-simulated-signature") ?? "";
  const expected = signSimulatedBody(rawBody, secret);
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: "bad signature" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, error: "invalid json" };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false, error: "invalid payload" };
  const p = parsed as Record<string, unknown>;
  const type = p.type === "payment.succeeded" || p.type === "payment.failed" ? p.type : null;
  if (!type) return { ok: true };
  const amount = Number(p.amount_minor);
  if (!Number.isInteger(amount) || amount < 0) return { ok: false, error: "invalid amount" };
  return {
    ok: true,
    event: {
      type,
      eventId: String(p.event_id ?? ""),
      providerRef: String(p.provider_ref ?? ""),
      invoiceId: typeof p.invoice_id === "string" ? p.invoice_id : null,
      amountMinor: amount,
      currency: String(p.currency ?? "").toUpperCase(),
      raw: parsed,
    },
  };
}

export const simulatedProvider: PaymentProvider = {
  id: "simulated",
  configured: () => true,
  async createCheckout(input) {
    return { url: `/p/pay/${input.token}`, providerRef: `sim_${input.token.slice(0, 24)}` };
  },
  async verifyWebhook(rawBody, headers) {
    return verifySimulatedWebhook(rawBody, headers);
  },
  async createCustomer(input) {
    return { customerRef: `simcus_${input.contactId.replace(/[^a-z0-9]/gi, "").slice(0, 16)}` };
  },
  async createSetupCheckout(input) {
    return { url: input.successUrl, setupRef: `simsetup_${Date.now().toString(36)}` };
  },
  async attachPaymentMethod(input) {
    // The outcome is baked into the reference so chargeSaved is deterministic (test cards only; no money moves).
    return { paymentRef: `simpm_${input.simulate === "decline" ? "decline" : "ok"}_${input.customerRef}` };
  },
  async chargeSaved(input) {
    if (!input.paymentRef.startsWith("simpm_")) return { status: "failed", providerRef: `simch_${input.idempotencyKey.slice(0, 24)}`, error: "unknown_payment_method" };
    if (input.paymentRef.startsWith("simpm_decline_")) return { status: "failed", providerRef: `simch_${input.idempotencyKey.slice(0, 24)}`, error: "card_declined" };
    return { status: "succeeded", providerRef: `simch_${input.idempotencyKey.slice(0, 24)}`, error: null };
  },
  async lookupCharge() {
    // Nothing is stored anywhere: the same key always gives the same answer, so a repeat is safe.
    return { status: "none" };
  },
  supports: () => ({ supported: true, reason: null }),
  ownsPayment: async () => true,
  referenceOf: async () => null,
  async refund(input) {
    if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) throw new Error("Refund amount must be a positive integer");
    return { refundRef: `simrf_${input.providerRef.slice(0, 20)}_${Date.now().toString(36)}`, status: "succeeded" };
  },
};
