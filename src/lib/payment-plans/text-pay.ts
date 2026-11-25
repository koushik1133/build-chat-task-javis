import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { renderSms } from "@/lib/i18n/email";
import { createPayLink, getInvoice } from "@/lib/money/invoices";
import { emailMoney, recipientI18n } from "@/lib/money/email-locale";
import { businessName } from "@/lib/money/quotes";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { isTombstoned } from "@/lib/privacy/consent";
import { rateLimitAsync } from "@/lib/request-limits";
import { PayFlexError } from "./errors";

/** Text to pay: the payment link of an invoice by SMS. Transactional, but a customer who opted out of texts never gets one. */

/** Digits of a phone number, so "+1 (555) 010-2030" and "+15550102030" match. */
const digits = (p: string): string => p.replace(/\D/g, "");

/** Opt-out list and erasure tombstones. Any error counts as opted out. */
export async function smsOptedOut(dataId: string, contact: { id: string; phone: string }): Promise<boolean> {
  try {
    const rows = await query<{ contact_id: string | null; phone: string | null }>(`SELECT contact_id, phone FROM contact_optouts WHERE user_id = $1 AND channel = ANY($2) AND (contact_id = $3 OR phone IS NOT NULL) LIMIT 5000`, [dataId, ["sms", "all"], contact.id]);
    const mine = digits(contact.phone);
    if (rows.some((r) => r.contact_id === contact.id || (r.phone !== null && digits(r.phone) !== "" && digits(r.phone) === mine))) return true;
    return await isTombstoned(dataId, contact.phone, "marketing_sms");
  } catch {
    return true;
  }
}

export interface TextPayResult { outbox_id: string; phone: string; amount_minor: number; currency: string }

export async function textPayLink(dataId: string, invoiceId: string): Promise<TextPayResult> {
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) throw new PayFlexError("not_found", "Invoice not found", 404);
  if (inv.status === "void" || inv.status === "paid") throw new PayFlexError("invoice_closed", `This invoice is ${inv.status}`, 409);
  if (!inv.contact_id) throw new PayFlexError("no_phone", "This invoice has no customer");
  const contact = await queryOne<{ id: string; phone: string | null }>(`SELECT id, phone FROM crm_contacts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [inv.contact_id, dataId]);
  const phone = contact?.phone?.trim();
  if (!contact || !phone || digits(phone).length < 7) throw new PayFlexError("no_phone", "The customer has no mobile number");
  if (await smsOptedOut(dataId, { id: contact.id, phone })) throw new PayFlexError("opted_out", "This customer does not want text messages", 409);
  if (!(await rateLimitAsync(`textpay:${dataId}:${invoiceId}`, 3, 86_400_000)).allowed) throw new PayFlexError("too_many", "This invoice was texted three times today", 429);
  const link = await createPayLink(dataId, invoiceId);
  const fresh = (await getInvoice(dataId, invoiceId)) ?? inv;
  const amount = fresh.total_minor - fresh.paid_minor;
  const [i18n, from] = await Promise.all([recipientI18n(dataId, { contactId: contact.id }), businessName(dataId)]);
  const id = await enqueueNotification(dataId, {
    channel: "sms",
    recipient: phone,
    body: renderSms("textToPay", i18n.locale, { from, number: inv.number, amount: emailMoney(i18n, amount, inv.currency), url: link.url }),
    data: { kind: "invoice_text_to_pay", invoice_id: invoiceId, contact_id: contact.id, locale: i18n.locale },
  });
  await emitEvent(dataId, { type: "invoice.pay_link_texted", entity: "invoice", entityId: invoiceId, data: { number: inv.number, contact_id: contact.id, amount_minor: amount, currency: inv.currency } });
  return { outbox_id: id, phone, amount_minor: amount, currency: inv.currency };
}
