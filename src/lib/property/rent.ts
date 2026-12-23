import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { listCreditNotes } from "@/lib/money/credit-notes";
import { getInvoice, listPayments, recordPayment } from "@/lib/money/invoices";
import { creditGross, issueInvoice, voidUnpaid } from "./billing";
import { notFound, PropertyError } from "./errors";
import { addDays, ageBucket, emptyAgeing, lateFee, rentPeriods, todayIn, ymd, type Ageing, type ChargeKind, type LateFeeKind, type ManualCharge, type RentPayment } from "./pure";
import { iso, type Ts } from "./store";
import { creditedSql } from "@/lib/money/credits";

/**
 * Rent: every amount owed is a charge, claimed once by (lease, kind, period) and billed as one invoice.
 * Part payments, reminders, the portal and the ledger come from the invoice.
 */

/** Rent is invoiced this many days before it falls due. */
export const RENT_LEAD_DAYS = 7;

export interface ChargeDTO {
  id: string;
  lease_id: string;
  lease_number: string;
  unit_id: string;
  unit_name: string;
  property_id: string;
  property_name: string;
  contact_id: string;
  tenant_name: string | null;
  kind: ChargeKind;
  period_key: string;
  period_start: string | null;
  period_end: string | null;
  due_date: string;
  description: string | null;
  amount_minor: number;
  paid_minor: number;
  /** Credit notes on the charge, rent after the last day included. */
  credited_minor: number;
  outstanding_minor: number;
  currency: string;
  status: string;
  invoice_id: string | null;
  invoice_number: string | null;
  invoice_status: string | null;
  created_at: string;
}
interface ChargeRow {
  id: string; lease_id: string; lease_number: string; unit_id: string; unit_name: string; property_id: string; property_name: string; contact_id: string; tenant_name: string | null; kind: string; period_key: string; period_start: string | null;
  period_end: string | null; due_date: string; description: string | null; amount_minor: string; credited_minor: string | null; currency: string; status: string; invoice_id: string | null; invoice_number: string | null; invoice_status: string | null; invoice_total: string | null; invoice_paid: string | null; invoice_credited: string | null; created_at: Ts;
}
const C_SELECT = `SELECT ch.id, ch.lease_id, l.number AS lease_number, ch.unit_id, u.name AS unit_name, ch.property_id, p.name AS property_name, ch.contact_id, ct.full_name AS tenant_name, ch.kind, ch.period_key, ch.period_start::text AS period_start, ch.period_end::text AS period_end,
  ch.due_date::text AS due_date, ch.description, ch.amount_minor, ch.credited_minor, ch.currency, ch.status, ch.invoice_id, i.number AS invoice_number, i.status AS invoice_status, i.total_minor AS invoice_total, i.paid_minor AS invoice_paid, ${creditedSql("i")} AS invoice_credited, ch.created_at
  FROM prop_charges ch JOIN prop_leases l ON l.id = ch.lease_id AND l.user_id = ch.user_id JOIN prop_units u ON u.id = ch.unit_id AND u.user_id = ch.user_id JOIN prop_properties p ON p.id = ch.property_id AND p.user_id = ch.user_id
  LEFT JOIN crm_contacts ct ON ct.id = ch.contact_id AND ct.user_id = ch.user_id LEFT JOIN invoices i ON i.id = ch.invoice_id AND i.user_id = ch.user_id`;

function toCharge(r: ChargeRow): ChargeDTO {
  const total = r.invoice_total === null ? Number(r.amount_minor) : Number(r.invoice_total);
  const paid = Number(r.invoice_paid ?? 0);
  // Credit notes on the invoice. The charge's own figure is the part given for days after the lease ended, and is claimed just before its note is written.
  const credited = Math.max(Number(r.credited_minor ?? 0), Number(r.invoice_credited ?? 0));
  const closed = r.status === "void" || r.status === "waived" || r.invoice_status === "void";
  return {
    id: r.id, lease_id: r.lease_id, lease_number: r.lease_number, unit_id: r.unit_id, unit_name: r.unit_name, property_id: r.property_id, property_name: r.property_name, contact_id: r.contact_id, tenant_name: r.tenant_name, period_key: r.period_key, period_start: r.period_start,
    period_end: r.period_end, due_date: r.due_date, description: r.description, currency: r.currency, status: r.status, invoice_id: r.invoice_id, invoice_number: r.invoice_number, invoice_status: r.invoice_status, kind: r.kind as ChargeKind, amount_minor: total, paid_minor: paid, credited_minor: credited, outstanding_minor: closed ? 0 : Math.max(0, total - credited - paid), created_at: iso(r.created_at),
  };
}

