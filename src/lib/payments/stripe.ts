import { createHash, createHmac, timingSafeEqual } from "crypto";
import { fromProviderMinor, providerDigits, toProviderMinor } from "./currency";
import { PaymentProviderError } from "./errors";
import { list, providerFetch, rec, rejection, str, type ProviderResponse } from "./http";
import type { AccountCheck, DisputeStatus, FeatureSupport, PaymentProvider, VerifyWebhookResult } from "./types";

/**
 * Stripe via plain REST (no SDK). Checkout Sessions for pay links and for saving a card, off session
 * PaymentIntents for saved cards, Refunds. Webhook verification implements the `Stripe-Signature` scheme:
 *   t=<unix>,v1=<hex hmac-sha256(secret, `${t}.${rawBody}`)>
 *
 * `createStripeProvider` binds one set of credentials. `stripeProvider` is the platform's own account
 * (STRIPE_* env vars): platform plans and AI credits only.
 */

const API = "https://api.stripe.com/v1";
const API_VERSION = "2024-06-20";
export const STRIPE_TOLERANCE_SEC = 300;

export interface StripeCredentials {
  secretKey: string;
  webhookSecret: string | null;
}

/** Events a workspace has to send to its webhook URL. */
export const STRIPE_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
] as const;

export function verifyStripeSignature(
  rawBody: string,
  sigHeader: string | null,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = STRIPE_TOLERANCE_SEC
): { ok: boolean; error?: string } {
  if (!secret) return { ok: false, error: "no secret" };
  if (!sigHeader) return { ok: false, error: "missing signature" };
  let t = "";
  const v1: string[] = [];
  for (const part of sigHeader.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t") t = v ?? "";
    else if (k === "v1" && v) v1.push(v);
  }
  const ts = Number(t);
  if (!t || !Number.isFinite(ts) || v1.length === 0) return { ok: false, error: "malformed signature" };
  if (Math.abs(nowSec - ts) > toleranceSec) return { ok: false, error: "timestamp outside tolerance" };
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
  const eb = Buffer.from(expected, "utf8");
  for (const sig of v1) {
    const sb = Buffer.from(sig, "utf8");
    if (sb.length === eb.length && timingSafeEqual(sb, eb)) return { ok: true };
  }
  return { ok: false, error: "signature mismatch" };
}

const refundStatus = (v: unknown): "succeeded" | "pending" | "failed" => (v === "succeeded" ? "succeeded" : v === "failed" || v === "canceled" ? "failed" : "pending");
function disputeStatus(v: unknown): DisputeStatus {
  return v === "won" ? "won" : v === "lost" ? "lost" : v === "warning_closed" ? "closed" : "open";
}
const idOf = (v: unknown): string | null => str(v) ?? str(rec(v).id);

export function parseStripeEvent(rawBody: string): VerifyWebhookResult {
  let evt: unknown;
  try {
    evt = JSON.parse(rawBody);
  } catch {
    return { ok: false, error: "invalid json" };
  }
  if (!evt || typeof evt !== "object") return { ok: false, error: "invalid payload" };
  const e = rec(evt);
  const obj = rec(rec(e.data).object);
  const meta = rec(obj.metadata);
  const type = String(e.type ?? "");
  const currency = String(obj.currency ?? "").toUpperCase();
  const minor = (v: unknown): number => fromProviderMinor("stripe", Number(v ?? 0), currency);
  const head = { ok: true, eventId: String(e.id ?? ""), eventType: type, ...(typeof e.livemode === "boolean" ? { livemode: e.livemode } : {}), accountRef: str(e.account) };

  if (type.startsWith("checkout.session.")) {
    if (obj.mode === "setup") return type === "checkout.session.completed" ? { ...head, signal: { kind: "setup", setupRef: String(obj.id ?? "") } } : head;
    const base = { eventId: head.eventId, providerRef: String(obj.id ?? ""), invoiceId: str(meta.invoice_id), currency, raw: evt, amountMinor: minor(obj.amount_total), paymentId: idOf(obj.payment_intent) };
    if (type === "checkout.session.completed" && obj.payment_status === "paid") return { ...head, event: { ...base, type: "payment.succeeded" } };
    if (type === "checkout.session.async_payment_succeeded") return { ...head, event: { ...base, type: "payment.succeeded" } };
    if (type === "checkout.session.async_payment_failed" || type === "checkout.session.expired") return { ...head, event: { ...base, type: "payment.failed" } };
    return head;
  }
  const chargeKey = str(meta.charge_key);
  if ((type === "payment_intent.succeeded" || type === "payment_intent.payment_failed") && chargeKey) {
    const failure = rec(obj.last_payment_error);
    return { ...head, signal: { kind: "charge", chargeKey, status: type === "payment_intent.succeeded" ? "succeeded" : "failed", providerRef: String(obj.id ?? ""), amountMinor: minor(obj.amount_received ?? obj.amount), currency, error: str(failure.decline_code) ?? str(failure.code) } };
  }
  if (type === "refund.created" || type === "refund.updated" || type === "refund.failed" || type === "charge.refund.updated") {
    const paymentId = idOf(obj.payment_intent) ?? idOf(obj.charge);
    if (!paymentId || !str(obj.id)) return head;
    return { ...head, signal: { kind: "refund", refundRef: String(obj.id), paymentId, refundKey: str(meta.refund_key), status: refundStatus(obj.status), amountMinor: minor(obj.amount), currency, error: str(obj.failure_reason) } };
  }
  if (type.startsWith("charge.dispute.")) {
    const paymentId = idOf(obj.payment_intent) ?? idOf(obj.charge);
    if (!paymentId || !str(obj.id)) return head;
    const due = Number(rec(obj.evidence_details).due_by);
    return { ...head, signal: { kind: "dispute", disputeRef: String(obj.id), paymentId, status: disputeStatus(obj.status), reason: str(obj.reason), amountMinor: minor(obj.amount), currency, dueAt: Number.isFinite(due) && due > 0 ? new Date(due * 1000).toISOString() : null } };
  }
  return head;
}

