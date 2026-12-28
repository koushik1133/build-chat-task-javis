import { enqueueNotification } from "@/lib/notifications/outbox";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { emailDate, emailMoney, recipientI18n } from "@/lib/money/email-locale";
import { createPayLink, getInvoice } from "@/lib/money/invoices";
import { businessName } from "@/lib/money/quotes";

/**
 * Email the customer an invoice with a payment link in it. The invoice email the app already sends, but its link
 * opens the payment page directly instead of the invoice. Throws what `createPayLink` throws when online payment is
 * not set up, so the caller can say so; the invoice is left as it was.
 */
export async function emailInvoicePayLink(dataId: string, invoiceId: string, opts: { message?: string | null } = {}): Promise<{ url: string; emailed: boolean; to: string | null }> {
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) throw new Error("Invoice not found");
  const link = await createPayLink(dataId, invoiceId);
  const to = inv.contact_email?.trim() || null;
  if (!to) return { url: link.url, emailed: false, to: null };
  const [from, i18n] = await Promise.all([businessName(dataId), recipientI18n(dataId, { contactId: inv.contact_id })]);
  const mail = renderEmail("invoiceSent", i18n.locale, {
    message: opts.message?.trim() ? `${opts.message.trim()}\n\n` : "",
    from,
    number: inv.number,
    amount: emailMoney(i18n, inv.outstanding_minor, inv.currency),
    url: link.url,
    dueLine: inv.due_at ? emailText("email.invoiceSent.dueLine", i18n.locale, { date: emailDate(i18n, inv.due_at) }) : "",
  });
  await enqueueNotification(dataId, {
    channel: "email",
    recipient: to,
    subject: mail.subject,
    body: mail.body,
    data: { kind: "invoice", invoice_id: invoiceId, number: inv.number, url: link.url, locale: i18n.locale },
  });
  return { url: link.url, emailed: true, to };
}
