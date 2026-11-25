import { queryOne } from "@/lib/dsql";
import { getOrgSettings } from "@/lib/org-settings";
import type { QuoteDTO } from "@/lib/money/quotes";
import { canSaveFor, canTakePayments } from "@/lib/payments/resolve";
import { tableExists } from "@/lib/table-exists";
import { requestCard } from "./cards";
import { requestDeposit } from "./deposits";
import { bookingTerms, quoteTerms } from "./rules";

/** Entry points called by booking and quote acceptance (dynamic imports on their side). */

export async function orgCurrency(dataId: string): Promise<string> {
  const s = await getOrgSettings(dataId).catch(() => null);
  return (s?.currency ?? "USD").toUpperCase();
}

export async function requestBookingPayment(
  dataId: string,
  b: { id: string; contactId: string | null; email: string | null; label: string; bookingTypeId: string }
): Promise<{ depositUrl: string | null; cardUrl: string | null }> {
  const out: { depositUrl: string | null; cardUrl: string | null } = { depositUrl: null, cardUrl: null };
  if (!(await tableExists("payment_rules"))) return out;
  const terms = await bookingTerms(dataId, b.bookingTypeId, () => orgCurrency(dataId));
  if (!terms) return out;
  if (terms.deposit && (await canTakePayments(dataId, terms.deposit.currency))) {
    const r = await requestDeposit(dataId, { dedupeKey: `booking:${b.id}`, sourceKind: "booking", sourceId: b.id, contactId: b.contactId, label: b.label, terms: terms.deposit, email: b.email });
    out.depositUrl = r.url;
  }
  // No card is asked for when the payment account could not keep or charge it.
  if (terms.card_max_minor && b.contactId && (await canSaveFor(dataId, terms.currency, b.contactId)).supported) {
    const r = await requestCard(dataId, { contactId: b.contactId, maxChargeMinor: terms.card_max_minor, currency: terms.currency, bookingId: b.id, purposeText: null, notify: true });
    out.cardUrl = r.url;
  }
  return out;
}

/** Deposit due when a quote is accepted; the link, or null when the quote asks for none. */
export async function requestQuoteDeposit(dataId: string, q: QuoteDTO, invoiceId: string | null, email: string): Promise<string | null> {
  if (!(await tableExists("payment_rules"))) return null;
  const terms = await quoteTerms(dataId, q);
  if (!terms) return null;
  const known = q.contact_id ? await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE id = $1 AND user_id = $2`, [q.contact_id, dataId]) : null;
  const r = await requestDeposit(dataId, { dedupeKey: `quote:${q.id}`, sourceKind: "quote", sourceId: q.id, contactId: known?.id ?? null, invoiceId, label: q.number, terms, email, notify: await canTakePayments(dataId, terms.currency) });
  return r.url;
}