function messageOf(json: Record<string, unknown>): { code: string | null; message: string | null } {
  const e = rec(json.error);
  return { code: str(e.decline_code) ?? str(e.code) ?? str(e.type), message: str(e.message) };
}

type Params = Record<string, string | number | null | undefined>;
const form = (p: Params): string => new URLSearchParams(Object.entries(p).flatMap(([k, v]) => (v === null || v === undefined ? [] : [[k, String(v)] as [string, string]]))).toString();
const keyOf = (kind: string, raw: string): string => `${kind}:${raw}`.length <= 200 ? `${kind}:${raw}` : `${kind}:${createHash("sha256").update(raw).digest("hex")}`;

/** `cus_x:pm_y` */
function splitRef(ref: string): { customer: string; method: string } {
  const [customer, method] = ref.split(":", 2);
  if (!customer?.startsWith("cus_") || !method) throw new PaymentProviderError("rejected", "unknown_payment_method", "The saved card is not usable");
  return { customer, method };
}
/** A refund that came back keeps pointing at the original payment. */
const baseRef = (ref: string): string => ref.split("#", 1)[0];

export function createStripeProvider(creds: () => StripeCredentials | null): PaymentProvider {
  const need = (): StripeCredentials => {
    const c = creds();
    if (!c?.secretKey) throw new PaymentProviderError("not_sent", "not_configured", "Stripe is not set up");
    return c;
  };
  const opts = (c: StripeCredentials) => ({ secrets: [c.secretKey, c.webhookSecret ?? ""], name: "Stripe", messageOf });

  async function raw(method: "GET" | "POST", path: string, params: Params = {}, idempotencyKey?: string): Promise<{ r: ProviderResponse; c: StripeCredentials }> {
    const c = need();
    const body = form(params);
    const url = method === "GET" && body ? `${API}${path}?${body}` : `${API}${path}`;
    const r = await providerFetch(
      url,
      {
        method,
        headers: {
          Authorization: `Bearer ${c.secretKey}`,
          "Stripe-Version": API_VERSION,
          ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        ...(method === "POST" ? { body } : {}),
      },
      opts(c)
    );
    // The same key with other parameters: an earlier request exists and we do not know what became of it.
    if (r.status >= 400 && rec(r.json.error).type === "idempotency_error") throw new PaymentProviderError("unknown", "idempotency_conflict", "Stripe is still holding an earlier version of this request");
    return { r, c };
  }
  async function call(method: "GET" | "POST", path: string, params: Params = {}, idempotencyKey?: string): Promise<Record<string, unknown>> {
    const { r, c } = await raw(method, path, params, idempotencyKey);
    if (r.status >= 400) throw rejection(r, opts(c));
    return r.json;
  }

  /** Never leave an off session payment open: it must not go through later on its own. */
  async function cancelIntent(id: string): Promise<void> {
    await call("POST", `/payment_intents/${encodeURIComponent(id)}/cancel`, { cancellation_reason: "abandoned" }, keyOf("cancel", id)).catch(() => undefined);
  }

  /** Payment behind a reference: a checkout session, a payment intent or a charge. */
  async function refundTarget(providerRef: string): Promise<Params> {
    const ref = baseRef(providerRef);
    if (ref.startsWith("pi_")) return { payment_intent: ref };
    if (ref.startsWith("ch_")) return { charge: ref };
    if (ref.startsWith("cs_")) {
      const pi = idOf((await call("GET", `/checkout/sessions/${encodeURIComponent(ref)}`)).payment_intent);
      if (pi) return { payment_intent: pi };
    }
    throw new PaymentProviderError("rejected", "payment_not_found", "Stripe has no payment for this reference");
  }

  async function findRefund(target: Params, key: string): Promise<Record<string, unknown> | null> {
    const found = await call("GET", "/refunds", { ...target, limit: 100 });
    return list(found.data).find((x) => rec(x.metadata).refund_key === key) ?? null;
  }
  function refundResult(json: Record<string, unknown>): { refundRef: string; status: "succeeded" | "pending" } {
    const id = str(json.id);
    if (!id) throw new PaymentProviderError("unknown", "bad_response", "Stripe sent an unreadable answer");
    const status = refundStatus(json.status);
    if (status === "failed") throw new PaymentProviderError("rejected", str(json.failure_reason) ?? "refund_failed", "Stripe could not send the refund");
    return { refundRef: id, status };
  }

  const provider: PaymentProvider = {
    id: "stripe",
    configured: () => {
      const c = creds();
      return Boolean(c?.secretKey && c.webhookSecret);
    },
    // Stripe: 30 minutes to 24 hours after the session is made; a minute inside both for the trip there.
    checkoutLifetime: { minSeconds: 31 * 60, maxSeconds: 24 * 3600 - 60 },
    async createCheckout(input) {
      const expiresAt = input.expiresAt ? Math.floor(input.expiresAt.getTime() / 1000) : null;
      const json = await call(
        "POST",
        "/checkout/sessions",
        {
          mode: "payment",
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          client_reference_id: input.invoiceId,
          "metadata[invoice_id]": input.invoiceId,
          "payment_intent_data[metadata][invoice_id]": input.invoiceId,
          "line_items[0][quantity]": 1,
          "line_items[0][price_data][currency]": input.currency.toLowerCase(),
          "line_items[0][price_data][unit_amount]": toProviderMinor("stripe", input.amountMinor, input.currency),
          "line_items[0][price_data][product_data][name]": input.description.slice(0, 250),
          expires_at: expiresAt,
        },
        // A second click within a day opens the same checkout instead of a second one that could also be paid.
        keyOf("checkout", createHash("sha256").update([input.token, input.invoiceId, input.amountMinor, input.currency, input.attempt ?? 0, ...(expiresAt ? [expiresAt] : [])].join("\n")).digest("hex"))
      );
      const url = str(json.url);
      const id = str(json.id);
      if (!url || !id) throw new PaymentProviderError("unknown", "bad_response", "Stripe sent an unreadable answer");
      return { url, providerRef: id };
    },
    async verifyWebhook(rawBody, headers) {
      const secret = creds()?.webhookSecret;
      if (!secret) return { ok: false, error: "no signing secret" };
      const v = verifyStripeSignature(rawBody, headers.get("stripe-signature"), secret);
      if (!v.ok) return v;
      return parseStripeEvent(rawBody);
    },
    async createCustomer(input) {
      const json = await call(
        "POST",
        "/customers",
        { name: input.name.slice(0, 250), email: input.email, phone: input.phone, "metadata[contact_id]": input.contactId },
        keyOf("customer", createHash("sha256").update([input.contactId, input.name, input.email ?? "", input.phone ?? ""].join("\n")).digest("hex"))
      );
      const id = str(json.id);
      if (!id) throw new PaymentProviderError("unknown", "bad_response", "Stripe sent an unreadable answer");
      return { customerRef: id };
    },
    async createSetupCheckout(input) {
      const json = await call(
        "POST",
        "/checkout/sessions",
        {
          mode: "setup",
          customer: input.customerRef,
          "payment_method_types[0]": "card",
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          client_reference_id: `setup:${input.setupId}`,
          "metadata[setup_id]": input.setupId,
          "setup_intent_data[metadata][setup_id]": input.setupId,
        },
        keyOf("setup", input.setupId)
      );
      const url = str(json.url);
      const id = str(json.id);
      if (!url || !id) throw new PaymentProviderError("unknown", "bad_response", "Stripe sent an unreadable answer");
      return { url, setupRef: id };
    },
    async attachPaymentMethod(input) {
      if (!input.setupRef) throw new PaymentProviderError("rejected", "setup_incomplete", "The card was not saved");
      const s = await call("GET", `/checkout/sessions/${encodeURIComponent(input.setupRef)}`, { "expand[0]": "setup_intent" });
      const si = rec(s.setup_intent);
      const method = idOf(si.payment_method);
      if (s.mode !== "setup" || s.status !== "complete" || si.status !== "succeeded" || idOf(s.customer) !== input.customerRef || !method) {
        throw new PaymentProviderError("rejected", s.status === "expired" ? "setup_expired" : "setup_incomplete", "The card was not saved");
      }
      const card = await call("GET", `/payment_methods/${encodeURIComponent(method)}`).then((m) => rec(m.card)).catch(() => ({}) as Record<string, unknown>);
      const brand = str(card.brand);
      const last4 = str(card.last4);
      return { paymentRef: `${input.customerRef}:${method}`, label: brand && last4 ? `${brand.charAt(0).toUpperCase()}${brand.slice(1)} ending ${last4}` : "Card" };
    },
    async chargeSaved(input) {
      const { customer, method } = splitRef(input.paymentRef);
      if (input.resume) {
        const prior = await provider.lookupCharge({ paymentRef: input.paymentRef, idempotencyKey: input.idempotencyKey, since: new Date(Date.now() - 45 * 86_400_000) });
        if (prior.status === "pending") throw new PaymentProviderError("unknown", "pending", "The payment is still being processed");
        if (prior.status !== "none") return { status: prior.status, providerRef: prior.providerRef ?? "", error: prior.error ?? null };
      }
      const { r, c } = await raw(
        "POST",
        "/payment_intents",
        {
          amount: toProviderMinor("stripe", input.amountMinor, input.currency),
          currency: input.currency.toLowerCase(),
          customer,
          payment_method: method,
          "payment_method_types[0]": "card",
          off_session: "true",
          confirm: "true",
          description: input.description.slice(0, 250),
          "metadata[invoice_id]": input.invoiceId,
          "metadata[charge_key]": input.idempotencyKey,
        },
        keyOf("charge", input.idempotencyKey)
      );
      if (r.status >= 400) {
        const e = rec(r.json.error);
        const intent = rec(e.payment_intent);
        const id = str(intent.id) ?? "";
        const code = str(e.decline_code) ?? str(e.code) ?? str(e.type) ?? "declined";
        if (intent.status === "succeeded") return { status: "succeeded", providerRef: id, error: null };
        if (id) await cancelIntent(id);
        const auth = e.code === "authentication_required" || e.decline_code === "authentication_required" || intent.status === "requires_action";
        if (e.type === "card_error" || auth) return { status: "failed", providerRef: id, error: auth ? "authentication_required" : code };
        throw rejection(r, opts(c));
      }
      const id = str(r.json.id);
      if (!id) throw new PaymentProviderError("unknown", "bad_response", "Stripe sent an unreadable answer");
      if (r.json.status === "succeeded") return { status: "succeeded", providerRef: id, error: null };
      if (r.json.status === "processing") throw new PaymentProviderError("unknown", "pending", "The payment is still being processed");
      // requires_action: only the customer can finish it. Close it and let them pay by link.
      await cancelIntent(id);
      return { status: "failed", providerRef: id, error: r.json.status === "requires_action" ? "authentication_required" : "declined" };
    },
    async lookupCharge(input) {
      const { customer } = splitRef(input.paymentRef);
      let after: string | null = null;
      for (let page = 0; page < 5; page++) {
        const found: Record<string, unknown> = await call("GET", "/payment_intents", { customer, limit: 100, "created[gte]": Math.floor(input.since.getTime() / 1000) - 60, ...(after ? { starting_after: after } : {}) });
        const rows = list(found.data);
        const hits = rows.filter((x) => rec(x.metadata).charge_key === input.idempotencyKey);
        const hit = hits.find((x) => x.status === "succeeded") ?? hits.find((x) => x.status === "processing") ?? hits[0];
        if (hit) {
          const id = str(hit.id) ?? "";
          if (hit.status === "succeeded") return { status: "succeeded", providerRef: id };
          if (hit.status === "processing") return { status: "pending", providerRef: id };
          const err = rec(hit.last_payment_error);
          if (hit.status !== "canceled") await cancelIntent(id);
          return { status: "failed", providerRef: id, error: hit.status === "requires_action" ? "authentication_required" : (str(err.decline_code) ?? str(err.code) ?? "declined") };
        }
        if (found.has_more !== true || rows.length === 0) break;
        after = str(rows[rows.length - 1].id);
        if (!after) break;
      }
      return { status: "none" };
    },
    async refund(input) {
      if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) throw new PaymentProviderError("rejected", "amount_invalid", "Refund amount must be a positive integer");
      const key = input.idempotencyKey ?? null;
      const target = await refundTarget(input.providerRef);
      if (input.resume && key) {
        const prior = await findRefund(target, key);
        if (prior) return refundResult(prior);
      }
      const json = await call(
        "POST",
        "/refunds",
        { ...target, amount: toProviderMinor("stripe", input.amountMinor, input.currency), reason: "requested_by_customer", "metadata[refund_key]": key, "metadata[reference]": input.invoiceId },
        key ? keyOf("refund", key) : undefined
      );
      return refundResult(json);
    },
    supports(_feature, currency): FeatureSupport {
      if (!currency) return { supported: true, reason: null };
      try {
        providerDigits("stripe", currency);
        return { supported: true, reason: null };
      } catch {
        return { supported: false, reason: "currency_unsupported" };
      }
    },
    async referenceOf(providerRef) {
      const ref = baseRef(providerRef);
      const obj = await call("GET", ref.startsWith("cs_") ? `/checkout/sessions/${encodeURIComponent(ref)}` : `/payment_intents/${encodeURIComponent(ref)}`);
      return str(rec(obj.metadata).invoice_id);
    },
    async ownsPayment(providerRef) {
      try {
        const ref = baseRef(providerRef);
        await call("GET", ref.startsWith("cs_") ? `/checkout/sessions/${encodeURIComponent(ref)}` : `/payment_intents/${encodeURIComponent(ref)}`);
        return true;
      } catch (err) {
        if (err instanceof PaymentProviderError && err.outcome === "rejected") return false;
        throw err;
      }
    },
  };
  return provider;
}

