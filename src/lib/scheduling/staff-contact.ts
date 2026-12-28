import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";

/**
 * The customer a member of staff typed in (name and email) while selling a pack or enrolling someone. Matched by
 * email only, never by phone: a shared family number must not put one person's purchase on another, and a deleted
 * contact is never brought back into use.
 */
export async function staffContact(dataId: string, input: { name: string; email: string; phone?: string | null }): Promise<string> {
  const email = input.email.trim().toLowerCase();
  const existing = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND LOWER(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, email]);
  if (existing) return existing.id;
  const id = randomUUID();
  await query(
    `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact)
     VALUES ($1, $2, 'general', $3, $4, $5, '["booking"]', 'customer', NULL, NOW())`,
    [id, dataId, input.name.trim().slice(0, 200), email, input.phone?.trim() || null]
  );
  await emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "booking" } });
  return id;
}
