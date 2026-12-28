import { queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { businessName } from "@/lib/money/quotes";
import { createPayLink } from "@/lib/money/invoices";
import { logger } from "@/lib/log/logger";
import { emailGreeting, recipientI18n } from "@/lib/money/email-locale";
import { emailText, renderEmail, type EmailTemplate } from "@/lib/i18n/email";
import type { I18nBundle } from "@/lib/i18n/public";
import type { TVars } from "@/lib/i18n/core";

/** Transactional messages to a member (consent-free: they relate to a service the customer bought). */

export async function contactEmail(dataId: string, contactId: string): Promise<{ name: string | null; email: string | null }> {
  const r = await queryOne<{ full_name: string | null; email: string | null }>(`SELECT full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2`, [contactId, dataId]).catch(() => null);
  return { name: r?.full_name ?? null, email: r?.email?.trim() || null };
}

/**
 * A member message: either a catalog template (localised to the contact's
 * language; `vars` gets the recipient's i18n bundle so amounts and dates can be
 * formatted for them) or a literal English subject + body.
 */
export type MemberMessage = { kind: string; subscriptionId: string; extra?: Record<string, unknown> } & (
  | { subject: string; body: string; template?: undefined }
  | { template: EmailTemplate; vars?: (i18n: I18nBundle) => TVars }
);

export async function notifyMember(dataId: string, contactId: string, msg: MemberMessage): Promise<boolean> {
  try {
    const c = await contactEmail(dataId, contactId);
    if (!c.email) return false;
    const from = await businessName(dataId);
    let locale = "en";
    let subject: string;
    let message: string;
    if (msg.template) {
      const i18n = await recipientI18n(dataId, { contactId });
      locale = i18n.locale;
      const mail = renderEmail(msg.template, locale, msg.vars?.(i18n));
      subject = mail.subject;
      message = mail.body;
    } else {
      subject = msg.subject;
      message = msg.body;
    }
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: c.email,
      subject,
      body: emailText("email.membership.wrap", locale, { greeting: emailGreeting(locale, c.name), message, from }),
      data: { kind: msg.kind, category: "billing", subscription_id: msg.subscriptionId, ...msg.extra, ...(msg.template ? { locale } : {}) },
    });
    return true;
  } catch (err) {
    logger.warn("membership notification failed", { kind: msg.kind, err: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** Fresh pay link for an invoice, or null when it cannot be paid (already paid / void). */
export async function payUrlFor(dataId: string, invoiceId: string | null): Promise<string | null> {
  if (!invoiceId) return null;
  try {
    return (await createPayLink(dataId, invoiceId)).url;
  } catch {
    return null;
  }
}
