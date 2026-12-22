/** The saved-card Charge dialog's request. No UI or server imports, so it can be tested on its own. */

export interface CardChargeValues {
  kind: string;
  amount: number;
  reason: string;
}

/**
 * Make one of these each time the dialog opens. Every try from that dialog carries the same key, so trying again after
 * a lost answer gets the first charge back instead of charging twice.
 */
export function cardChargeRequest(send: (body: Record<string, unknown>) => Promise<{ charge?: { status?: string } }>, newKey: () => string = () => crypto.randomUUID()) {
  const requestKey = newKey();
  return async (v: CardChargeValues): Promise<string> => {
    const { charge } = await send({ action: "charge", kind: v.kind, amount_minor: v.amount, reason: v.reason, request_key: requestKey });
    // "claimed": the provider has not answered yet, and the sweep will ask again under the same key.
    return charge?.status === "claimed" ? "The charge was sent but is not confirmed yet. It is listed under Saved cards." : "Card charged.";
  };
}
