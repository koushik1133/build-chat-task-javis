import { query, queryOne } from "@/lib/dsql";
import { createContact, getContact, updateContact, type ContactDTO } from "@/lib/crm/contacts";
import { createQuote } from "@/lib/money/quotes";
import { BookingConflictError, BookingValidationError, createBooking } from "@/lib/calendar/booking";
import type { LeadFields } from "@/lib/leads/parse";

/**
 * Turning an enquiry (or any customer) into the next thing: a customer record, a draft quote, a booking.
 * Every id is checked against the workspace; nothing here trusts an id from the browser.
 */

export type WantedStage = "customer" | "prospect";

/** Move a contact forward, never backwards or sideways: a donor stays a donor, a customer is never made a prospect again. */
export function nextLifecycle(current: string | null | undefined, wanted: WantedStage): string {
  if (!current) return wanted;
  if (wanted === "customer") return ["lead", "prospect", "churned"].includes(current) ? "customer" : current;
  return current === "lead" ? "prospect" : current;
}

export class ConvertError extends Error {
  constructor(public readonly status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

interface LeadRow {
  id: string;
  data: string | null;
  status: string | null;
  contact_id?: string | null;
}

/** `site_leads.id` is a uuid: the database refuses anything else outright, which just means "no such enquiry". */
export function notAnId(err: unknown): null {
  if (err instanceof Error && /invalid input syntax for type uuid/i.test(err.message)) return null;
  throw err;
}

export async function loadLead(dataId: string, leadId: string): Promise<LeadRow | null> {
  // `contact_id` arrives with aws/phase15/leads.sql; until it is applied the lead still loads, just unlinked.
  const withLink = await queryOne<LeadRow>(`SELECT id, data, status, contact_id FROM site_leads WHERE id = $1 AND user_id = $2`, [leadId, dataId]).catch(() => undefined);
  if (withLink !== undefined) return withLink;
  return queryOne<LeadRow>(`SELECT id, data, status FROM site_leads WHERE id = $1 AND user_id = $2`, [leadId, dataId]).catch(notAnId);
}

/**
 * The customer record for an enquiry: the one it is already linked to, else the one with the same email, else a new one.
 * Linking is a single conditional UPDATE, so two clicks at once end with one record.
 */
export async function contactForLead(dataId: string, lead: LeadRow, f: LeadFields, wanted: WantedStage): Promise<{ contact: ContactDTO; created: boolean }> {
  if (lead.contact_id) {
    const linked = await getContact(dataId, lead.contact_id);
    if (linked) return { contact: await advance(dataId, linked, wanted), created: false };
  }
  if (!f.name && !f.email && !f.phone) throw new ConvertError(400, "This enquiry has no name, email or phone to make a customer from.");

  if (f.email) {
    const same = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 ORDER BY created_at ASC LIMIT 1`, [dataId, f.email]);
    const existing = same ? await getContact(dataId, same.id) : null;
    if (existing) {
      await linkLead(dataId, lead.id, existing.id, lead.contact_id);
      return { contact: await advance(dataId, existing, wanted), created: false };
    }
  }

  const made = await createContact(dataId, {
    full_name: f.name ?? f.email ?? f.phone ?? "Website enquiry",
    email: f.email,
    phone: f.phone,
    company: f.company,
    lifecycle: wanted,
    notes: f.message ? `Website enquiry: ${f.message}`.slice(0, 2000) : null,
    tags: ["website enquiry"],
  });
  const won = await linkLead(dataId, lead.id, made.id, lead.contact_id);
  if (!won) {
    // Another click linked a record first: keep theirs and drop the one this click made.
    const winner = (await loadLead(dataId, lead.id))?.contact_id;
    const theirs = winner ? await getContact(dataId, winner) : null;
    if (theirs) {
      await query(`DELETE FROM crm_contacts WHERE id = $1 AND user_id = $2`, [made.id, dataId]);
      return { contact: await advance(dataId, theirs, wanted), created: false };
    }
  }
  return { contact: made, created: true };
}

async function advance(dataId: string, c: ContactDTO, wanted: WantedStage): Promise<ContactDTO> {
  const next = nextLifecycle(c.lifecycle, wanted);
  return next === c.lifecycle ? c : updateContact(dataId, c.id, { lifecycle: next });
}

/**
 * Claim: only an enquiry that is not linked, or still points at the deleted record `gone`, takes the link. Returns
 * false when someone else got there first (or the column is not there yet).
 */
async function linkLead(dataId: string, leadId: string, contactId: string, gone: string | null = null): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    `UPDATE site_leads SET contact_id = $3, status = 'converted' WHERE id = $1 AND user_id = $2 AND (contact_id IS NULL OR contact_id = $4) RETURNING id`,
    [leadId, dataId, contactId, gone]
  ).catch(async () => {
    // Before the migration there is no link column: still mark the enquiry as handled.
    await query(`UPDATE site_leads SET status = 'converted' WHERE id = $1 AND user_id = $2`, [leadId, dataId]).catch(() => undefined);
    return { id: leadId };
  });
  return Boolean(row);
}

/** A draft quote for a customer, with one line that carries the enquiry so the owner starts from what was asked. */
export async function draftQuoteForContact(dataId: string, contactId: string, ask: string | null) {
  const c = await getContact(dataId, contactId);
  if (!c) throw new ConvertError(404, "Customer not found");
  const what = (ask ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const quote = await createQuote(dataId, {
    contact_id: c.id,
    items: [{ description: what ? `Enquiry: ${what}` : "Work to be quoted", qty: 1, unit_minor: 0, tax_rate_bp: 0 }],
    notes: what || null,
  });
  return { quote, contact: c };
}

export interface BookInput {
  startsAt: string;
  bookingTypeId?: string | null;
  durationMinutes?: number;
  notes?: string | null;
}

/** Book a customer in, as staff do by hand (outside opening hours is allowed, a clash with another booking is not). */
export async function bookContact(dataId: string, contactId: string, input: BookInput) {
  const c = await getContact(dataId, contactId);
  if (!c) throw new ConvertError(404, "Customer not found");
  const start = new Date(input.startsAt);
  if (Number.isNaN(start.getTime())) throw new ConvertError(400, "Pick a valid date and time.");
  try {
    const { booking } = await createBooking(dataId, {
      name: c.full_name,
      email: c.email,
      phone: c.phone,
      contactId: c.id,
      startsAt: start,
      bookingTypeId: input.bookingTypeId ?? null,
      durationMinutes: input.durationMinutes,
      notes: input.notes ?? null,
      source: "manual",
      ignoreRules: true,
    });
    return { booking, contact: c };
  } catch (err) {
    if (err instanceof BookingConflictError) throw new ConvertError(409, err.message);
    if (err instanceof BookingValidationError) throw new ConvertError(400, err.message);
    throw err;
  }
}
