import { query } from "@/lib/dsql";
import { issueGiftCard, findUsableCard, type GiftCardDTO } from "@/lib/engagement/giftcards";
import { emailMoney, recipientI18n } from "@/lib/money/email-locale";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { enqueueNotification } from "@/lib/notifications/outbox";
import type { PricedLine } from "./cart";
import { PosError } from "./registers";

/**
 * Gift cards sold at the till. A product flagged as a gift card is not goods:
 * selling it issues a card (code and balance equal to the price paid) through
 * the same engagement module the online shop uses, and the money is owed to
 * the holder, not income. The code is shown ONCE (only its hash is stored): the
 * till prints it and can email it.
 *
 * Books: the cards are issued with `issuedVia: 'storefront'`, which the ledger
 * already reads as "sold through a sale: the sale line credited the liability".
 * The till sale's own entry must therefore credit the gift card liability for
 * `giftCardMinorForPosSale` instead of revenue (see the hand-off note).
 */

export interface TillGiftCard {
  card_id: string;
  /** The code, once. Null only when a replayed request finds an existing card. */
  code: string | null;
  last4: string;
  amount_minor: number;
  currency: string;
  /** Where the code was emailed, if anywhere. */
  emailed_to: string | null;
  line: number;
}

export interface GiftUnit {
  line: number;
  units: number;
  face_minor: number;
}

const MAX_CARD_MINOR = 100_000_000;
const MAX_CARDS_PER_SALE = 20;

/** Pure: the cards a priced cart will issue, or an error message when the lines cannot be sold as cards. */
export function planGiftCards(lines: readonly PricedLine[], isGift: (productId: string | null) => boolean): { ok: true; units: GiftUnit[] } | { ok: false; code: string; message: string } {
  const units: GiftUnit[] = [];
  let total = 0;
  lines.forEach((l, i) => {
    if (!l.product_id || !isGift(l.product_id)) return;
    units.push({ line: i, units: Math.max(0, Math.trunc(l.qty)), face_minor: Math.round(l.net_minor / Math.max(l.qty, 1)) });
  });
  for (const u of units) {
    const l = lines[u.line];
    if (!Number.isInteger(l.qty) || l.qty < 1) return { ok: false, code: "gift_card_quantity", message: "Sell gift cards in whole numbers: one card per unit" };
    if (l.line_discount_minor > 0 || l.cart_discount_minor > 0 || l.extra_discount_minor > 0) return { ok: false, code: "gift_card_discount", message: "Discounts cannot be applied to a gift card: the card would be worth more than was paid" };
    if (l.tax_minor > 0) return { ok: false, code: "gift_card_tax", message: "A gift card carries no tax. Remove the tax rate from the product" };
    if (u.face_minor <= 0 || u.face_minor > MAX_CARD_MINOR) return { ok: false, code: "gift_card_amount", message: "A gift card needs a price above zero" };
    total += u.units;
  }
  if (total > MAX_CARDS_PER_SALE) return { ok: false, code: "gift_card_quantity", message: `At most ${MAX_CARDS_PER_SALE} gift cards can be sold in one sale` };
  return { ok: true, units };
}

export interface IssueTillInput {
  saleId: string;
  /** Per attempt: a sale rolled back and retried never replays the dead cards of the first try. */
  attempt: string;
  orderId: string;
  currency: string;
  units: readonly GiftUnit[];
  contact: { id: string; email: string | null } | null;
  /** Typed at the till; falls back to the customer's email on file. */
  email: string | null;
  undo: Array<() => Promise<unknown>>;
}

export async function issueTillGiftCards(dataId: string, input: IssueTillInput): Promise<TillGiftCard[]> {
  const out: TillGiftCard[] = [];
  const to = (input.email ?? input.contact?.email ?? "").trim().toLowerCase() || null;
  for (const u of input.units) {
    for (let n = 0; n < u.units; n++) {
      const res = await issueGiftCard(dataId, {
        amountMinor: u.face_minor,
        currency: input.currency,
        purchaserContactId: input.contact?.id ?? null,
        recipientEmail: to,
        message: null,
        issuedVia: "storefront",
        orderId: input.orderId,
        refId: `pos:${input.saleId}:${input.attempt}:${u.line}:${n}`,
        // The email goes out only after the sale is complete (see mailTillGiftCards): a sale that fails after its cards
        // were issued deletes them again, and nobody must be sent a code for a card that no longer exists.
        sendEmail: false,
      });
      input.undo.push(() => deleteIssuedCard(dataId, res.card.id));
      out.push({ card_id: res.card.id, code: res.code, last4: res.card.code_last4, amount_minor: res.card.initial_minor, currency: res.card.currency, emailed_to: to, line: u.line });
    }
  }
  return out;
}

/** Email the codes of a completed sale to where the cashier or the customer's address says. Never fails the sale. */
export async function mailTillGiftCards(dataId: string, orderId: string, cards: readonly TillGiftCard[]): Promise<void> {
  for (const c of cards) {
    if (!c.emailed_to || !c.code) continue;
    try {
      await emailTillGiftCard(dataId, orderId, c.code, c.emailed_to);
    } catch (err) {
      console.error("[pos] gift card email failed:", err);
    }
  }
}

/**
 * A sale that failed after its cards were issued: the cards never existed as far as the books go (a sold card posts
 * nothing of its own), so they are removed rather than voided, which would release a liability that was never booked.
 */
export async function deleteIssuedCard(dataId: string, cardId: string): Promise<void> {
  await query(`DELETE FROM gift_card_ledger WHERE user_id = $1 AND gift_card_id = $2`, [dataId, cardId]);
  await query(`DELETE FROM gift_cards WHERE id = $1 AND user_id = $2`, [cardId, dataId]);
}

/** The value of gift cards sold on a till sale: what the books must credit to the gift card liability instead of revenue. */
export async function giftCardMinorForPosSale(dataId: string, saleId: string): Promise<number> {
  const rows = await query<{ s: string | number | null }>(`SELECT SUM(amount_minor) AS s FROM gift_card_ledger WHERE user_id = $1 AND kind = 'issue' AND ref_kind = 'issue' AND ref_id LIKE $2`, [dataId, `pos:${saleId}:%`]).catch(() => []);
  return Number(rows[0]?.s ?? 0);
}

/**
 * Email a code to someone after the sale. The caller proves they hold the code by sending it back: it must match a
 * live card that this sale issued, so nothing can be sent for any other card.
 */
export async function emailTillGiftCard(dataId: string, saleOrderId: string, code: string, toEmail: string): Promise<boolean> {
  const card: GiftCardDTO | null = await findUsableCard(dataId, code);
  if (!card || card.order_id !== saleOrderId) throw new PosError(404, "not_found", "That gift card was not sold on this sale");
  const to = toEmail.trim().toLowerCase();
  const i18n = await recipientI18n(dataId, { email: to });
  const mail = renderEmail("giftCard", i18n.locale, {
    amount: emailMoney(i18n, card.balance_minor, card.currency),
    messageLine: card.message ? emailText("email.giftCard.messageLine", i18n.locale, { message: card.message }) : "",
    code,
  });
  const id = await enqueueNotification(dataId, { channel: "email", recipient: to, subject: mail.subject, body: mail.body, data: { kind: "gift_card", category: "orders", gift_card_id: card.id, locale: i18n.locale } });
  return !id.startsWith("skipped:");
}
