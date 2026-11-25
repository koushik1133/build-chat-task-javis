import { query, queryOne } from "@/lib/dsql";
import { isTombstoned } from "@/lib/privacy/consent";
import { optedOutInThread } from "@/lib/sales/types";

/**
 * Reminders are transactional: they need no marketing consent, but someone who asked for no more messages on a
 * channel gets none there. Opt-out list, erasure tombstones and, for texts, a STOP reply or a withdrawn choice.
 * Any error counts as opted out.
 */
export async function optedOutOf(dataId: string, channel: "email" | "sms", who: { contactId?: string | null; email?: string | null; phone?: string | null }): Promise<boolean> {
  try {
    const address = (channel === "email" ? who.email : who.phone)?.trim() ?? "";
    if (!address) return true;
    const digits = address.replace(/\D/g, "");
    const listed =
      channel === "email"
        ? await queryOne<{ id: string }>(`SELECT id FROM contact_optouts WHERE user_id = $1 AND channel IN ('email', 'all') AND (contact_id = $2 OR LOWER(email) = LOWER($3)) LIMIT 1`, [dataId, who.contactId ?? "", address])
        : await queryOne<{ id: string }>(
            `SELECT o.id FROM contact_optouts o LEFT JOIN crm_contacts c ON c.id = o.contact_id AND c.user_id = o.user_id
              WHERE o.user_id = $1 AND o.channel IN ('sms', 'all') AND (o.contact_id = $2 OR regexp_replace(COALESCE(o.phone, c.phone, ''), '[^0-9]', '', 'g') = $3) LIMIT 1`,
            [dataId, who.contactId ?? "", digits]
          );
    if (listed) return true;
    if (await isTombstoned(dataId, address, channel === "email" ? "marketing_email" : "marketing_sms")) return true;
    if (channel === "email") return false;
    if (digits.length < 7) return true;
    const choice = await queryOne<{ status: string }>(
      `SELECT r.status FROM consent_records r JOIN crm_contacts c ON c.id = r.subject_id AND c.user_id = r.user_id
        WHERE r.user_id = $1 AND r.subject_kind = 'contact' AND r.purpose = 'marketing_sms' AND regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g') = $2 ORDER BY r.occurred_at DESC, r.created_at DESC LIMIT 1`,
      [dataId, digits]
    );
    if (choice?.status === "withdrawn") return true;
    const threads = await query<{ messages: string | null }>(`SELECT messages FROM messaging_conversations WHERE user_id = $1 AND channel = 'sms' AND regexp_replace(COALESCE(from_number, ''), '[^0-9]', '', 'g') = $2 LIMIT 5`, [dataId, digits]);
    return threads.some((t) => optedOutInThread(turns(t.messages)));
  } catch (err) {
    console.error("[notifications] opt-out check failed:", err);
    return true;
  }
}

function turns(raw: string | null): Array<{ role: string; content: string }> {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((t): t is { role: string; content: string } => Boolean(t) && typeof (t as { content?: unknown }).content === "string" && typeof (t as { role?: unknown }).role === "string") : [];
  } catch {
    return [];
  }
}
