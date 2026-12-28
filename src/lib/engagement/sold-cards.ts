/**
 * Gift cards that were sold on an invoice, and what happens to them when that money is given back: what is still on a
 * card is taken off it before the refund goes out, and money already spent from a card is not paid back twice.
 */
import { randomUUID } from "crypto";
import { query } from "@/lib/dsql";
import { formatMoney } from "@/lib/money/items";
import { GIFT_CFG, postDelta } from "./ledger";

export interface SoldCards {
  /** Spent from the cards already. */
  spent: number;
  /** Still on the cards. */
  cards: Array<{ id: string; balance: number }>;
}

export async function soldCardsOf(dataId: string, invoiceId: string): Promise<SoldCards> {
  const none: SoldCards = { spent: 0, cards: [] };
  // A table deposit is also held on a card, but the restaurant takes it back itself when the deposit is returned.
  const deposit = await query<{ id: string }>(`SELECT id FROM rest_reservations WHERE user_id = $1 AND deposit_invoice_id = $2 LIMIT 1`, [dataId, invoiceId]).catch((err) => {
    if ((err as { code?: string })?.code === "42P01") return [];
    throw err;
  });
  if (deposit.length > 0) return none;
  const issued = await query<{ gift_card_id: string }>(
    `SELECT gift_card_id FROM gift_card_ledger WHERE user_id = $1 AND kind = 'issue' AND ref_kind = 'issue' AND ref_id LIKE $2`,
    [dataId, `inv:${invoiceId}:%`]
  ).catch((err) => {
    if ((err as { code?: string })?.code === "42P01") return [];
    throw err;
  });
  if (issued.length === 0) return none;
  const ids = issued.map((r) => r.gift_card_id);
  const rows = await query<{ id: string; status: string; balance_minor: string | number }>(`SELECT id, status, balance_minor FROM gift_cards WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, ids]);
  const used = await query<{ amount_minor: string | number }>(`SELECT amount_minor FROM gift_card_ledger WHERE user_id = $1 AND gift_card_id = ANY($2::text[]) AND kind IN ('redeem', 'refund')`, [dataId, ids]);
  return {
    spent: Math.max(0, -used.reduce((s, r) => s + Number(r.amount_minor), 0)),
    cards: rows.filter((r) => r.status === "active" && Number(r.balance_minor) > 0).map((r) => ({ id: r.id, balance: Number(r.balance_minor) })),
  };
}

/**
 * How much has to come off the cards before `amount` is refunded out of `received` (money still held on the invoice).
 * Throws, in words for the person refunding, when the cards cannot give it up because it was already spent.
 */
export function cardValueToTake(sold: SoldCards, received: number, amount: number, currency: string): number {
  const unused = sold.cards.reduce((s, c) => s + c.balance, 0);
  const standing = sold.spent + unused;
  if (standing <= 0) return 0;
  const kept = received - amount;
  const need = kept <= 0 ? standing : Math.max(0, Math.min(amount, standing - kept));
  if (need <= unused) return need;
  const most = Math.max(0, received - sold.spent);
  throw new Error(most > 0 ? `A gift card from this sale has already been used. You can refund at most ${formatMoney(most, currency)}.` : "A gift card from this sale has already been used, so this cannot be refunded.");
}

/** Take `value` off the cards. Returns what puts it back, for a refund that does not go through. */
export async function takeFromCards(dataId: string, sold: SoldCards, value: number): Promise<() => Promise<void>> {
  const taken: Array<{ id: string; amount: number }> = [];
  const ref = randomUUID();
  const putBack = async () => {
    for (const t of taken) {
      await postDelta(GIFT_CFG, dataId, t.id, t.amount, { kind: "sale_refund", refKind: "refund_back", refId: `${ref}:${t.id}` });
      await query(`UPDATE gift_cards SET status = 'active', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('void', 'redeemed')`, [t.id, dataId]);
    }
  };
  let left = value;
  try {
    for (const c of sold.cards) {
      if (left <= 0) break;
      const amount = Math.min(c.balance, left);
      await postDelta(GIFT_CFG, dataId, c.id, -amount, { kind: "sale_refund", refKind: "refund", refId: `${ref}:${c.id}` });
      taken.push({ id: c.id, amount });
      // Nothing left on it: the sale of this card is undone.
      await query(`UPDATE gift_cards SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND balance_minor = 0 AND status = 'active'`, [c.id, dataId]);
      left -= amount;
    }
  } catch {
    await putBack().catch((e) => console.error("[giftcards] could not restore a card:", e));
    throw new Error("A gift card from this sale changed just now. Please try again.");
  }
  return putBack;
}
