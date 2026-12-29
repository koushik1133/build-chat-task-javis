import { createHash, randomBytes, randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { rateLimitAsync } from "@/lib/request-limits";
import { emailMoney, recipientI18n } from "@/lib/money/email-locale";
import { formatMoney } from "@/lib/money/items.shared";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { notifyTeam } from "@/lib/payments/notify";
import { AccountNotFoundError, GIFT_CFG, InsufficientBalanceError, LIVE_GIFT_CFG, postDelta, type AlsoWrite, type LedgerCfg, type PostResult } from "./ledger";
import { formatGiftCode, isWellFormedGiftCode, normalizeGiftCode } from "./pure";

/**
 * Gift cards. The code (XXXX-XXXX-XXXX-XXXX, 16 chars from an unambiguous
 * 32-letter alphabet = 80 bits) is returned ONCE at issue; only its sha256 and
 * last four characters are stored. Redemption uses the shared optimistic ledger
 * and a per-order ref, so a replayed checkout debits the card once.
 */

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateGiftCode(): string {
  const bytes = randomBytes(16);
  let out = "";
  for (let i = 0; i < 16; i++) out += ALPHABET[bytes[i] % 32];
  return formatGiftCode(out);
}

export function hashGiftCode(dataId: string, code: string): string {
  return createHash("sha256").update(`giftcard:${dataId}:${normalizeGiftCode(code)}`).digest("hex");
}

export type GiftCardStatus = "active" | "redeemed" | "void" | "expired";
export interface GiftCardDTO {
  id: string;
  code_last4: string;
  initial_minor: number;
  balance_minor: number;
  currency: string;
  status: GiftCardStatus;
  purchaser_contact_id: string | null;
  recipient_email: string | null;
  message: string | null;
  expires_at: string | null;
  issued_via: "manual" | "storefront" | "store_credit";
  order_id: string | null;
  created_at: string;
}
interface Row { id: string; code_last4: string; initial_minor: string | number; balance_minor: string | number; currency: string; status: GiftCardStatus; purchaser_contact_id: string | null; recipient_email: string | null; message: string | null; expires_at: string | Date | null; issued_via: GiftCardDTO["issued_via"]; order_id: string | null; created_at: string | Date }
const COLS = "id, code_last4, initial_minor, balance_minor, currency, status, purchaser_contact_id, recipient_email, message, expires_at, issued_via, order_id, created_at";
const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null);
export const toGiftCardDTO = (r: Row): GiftCardDTO => ({ ...r, initial_minor: Number(r.initial_minor), balance_minor: Number(r.balance_minor), expires_at: iso(r.expires_at), created_at: iso(r.created_at) ?? "" });

export interface IssueInput {
  amountMinor: number;
  currency: string;
  purchaserContactId?: string | null;
  recipientEmail?: string | null;
  message?: string | null;
  expiresAt?: string | null;
  issuedVia: GiftCardDTO["issued_via"];
  orderId?: string | null;
  /** Idempotency for storefront issuance: one card per (order, line index). */
  refId?: string | null;
  sendEmail?: boolean;
}

/** Issue a card. Returns the code ONCE; a replayed storefront ref returns the existing card without a code. */
export async function issueGiftCard(dataId: string, input: IssueInput): Promise<{ card: GiftCardDTO; code: string | null }> {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0 || input.amountMinor > 100_000_000) throw new Error("Amount must be a positive whole number of minor units");
  const refId = input.refId ?? null;
  if (refId) {
    const dup = await queryOne<{ gift_card_id: string }>(`SELECT gift_card_id FROM gift_card_ledger WHERE user_id = $1 AND kind = 'issue' AND ref_kind = 'issue' AND ref_id = $2`, [dataId, refId]);
    if (dup) {
      const row = await queryOne<Row>(`SELECT ${COLS} FROM gift_cards WHERE id = $1 AND user_id = $2`, [dup.gift_card_id, dataId]);
      if (row) return { card: toGiftCardDTO(row), code: null };
    }
  }
  const id = randomUUID();
  let code = generateGiftCode();
  for (let attempt = 0; ; attempt++) {
    try {
      await query(
        `INSERT INTO gift_cards (id, user_id, code_hash, code_last4, initial_minor, balance_minor, currency, status, purchaser_contact_id, recipient_email, message, expires_at, issued_via, order_id)
         VALUES ($1,$2,$3,$4,0,0,$5,'active',$6,$7,$8,$9,$10,$11)`,
        [id, dataId, hashGiftCode(dataId, code), code.slice(-4), input.currency.toUpperCase(), input.purchaserContactId ?? null, input.recipientEmail?.trim().toLowerCase() || null, input.message?.slice(0, 500) ?? null, input.expiresAt ?? null, input.issuedVia, input.orderId ?? null]
      );
      break;
    } catch (err) {
      const c = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
      if (c !== "23505" || attempt > 3) throw err;
      code = generateGiftCode();
    }
  }
  await postDelta(GIFT_CFG, dataId, id, input.amountMinor, { kind: "issue", refKind: "issue", refId: refId ?? id });
  await query(`UPDATE gift_cards SET initial_minor = $3 WHERE id = $1 AND user_id = $2`, [id, dataId, input.amountMinor]);
  const row = await queryOne<Row>(`SELECT ${COLS} FROM gift_cards WHERE id = $1 AND user_id = $2`, [id, dataId]);
  if (!row) throw new Error("Gift card vanished after insert");
  const card = toGiftCardDTO(row);
  void emitEvent(dataId, { type: "gift_card.issued", entity: "gift_card", entityId: id, data: { amount_minor: input.amountMinor, currency: card.currency, issued_via: input.issuedVia } });
  if (input.sendEmail !== false) await emailGiftCode(dataId, card, code, card.initial_minor).catch((e) => console.error("[giftcards] email failed:", e));
  return { card, code };
}