export async function listCharges(dataId: string, opts: { leaseId?: string | null; contactId?: string | null; from?: string | null; to?: string | null; openOnly?: boolean; limit?: number } = {}): Promise<ChargeDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${C_SELECT} WHERE ch.user_id = $1`;
  const add = (clause: string, v: unknown) => { params.push(v); sql += ` AND ${clause.replace("?", `$${params.length}`)}`; };
  if (opts.leaseId) add("ch.lease_id = ?", opts.leaseId);
  if (opts.contactId) add("ch.contact_id = ?", opts.contactId);
  if (opts.from) add("ch.due_date >= ?::date", opts.from);
  if (opts.to) add("ch.due_date <= ?::date", opts.to);
  if (opts.openOnly) sql += ` AND ch.status = 'invoiced' AND i.status IN ('sent', 'partially_paid', 'overdue')`;
  params.push(Math.min(Math.max(opts.limit ?? 300, 1), 5000));
  return (await query<ChargeRow>(`${sql} ORDER BY ch.due_date DESC, ch.id DESC LIMIT $${params.length}`, params)).map(toCharge);
}

interface LeaseTerms {
  id: string; number: string; property_id: string; unit_id: string; contact_id: string; unit_name: string; timezone: string; currency: string; start_date: string; end_date: string | null; frequency: string; rent_day: number; rent_minor: string;
  late_fee_kind: string; late_fee_minor: string; late_fee_bp: number; late_grace_days: number; auto_send: boolean; status: string;
  /** Automatic rent invoices: null or true = on. */
  auto_bill: boolean | null; auto_bill_from: string | null;
}
async function leaseTerms(dataId: string, id: string): Promise<LeaseTerms | null> {
  return queryOne<LeaseTerms>(
    `SELECT l.id, l.number, l.property_id, l.unit_id, l.contact_id, u.name AS unit_name, p.timezone, l.currency, l.start_date::text AS start_date, l.end_date::text AS end_date, l.frequency, l.rent_day, l.rent_minor, l.late_fee_kind, l.late_fee_minor, l.late_fee_bp, l.late_grace_days, l.auto_send, l.status, l.auto_bill, l.auto_bill_from::text AS auto_bill_from
       FROM prop_leases l JOIN prop_units u ON u.id = l.unit_id AND u.user_id = l.user_id JOIN prop_properties p ON p.id = l.property_id AND p.user_id = l.user_id WHERE l.user_id = $1 AND l.id = $2`,
    [dataId, id]
  );
}

/** Rent charges due up to the lead time. The unique (lease, kind, period) key makes a second run a no-op. */
export async function generateRentCharges(dataId: string, leaseId: string, now: Date = new Date()): Promise<number> {
  const l = await leaseTerms(dataId, leaseId);
  if (!l || !["active", "notice"].includes(l.status) || l.auto_bill === false) return 0;
  const through = addDays(todayIn(l.timezone, now), RENT_LEAD_DAYS);
  const terms = { start_date: l.start_date, end_date: l.end_date, frequency: l.frequency === "weekly" ? ("weekly" as const) : ("monthly" as const), rent_day: Number(l.rent_day), rent_minor: Number(l.rent_minor) };
  const have = new Set((await query<{ period_key: string }>(`SELECT period_key FROM prop_charges WHERE user_id = $1 AND lease_id = $2 AND kind = 'rent'`, [dataId, leaseId])).map((r) => r.period_key));
  let made = 0;
  for (const p of rentPeriods(terms, through)) {
    // Billing was switched back on: what fell due while it was off is not billed after the fact.
    if (l.auto_bill_from && p.due < l.auto_bill_from) continue;
    if (have.has(p.key)) {
      // Notice can shorten a period that is planned but not invoiced yet.
      await query(`UPDATE prop_charges SET period_end = $4, amount_minor = $5, updated_at = NOW() WHERE user_id = $1 AND lease_id = $2 AND kind = 'rent' AND period_key = $3 AND status = 'scheduled' AND amount_minor <> $5`, [dataId, leaseId, p.key, p.end, p.amount_minor]);
      continue;
    }
    const r = await query(
      `INSERT INTO prop_charges (id, user_id, lease_id, property_id, unit_id, contact_id, kind, period_key, period_start, period_end, due_date, description, amount_minor, currency) VALUES ($1,$2,$3,$4,$5,$6,'rent',$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (user_id, lease_id, kind, period_key) DO NOTHING RETURNING id`,
      [randomUUID(), dataId, l.id, l.property_id, l.unit_id, l.contact_id, p.key, p.start, p.end, p.due, `Rent ${l.unit_name}, ${p.start} to ${p.end}${p.prorated ? " (part period)" : ""}`.slice(0, 300), p.amount_minor, l.currency]
    );
    made += r.length;
  }
  return made;
}

/**
 * Switch a tenancy's automatic rent invoices on or off. Off: nothing new is raised (rent already invoiced stays
 * owed, late fees included). On: billing starts with the next due date; the time it was off is not billed.
 */
export async function setRentBilling(dataId: string, leaseId: string, on: boolean, now: Date = new Date()): Promise<void> {
  const l = await leaseTerms(dataId, leaseId);
  if (!l) throw notFound("Lease");
  if ((l.auto_bill !== false) === on) return;
  if (!on) {
    await query(`UPDATE prop_leases SET auto_bill = FALSE, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [leaseId, dataId]);
    // Planned but not invoiced yet: removed, so switching on again plans from the right day.
    await query(`DELETE FROM prop_charges WHERE user_id = $1 AND lease_id = $2 AND kind = 'rent' AND status = 'scheduled'`, [dataId, leaseId]);
    return;
  }
  // Only a running tenancy had time it could have been billed for. One not started yet bills from its own start.
  const from = ["active", "notice"].includes(l.status) ? todayIn(l.timezone, now) : null;
  await query(`UPDATE prop_leases SET auto_bill = TRUE, auto_bill_from = $3, billed_through = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [leaseId, dataId, from]);
  await generateRentCharges(dataId, leaseId, now);
}

/**
 * The lease now ends earlier than rent was billed for. Days after the last day are not owed: an invoice nobody paid
 * is voided and billed again for the shorter period (or dropped), a paid one gets a credit note for the difference.
 * `credited_minor` is claimed first, so running it again, or an even earlier end, only credits what is new.
 */
export async function creditRentAfterEnd(dataId: string, leaseId: string, now: Date = new Date()): Promise<{ credited_minor: number; rebilled: number }> {
  const out = { credited_minor: 0, rebilled: 0 };
  const l = await leaseTerms(dataId, leaseId);
  if (!l?.end_date) return out;
  const terms = { start_date: l.start_date, end_date: l.end_date, frequency: l.frequency === "weekly" ? ("weekly" as const) : ("monthly" as const), rent_day: Number(l.rent_day), rent_minor: Number(l.rent_minor) };
  await query(`UPDATE prop_charges SET status = 'void', updated_at = NOW() WHERE user_id = $1 AND lease_id = $2 AND kind = 'rent' AND status = 'scheduled' AND period_start > $3::date`, [dataId, leaseId, l.end_date]);
  const rows = await query<{ id: string; period_key: string; amount_minor: string; credited_minor: string | null; invoice_id: string | null; unit_id: string }>(
    `SELECT id, period_key, amount_minor, credited_minor, invoice_id, unit_id FROM prop_charges WHERE user_id = $1 AND lease_id = $2 AND kind = 'rent' AND status = 'invoiced' AND period_end > $3::date ORDER BY period_start ASC LIMIT 60`,
    [dataId, leaseId, l.end_date]
  );
  if (rows.length === 0) return out;
  const owed = new Map(rentPeriods(terms, l.end_date).map((p) => [p.key, p]));
  for (const r of rows) {
    if (!r.invoice_id) continue;
    const p = owed.get(r.period_key);
    const already = Number(r.credited_minor ?? 0);
    const inv = await getInvoice(dataId, r.invoice_id);
    if (!inv || inv.status === "void") continue;
    // Never more than is left to credit: staff may have credited part of this rent for another reason.
    const diff = Math.min(Number(r.amount_minor) - already - (p?.amount_minor ?? 0), inv.total_minor - Math.max(already, inv.credited_minor));
    if (diff <= 0) continue;
    if (already === 0 && inv.credited_minor === 0 && (await voidUnpaid(dataId, r.invoice_id))) {
      await withRetry(() =>
        query(
          `UPDATE prop_charges SET status = $3, invoice_id = $4, amount_minor = $5, period_end = COALESCE($6::date, period_end), description = COALESCE($7, description), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'invoiced'`,
          p ? [r.id, dataId, "scheduled", null, p.amount_minor, p.end, `Rent ${l.unit_name}, ${p.start} to ${p.end} (part period)`.slice(0, 300)] : [r.id, dataId, "void", r.invoice_id, Number(r.amount_minor), null, null]
        )
      );
      if (p && p.amount_minor > 0) await invoiceCharge(dataId, r.id, now).catch((err: unknown) => console.error(`[property] rent ${r.id} could not be billed again yet:`, err instanceof Error ? err.message : err));
      out.rebilled++;
      continue;
    }
    const won = await withRetry(() => query(`UPDATE prop_charges SET credited_minor = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND COALESCE(credited_minor, 0) = $4 RETURNING id`, [r.id, dataId, already + diff, already]));
    if (won.length === 0) continue;
    try {
      await creditGross(dataId, r.invoice_id, diff, 0, `Rent after ${l.end_date}, lease ${l.number}`);
    } catch (err) {
      await query(`UPDATE prop_charges SET credited_minor = $3 WHERE id = $1 AND user_id = $2 AND credited_minor = $4`, [r.id, dataId, already, already + diff]).catch(() => undefined);
      throw err;
    }
    out.credited_minor += diff;
  }
  if (out.credited_minor > 0) await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, `Rent credit on lease ${l.number}`, "Rent was already billed for days after the last day. A credit note was made: refund it, or set it against what is still owed."]).catch(() => undefined);
  return out;
}

/** scheduled → invoiced. The conditional UPDATE lets one worker through; the marker lets a retry find its invoice. */
export async function invoiceCharge(dataId: string, chargeId: string, now: Date = new Date()): Promise<string | null> {
  const ch = await withRetry(() =>
    queryOne<{ id: string; lease_id: string; contact_id: string; kind: string; description: string | null; amount_minor: string; currency: string; due_date: string }>(
      `UPDATE prop_charges SET status = 'invoicing', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND amount_minor > 0 AND (status = 'scheduled' OR (status = 'invoicing' AND updated_at < NOW() - INTERVAL '10 minutes'))
        RETURNING id, lease_id, contact_id, kind, description, amount_minor, currency, due_date::text AS due_date`,
      [chargeId, dataId]
    )
  );
  if (!ch) return null;
  const lease = await leaseTerms(dataId, ch.lease_id);
  try {
    const today = ymd(now);
    const inv = await issueInvoice(dataId, {
      marker: `prop-charge:${ch.id}`, contactId: ch.contact_id, currency: ch.currency, dueDate: ch.due_date < today && ch.kind !== "rent" ? today : ch.due_date, send: lease?.auto_send ?? true, notes: lease ? `Lease ${lease.number}` : null,
      items: [{ description: ch.description ?? ch.kind.replace(/_/g, " "), qty: 1, unit_minor: Number(ch.amount_minor), tax_rate_bp: 0 }],
    });
    await withRetry(() => query(`UPDATE prop_charges SET status = 'invoiced', invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [ch.id, dataId, inv.id]));
    void emitEvent(dataId, { type: ch.kind === "late_fee" ? "rent.late_fee_added" : "rent.charged", entity: "prop_charge", entityId: ch.id, data: { lease_id: ch.lease_id, kind: ch.kind, amount_minor: Number(ch.amount_minor), currency: ch.currency, invoice_id: inv.id, contact_id: ch.contact_id } });
    return inv.id;
  } catch (err) {
    await query(`UPDATE prop_charges SET status = 'scheduled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'invoicing'`, [ch.id, dataId]).catch(() => undefined);
    throw err;
  }
}

