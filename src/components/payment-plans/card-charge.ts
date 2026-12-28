/** The saved-card Charge dialog's request. No UI or server imports, so it can be tested on its own. */

export interface CardChargeValues {
  kind: string;
  amount: number;
  reason: string;
  /** Set once the person has seen when the same fee was charged and said to charge it again. */
  confirmRepeatOf?: string;
}

/** The server found the same fee charged a short while ago and wants a yes before charging it again. */
export class RepeatChargeError extends Error {
  constructor(public readonly previousId: string, public readonly chargedAt: string) {
    super("This fee was already charged.");
    this.name = "RepeatChargeError";
  }
}

/** How long a charge whose answer never came keeps its key, so a reopened dialog asks about that charge again. */
export const UNANSWERED_MS = 60 * 60 * 1000;

const slot = (card: string) => `kh:card-charge:${card}`;
/** Used when the browser refuses storage; lasts as long as the page. */
const memory = new Map<string, string>();

function readSlot(card: string): string | null {
  let raw = memory.get(slot(card)) ?? null;
  try {
    raw = globalThis.sessionStorage?.getItem(slot(card)) ?? raw;
  } catch {
    /* storage is off: the copy in memory stands */
  }
  if (!raw) return null;
  const v = JSON.parse(raw) as { key: string; at: number };
  return Date.now() - v.at < UNANSWERED_MS ? v.key : null;
}

function writeSlot(card: string, key: string | null): void {
  const value = key === null ? null : JSON.stringify({ key, at: Date.now() });
  if (value === null) memory.delete(slot(card));
  else memory.set(slot(card), value);
  try {
    if (value === null) globalThis.sessionStorage?.removeItem(slot(card));
    else globalThis.sessionStorage?.setItem(slot(card), value);
  } catch {
    /* storage is off: the copy in memory stands */
  }
}

/**
 * The server said no to this key for good: a declined card (402), or the key already belongs to a different amount.
 * Anything else, a dropped connection above all, leaves open whether the money moved.
 */
const settled = (err: unknown) => err instanceof Error && /\(402\)|already sent from this window/.test(err.message);

/**
 * Make one of these each time the dialog opens. Every try from that dialog carries the same key, so trying again after
 * a lost answer gets the first charge back instead of charging twice. With `card` (the saved card's id) the key also
 * outlives the dialog until the server has confirmed the charge: closing and opening it again is still the same charge.
 */
export function cardChargeRequest(send: (body: Record<string, unknown>) => Promise<{ charge?: { status?: string } }>, newKey: () => string = () => crypto.randomUUID(), card?: string) {
  const unanswered = card ? readSlot(card) : null;
  const requestKey = unanswered ?? newKey();
  let questioned = false;
  return async (v: CardChargeValues): Promise<string> => {
    // Written before sending: the page can be closed while the answer is still on its way.
    if (card) writeSlot(card, requestKey);
    let status: string | undefined;
    try {
      status = (await send({ action: "charge", kind: v.kind, amount_minor: v.amount, reason: v.reason, request_key: requestKey, ...(v.confirmRepeatOf ? { confirm_repeat_of: v.confirmRepeatOf } : {}) })).charge?.status;
    } catch (err) {
      const answer = (err as { data?: { error?: string; previous?: { id: string; created_at: string } } }).data;
      if (answer?.error === "repeat_charge" && answer.previous) {
        // Nothing was charged for this key, so there is no unanswered try to remember.
        if (card) writeSlot(card, null);
        questioned = true;
        throw new RepeatChargeError(answer.previous.id, answer.previous.created_at);
      }
      if (card && settled(err)) writeSlot(card, null);
      throw err;
    }
    // "claimed": the provider has not answered yet, and the sweep will ask again under the same key.
    if (status === "claimed") return "The charge was sent but is not confirmed yet. It is listed under Saved cards.";
    if (card) writeSlot(card, null);
    return unanswered && !questioned ? "Card charged. Your earlier try counts as this same charge, so the card was not charged twice." : "Card charged.";
  };
}
