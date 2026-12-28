import { randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { isUndefinedColumn, query, queryOne, withRetry } from "@/lib/dsql";
import { PaymentTooLargeError, createInvoice, getInvoice, recordPayment, type InvoiceDTO } from "@/lib/money/invoices";
import { listTaxRates } from "@/lib/money/tax-rates";
import { creditedSql } from "@/lib/money/credits";
import { usablePacks } from "./pure";

/**
 * Session packs: prepaid class / appointment credits held by a contact. (Membership plans carry no
 * session credits, so packs are the credit ledger for scheduling.) A credit is consumed with a
 * conditional UPDATE, so two bookings can never spend the same last credit.
 *
 * A pack sold with an invoice waits for that invoice to be paid (`hold_until_paid`) unless the owner releases it.
 * Packs made before that column existed, and packs granted without a price, work at once.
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
    expires_at: Timestamp.nullable().optional(),
    /** When set (> 0) an invoice for the pack is created and linked. */
    price_minor: z.number().int().min(0).max(1_000_000_000).optional(),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
    product_id: z.string().max(100).nullable().optional(),
    /** Catalogue tax rate for the invoice line. Omitted: the workspace's default rate. `null`: no tax. */
    tax_rate_id: z.string().max(100).nullable().optional(),
    /** Alternative to `expires_at`: the credits last this many days from today. */
    valid_days: z.number().int().min(1).max(3650).nullable().optional(),
    /** A priced pack waits for payment unless this is true: the credits work before the invoice is paid. */
    release_before_paid: z.boolean().optional(),
  })
  .strict();
export type PackInput = z.infer<typeof PackInputSchema>;

export class PackError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "PackError";
  }
}

/** The rate to put on a pack's invoice line: the one chosen, else the workspace default; null when none applies. */
async function packTaxRate(dataId: string, chosen: string | null | undefined): Promise<string | null> {
  if (chosen === null) return null;
  const rates = await listTaxRates(dataId).catch(() => []);
  if (chosen) {
    if (!rates.some((r) => r.id === chosen)) throw new PackError("Tax rate not found", 404);
    return chosen;
  }
  return rates.find((r) => r.is_default)?.id ?? null;
}

/** Grant (or sell, when `price_minor` > 0) a pack of session credits to a contact. */
export async function createPack(dataId: string, input: PackInput, now: Date = new Date()): Promise<SessionPackRow> {
  const contact = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, input.contact_id]);
  if (!contact) throw new PackError("Contact not found", 404);
  if (input.booking_type_id) {
    const t = await queryOne<{ id: string }>(`SELECT id FROM booking_types WHERE user_id = $1 AND id = $2`, [dataId, input.booking_type_id]);
    if (!t) throw new PackError("Booking type not found", 404);
  }
  if (input.expires_at && input.valid_days) throw new PackError("Give an expiry date or a number of days, not both", 422);
  const expiresAt = input.expires_at ?? (input.valid_days ? new Date(now.getTime() + input.valid_days * 86_400_000).toISOString() : null);
  const name = input.name ?? `${input.sessions}-session pack`;
  let invoiceId: string | null = null;
  const sold = Boolean(input.price_minor && input.price_minor > 0);
  if (sold) {
    const taxRateId = await packTaxRate(dataId, input.tax_rate_id);
    const inv = await createInvoice(dataId, {
      contact_id: input.contact_id,
      currency: input.currency, // omitted: the workspace currency (createInvoice)
      items: [{ description: name, qty: 1, unit_minor: input.price_minor as number, tax_rate_bp: 0, ...(taxRateId ? { tax_rate_id: taxRateId } : {}), ...(input.product_id ? { product_id: input.product_id } : {}) }],
      notes: `Session pack: ${input.sessions} sessions`,
    });
    invoiceId = inv.id;
  }
  const id = randomUUID();
  const args = [id, dataId, input.contact_id, input.booking_type_id ?? null, name, input.sessions, expiresAt, invoiceId, input.product_id ?? null];
  const insert = (held: boolean) =>
    query(
      `INSERT INTO session_packs (id, user_id, contact_id, booking_type_id, name, total, remaining, expires_at, invoice_id, product_id${held ? ", hold_until_paid" : ""}, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9${held ? ", TRUE" : ""}, NOW(), NOW())`,
      args
    );
  if (sold && !input.release_before_paid) {
    // Credits of a sold pack wait for the payment. The hold is written with the row itself: a separate update
    // afterwards would leave the credits spendable if it never ran. A database without the column still sells packs.
    try {
      await insert(true);
    } catch (err) {
      if (!isUndefinedColumn(err)) throw err;
      await insert(false);
    }
  } else {
    await insert(false);
  }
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
  const run = async (gated: boolean): Promise<string | null> => {
    // A held pack counts once its invoice is paid with money (one written off by a credit note was not). The UPDATE repeats the test, so a refund in between cannot be spent.
    const open = (alias: string) => (gated ? ` AND (${alias}hold_until_paid IS NOT TRUE OR ${alias}invoice_id IS NULL OR EXISTS (SELECT 1 FROM invoices i WHERE i.id = ${alias}invoice_id AND i.user_id = ${alias}user_id AND i.status = 'paid' AND i.paid_minor > 0 AND ${creditedSql("i")} < i.total_minor))` : "");
    const packs = await query<SessionPackRow>(`SELECT ${COLS} FROM session_packs p WHERE user_id = $1 AND contact_id = $2 AND remaining > 0${open("p.")}`, [dataId, contactId]);
    for (const p of usablePacks(packs, bookingTypeId, now)) {
      const hit = await withRetry(() =>
        query<{ id: string }>(
          `UPDATE session_packs SET remaining = remaining - 1, updated_at = NOW()
            WHERE user_id = $1 AND id = $2 AND remaining > 0 AND (expires_at IS NULL OR expires_at > $3)${open("session_packs.")} RETURNING id`,
          [dataId, p.id, now.toISOString()]
        )
      );
      if (hit[0]) return p.id;
    }
    return null;
  };
  try {
    return await run(true);
  } catch (err) {
    // Not migrated yet: no pack can be held.
    if (isUndefinedColumn(err)) return run(false);
    throw err;
  }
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

