import { query } from "@/lib/dsql";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { loadContact, sendMarketingMessage, type SendOutcome } from "@/lib/marketing/send";
import { listDueBack } from "./due-back";
import type { DueBackSkip } from "./due-back-pure";

export interface DueBackSendResult {
  sent: Array<{ booking_id: string; name: string }>;
  skipped: Array<{ booking_id: string; name: string | null; reason: DueBackSkip }>;
}

function skipOf(reason: Extract<SendOutcome, { ok: false }>["reason"]): DueBackSkip {
  if (reason === "no_address") return "no_address";
  if (reason === "no_consent") return "no_consent";
  if (reason === "skipped_by_preferences") return "preferences";
  if (reason === "unknown_contact") return "not_due";
  return "opted_out";
}

/** Staff-typed text goes inside a formatted email: drop the characters that would be read as formatting or merge fields. */
const plainText = (s: string) => s.replace(/[[\](){}*`]/g, "").replace(/\s+/g, " ").trim();

/**
 * Ask the chosen customers to book again. Goes through the marketing path, so consent, opt-outs and the unsubscribe
 * link always apply. The visit is claimed before the message is queued and given back when nothing was sent.
 */
export async function sendDueBack(dataId: string, orgSlug: string, bookingIds: readonly string[], now: Date = new Date()): Promise<DueBackSendResult> {
  const ids = [...new Set(bookingIds)];
  const due = new Map((await listDueBack(dataId, { now, bookingIds: ids })).map((d) => [d.booking_id, d]));
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const out: DueBackSendResult = { sent: [], skipped: [] };
  for (const id of ids) {
    const d = due.get(id);
    const skip = (reason: DueBackSkip) => out.skipped.push({ booking_id: id, name: d?.name ?? null, reason });
    if (!d) {
      skip("not_due");
      continue;
    }
    if (d.asked_at) {
      skip("already_asked");
      continue;
    }
    if (!d.bookable) {
      skip("booking_off");
      continue;
    }
    const claimed = await query<{ id: string }>(`UPDATE bookings SET rebook_reminded_at = $3 WHERE user_id = $1 AND id = $2 AND rebook_reminded_at IS NULL RETURNING id`, [dataId, id, now.toISOString()]);
    if (claimed.length === 0) {
      skip("already_asked");
      continue;
    }
    let result: SendOutcome | null = null;
    try {
      const contact = await loadContact(dataId, d.contact_id);
      if (contact) {
        const i18n = await getRecipientI18n(dataId, { contactId: contact.id, email: contact.email });
        const msg = renderEmail("rebookReminder", i18n.locale, {
          // Filled in by the marketing renderer, which escapes what customers typed.
          name: "{{first_name}}",
          business: "{{org_name}}",
          service: plainText(d.service),
          url: `${base}/book/${encodeURIComponent(orgSlug)}/${encodeURIComponent(d.slug)}`,
        });
        const body = `${msg.body}\n\n---\n\n[${emailText("email.rebookReminder.unsubscribe", i18n.locale)}]({{unsubscribe_url}})`;
        result = await sendMarketingMessage(dataId, { channel: "email", contact, subject: msg.subject, body_md: body });
      } else result = { ok: false, reason: "unknown_contact" };
    } catch (err) {
      console.error("[due-back] send failed:", err);
    }
    if (result?.ok) {
      out.sent.push({ booking_id: id, name: d.name });
      continue;
    }
    await query(`UPDATE bookings SET rebook_reminded_at = NULL WHERE user_id = $1 AND id = $2 AND rebook_reminded_at = $3`, [dataId, id, now.toISOString()]).catch((err: unknown) => console.error("[due-back] could not give the visit back:", err));
    skip(result ? skipOf(result.reason) : "failed");
  }
  return out;
}