/** A charge typed in by staff. `request_id` makes a double click one charge. */
export async function createManualCharge(dataId: string, input: z.infer<typeof ManualCharge>): Promise<ChargeDTO> {
  return createCharge(dataId, { leaseId: input.lease_id, kind: input.kind, key: input.request_id, description: input.description, amountMinor: input.amount_minor, dueDate: input.due_date });
}

export async function createCharge(dataId: string, o: { leaseId: string; kind: ChargeKind; key: string; description: string; amountMinor: number; dueDate: string; sourceChargeId?: string | null }): Promise<ChargeDTO> {
  const l = await leaseTerms(dataId, o.leaseId);
  if (!l) throw notFound("Lease");
  const id = randomUUID();
  await query(
    `INSERT INTO prop_charges (id, user_id, lease_id, property_id, unit_id, contact_id, kind, period_key, due_date, description, amount_minor, currency, source_charge_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (user_id, lease_id, kind, period_key) DO NOTHING`,
    [id, dataId, l.id, l.property_id, l.unit_id, l.contact_id, o.kind, o.key, o.dueDate, o.description.slice(0, 300), o.amountMinor, l.currency, o.sourceChargeId ?? null]
  );
  const row = await queryOne<{ id: string }>(`SELECT id FROM prop_charges WHERE user_id = $1 AND lease_id = $2 AND kind = $3 AND period_key = $4`, [dataId, l.id, o.kind, o.key]);
  if (!row) throw notFound("Charge");
  await invoiceCharge(dataId, row.id);
  const out = await getCharge(dataId, row.id);
  if (!out) throw notFound("Charge");
  return out;
}

