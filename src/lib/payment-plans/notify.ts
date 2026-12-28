import { queryOne } from "@/lib/dsql";
import { emailText, renderEmail, type EmailTemplate } from "@/lib/i18n/email";
import type { I18nBundle } from "@/lib/i18n/public";
import type { TVars } from "@/lib/i18n/core";
import { emailDate, emailGreeting, emailMoney, recipientI18n } from "@/lib/money/email-locale";
import { businessName } from "@/lib/money/quotes";
import { enqueueNotification } from "@/lib/notifications/outbox";

/** Transactional messages about deposits, payment plans and saved cards, in the customer's language. */

interface Target { contactId?: string | null; email?: string | null }

async function send(dataId: string, to: Target, template: EmailTemplate, kind: string, vars: (i18n: I18nBundle, from: string) => TVars, data: Record<string, unknown> = {}): Promise<boolean> {
  const contact = to.contactId ? await queryOne<{ full_name: string | null; email: string | null }>(`SELECT full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2`, [to.contactId, dataId]) : null;
  const email = (to.email ?? contact?.email ?? "").trim();
  if (!email) return false;
  const [i18n, from] = await Promise.all([recipientI18n(dataId, to.contactId ? { contactId: to.contactId } : { email }), businessName(dataId)]);
  const mail = renderEmail(template, i18n.locale, { from, greeting: emailGreeting(i18n.locale, contact?.full_name ?? null), ...vars(i18n, from) });
  await enqueueNotification(dataId, { channel: "email", recipient: email, subject: mail.subject, body: mail.body, data: { kind, category: "billing", locale: i18n.locale, ...data } });
  return true;
}

interface DepositLike { id: string; contact_id: string | null; label: string; amount_minor: number; currency: string; refundable: boolean; cutoff_hours: number }

function refundLine(i18n: I18nBundle, d: DepositLike): string {
  if (!d.refundable) return emailText("email.depositRequest.notRefundable", i18n.locale);
  return d.cutoff_hours > 0 ? emailText("email.depositRequest.refundableUntil", i18n.locale, { hours: i18n.fmt.number(d.cutoff_hours) }) : emailText("email.depositRequest.refundable", i18n.locale);
}

export function sendDepositRequest(dataId: string, d: DepositLike, url: string, email: string | null): Promise<boolean> {
  return send(dataId, { contactId: d.contact_id, email }, "depositRequest", "deposit_request", (t) => ({ label: d.label, amount: emailMoney(t, d.amount_minor, d.currency), refundLine: refundLine(t, d), url }), { deposit_id: d.id, url });
}
export function sendDepositRefunded(dataId: string, d: DepositLike, amountMinor: number): Promise<boolean> {
  return send(dataId, { contactId: d.contact_id }, "depositRefunded", "deposit_refunded", (t) => ({ label: d.label, amount: emailMoney(t, amountMinor, d.currency) }), { deposit_id: d.id });
}

interface PlanLike { id: string; contact_id: string | null; invoice_number: string; currency: string; total_minor: number; instalment_count: number }
export function sendPlanInvite(dataId: string, p: PlanLike, url: string): Promise<boolean> {
  return send(dataId, { contactId: p.contact_id }, "planInvite", "payment_plan_invite", (t) => ({ number: p.invoice_number, total: emailMoney(t, p.total_minor, p.currency), count: t.fmt.number(p.instalment_count), url }), { plan_id: p.id, url });
}
export function sendPlanReminder(dataId: string, p: PlanLike, amountMinor: number, dueAt: string | Date, url: string): Promise<boolean> {
  return send(dataId, { contactId: p.contact_id }, "planReminder", "payment_plan_reminder", (t) => ({ number: p.invoice_number, amount: emailMoney(t, amountMinor, p.currency), date: emailDate(t, dueAt), url }), { plan_id: p.id });
}
export function sendPlanPaid(dataId: string, p: PlanLike, amountMinor: number, leftMinor: number): Promise<boolean> {
  return send(dataId, { contactId: p.contact_id }, "planPaid", "payment_plan_paid", (t) => ({ number: p.invoice_number, amount: emailMoney(t, amountMinor, p.currency), left: emailMoney(t, leftMinor, p.currency) }), { plan_id: p.id });
}
export function sendPlanFailed(dataId: string, p: PlanLike, amountMinor: number, url: string): Promise<boolean> {
  return send(dataId, { contactId: p.contact_id }, "planFailed", "payment_plan_failed", (t) => ({ number: p.invoice_number, amount: emailMoney(t, amountMinor, p.currency), url }), { plan_id: p.id, url });
}

export function sendCardRequest(dataId: string, m: { id: string; contact_id: string; max_charge_minor: number; currency: string }, url: string): Promise<boolean> {
  return send(dataId, { contactId: m.contact_id }, "cardRequest", "card_request", (t) => ({ max: emailMoney(t, m.max_charge_minor, m.currency), url }), { method_id: m.id, url });
}
export function sendCardCharged(dataId: string, c: { id: string; contact_id: string; amount_minor: number; currency: string; reason: string }): Promise<boolean> {
  return send(dataId, { contactId: c.contact_id }, "cardCharged", "card_charged", (t) => ({ amount: emailMoney(t, c.amount_minor, c.currency), reason: c.reason }), { charge_id: c.id });
}
