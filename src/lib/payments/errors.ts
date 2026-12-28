/**
 * What a failed provider call means for the money:
 *  - `rejected`: the provider said no; nothing happened.
 *  - `not_sent`: the call was refused before it could do anything (bad keys, unsupported, not set up).
 *  - `unknown`: the answer was lost or is not final; it may have happened. Never treat this as a decline.
 */
export type ProviderOutcome = "rejected" | "not_sent" | "unknown";

export class PaymentProviderError extends Error {
  constructor(
    public readonly outcome: ProviderOutcome,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "PaymentProviderError";
  }
}

/** The provider has no way to do this. `code` is stable and has a plain explanation in the UI. */
export class PaymentUnsupportedError extends PaymentProviderError {
  constructor(code: string, message: string) {
    super("not_sent", code, message);
    this.name = "PaymentUnsupportedError";
  }
}

export class PaymentsNotSetUpError extends Error {
  readonly code = "payments_not_set_up";
  constructor(message = "Online payments are not set up. Connect a payment account in Settings, Payments.") {
    super(message);
    this.name = "PaymentsNotSetUpError";
  }
}

/** Anything that is not a definite answer counts as unknown. */
export function outcomeOf(err: unknown): ProviderOutcome {
  if (err instanceof PaymentProviderError) return err.outcome;
  if (err instanceof PaymentsNotSetUpError) return "not_sent";
  return "unknown";
}