export async function getCharge(dataId: string, id: string): Promise<ChargeDTO | null> {
  const r = await queryOne<ChargeRow>(`${C_SELECT} WHERE ch.user_id = $1 AND ch.id = $2`, [dataId, id]);
  return r ? toCharge(r) : null;
}

/** Money received by hand against one charge. The reference is the idempotency key. */
export async function recordRentPayment(dataId: string, input: z.infer<typeof RentPayment>): Promise<ChargeDTO> {
  const ch = await getCharge(dataId, input.charge_id);
  if (!ch) throw notFound("Charge");
  if (!ch.invoice_id) throw new PropertyError("not_invoiced", "This charge has not been invoiced yet", 409);
  const dup = await queryOne(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider = $2 AND provider_ref = $3 AND status = 'succeeded'`, [ch.invoice_id, input.method, input.reference]);
  if (!dup && input.amount_minor > ch.outstanding_minor) throw new PropertyError("too_much", "That is more than is owed on this charge", 409, { outstanding_minor: ch.outstanding_minor });
  await recordPayment({ invoiceId: ch.invoice_id, provider: input.method, providerRef: input.reference, amountMinor: input.amount_minor, currency: ch.currency });
  return (await getCharge(dataId, ch.id)) ?? ch;
}

export async function waiveCharge(dataId: string, id: string): Promise<ChargeDTO> {
  const ch = await getCharge(dataId, id);
  if (!ch) throw notFound("Charge");
  if (ch.paid_minor > 0) throw new PropertyError("conflict", "Part of this charge is paid. Issue a credit note instead.", 409);
  if (ch.invoice_id) {
    if (!(await voidUnpaid(dataId, ch.invoice_id))) throw new PropertyError("conflict", "The invoice changed. Reload and try again.", 409);
  }
  await query(`UPDATE prop_charges SET status = 'waived', updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return (await getCharge(dataId, id)) ?? ch;
}

/** A row that failed goes to the end of its queue, so it cannot hold up the rest. */
async function toBack(table: "prop_charges" | "prop_leases", id: string): Promise<void> {
  await query(`UPDATE ${table} SET updated_at = NOW() WHERE id = $1`, [id]).catch(() => undefined);
}

/** One late fee per unpaid rent charge, by the lease's rule. */
export async function applyLateFees(now: Date = new Date(), limit = 200): Promise<number> {
  const today = ymd(now);
  const rows = await query<{ id: string; user_id: string; lease_id: string; period_key: string; due_date: string; total: string; paid: string; credited: string; late_fee_kind: string; late_fee_minor: string; late_fee_bp: number; late_grace_days: number; timezone: string }>(
    `SELECT ch.id, ch.user_id, ch.lease_id, ch.period_key, ch.due_date::text AS due_date, i.total_minor AS total, i.paid_minor AS paid, GREATEST(COALESCE(ch.credited_minor, 0), ${creditedSql("i")}) AS credited, l.late_fee_kind, l.late_fee_minor, l.late_fee_bp, l.late_grace_days, p.timezone
       FROM prop_charges ch JOIN prop_leases l ON l.id = ch.lease_id AND l.user_id = ch.user_id JOIN prop_properties p ON p.id = ch.property_id AND p.user_id = ch.user_id JOIN invoices i ON i.id = ch.invoice_id AND i.user_id = ch.user_id
      WHERE ch.status = 'invoiced' AND ch.kind = 'rent' AND ch.late_fee_checked_at IS NULL AND ((l.late_fee_kind = 'fixed' AND l.late_fee_minor > 0) OR (l.late_fee_kind = 'percent' AND l.late_fee_bp > 0)) AND ch.due_date < $1::date - l.late_grace_days AND i.status IN ('sent', 'partially_paid', 'overdue') ORDER BY ch.updated_at ASC, ch.id ASC LIMIT $2`,
    [addDays(today, 1), limit]
  );
  let added = 0;
  for (const r of rows) {
    const local = todayIn(r.timezone, now);
    const fee = lateFee({ kind: r.late_fee_kind as LateFeeKind, fixed_minor: Number(r.late_fee_minor), percent_bp: Number(r.late_fee_bp), grace_days: Number(r.late_grace_days) }, r.due_date, Number(r.total) - Number(r.credited) - Number(r.paid), local);
    if (fee <= 0) {
      // Past the grace period and still nothing to charge (a tiny rest): done with it, so it does not hold up the others.
      if (local > addDays(r.due_date, Number(r.late_grace_days))) await query(`UPDATE prop_charges SET late_fee_checked_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, r.user_id]);
      continue;
    }
    try {
      await createCharge(r.user_id, { leaseId: r.lease_id, kind: "late_fee", key: r.period_key, description: `Late fee, rent due ${r.due_date}`, amountMinor: fee, dueDate: today, sourceChargeId: r.id });
      await query(`UPDATE prop_charges SET late_fee_checked_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, r.user_id]);
      added++;
    } catch (err) {
      console.error(`[property] late fee for ${r.id} failed:`, err instanceof Error ? err.message : err);
      await toBack("prop_charges", r.id);
    }
  }
  return added;
}