/* ---------- selling from the classes screen ---------- */

export interface PackView extends SessionPackRow {
  contact_name: string | null;
  contact_email: string | null;
  booking_type_name: string | null;
  hold_until_paid: boolean;
  invoice_number: string | null;
  invoice_status: string | null;
  invoice_total_minor: number | null;
  invoice_paid_minor: number | null;
  invoice_currency: string | null;
  /** Credits work now: nothing is owed first, or the owner released them. */
  usable: boolean;
}

interface ViewRow extends SessionPackRow {
  contact_name: string | null;
  contact_email: string | null;
  booking_type_name: string | null;
  hold_until_paid?: boolean | null;
  invoice_number: string | null;
  invoice_status: string | null;
  invoice_total_minor: string | number | null;
  invoice_paid_minor: string | number | null;
  invoice_credited_minor?: string | number | null;
  invoice_currency: string | null;
}

const VIEW_SQL = (held: string) => `SELECT p.id, p.user_id, p.contact_id, p.booking_type_id, p.name, p.total, p.remaining, p.expires_at, p.invoice_id, p.product_id, p.created_at, p.updated_at, ${held} AS hold_until_paid,
    c.full_name AS contact_name, c.email AS contact_email, t.name AS booking_type_name,
    i.number AS invoice_number, i.status AS invoice_status, i.total_minor AS invoice_total_minor, i.paid_minor AS invoice_paid_minor, i.currency AS invoice_currency, ${creditedSql("i")} AS invoice_credited_minor
  FROM session_packs p
  LEFT JOIN crm_contacts c ON c.id = p.contact_id AND c.user_id = p.user_id
  LEFT JOIN booking_types t ON t.id = p.booking_type_id AND t.user_id = p.user_id
  LEFT JOIN invoices i ON i.id = p.invoice_id AND i.user_id = p.user_id`;

function toView(r: ViewRow): PackView {
  const held = r.hold_until_paid === true;
  // Money actually came in: an invoice settled by a credit note alone was never paid.
  const { invoice_credited_minor, ...row } = r;
  const paid = r.invoice_status === "paid" && Number(r.invoice_paid_minor ?? 0) > 0 && Number(invoice_credited_minor ?? 0) < Number(r.invoice_total_minor ?? 0);
  return {
    ...row,
    hold_until_paid: held,
    invoice_total_minor: r.invoice_total_minor == null ? null : Number(r.invoice_total_minor),
    invoice_paid_minor: r.invoice_paid_minor == null ? null : Number(r.invoice_paid_minor),
    usable: !held || !r.invoice_id || paid,
  };
}

