import { query, queryOne, isUndefinedColumn } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { issueShareToken } from "@/lib/share-tokens";
import { isTombstoned } from "@/lib/privacy/consent";
import { emailDate, emailGreeting, emailMoney, recipientI18n } from "./email-locale";
import { renderReceipt, receiptMethodLabel, type ReceiptMethod } from "./receipt-text";
import { businessName } from "./quotes";
import { creditedSql } from "./credits";

/**
 * The customer's receipt for a payment: what was paid, how, and what is still owing.
 *
 * Sent from `recordPayment` for every succeeded payment, unless the route behind it already sends its own message
 * (shop, till and ticket orders, membership charges, payment plan instalments), money only moved inside the
 * workspace (gift cards, held deposits) or the payment was copied in from an accounting system. The email goes to the contact's own address through the outbox, and not at
 * all when the contact opted out of receipts. One receipt per payment: it is claimed with a conditional UPDATE.
 */

/** Money that moved inside the workspace, not a payment the customer made. */
const INTERNAL_PROVIDERS = new Set(["gift_card", "deposit", "security_deposit"]);
/** Providers that take the payment online. */
const ONLINE_PROVIDERS = new Set(["stripe", "razorpay", "simulated"]);

export type ReceiptSkip =
  | "payment_not_found" | "not_succeeded" | "internal" | "own_receipt" | "already_sent" | "no_contact" | "no_email" | "opted_out" | "erased";

export interface ReceiptResult {
  sent: boolean;
  reason?: ReceiptSkip;
  to?: string;
  number?: string;
}

interface PaymentJoined {
  id: string;
  invoice_id: string;
  provider: string;
  provider_ref: string | null;
  amount_minor: string | number;
  currency: string;
  status: string;
  created_at: string | Date;
  method?: string | null;
  reference?: string | null;
  receipt_sent_at?: string | Date | null;
  owner: string;
  inv_number: string;
  inv_contact_id: string | null;
  inv_total: string | number;
  inv_currency: string;
}

async function exists(sql: string, params: unknown[]): Promise<boolean> {
  try {
    return Boolean(await queryOne<Record<string, unknown>>(sql, params));
  } catch {
    // The table is not there (older database): that route cannot have sent anything.
    return false;
  }
}

/** Does the route that took this payment already tell the customer? */
async function ownReceipt(p: PaymentJoined): Promise<boolean> {
  // Shop, till and ticket orders confirm the order itself.
  if (await exists(`SELECT 1 AS x FROM orders WHERE invoice_id = $1 AND user_id = $2 LIMIT 1`, [p.invoice_id, p.owner])) return true;
  // A membership charge welcomes or renews through its own message.
  if (await exists(`SELECT 1 AS x FROM subscription_charges WHERE invoice_id = $1 LIMIT 1`, [p.invoice_id])) return true;
  if (p.provider_ref) {
    // A payment plan instalment charged by the plan says what was paid and what is left.
    if (await exists(`SELECT 1 AS x FROM payment_plan_instalments WHERE provider_ref = $1 LIMIT 1`, [p.provider_ref])) return true;
    // Charges to a saved card (an instalment, a plan payoff, a fee, a membership) each tell the customer themselves.
    if (await exists(`SELECT 1 AS x FROM payment_charges WHERE invoice_id = $1 AND provider_ref = $2 AND source_kind IN ('membership', 'instalment', 'payoff', 'card') LIMIT 1`, [p.invoice_id, p.provider_ref])) return true;
  }
  return false;
}

/** Which of the method names this payment shows: what the person picked, else what the provider says. */
function methodOf(p: Pick<PaymentJoined, "method" | "provider">): ReceiptMethod {
  const m = (p.method ?? "").toLowerCase();
  if (m === "cash" || m === "bank_transfer" || m === "cheque" || m === "card_machine" || m === "upi" || m === "other") return m;
  if (ONLINE_PROVIDERS.has(p.provider)) return "online";
  if (p.provider === "cash") return "cash";
  if (p.provider === "bank") return "bank_transfer";
  return "other";
}

/**
 * Queue the receipt for one payment. `force` is for a person pressing Resend: it sends again even when one went out,
 * and does not look at the route's own message, but a contact who opted out is still not emailed.
 */