/** Cron: plan and invoice rent that falls due inside the lead time. */
export async function runRent(now: Date = new Date(), limit = 200): Promise<{ planned: number; invoiced: number }> {
  const out = { planned: 0, invoiced: 0 };
  const horizon = addDays(ymd(now), RENT_LEAD_DAYS + 1);
  const leases = await query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM prop_leases WHERE status IN ('active', 'notice') AND (auto_bill IS NULL OR auto_bill = TRUE) AND (billed_through IS NULL OR billed_through < $1::date) ORDER BY updated_at ASC, id ASC LIMIT $2`,
    [horizon, limit]
  );
  for (const l of leases) {
    try {
      out.planned += await generateRentCharges(l.user_id, l.id, now);
      await query(`UPDATE prop_leases SET billed_through = $3 WHERE id = $1 AND user_id = $2`, [l.id, l.user_id, horizon]);
    } catch (err) {
      console.error(`[property] rent plan for ${l.id} failed:`, err instanceof Error ? err.message : err);
      await toBack("prop_leases", l.id);
    }
  }
  const due = await query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM prop_charges WHERE (status = 'scheduled' OR (status = 'invoicing' AND updated_at < NOW() - INTERVAL '10 minutes')) AND amount_minor > 0 AND due_date <= $1::date
        AND NOT (kind = 'rent' AND EXISTS (SELECT 1 FROM prop_leases l WHERE l.id = prop_charges.lease_id AND l.user_id = prop_charges.user_id AND l.auto_bill = FALSE)) ORDER BY updated_at ASC, due_date ASC, id ASC LIMIT $2`,
    [horizon, limit]
  );
  for (const c of due) {
    try {
      if (await invoiceCharge(c.user_id, c.id, now)) out.invoiced++;
    } catch (err) {
      console.error(`[property] charge ${c.id} invoice failed:`, err instanceof Error ? err.message : err);
      await toBack("prop_charges", c.id);
    }
  }
  return out;
}