export function stripeKeyMode(secretKey: string): "test" | "live" | null {
  const m = /^(?:sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/.exec(secretKey);
  return m ? (m[1] as "test" | "live") : null;
}

/** Read only check of a secret or restricted key. The account is named when the key may read it. */
export async function checkStripeKey(secretKey: string): Promise<AccountCheck> {
  const mode = stripeKeyMode(secretKey);
  if (!mode) throw new PaymentProviderError("rejected", "key_invalid", "Enter a Stripe restricted key (rk_) or secret key (sk_)");
  const opts = { secrets: [secretKey], name: "Stripe", messageOf };
  const headers = { Authorization: `Bearer ${secretKey}`, "Stripe-Version": API_VERSION };
  // Every key we can work with may read the balance; it also proves the mode.
  const balance = await providerFetch(`${API}/balance`, { method: "GET", headers }, opts);
  if (balance.status >= 400) throw rejection(balance, opts);
  const live = balance.json.livemode;
  if (typeof live === "boolean" && live !== (mode === "live")) throw new PaymentProviderError("rejected", "mode_mismatch", "Stripe says this key belongs to the other mode");
  let account: Record<string, unknown> = {};
  try {
    const a = await providerFetch(`${API}/account`, { method: "GET", headers }, opts);
    if (a.status < 400) account = a.json;
  } catch (err) {
    // A restricted key without account access is fine; anything else is not.
    if (!(err instanceof PaymentProviderError && err.outcome === "not_sent")) throw err;
  }
  const dash = rec(rec(account.settings).dashboard);
  return {
    accountRef: str(account.id),
    displayName: str(dash.display_name) ?? str(rec(account.business_profile).name),
    mode,
    country: str(account.country),
    ready: typeof account.charges_enabled === "boolean" ? account.charges_enabled || mode === "test" : true,
  };
}

/** The platform's own account: platform plans and AI credits only, never a workspace's customers. */
export const stripeProvider: PaymentProvider = createStripeProvider(() => {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  return secretKey ? { secretKey, webhookSecret: process.env.STRIPE_WEBHOOK_SECRET?.trim() || null } : null;
});
