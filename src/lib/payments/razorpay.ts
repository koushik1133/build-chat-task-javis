import { createHash, createHmac, timingSafeEqual } from "crypto";
import { fromProviderMinor, providerDigits, toProviderMinor } from "./currency";
import { PaymentProviderError, PaymentUnsupportedError } from "./errors";
import { list, providerFetch, rec, rejection, str } from "./http";
import type { AccountCheck, DisputeStatus, FeatureSupport, LookupChargeResult, PaymentProvider, VerifyWebhookResult } from "./types";

/**
 * Razorpay via REST (basic auth key_id:key_secret). Payment Links for pay links, a registration link plus a
 * token for saved cards, recurring payments on an order, refunds. Webhooks: X-Razorpay-Signature =
 * hex hmac-sha256(webhook_secret, rawBody).
 *
 * What Razorpay cannot do is reported by `supports` and refused with a typed error: saved cards work in INR
 * only, need the customer's phone number, and need recurring payments enabled on the account.
 */

const API = "https://api.razorpay.com/v1";
/** Largest later charge asked for when the caller has no limit of its own, in paise. */
const DEFAULT_MANDATE_MINOR = 1_500_000;
/** A registration link collects this and it is given back, in paise. */
const VERIFY_AMOUNT = 100;

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string | null;
}

export const RAZORPAY_EVENTS = [
  "payment_link.paid",
  "payment_link.expired",
  "payment_link.cancelled",
  "payment.captured",
  "payment.failed",
  "invoice.paid",
  "token.confirmed",
  "refund.created",
  "refund.processed",
  "refund.failed",
  "payment.dispute.created",
  "payment.dispute.won",
  "payment.dispute.lost",
  "payment.dispute.closed",
] as const;