export async function getGiftCard(dataId: string, id: string): Promise<GiftCardDTO | null> {
  const r = await queryOne<Row>(`SELECT ${COLS} FROM gift_cards WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return r ? toGiftCardDTO(r) : null;
}
export async function listGiftCards(dataId: string, opts: { status?: string | null; limit?: number } = {}): Promise<GiftCardDTO[]> {
  const params: unknown[] = [dataId];
  let where = "user_id = $1";
  if (opts.status) { params.push(opts.status); where += ` AND status = $${params.length}`; }
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 200));
  const rows = await query<Row>(`SELECT ${COLS} FROM gift_cards WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`, params);
  return rows.map(toGiftCardDTO);
}
export async function giftCardLedger(dataId: string, id: string): Promise<Array<{ id: string; kind: string; amount_minor: number; balance_after: number; ref_kind: string | null; ref_id: string | null; created_at: string }>> {
  const rows = await query<{ id: string; kind: string; amount_minor: string | number; balance_after: string | number; ref_kind: string | null; ref_id: string | null; created_at: string | Date }>(`SELECT id, kind, amount_minor, balance_after, ref_kind, ref_id, created_at FROM gift_card_ledger WHERE user_id = $1 AND gift_card_id = $2 ORDER BY created_at ASC, id ASC`, [dataId, id]);
  return rows.map((r) => ({ ...r, amount_minor: Number(r.amount_minor), balance_after: Number(r.balance_after), created_at: new Date(r.created_at).toISOString() }));
}

/** Resolve a card by code; null for unknown, malformed, void, expired or empty cards (callers show one generic error). */
export async function findUsableCard(dataId: string, code: string, now: Date = new Date()): Promise<GiftCardDTO | null> {
  if (!isWellFormedGiftCode(code)) return null;
  const r = await queryOne<Row>(`SELECT ${COLS} FROM gift_cards WHERE user_id = $1 AND code_hash = $2`, [dataId, hashGiftCode(dataId, code)]);
  if (!r) return null;
  const card = toGiftCardDTO(r);
  if (card.status !== "active" || card.balance_minor <= 0) return null;
  if (card.expires_at && new Date(card.expires_at).getTime() < now.getTime()) return null;
  return card;
}

/**
 * Anti brute-force for the public balance/validate/checkout paths. Buckets are
 * independent of the code text (rotating prefixes buys nothing): 10/min and 60/day
 * per IP, plus a global ceiling of 600/min across all callers. Returns false when blocked.
 */
export async function giftCardAttemptAllowed(ip: string): Promise<boolean> {
  // Per-IP buckets first; the global bucket is only consumed by attempts that passed them,
  // so a single blocked client cannot exhaust the platform-wide ceiling.
  const [m, d] = await Promise.all([rateLimitAsync(`gcard:m:${ip}`, 10, 60_000), rateLimitAsync(`gcard:d:${ip}`, 60, 86_400_000)]);
  if (!m.allowed || !d.allowed) return false;
  return (await rateLimitAsync(`gcard:g`, 600, 60_000)).allowed;
}

/** Debit up to `amountMinor` from the card for an entity. Idempotent per (entity). Returns the amount actually applied. */
export async function redeemGiftCard(dataId: string, cardId: string, amountMinor: number, ref: { refKind: string; refId: string }): Promise<PostResult & { applied: number }> {
  const card = await getGiftCard(dataId, cardId);
  if (!card || card.status !== "active") throw new Error("Gift card is not usable");
  if (card.expires_at && new Date(card.expires_at).getTime() < Date.now()) throw new Error("Gift card has expired");
  const apply = Math.min(Math.trunc(amountMinor), card.balance_minor);
  if (apply <= 0) throw new Error("Nothing to redeem");
  try {
    const res = await postDelta(GIFT_CFG, dataId, cardId, -apply, { kind: "redeem", refKind: ref.refKind, refId: ref.refId });
    const applied = res.duplicate ? Math.abs(Number((await queryOne<{ amount_minor: string | number }>(`SELECT amount_minor FROM gift_card_ledger WHERE id = $1`, [res.id]))?.amount_minor ?? 0)) : apply;
    if (res.balanceAfter === 0) await query(`UPDATE gift_cards SET status = 'redeemed', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'active' AND balance_minor = 0`, [cardId, dataId]);
    return { ...res, applied };
  } catch (err) {
    if (err instanceof InsufficientBalanceError) throw new Error("Gift card balance changed; try again");
    throw err;
  }
}

/**
 * Give a card a new code, for a card whose code was lost or never reached anyone. The old code stops working. The new
 * one is returned once and, when `email` is given, emailed there. Null when there is nothing left to spend on the card.
 */
export async function renewGiftCardCode(dataId: string, cardId: string, email: string | null): Promise<{ card: GiftCardDTO; code: string; emailed: boolean } | null> {
  const to = email?.trim().toLowerCase() || null;
  for (let attempt = 0; ; attempt++) {
    const code = generateGiftCode();
    try {
      const row = await queryOne<Row>(`UPDATE gift_cards SET code_hash = $3, code_last4 = $4, recipient_email = COALESCE($5, recipient_email), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'active' AND balance_minor > 0 AND (expires_at IS NULL OR expires_at > NOW()) RETURNING ${COLS}`, [cardId, dataId, hashGiftCode(dataId, code), code.slice(-4), to]);
      if (!row) return null;
      const card = toGiftCardDTO(row);
      // The old code is gone by now, so a failed email must not hide the new one from whoever asked for it.
      const emailed = to ? await emailGiftCode(dataId, card, code, card.balance_minor).catch((e) => { console.error("[giftcards] email failed:", e); return false; }) : false;
      return { card, code, emailed };
    } catch (err) {
      const c = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
      if (c !== "23505" || attempt > 3) throw err;
    }
  }
}

/** Is this the card a table deposit is held on? Its code is nobody's to spend until the deposit has been settled. */
export async function holdsTableDeposit(dataId: string, cardId: string): Promise<boolean> {
  const r = await queryOne<{ id: string }>(`SELECT id FROM rest_reservations WHERE user_id = $1 AND deposit_card_id = $2 AND deposit_status <> 'credit' LIMIT 1`, [dataId, cardId]).catch((err) => {
    if ((err as { code?: string })?.code === "42P01") return null;
    throw err;
  });
  return r !== null;
}

/** Give a card a new code and email it. False when the card is not usable or the email was not queued. */
export async function reissueGiftCardCode(dataId: string, cardId: string, email: string): Promise<boolean> {
  return (await renewGiftCardCode(dataId, cardId, email))?.emailed ?? false;
}

async function emailGiftCode(dataId: string, card: GiftCardDTO, code: string, amountMinor: number): Promise<boolean> {
  if (!card.recipient_email) return false;
  const i18n = await recipientI18n(dataId, { email: card.recipient_email });
  const mail = renderEmail("giftCard", i18n.locale, {
    amount: emailMoney(i18n, amountMinor, card.currency),
    messageLine: card.message ? emailText("email.giftCard.messageLine", i18n.locale, { message: card.message }) : "",
    code,
  });
  const id = await enqueueNotification(dataId, {
    channel: "email",
    recipient: card.recipient_email,
    subject: mail.subject,
    body: mail.body,
    data: { kind: "gift_card", category: "orders", gift_card_id: card.id, locale: i18n.locale },
  });
  return !id.startsWith("skipped:");
}

/**
 * Put money back on this very card, whatever its state (undoing a payment that did not go through). Reactivates a
 * fully-used card. A refund to a customer goes through `returnToCard`, which never leaves money on a dead card.
 */
export async function refundToGiftCard(dataId: string, cardId: string, amountMinor: number, ref: { refKind: string; refId: string }, cfg: LedgerCfg = GIFT_CFG, also?: AlsoWrite): Promise<PostResult> {
  const reactivate = `UPDATE gift_cards SET status = 'active', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'redeemed' AND balance_minor > 0`;
  const res = await postDelta(cfg, dataId, cardId, Math.trunc(amountMinor), { kind: "refund", refKind: ref.refKind, refId: ref.refId }, async (c, ledgerId) => {
    // With the money: a card that got it back but stayed "used up" could not be spent.
    await c.query(reactivate, [cardId, dataId]);
    await also?.(c, ledgerId);
  });
  if (res.duplicate) await query(reactivate, [cardId, dataId]);
  return res;
}

/** A new card given instead of one that no longer works. */
export interface ReplacementCard {
  card_id: string;
  last4: string;
  /** The code, once. Null when an earlier attempt already made the card. */
  code: string | null;
  amount_minor: number;
  currency: string;
}
export interface ReturnedToCard {
  /** The ledger row that gave the money back. */
  ledgerId: string;
  replacement: ReplacementCard | null;
}

/** What an earlier attempt with this ref did, if anything. */
async function returnedBefore(dataId: string, cardId: string, ref: { refKind: string; refId: string }): Promise<ReturnedToCard | null> {
  const r = await queryOne<{ id: string; gift_card_id: string; amount_minor: string | number; code_last4: string | null; currency: string | null }>(
    `SELECT l.id, l.gift_card_id, l.amount_minor, c.code_last4, c.currency FROM gift_card_ledger l LEFT JOIN gift_cards c ON c.id = l.gift_card_id AND c.user_id = l.user_id
      WHERE l.user_id = $1 AND l.kind = 'refund' AND l.ref_kind = $2 AND l.ref_id = $3`,
    [dataId, ref.refKind, ref.refId]
  );
  if (!r) return null;
  return { ledgerId: r.id, replacement: r.gift_card_id === cardId ? null : { card_id: r.gift_card_id, last4: r.code_last4 ?? "", code: null, amount_minor: Number(r.amount_minor), currency: r.currency ?? "" } };
}

/**
 * Refund a customer who paid with a gift card. A card that was voided or has expired cannot be spent, so the money goes
 * on a new card instead. Both ways write a `refund` ledger row with the same ref, which is unique: however often or at
 * once this is called, one card gets the money once. The customer is not emailed; the code is returned once and the team
 * is told, so staff hand it over (or make a new code under Gift cards when this one got lost). `also` is written together
 * with the money, whichever card it goes on, and not at all when an earlier attempt already gave it back.
 */
export async function returnToCard(dataId: string, cardId: string, amountMinor: number, ref: { refKind: string; refId: string }, to: { contactId?: string | null; orderId?: string | null } = {}, also?: AlsoWrite): Promise<ReturnedToCard> {
  const amount = Math.trunc(amountMinor);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Amount must be a positive whole number of minor units");
  const before = await returnedBefore(dataId, cardId, ref);
  if (before) return before;
  try {
    const res = await refundToGiftCard(dataId, cardId, amount, ref, LIVE_GIFT_CFG, also);
    // Another request may have answered this ref first, with a new card.
    return res.duplicate ? ((await returnedBefore(dataId, cardId, ref)) ?? { ledgerId: res.id, replacement: null }) : { ledgerId: res.id, replacement: null };
  } catch (err) {
    if (!(err instanceof AccountNotFoundError)) throw err;
  }
  const old = await getGiftCard(dataId, cardId);
  if (!old) throw new Error("Gift card not found");
  for (let attempt = 0; ; attempt++) {
    const id = randomUUID();
    const ledgerId = randomUUID();
    const code = generateGiftCode();
    try {
      // The books already owe this money through the refund itself, so the card is store credit and has no `issue` row.
      await withRetry(() =>
        transaction(async (c) => {
          await c.query(
            `INSERT INTO gift_cards (id, user_id, code_hash, code_last4, initial_minor, balance_minor, currency, status, purchaser_contact_id, recipient_email, issued_via, order_id)
             VALUES ($1,$2,$3,$4,$5,$5,$6,'active',$7,$8,'store_credit',$9)`,
            [id, dataId, hashGiftCode(dataId, code), code.slice(-4), amount, old.currency, to.contactId ?? old.purchaser_contact_id ?? null, old.recipient_email, to.orderId ?? null]
          );
          await c.query(`INSERT INTO gift_card_ledger (id, user_id, gift_card_id, kind, amount_minor, balance_after, ref_kind, ref_id) VALUES ($1,$2,$3,'refund',$4,$4,$5,$6)`, [ledgerId, dataId, id, amount, ref.refKind, ref.refId]);
          await also?.(c, ledgerId);
        })
      );
    } catch (err) {
      const c = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
      if (c !== "23505") throw err;
      const won = await returnedBefore(dataId, cardId, ref);
      if (won) return won;
      if (attempt > 3) throw err;
      continue;
    }
    void emitEvent(dataId, { type: "gift_card.issued", entity: "gift_card", entityId: id, data: { amount_minor: amount, currency: old.currency, issued_via: "store_credit", replaces: cardId } });
    await notifyTeam(
      dataId,
      "A refund went to a new gift card",
      `The gift card ending ${old.code_last4} no longer works, so ${formatMoney(amount, old.currency)} was put on a new card ending ${code.slice(-4)}. If the customer was not given its code, open Gift cards, choose New code on that card and pass it on.`,
      { href: "/engagement?tab=gift-cards", gift_card_id: id }
    );
    return { ledgerId, replacement: { card_id: id, last4: code.slice(-4), code, amount_minor: amount, currency: old.currency } };
  }
}

export async function adjustGiftCard(dataId: string, id: string, deltaMinor: number): Promise<PostResult> {
  const card = await getGiftCard(dataId, id);
  if (!card) throw new Error("Gift card not found");
  if (card.status === "void") throw new Error("Gift card is void");
  if (!Number.isInteger(deltaMinor) || deltaMinor === 0) throw new Error("Adjustment must be a non-zero whole number");
  const res = await postDelta(GIFT_CFG, dataId, id, deltaMinor, { kind: "adjust", refKind: "manual", refId: randomUUID() });
  await query(`UPDATE gift_cards SET status = CASE WHEN balance_minor > 0 THEN 'active' ELSE 'redeemed' END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('active','redeemed')`, [id, dataId]);
  return res;
}

/**
 * Void a card. The status flips first, so no new redemption can start, then what is left on the card is taken
 * off it with one ledger row (the unique ref makes repeats and races harmless) which releases the liability in the books.
 */
export async function voidGiftCard(dataId: string, id: string): Promise<GiftCardDTO> {
  await query(`UPDATE gift_cards SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'void'`, [id, dataId]);
  for (let attempt = 0; attempt < 4; attempt++) {
    const c = await getGiftCard(dataId, id);
    if (!c) throw new Error("Gift card not found");
    if (c.balance_minor <= 0) return c;
    try {
      const res = await postDelta(GIFT_CFG, dataId, id, -c.balance_minor, { kind: "void", refKind: "void", refId: id });
      // Already released once; anything on the card since then is a refund, which stays owed.
      if (res.duplicate) return (await getGiftCard(dataId, id)) ?? c;
    } catch (err) {
      // A redemption already under way took some of it: read again and release the rest.
      if (!(err instanceof InsufficientBalanceError)) throw err;
    }
  }
  throw new Error("The card balance is changing; try again");
}

/** Cron: mark cards past expires_at as expired. */
export async function expireGiftCards(limit = 100): Promise<number> {
  const rows = await query<{ id: string }>(`UPDATE gift_cards SET status = 'expired', updated_at = NOW() WHERE id IN (SELECT id FROM gift_cards WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at < NOW() LIMIT $1) RETURNING id`, [limit]);
  return rows.length;
}

/**
 * Called from credit-notes refundPayment for payments made with provider `gift_card`. `claim` records the refund on the
 * payment, together with the money on the card. `alreadyMinor` is what was refunded before: a refund from the same
 * starting point is the same refund, so it reaches a card once.
 */
export async function refundGiftCardPayment(dataId: string, providerRef: string, amountMinor: number, invoiceId: string, alreadyMinor: number, claim: AlsoWrite): Promise<string> {
  const led = await queryOne<{ gift_card_id: string }>(`SELECT gift_card_id FROM gift_card_ledger WHERE id = $1 AND user_id = $2`, [providerRef, dataId]);
  if (!led) throw new Error("Gift card payment not found");
  const inv = await queryOne<{ contact_id: string | null }>(`SELECT contact_id FROM invoices WHERE id = $1 AND user_id = $2`, [invoiceId, dataId]);
  let claimedWith: string | null = null;
  const res = await returnToCard(dataId, led.gift_card_id, amountMinor, { refKind: "invoice_refund", refId: `${invoiceId}:${providerRef}:${alreadyMinor}` }, { contactId: inv?.contact_id ?? null }, async (c, ledgerId) => {
    await claim(c, ledgerId);
    claimedWith = ledgerId;
  });
  // Another request gave this money back; that one also recorded it.
  if (claimedWith !== res.ledgerId) throw new Error("Payment was already refunded; reload and try again");
  return res.ledgerId;
}