/** For someone who may see the calendar but not billing: whether a pack is paid, but not what it cost or the invoice number. */
export function withoutMoney(v: PackView): PackView {
  return { ...v, invoice_number: null, invoice_total_minor: null, invoice_paid_minor: null, invoice_currency: null };
}

async function viewRows(where: string, params: unknown[], tail: string): Promise<PackView[]> {
  try {
    return (await query<ViewRow>(`${VIEW_SQL("p.hold_until_paid")} WHERE ${where} ${tail}`, params)).map(toView);
  } catch (err) {
    if (!isUndefinedColumn(err)) throw err;
    return (await query<ViewRow>(`${VIEW_SQL("NULL::boolean")} WHERE ${where} ${tail}`, params)).map(toView);
  }
}

/** Packs with the customer's name, what the pack cost and whether it is paid, newest first. */
export async function listPackViews(dataId: string, opts: { contactId?: string | null; limit?: number } = {}): Promise<PackView[]> {
  const params: unknown[] = [dataId];
  let where = `p.user_id = $1`;
  if (opts.contactId) {
    params.push(opts.contactId);
    where += ` AND p.contact_id = $${params.length}`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  return viewRows(where, params, `ORDER BY p.created_at DESC LIMIT $${params.length}`);
}

export async function getPackView(dataId: string, id: string): Promise<PackView | null> {
  return (await viewRows(`p.user_id = $1 AND p.id = $2`, [dataId, id], "LIMIT 1"))[0] ?? null;
}

async function mustPackInvoice(dataId: string, id: string): Promise<{ pack: PackView; invoice: InvoiceDTO }> {
  const pack = await getPackView(dataId, id);
  if (!pack) throw new PackError("Pack not found", 404);
  if (!pack.invoice_id) throw new PackError("This pack was given without a price, so there is nothing to pay", 409);
  const invoice = await getInvoice(dataId, pack.invoice_id);
  if (!invoice || invoice.status === "void") throw new PackError("The invoice for this pack is no longer open", 409);
  return { pack, invoice };
}

/** Names the books know: cash and bank transfers land in the bank account, "manual" is anything else taken by hand. */
export const PAYMENT_METHODS = ["cash", "bank", "manual"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * Money taken by hand for a pack (cash, a transfer, a card machine). Pays what is still owed on its invoice; the
 * credits start working through the invoice's own paid step. A second press finds nothing left to pay.
 */
export async function recordPackPayment(dataId: string, id: string, input: { method: PaymentMethod; reference?: string | null }): Promise<PackView> {
  const { pack, invoice } = await mustPackInvoice(dataId, id);
  if (invoice.outstanding_minor <= 0) throw new PackError("This pack is already paid", 409);
  // A draft invoice never reaches "paid": it is issued first.
  await query(`UPDATE invoices SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft'`, [invoice.id, dataId]);
  try {
    await recordPayment({
      invoiceId: invoice.id,
      provider: input.method,
      providerRef: input.reference?.trim() ? input.reference.trim().slice(0, 120) : `pack:${pack.id}`,
      amountMinor: invoice.outstanding_minor,
      currency: invoice.currency,
      status: "succeeded",
      // Two people recording it at once (cash here, a transfer there) must not take the money twice.
      withinBalance: true,
    });
  } catch (err) {
    if (err instanceof PaymentTooLargeError) throw new PackError("A payment for this pack has just been recorded", 409);
    throw err;
  }
  return (await getPackView(dataId, id)) as PackView;
}

/** Let the credits be used before the invoice is paid (the owner's call). */
export async function releasePack(dataId: string, id: string): Promise<PackView> {
  const hit = await query<{ id: string }>(`UPDATE session_packs SET hold_until_paid = FALSE, updated_at = NOW() WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, id]);
  if (hit.length === 0) throw new PackError("Pack not found", 404);
  return (await getPackView(dataId, id)) as PackView;
}

/** The invoice of a pack for sending a pay link; refuses a pack with nothing owed. */
export async function packInvoiceToPay(dataId: string, id: string): Promise<string> {
  const { invoice } = await mustPackInvoice(dataId, id);
  if (invoice.outstanding_minor <= 0) throw new PackError("This pack is already paid", 409);
  return invoice.id;
}