export function verifyRazorpaySignature(rawBody: string, sig: string | null, secret: string): boolean {
  if (!sig || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Notes are an object, or an empty array when there are none. */
const notesOf = (e: Record<string, unknown>): Record<string, unknown> => rec(e.notes);

/**
 * `eventId` from the request header is not covered by the signature, so it is only used as a fallback: replay
 * protection uses a hash of the signed body.
 */
export function parseRazorpayEvent(rawBody: string, eventId: string): VerifyWebhookResult {
  let evt: unknown;
  try {
    evt = JSON.parse(rawBody);
  } catch {
    return { ok: false, error: "invalid json" };
  }
  if (!evt || typeof evt !== "object") return { ok: false, error: "invalid payload" };
  const e = rec(evt);
  const payload = rec(e.payload);
  const entity = (k: string): Record<string, unknown> => rec(rec(payload[k]).entity);
  const pay = entity("payment");
  const link = entity("payment_link");
  const type = String(e.event ?? "");
  const id = type ? `${type}:${createHash("sha256").update(rawBody).digest("hex")}` : eventId;
  const currency = String(pay.currency ?? link.currency ?? "").toUpperCase();
  const minor = (v: unknown, c = currency): number => fromProviderMinor("razorpay", Number(v ?? 0), c);
  const head = { ok: true, eventId: id, eventType: type };

  if (type.startsWith("payment_link.")) {
    const base = {
      eventId: id,
      providerRef: String(link.id ?? pay.id ?? ""),
      invoiceId: str(notesOf(link).invoice_id) ?? str(notesOf(pay).invoice_id),
      amountMinor: minor(pay.amount ?? link.amount_paid ?? link.amount),
      currency,
      raw: evt,
      paymentId: str(pay.id),
    };
    if (type === "payment_link.paid") return { ...head, event: { ...base, type: "payment.succeeded" } };
    if (type === "payment_link.expired" || type === "payment_link.cancelled") return { ...head, event: { ...base, type: "payment.failed" } };
    return head;
  }
  const chargeKey = str(notesOf(pay).charge_key);
  if ((type === "payment.captured" || type === "payment.failed") && chargeKey) {
    return { ...head, signal: { kind: "charge", chargeKey, status: type === "payment.captured" ? "succeeded" : "failed", providerRef: String(pay.id ?? ""), amountMinor: minor(pay.amount), currency, error: str(pay.error_reason) ?? str(pay.error_code) } };
  }
  // Payment link payments also arrive as payment.captured; they are recorded from payment_link.paid only.
  if (type === "invoice.paid" && notesOf(entity("invoice")).setup_id) return { ...head, signal: { kind: "setup", setupRef: String(entity("invoice").id ?? "") } };
  if (type === "token.confirmed") {
    const inv = str(pay.invoice_id);
    return inv ? { ...head, signal: { kind: "setup", setupRef: inv } } : head;
  }
  if (type.startsWith("refund.")) {
    const r = entity("refund");
    const paymentId = str(r.payment_id);
    if (!str(r.id) || !paymentId) return head;
    const c = String(r.currency ?? currency).toUpperCase();
    return { ...head, signal: { kind: "refund", refundRef: String(r.id), paymentId, refundKey: str(notesOf(r).refund_key), status: refundStatus(r.status, type), amountMinor: minor(r.amount, c), currency: c, error: null } };
  }
  if (type.startsWith("payment.dispute.")) {
    const d = entity("dispute");
    const paymentId = str(d.payment_id);
    if (!str(d.id) || !paymentId) return head;
    const c = String(d.currency ?? currency).toUpperCase();
    const status: DisputeStatus = type.endsWith(".won") ? "won" : type.endsWith(".lost") ? "lost" : type.endsWith(".closed") ? "closed" : "open";
    const due = Number(d.respond_by);
    return { ...head, signal: { kind: "dispute", disputeRef: String(d.id), paymentId, status, reason: str(d.reason_code), amountMinor: minor(d.amount, c), currency: c, dueAt: Number.isFinite(due) && due > 0 ? new Date(due * 1000).toISOString() : null } };
  }
  return head;
}

function refundStatus(v: unknown, type = ""): "succeeded" | "pending" | "failed" {
  if (type === "refund.failed" || v === "failed") return "failed";
  return v === "processed" ? "succeeded" : "pending";
}

function messageOf(json: Record<string, unknown>): { code: string | null; message: string | null } {
  const e = rec(json.error);
  return { code: str(e.reason) ?? str(e.code), message: str(e.description) };
}
/** Razorpay references are at most 40 characters. */
const shortKey = (kind: string, raw: string): string => `${kind}_${createHash("sha256").update(raw).digest("hex").slice(0, 34)}`;
/** `cust_x:token_y` */
function splitRef(ref: string): { customer: string; token: string } {
  const [customer, token] = ref.split(":", 2);
  if (!customer || !token) throw new PaymentProviderError("rejected", "unknown_payment_method", "The saved card is not usable");
  return { customer, token };
}
const baseRef = (ref: string): string => ref.split("#", 1)[0];

export function createRazorpayProvider(creds: () => RazorpayCredentials | null): PaymentProvider {
  const need = (): RazorpayCredentials => {
    const c = creds();
    if (!c?.keyId || !c.keySecret) throw new PaymentProviderError("not_sent", "not_configured", "Razorpay is not set up");
    return c;
  };
  async function call(method: "GET" | "POST", path: string, body?: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const c = need();
    const opts = { secrets: [c.keySecret, c.webhookSecret ?? ""], name: "Razorpay", messageOf };
    const r = await providerFetch(
      `${API}${path}`,
      {
        method,
        headers: { Authorization: `Basic ${Buffer.from(`${c.keyId}:${c.keySecret}`).toString("base64")}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      opts
    );
    if (r.status >= 400) throw rejection(r, opts);
    return r.json;
  }
  const needId = (v: unknown): string => {
    const id = str(v);
    if (!id) throw new PaymentProviderError("unknown", "bad_response", "Razorpay sent an unreadable answer");
    return id;
  };

  /** Payment id behind a reference: a payment link or a payment. */
  async function paymentIdOf(providerRef: string): Promise<string> {
    const ref = baseRef(providerRef);
    if (ref.startsWith("pay_")) return ref;
    if (ref.startsWith("plink_")) {
      const l = await call("GET", `/payment_links/${encodeURIComponent(ref)}`);
      const paid = list(l.payments).find((p) => p.status === "captured" || p.status === "refunded") ?? list(l.payments)[0];
      const id = paid ? str(paid.payment_id) : null;
      if (id) return id;
    }
    throw new PaymentProviderError("rejected", "payment_not_found", "Razorpay has no payment for this reference");
  }

  function paymentOutcome(p: Record<string, unknown>): LookupChargeResult {
    const id = str(p.id) ?? "";
    if (p.status === "captured" || p.status === "refunded") return { status: "succeeded", providerRef: id };
    if (p.status === "failed") return { status: "failed", providerRef: id, error: str(p.error_reason) ?? str(p.error_code) ?? "declined" };
    return { status: "pending", providerRef: id };
  }
  /** Orders carry our key as receipt, so an earlier try can always be found again. */
  async function findOrder(key: string): Promise<Record<string, unknown> | null> {
    const receipt = shortKey("chg", key);
    const found = await call("GET", `/orders?receipt=${encodeURIComponent(receipt)}&count=1`);
    return list(found.items).find((o) => o.receipt === receipt) ?? null;
  }
  async function orderOutcome(order: Record<string, unknown>): Promise<LookupChargeResult> {
    const pays = list((await call("GET", `/orders/${encodeURIComponent(needId(order.id))}/payments`)).items).map(paymentOutcome);
    return pays.find((p) => p.status === "succeeded") ?? pays.find((p) => p.status === "pending") ?? pays[0] ?? { status: "none" };
  }
  function refundResult(json: Record<string, unknown>): { refundRef: string; status: "succeeded" | "pending" } {
    const id = needId(json.id);
    const status = refundStatus(json.status);
    if (status === "failed") throw new PaymentProviderError("rejected", "refund_failed", "Razorpay could not send the refund");
    return { refundRef: id, status };
  }
  const requireInr = (currency: string): void => {
    if (currency.toUpperCase() !== "INR") throw new PaymentUnsupportedError("saved_methods_inr_only", "Razorpay can only keep cards on file in INR");
  };

  const provider: PaymentProvider = {
    id: "razorpay",
    configured: () => {
      const c = creds();
      return Boolean(c?.keyId && c.keySecret && c.webhookSecret);
    },
    // Razorpay payment links: at least 15 minutes ahead (a minute spare for the trip), at most six months.
    checkoutLifetime: { minSeconds: 16 * 60, maxSeconds: 180 * 86_400 },
    async createCheckout(input) {
      const expireBy = input.expiresAt ? Math.floor(input.expiresAt.getTime() / 1000) : null;
      const reference = shortKey("pl", [input.token, input.invoiceId, input.amountMinor, input.currency, input.attempt ?? 0, ...(expireBy ? [expireBy] : [])].join("\n"));
      let json: Record<string, unknown>;
      try {
        json = await call("POST", "/payment_links", {
          amount: toProviderMinor("razorpay", input.amountMinor, input.currency),
          currency: input.currency.toUpperCase(),
          accept_partial: false,
          description: input.description.slice(0, 250),
          reference_id: reference,
          callback_url: input.successUrl,
          callback_method: "get",
          notes: { invoice_id: input.invoiceId },
          ...(expireBy ? { expire_by: expireBy } : {}),
        });
      } catch (err) {
        // A second click: the link with this reference exists already, open that one.
        if (!(err instanceof PaymentProviderError) || err.outcome !== "rejected") throw err;
        const existing = list((await call("GET", `/payment_links?reference_id=${encodeURIComponent(reference)}`)).payment_links).find((l) => l.reference_id === reference && l.status === "created");
        if (!existing) throw err;
        json = existing;
      }
      const url = str(json.short_url);
      if (!url) throw new PaymentProviderError("unknown", "bad_response", "Razorpay sent an unreadable answer");
      return { url, providerRef: needId(json.id) };
    },
    async verifyWebhook(rawBody, headers) {
      const secret = creds()?.webhookSecret;
      if (!secret) return { ok: false, error: "no webhook secret" };
      if (!verifyRazorpaySignature(rawBody, headers.get("x-razorpay-signature"), secret)) return { ok: false, error: "signature mismatch" };
      return parseRazorpayEvent(rawBody, headers.get("x-razorpay-event-id") ?? "");
    },
    async createCustomer(input) {
      if (!input.phone) throw new PaymentUnsupportedError("phone_required", "Razorpay needs the customer's phone number to keep a card on file");
      const json = await call("POST", "/customers", { name: input.name.slice(0, 50), ...(input.email ? { email: input.email } : {}), contact: input.phone, fail_existing: "0", notes: { contact_id: input.contactId } });
      return { customerRef: needId(json.id) };
    },
    async createSetupCheckout(input) {
      requireInr(input.currency);
      if (!input.customer.phone) throw new PaymentUnsupportedError("phone_required", "Razorpay needs the customer's phone number to keep a card on file");
      const json = await call("POST", "/subscription_registration/auth_links", {
        customer: { name: input.customer.name.slice(0, 50), ...(input.customer.email ? { email: input.customer.email } : {}), contact: input.customer.phone },
        type: "link",
        amount: VERIFY_AMOUNT,
        currency: "INR",
        description: "Save a card",
        subscription_registration: { method: "card", max_amount: Math.max(VERIFY_AMOUNT, input.maxMinor ? toProviderMinor("razorpay", input.maxMinor, "INR") : DEFAULT_MANDATE_MINOR) },
        receipt: shortKey("set", input.setupId),
        sms_notify: false,
        email_notify: false,
        notes: { setup_id: input.setupId },
      });
      const url = str(json.short_url);
      if (!url) throw new PaymentProviderError("unknown", "bad_response", "Razorpay sent an unreadable answer");
      return { url, setupRef: needId(json.id) };
    },
    async attachPaymentMethod(input) {
      if (!input.setupRef) throw new PaymentProviderError("rejected", "setup_incomplete", "The card was not saved");
      const inv = await call("GET", `/invoices/${encodeURIComponent(input.setupRef)}`);
      const payId = str(inv.payment_id);
      if (inv.status !== "paid" || !payId) throw new PaymentProviderError("rejected", inv.status === "expired" || inv.status === "cancelled" ? "setup_expired" : "setup_incomplete", "The card was not saved");
      const pay = await call("GET", `/payments/${encodeURIComponent(payId)}`);
      const customer = str(pay.customer_id);
      const tokenId = str(pay.token_id);
      if (!customer || !tokenId) throw new PaymentProviderError("rejected", "setup_incomplete", "The card was not saved");
      const token = await call("GET", `/customers/${encodeURIComponent(customer)}/tokens/${encodeURIComponent(tokenId)}`);
      const recurring = rec(token.recurring_details);
      if (token.recurring !== true || (recurring.status !== undefined && recurring.status !== "confirmed")) throw new PaymentProviderError("rejected", "setup_incomplete", "The card is not confirmed for later payments yet");
      // The small verification payment goes back; best effort, it never blocks saving the card.
      await call("POST", `/payments/${encodeURIComponent(payId)}/refund`, { notes: { purpose: "card_verification" } }, { "X-Refund-Idempotency": shortKey("ver", payId) }).catch(() => undefined);
      const card = rec(token.card);
      const last4 = str(card.last4);
      return { paymentRef: `${customer}:${tokenId}`, label: last4 ? `${str(card.network) ?? "Card"} ending ${last4}` : "Card" };
    },
    async chargeSaved(input) {
      requireInr(input.currency);
      const { customer, token } = splitRef(input.paymentRef);
      const amount = toProviderMinor("razorpay", input.amountMinor, input.currency);
      let order = await findOrder(input.idempotencyKey);
      if (order) {
        const prior = await orderOutcome(order);
        if (prior.status === "pending") throw new PaymentProviderError("unknown", "pending", "The payment is still being processed");
        if (prior.status !== "none") return { status: prior.status, providerRef: prior.providerRef ?? "", error: prior.error ?? null };
        if (Number(order.amount) !== amount) throw new PaymentProviderError("unknown", "idempotency_conflict", "Razorpay holds an earlier version of this payment");
      } else {
        order = await call("POST", "/orders", { amount, currency: "INR", receipt: shortKey("chg", input.idempotencyKey), payment_capture: 1, notes: { charge_key: input.idempotencyKey, invoice_id: input.invoiceId } });
      }
      const cust = await call("GET", `/customers/${encodeURIComponent(customer)}`);
      let made: Record<string, unknown>;
      try {
        made = await call("POST", "/payments/create/recurring", {
          email: str(cust.email) ?? "",
          contact: str(cust.contact) ?? "",
          amount,
          currency: "INR",
          order_id: needId(order.id),
          customer_id: customer,
          token,
          recurring: "1",
          description: input.description.slice(0, 250),
          notes: { charge_key: input.idempotencyKey, invoice_id: input.invoiceId },
        });
      } catch (err) {
        // A refused token is a decline; anything else keeps its own meaning.
        if (err instanceof PaymentProviderError && err.outcome === "rejected") return { status: "failed", providerRef: "", error: err.code };
        throw err;
      }
      const out = paymentOutcome(await call("GET", `/payments/${encodeURIComponent(needId(made.razorpay_payment_id))}`).catch((err: unknown) => {
        // The payment exists; only its state is not known yet.
        throw new PaymentProviderError("unknown", "pending", err instanceof Error ? err.message : "The payment is still being processed");
      }));
      if (out.status === "pending" || out.status === "none") throw new PaymentProviderError("unknown", "pending", "The payment is still being processed");
      return { status: out.status, providerRef: out.providerRef ?? "", error: out.error ?? null };
    },
    async lookupCharge(input) {
      const order = await findOrder(input.idempotencyKey);
      return order ? orderOutcome(order) : { status: "none" };
    },
    async refund(input) {
      if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) throw new PaymentProviderError("rejected", "amount_invalid", "Refund amount must be a positive integer");
      const payId = await paymentIdOf(input.providerRef);
      const key = input.idempotencyKey ?? null;
      if (input.resume && key) {
        const prior = list((await call("GET", `/payments/${encodeURIComponent(payId)}/refunds?count=100`)).items).find((x) => notesOf(x).refund_key === key);
        if (prior) return refundResult(prior);
      }
      const json = await call(
        "POST",
        `/payments/${encodeURIComponent(payId)}/refund`,
        { amount: toProviderMinor("razorpay", input.amountMinor, input.currency), speed: "normal", ...(key ? { receipt: shortKey("rf", key) } : {}), notes: { ...(key ? { refund_key: key } : {}), reference: input.invoiceId } },
        key ? { "X-Refund-Idempotency": shortKey("rf", key) } : {}
      );
      return refundResult(json);
    },
    supports(feature, currency): FeatureSupport {
      if (feature === "savedMethods" && currency && currency.toUpperCase() !== "INR") return { supported: false, reason: "saved_methods_inr_only" };
      if (currency) {
        try {
          providerDigits("razorpay", currency);
        } catch {
          return { supported: false, reason: "currency_unsupported" };
        }
      }
      return { supported: true, reason: null };
    },
    async referenceOf(providerRef) {
      const ref = baseRef(providerRef);
      const obj = await call("GET", ref.startsWith("plink_") ? `/payment_links/${encodeURIComponent(ref)}` : `/payments/${encodeURIComponent(ref)}`);
      return str(notesOf(obj).invoice_id);
    },
    async ownsPayment(providerRef) {
      try {
        const ref = baseRef(providerRef);
        await call("GET", ref.startsWith("plink_") ? `/payment_links/${encodeURIComponent(ref)}` : `/payments/${encodeURIComponent(ref)}`);
        return true;
      } catch (err) {
        if (err instanceof PaymentProviderError && err.outcome === "rejected") return false;
        throw err;
      }
    },
  };
  return provider;
}

/** Read only check of a key pair. Razorpay names no account in its answer, so the (public) key id stands for it. */
export async function checkRazorpayKeys(keyId: string, keySecret: string): Promise<AccountCheck> {
  const m = /^rzp_(test|live)_[A-Za-z0-9]{6,}$/.exec(keyId);
  if (!m || keySecret.length < 8) throw new PaymentProviderError("rejected", "key_invalid", "Enter a Razorpay key id (rzp_) and its secret");
  const opts = { secrets: [keySecret], name: "Razorpay", messageOf };
  const r = await providerFetch(`${API}/payments?count=1`, { method: "GET", headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}` } }, opts);
  if (r.status >= 400) throw rejection(r, opts);
  return { accountRef: keyId, displayName: null, mode: m[1] as "test" | "live", country: null, ready: true };
}

/** The platform's own account: platform plans and AI credits only, never a workspace's customers. */
export const razorpayProvider: PaymentProvider = createRazorpayProvider(() => {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  return keyId && keySecret ? { keyId, keySecret, webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || null } : null;
});
