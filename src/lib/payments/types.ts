/**
 * Payment provider abstraction.
 *
 * Money is always a minor-unit integer (cents, paise) plus an ISO 4217
 * currency code. Providers translate that into their own API shape.
 */

export type PaymentProviderId = "simulated" | "stripe" | "razorpay";

export interface CreateCheckoutInput {
  invoiceId: string;
  amountMinor: number;
  currency: string;
  description: string;
  successUrl: string;
  cancelUrl: string;
  /** Our own pay share-token: names the checkout, so a second click opens the same one. Never sent in clear to a provider. */
  token: string;
  /** Raised after a checkout failed, so the same link can open a new one. */
  attempt?: number;
  /**
   * When the hosted page stops taking payment. Sent as given, so it must already be inside `checkoutLifetime`; the
   * same checkout must always be asked for with the same value.
   */
  expiresAt?: Date;
}

export interface CreateCheckoutResult {
  url: string;
  providerRef: string;
}

export type PaymentEventType = "payment.succeeded" | "payment.failed";

export interface PaymentEvent {
  type: PaymentEventType;
  /** Provider-side unique id for this event (used for idempotency). */
  eventId: string;
  /** Reference that ties the event back to our invoice (checkout/order id). */
  providerRef: string;
  /** Our invoice id when the provider echoes metadata back; otherwise null. */
  invoiceId: string | null;
  amountMinor: number;
  currency: string;
  raw: unknown;
  /** Provider payment object behind a checkout (refunds and disputes name it). */
  paymentId?: string | null;
}

export type DisputeStatus = "open" | "won" | "lost" | "closed";

/** Verified provider news that is not a checkout payment. */
export type ProviderSignal =
  | { kind: "charge"; chargeKey: string; status: "succeeded" | "failed"; providerRef: string; amountMinor: number; currency: string; error: string | null }
  | { kind: "setup"; setupRef: string }
  | { kind: "refund"; refundRef: string; paymentId: string; refundKey: string | null; status: "succeeded" | "pending" | "failed"; amountMinor: number; currency: string; error: string | null }
  | { kind: "dispute"; disputeRef: string; paymentId: string; status: DisputeStatus; reason: string | null; amountMinor: number; currency: string; dueAt: string | null };

export interface VerifyWebhookResult {
  ok: boolean;
  /** Undefined when the payload verified but is not a payment event we act on. */
  event?: PaymentEvent;
  signal?: ProviderSignal;
  /** Set on every verified provider event, also the ones we do not act on. */
  eventId?: string;
  eventType?: string;
  /** Provider mode of the event, when the payload says. */
  livemode?: boolean;
  /** Provider account the event belongs to, when the payload says. */
  accountRef?: string | null;
  error?: string;
}

export interface RefundInput {
  /** Provider reference of the original payment (checkout/order/payment id). */
  providerRef: string;
  amountMinor: number;
  currency: string;
  invoiceId: string;
  reason?: string | null;
  /** Stable per refund, so a retry after a lost answer never pays back twice. */
  idempotencyKey?: string;
  /** An earlier try may have reached the provider: look for it before sending another. */
  resume?: boolean;
}

export interface RefundResult {
  /** Provider-side refund id (or a synthetic one for the simulated provider). */
  refundRef: string;
  status: "succeeded" | "pending";
}

export interface CreateCustomerInput {
  contactId: string;
  email: string | null;
  name: string;
  phone?: string | null;
}
export interface AttachPaymentMethodInput {
  customerRef: string;
  /** Simulated provider only: which kind of test card to put on file. */
  simulate?: "ok" | "decline";
  /** Real providers: id of the completed setup session. */
  setupRef?: string;
}
export interface SetupCheckoutInput {
  customerRef: string;
  successUrl: string;
  cancelUrl: string;
  /** Our own setup id, echoed back by the provider. */
  setupId: string;
  currency: string;
  customer: { name: string; email: string | null; phone: string | null };
  /** Most that one later charge may be, when known. */
  maxMinor?: number | null;
}
export interface ChargeSavedInput {
  paymentRef: string;
  amountMinor: number;
  currency: string;
  invoiceId: string;
  description: string;
  /** Stable per (subscription, period, attempt) so a retried call never double-charges. */
  idempotencyKey: string;
  /** An earlier try may have reached the provider: look for it before charging. */
  resume?: boolean;
}
export interface ChargeSavedResult {
  status: "succeeded" | "failed";
  providerRef: string;
  /** `authentication_required`: the customer has to confirm the payment themselves, by link. */
  error?: string | null;
}
export interface LookupChargeResult {
  status: "succeeded" | "failed" | "pending" | "none";
  providerRef?: string;
  error?: string | null;
}

export type ProviderFeature = "checkout" | "refund" | "savedMethods";
export interface FeatureSupport {
  supported: boolean;
  /** Stable code the UI turns into a plain explanation. */
  reason: string | null;
}

export interface AccountCheck {
  accountRef: string | null;
  displayName: string | null;
  mode: "test" | "live";
  country: string | null;
  /** The account can take payments today. */
  ready: boolean;
}

export interface PaymentProvider {
  id: PaymentProviderId;
  /** True when the env vars this provider needs are present. */
  configured(): boolean;
  createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult>;
  /** How soon and how late a hosted checkout may be set to expire. Absent when it cannot be set. */
  checkoutLifetime?: { minSeconds: number; maxSeconds: number };
  verifyWebhook(rawBody: string, headers: Headers): Promise<VerifyWebhookResult>;
  /** Return money to the payer. Throws when the provider cannot refund (not configured / unsupported). */
  refund(input: RefundInput): Promise<RefundResult>;
  /** Create the provider-side customer that saved payment methods hang off. Throws "not configured" on stubs. */
  createCustomer(input: CreateCustomerInput): Promise<{ customerRef: string }>;
  /** Hosted page where the customer enters a payment method to keep on file. */
  createSetupCheckout(input: SetupCheckoutInput): Promise<{ url: string; setupRef: string }>;
  /** Store a payment method on the customer; returns the reference `chargeSaved` charges later. */
  attachPaymentMethod(input: AttachPaymentMethodInput): Promise<{ paymentRef: string; label?: string | null }>;
  /** Off-session charge against a saved method. A decline is a `failed` result, not an exception. */
  chargeSaved(input: ChargeSavedInput): Promise<ChargeSavedResult>;
  /** What became of an earlier `chargeSaved` whose answer was lost. */
  lookupCharge(input: { paymentRef: string; idempotencyKey: string; since: Date }): Promise<LookupChargeResult>;
  /** What this provider can do in a currency. Never calls the provider. */
  supports(feature: ProviderFeature, currency?: string | null): FeatureSupport;
  /** Can this account see this payment? Used when keys are replaced. */
  ownsPayment(providerRef: string): Promise<boolean>;
  /** Our own reference (invoice id, `deposit:<id>`) stored on a payment when its checkout was opened. */
  referenceOf(providerRef: string): Promise<string | null>;
}