/* ─── reports for rent ──────────────────────────────────────────────────── */

export interface RentRollRow {
  unit_id: string;
  unit_name: string;
  property_id: string;
  property_name: string;
  lease_id: string | null;
  lease_number: string | null;
  lease_status: string | null;
  tenant_name: string | null;
  contact_id: string | null;
  currency: string;
  rent_minor: number;
  market_rent_minor: number;
  frequency: string | null;
  start_date: string | null;
  end_date: string | null;
  deposit_held_minor: number;
  arrears_minor: number;
}

export async function rentRoll(dataId: string): Promise<RentRollRow[]> {
  const rows = await query<Record<"unit_id" | "unit_name" | "property_id" | "property_name" | "currency", string> & { lease_id: string | null; lease_number: string | null; lease_status: string | null; tenant_name: string | null; contact_id: string | null; rent_minor: string | null; market: string; frequency: string | null; start_date: string | null; end_date: string | null; held: string | null; arrears: string | null }>(
    `SELECT u.id AS unit_id, u.name AS unit_name, p.id AS property_id, p.name AS property_name, u.currency, u.rent_minor AS market, l.id AS lease_id, l.number AS lease_number, l.status AS lease_status, c.full_name AS tenant_name, l.contact_id, l.rent_minor, l.frequency,
            l.start_date::text AS start_date, l.end_date::text AS end_date,
            (SELECT SUM(d.received_minor - d.released_minor) FROM prop_deposits d WHERE d.user_id = u.user_id AND d.ref_kind = 'lease' AND d.ref_id = l.id) AS held,
            (SELECT SUM(GREATEST(0, i.total_minor - GREATEST(COALESCE(ch.credited_minor, 0), ${creditedSql("i")}) - i.paid_minor)) FROM prop_charges ch JOIN invoices i ON i.id = ch.invoice_id AND i.user_id = ch.user_id WHERE ch.user_id = u.user_id AND ch.lease_id = l.id AND ch.due_date < CURRENT_DATE AND ch.status = 'invoiced' AND i.status IN ('sent', 'partially_paid', 'overdue')) AS arrears
       FROM prop_units u JOIN prop_properties p ON p.id = u.property_id AND p.user_id = u.user_id
       LEFT JOIN prop_leases l ON l.user_id = u.user_id AND l.unit_id = u.id AND l.status IN ('active', 'notice') AND l.start_date <= CURRENT_DATE AND (l.end_date IS NULL OR l.end_date >= CURRENT_DATE)
       LEFT JOIN crm_contacts c ON c.id = l.contact_id AND c.user_id = l.user_id
      WHERE u.user_id = $1 AND u.status = 'active' AND p.status = 'active' ORDER BY p.name ASC, u.name ASC LIMIT 2000`,
    [dataId]
  );
  return rows.map((r) => ({
    unit_id: r.unit_id, unit_name: r.unit_name, property_id: r.property_id, property_name: r.property_name, lease_id: r.lease_id, lease_number: r.lease_number, lease_status: r.lease_status, tenant_name: r.tenant_name, contact_id: r.contact_id, currency: r.currency,
    rent_minor: Number(r.rent_minor ?? 0), market_rent_minor: Number(r.market), frequency: r.frequency, start_date: r.start_date, end_date: r.end_date, deposit_held_minor: Math.max(0, Number(r.held ?? 0)), arrears_minor: Number(r.arrears ?? 0),
  }));
}

