import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { createInvoice } from "@/lib/money/invoices";
import { usablePacks } from "./pure";

/**
 * Session packs: prepaid class / appointment credits held by a contact. (Membership plans carry no
 * session credits, so packs are the credit ledger for scheduling.) A credit is consumed with a
 * conditional UPDATE, so two bookings can never spend the same last credit.
 */

export interface SessionPackRow {
  id: string;
  user_id: string;
  contact_id: string;
  booking_type_id: string | null;
  name: string;
  total: number;
  remaining: number;
  expires_at: string | null;
  invoice_id: string | null;
  product_id: string | null;
  created_at: string;
  updated_at: string;
}

const COLS = "id, user_id, contact_id, booking_type_id, name, total, remaining, expires_at, invoice_id, product_id, created_at, updated_at";

export const PackInputSchema = z
  .object({
    contact_id: z.string().min(1).max(100),
    booking_type_id: z.string().min(1).max(100).nullable().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    sessions: z.number().int().min(1).max(1000),
    expires_at: z.string().datetime({ offset: true }).nullable().optional(),
    /** When set (> 0) a draft invoice for the pack is created and linked. */
    price_minor: z.number().int().min(0).max(1_000_000_000).optional(),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
    product_id: z.string().max(100).nullable().optional(),
  })
  .strict();
export type PackInput = z.infer<typeof PackInputSchema>;

export class PackError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "PackError";
  }
}

/** Grant (or sell, when `price_minor` > 0) a pack of session credits to a contact. */
export async function createPack(dataId: string, input: PackInput): Promise<SessionPackRow> {
  const contact = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, input.contact_id]);
  if (!contact) throw new PackError("Contact not found", 404);
  if (input.booking_type_id) {
    const t = await queryOne<{ id: string }>(`SELECT id FROM booking_types WHERE user_id = $1 AND id = $2`, [dataId, input.booking_type_id]);
    if (!t) throw new PackError("Booking type not found", 404);
  }
  const name = input.name ?? `${input.sessions}-session pack`;
  let invoiceId: string | null = null;
  if (input.price_minor && input.price_minor > 0) {
    const inv = await createInvoice(dataId, {
      contact_id: input.contact_id,
      currency: input.currency ?? "USD",
      items: [{ description: name, qty: 1, unit_minor: input.price_minor, tax_rate_bp: 0, ...(input.product_id ? { product_id: input.product_id } : {}) }],
      notes: `Session pack: ${input.sessions} sessions`,
    });
    invoiceId = inv.id;
  }
  const id = randomUUID();
  await query(
    `INSERT INTO session_packs (id, user_id, contact_id, booking_type_id, name, total, remaining, expires_at, invoice_id, product_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, NOW(), NOW())`,
    [id, dataId, input.contact_id, input.booking_type_id ?? null, name, input.sessions, input.expires_at ?? null, invoiceId, input.product_id ?? null]
  );
  const row = await queryOne<SessionPackRow>(`SELECT ${COLS} FROM session_packs WHERE id = $1`, [id]);
  if (!row) throw new Error("pack insert failed");
  return row;
}

export async function listPacks(dataId: string, opts: { contactId?: string | null; limit?: number } = {}): Promise<SessionPackRow[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM session_packs WHERE user_id = $1`;
  if (opts.contactId) {
    params.push(opts.contactId);
    sql += ` AND contact_id = $${params.length}`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  return query<SessionPackRow>(`${sql} ORDER BY created_at DESC LIMIT $${params.length}`, params);
}

/**
 * Spend one credit for `contactId` on `bookingTypeId`. Returns the pack id, or null when the contact
 * holds no usable credit. Atomic per pack: `remaining > 0` is decided inside the UPDATE.
 */
export async function consumeCredit(dataId: string, contactId: string, bookingTypeId: string | null, now = new Date()): Promise<string | null> {
  const packs = await query<SessionPackRow>(`SELECT ${COLS} FROM session_packs WHERE user_id = $1 AND contact_id = $2 AND remaining > 0`, [dataId, contactId]);
  for (const p of usablePacks(packs, bookingTypeId, now)) {
    const hit = await withRetry(() =>
      query<{ id: string }>(
        `UPDATE session_packs SET remaining = remaining - 1, updated_at = NOW()
          WHERE user_id = $1 AND id = $2 AND remaining > 0 AND (expires_at IS NULL OR expires_at > $3) RETURNING id`,
        [dataId, p.id, now.toISOString()]
      )
    );
    if (hit[0]) return p.id;
  }
  return null;
}

/**
 * Spend one credit held under an address someone has proved they can read. Matches contacts by email only:
 * a booking may have been linked to a contact through a typed phone number, which proves nothing.
 */
export async function consumeCreditForEmail(dataId: string, email: string, bookingTypeId: string | null, now = new Date()): Promise<string | null> {
  const contacts = await query<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND LOWER(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 20`, [dataId, email.trim().toLowerCase()]);
  for (const c of contacts) {
    const packId = await consumeCredit(dataId, c.id, bookingTypeId, now);
    if (packId) return packId;
  }
  return null;
}

/** One credit back to pack $2 of workspace $1 (also run inside the seat-cancel transaction). */
export const REFUND_CREDIT_SQL = `UPDATE session_packs SET remaining = remaining + 1, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND remaining < total RETURNING id`;

/** Give a credit back (seat cancelled). Never exceeds the pack's total. */
export async function refundCredit(dataId: string, packId: string): Promise<boolean> {
  const hit = await withRetry(() => query<{ id: string }>(REFUND_CREDIT_SQL, [dataId, packId]));
  return Boolean(hit[0]);
}
