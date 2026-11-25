import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { tableExists } from "@/lib/table-exists";

/** Customer attach at the till: contacts with their loyalty balance and store credit (active gift cards they hold). */

export interface PosCustomer {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  points: number;
  store_credit_minor: number;
}

interface Row {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
}

async function decorate(dataId: string, rows: Row[]): Promise<PosCustomer[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const points = new Map<string, number>();
  const credit = new Map<string, number>();
  if (await tableExists("loyalty_accounts")) {
    const [p, c] = await Promise.all([
      query<{ contact_id: string; balance: string | number }>(`SELECT contact_id, balance FROM loyalty_accounts WHERE user_id = $1 AND contact_id = ANY($2)`, [dataId, ids]).catch(() => []),
      query<{ purchaser_contact_id: string; total: string | number }>(
        `SELECT purchaser_contact_id, COALESCE(SUM(balance_minor), 0) AS total FROM gift_cards WHERE user_id = $1 AND purchaser_contact_id = ANY($2) AND status = 'active' AND (expires_at IS NULL OR expires_at > NOW()) GROUP BY purchaser_contact_id`,
        [dataId, ids]
      ).catch(() => []),
    ]);
    for (const r of p) points.set(r.contact_id, Number(r.balance));
    for (const r of c) credit.set(r.purchaser_contact_id, Number(r.total));
  }
  return rows.map((r) => ({ id: r.id, name: r.full_name?.trim() || r.email || "Customer", email: r.email, phone: r.phone, points: points.get(r.id) ?? 0, store_credit_minor: credit.get(r.id) ?? 0 }));
}

export async function searchPosCustomers(dataId: string, q: string): Promise<PosCustomer[]> {
  const term = q.trim().toLowerCase().slice(0, 100);
  if (term.length < 2) return [];
  const like = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
  const rows = await query<Row>(
    `SELECT id, full_name, email, phone FROM crm_contacts WHERE user_id = $1 AND deleted_at IS NULL
       AND (lower(COALESCE(full_name, '')) LIKE $2 OR lower(COALESCE(email, '')) LIKE $2 OR COALESCE(phone, '') LIKE $2)
     ORDER BY last_contact DESC NULLS LAST, created_at DESC LIMIT 20`,
    [dataId, like]
  );
  return decorate(dataId, rows);
}

export async function getPosCustomer(dataId: string, id: string): Promise<PosCustomer | null> {
  const row = await queryOne<Row>(`SELECT id, full_name, email, phone FROM crm_contacts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [id, dataId]);
  return row ? ((await decorate(dataId, [row]))[0] ?? null) : null;
}

/** Create (or reuse by email) a contact tagged "pos". */
export async function createPosCustomer(dataId: string, input: { name: string; email?: string; phone?: string }): Promise<PosCustomer> {
  if (input.email) {
    const existing = await queryOne<Row>(`SELECT id, full_name, email, phone FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, input.email.toLowerCase()]);
    if (existing) return (await decorate(dataId, [existing]))[0];
  }
  const id = randomUUID();
  await query(
    `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact) VALUES ($1, $2, 'general', $3, $4, $5, '["pos"]', 'customer', NULL, NOW())`,
    [id, dataId, input.name.slice(0, 200), input.email?.toLowerCase() ?? null, input.phone?.trim() || null]
  );
  void emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "pos" } });
  const c = await getPosCustomer(dataId, id);
  if (!c) throw new Error("Customer vanished after insert");
  return c;
}