export interface ArrearsRow {
  lease_id: string;
  lease_number: string;
  tenant_name: string | null;
  contact_id: string;
  property_name: string;
  unit_name: string;
  currency: string;
  ageing: Ageing;
  total_minor: number;
  oldest_due: string;
}

export async function arrears(dataId: string, now: Date = new Date()): Promise<{ rows: ArrearsRow[]; totals: Array<{ currency: string; ageing: Ageing; total_minor: number }> }> {
  const today = ymd(now);
  const open = await listCharges(dataId, { openOnly: true, limit: 5000 });
  const rows = new Map<string, ArrearsRow>();
  const totals = new Map<string, { currency: string; ageing: Ageing; total_minor: number }>();
  for (const ch of open) {
    if (ch.outstanding_minor <= 0) continue;
    const b = ageBucket(ch.due_date, today);
    const row = rows.get(ch.lease_id) ?? { lease_id: ch.lease_id, lease_number: ch.lease_number, tenant_name: ch.tenant_name, contact_id: ch.contact_id, property_name: ch.property_name, unit_name: ch.unit_name, currency: ch.currency, ageing: emptyAgeing(), total_minor: 0, oldest_due: ch.due_date };
    row.ageing[b] += ch.outstanding_minor;
    if (b !== "current") row.total_minor += ch.outstanding_minor;
    if (ch.due_date < row.oldest_due) row.oldest_due = ch.due_date;
    rows.set(ch.lease_id, row);
    const t = totals.get(ch.currency) ?? { currency: ch.currency, ageing: emptyAgeing(), total_minor: 0 };
    t.ageing[b] += ch.outstanding_minor;
    if (b !== "current") t.total_minor += ch.outstanding_minor;
    totals.set(ch.currency, t);
  }
  return { rows: [...rows.values()].filter((r) => r.total_minor > 0).sort((a, b) => b.total_minor - a.total_minor), totals: [...totals.values()] };
}