export async function sendPaymentReceipt(paymentId: string, opts: { force?: boolean; to?: string | null } = {}): Promise<ReceiptResult> {
  const p = await queryOne<PaymentJoined>(
    `SELECT p.*, i.user_id AS owner, i.number AS inv_number, i.contact_id AS inv_contact_id, i.total_minor AS inv_total, i.currency AS inv_currency
       FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.id = $1`,
    [paymentId]
  );
  if (!p) return { sent: false, reason: "payment_not_found" };
  if (p.status !== "succeeded" || Number(p.amount_minor) <= 0) return { sent: false, reason: "not_succeeded" };
  if (INTERNAL_PROVIDERS.has(p.provider)) return { sent: false, reason: "internal" };
  // A payment copied in from the accounting system happened (and was acknowledged) elsewhere, often long ago.
  if (!opts.force && p.provider.startsWith("accounting:")) return { sent: false, reason: "own_receipt" };
  if (!opts.force && p.receipt_sent_at) return { sent: false, reason: "already_sent" };
  if (!opts.force && (await ownReceipt(p))) return { sent: false, reason: "own_receipt" };

  let contact: { full_name: string | null; email: string | null; receipt_emails_opt_out?: boolean | null } | null = null;
  if (p.inv_contact_id) {
    contact = await queryOne<{ full_name: string | null; email: string | null; receipt_emails_opt_out: boolean | null }>(
      `SELECT full_name, email, receipt_emails_opt_out FROM crm_contacts WHERE id = $1 AND user_id = $2`,
      [p.inv_contact_id, p.owner]
    ).catch(async (err: unknown) => {
      if (!isUndefinedColumn(err)) throw err;
      return queryOne<{ full_name: string | null; email: string | null }>(`SELECT full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2`, [p.inv_contact_id, p.owner]);
    });
  }
  const explicit = opts.force ? opts.to?.trim() || null : null;
  if (!explicit && !contact) return { sent: false, reason: "no_contact" };
  const to = (explicit ?? contact?.email ?? "").trim();
  if (!to) return { sent: false, reason: "no_email" };
  // Typing a different address is the person's own choice (a bookkeeper, a relative). Typing the address of the customer
  // who asked for no receipts is not a way round that.
  const typedTheirAddress = Boolean(explicit) && explicit?.toLowerCase() === (contact?.email ?? "").trim().toLowerCase();
  if ((!explicit || typedTheirAddress) && contact?.receipt_emails_opt_out === true) return { sent: false, reason: "opted_out" };
  // Someone who asked to be erased is not written to, whoever presses the button.
  if (await isTombstoned(p.owner, to, "marketing_email")) return { sent: false, reason: "erased" };

  // One receipt per payment, even when the same event arrives twice. A person's Resend sends again.
  if (opts.force) {
    await query(`UPDATE invoice_payments SET receipt_sent_at = NOW() WHERE id = $1`, [p.id]).catch((err: unknown) => {
      if (!isUndefinedColumn(err)) throw err;
    });
  } else {
    try {
      const claimed = await query<{ id: string }>(`UPDATE invoice_payments SET receipt_sent_at = NOW() WHERE id = $1 AND receipt_sent_at IS NULL RETURNING id`, [p.id]);
      if (claimed.length === 0) return { sent: false, reason: "already_sent" };
    } catch (err) {
      // Before the column exists a repeated event can send twice; the payment itself is never held up.
      if (!isUndefinedColumn(err)) throw err;
    }
  }

  try {
    const [ordinal, balance, i18n, from, link] = await Promise.all([
      receiptOrdinal(p.invoice_id, p.id),
      outstandingAfter(p.invoice_id),
      recipientI18n(p.owner, p.inv_contact_id && !explicit ? { contactId: p.inv_contact_id } : { email: to }),
      businessName(p.owner),
      issueShareToken(p.owner, "invoice", p.invoice_id, 60, { recipient: to }),
    ]);
    const number = `${p.inv_number}-R${ordinal}`;
    const mail = renderReceipt(i18n.locale, {
      greeting: emailGreeting(i18n.locale, contact?.full_name ?? null),
      from,
      amount: emailMoney(i18n, Number(p.amount_minor), p.currency),
      invoice: p.inv_number,
      number,
      date: emailDate(i18n, p.created_at),
      method: receiptMethodLabel(i18n.locale, methodOf(p)),
      reference: p.reference?.trim() || null,
      balance: balance > 0 ? emailMoney(i18n, balance, p.inv_currency) : null,
      url: link.url,
    });
    await enqueueNotification(p.owner, {
      channel: "email",
      recipient: to,
      subject: mail.subject,
      body: mail.body,
      data: { kind: "payment_receipt", category: "billing", payment_id: p.id, invoice_id: p.invoice_id, number, url: link.url, locale: i18n.locale },
    });
    return { sent: true, to, number };
  } catch (err) {
    // Nothing was queued: give the claim back so the next try (or the person's Resend) can send it.
    if (!opts.force) await query(`UPDATE invoice_payments SET receipt_sent_at = NULL WHERE id = $1`, [p.id]).catch(() => undefined);
    throw err;
  }
}

/** The position of this payment among the invoice's succeeded payments, oldest first: the receipt number's tail. */
async function receiptOrdinal(invoiceId: string, paymentId: string): Promise<number> {
  const rows = await query<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' ORDER BY created_at ASC, id ASC LIMIT 500`, [invoiceId]);
  const at = rows.findIndex((r) => r.id === paymentId);
  return at < 0 ? rows.length + 1 : at + 1;
}

/** What is still to pay on the invoice, from its own rows. */
async function outstandingAfter(invoiceId: string): Promise<number> {
  const r = await queryOne<{ owed: string | number | null }>(
    `SELECT CASE WHEN i.status = 'void' THEN 0 ELSE GREATEST(0, i.total_minor
              - COALESCE((SELECT SUM(amount_minor - COALESCE(refunded_minor, 0)) FROM invoice_payments WHERE invoice_id = i.id AND status = 'succeeded'), 0)
              - ${creditedSql("i")}) END AS owed
       FROM invoices i WHERE i.id = $1`,
    [invoiceId]
  );
  return Number(r?.owed ?? 0);
}