export interface StatementLine {
  date: string;
  kind: "charge" | "payment" | "refund" | "credit";
  description: string;
  debit_minor: number;
  credit_minor: number;
  balance_minor: number;
}

/** A tenant's account on one lease: charges and payments in date order with a running balance. */
export async function tenantStatement(dataId: string, leaseId: string): Promise<{ currency: string; lines: StatementLine[]; balance_minor: number }> {
  const l = await leaseTerms(dataId, leaseId);
  if (!l) throw notFound("Lease");
  const charges = (await listCharges(dataId, { leaseId, limit: 2000 })).filter((c) => c.invoice_id && c.status === "invoiced" && c.invoice_status !== "void");
  const raw: Array<Omit<StatementLine, "balance_minor">> = [];
  for (const c of charges) {
    raw.push({ date: c.due_date, kind: "charge", description: c.description ?? c.kind, debit_minor: c.amount_minor, credit_minor: 0 });
    const inv = c.invoice_id ? await getInvoice(dataId, c.invoice_id) : null;
    if (!inv) continue;
    for (const n of await listCreditNotes(dataId, { invoice_id: inv.id, limit: 50 })) {
      if (n.status !== "draft") raw.push({ date: iso(n.issued_at ?? n.created_at).slice(0, 10), kind: "credit", description: `Credit note ${n.number}`, debit_minor: 0, credit_minor: n.total_minor });
    }
    for (const p of await listPayments(inv.id)) {
      if (p.status !== "succeeded") continue;
      raw.push({ date: iso(p.created_at).slice(0, 10), kind: "payment", description: `Payment (${p.provider}), ${inv.number}`, debit_minor: 0, credit_minor: Number(p.amount_minor) });
      if (Number(p.refunded_minor ?? 0) > 0) raw.push({ date: iso(p.refunded_at ?? p.created_at).slice(0, 10), kind: "refund", description: `Refund, ${inv.number}`, debit_minor: Number(p.refunded_minor), credit_minor: 0 });
    }
  }
  raw.sort((a, b) => (a.date === b.date ? (a.kind === "charge" ? -1 : 1) : a.date < b.date ? -1 : 1));
  let balance = 0;
  const lines = raw.map((x) => {
    balance += x.debit_minor - x.credit_minor;
    return { ...x, balance_minor: balance };
  });
  return { currency: l.currency, lines, balance_minor: balance };
}
