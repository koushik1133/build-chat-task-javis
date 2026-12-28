import { createHash } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { emitEvent } from "@/lib/events/bus";
import { creditedSql } from "@/lib/money/credits";
import { defaultLabourTax } from "@/lib/money/job-invoice";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";
import { issueInvoice, voidUnpaid } from "@/lib/property/billing";
import { addDays, lateFee, todayIn, type LateFeeKind } from "@/lib/property/pure";
import { zonedToUtc } from "@/lib/calendar/slots";
import { EnrolmentError } from "./enrolments";
import { parseYmd } from "./recurrence";
import { TUITION_LEAD_DAYS, TUITION_MAX_BACKDATE_DAYS, tuitionPeriods, type TuitionFrequency, type TuitionInput } from "./tuition-pure";

/**
 * Automatic tuition billing for a customer enrolled in a repeating class. The owner switches it on per enrolment.
 *
 * Each week or month that has a class in it is invoiced once, a week before it is due. The charge's id is made
 * from the class, the customer and the period, so two runs at the same moment (or enrolling the same person
 * again) cannot bill a period twice. Billing stops when the enrolment ends or the class is over; bills for
 * periods that had not started are withdrawn if nothing was paid on them. Late fees follow the same rule as rent.
 */

interface SettingsRow {
  id: string;
  user_id: string;
  recurrence_id: string;
  contact_id: string;
  amount_minor: string | number;
  currency: string;
  frequency: string;
  bill_day: number;
  start_date: string;
  late_fee_kind: string;
  late_fee_minor: string | number;
  late_fee_bp: number;
  late_grace_days: number;
  auto_send: boolean;
  status: string;
}
const S_COLS = "id, user_id, recurrence_id, contact_id, amount_minor, currency, frequency, bill_day, start_date::text AS start_date, late_fee_kind, late_fee_minor, late_fee_bp, late_grace_days, auto_send, status";

interface Enrolled {
  id: string;
  recurrence_id: string;
  contact_id: string;
  name: string;
  status: string;
  from_at: string | Date | null;
  to_at: string | Date | null;
  timezone: string;
  series_status: string;
  class_name: string | null;
}

interface ChargeRow {
  id: string;
  user_id: string;
  enrolment_id: string;
  recurrence_id: string;
  contact_id: string;
  kind: "tuition" | "late_fee";
  period_key: string;
  period_start: string | null;
  period_end: string | null;
  due_date: string;
  description: string | null;
  amount_minor: string | number;
  currency: string;
  status: "scheduled" | "invoicing" | "invoiced";
  invoice_id: string | null;
}
const C_COLS = "id, user_id, enrolment_id, recurrence_id, contact_id, kind, period_key, period_start::text AS period_start, period_end::text AS period_end, due_date::text AS due_date, description, amount_minor, currency, status, invoice_id";

const ready = () => tableExists("class_tuition");
const hashed = (parts: string[]) => `tch_${createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 40)}`;
/** One per (class, customer, period), whichever enrolment asks. */
export const tuitionChargeId = (dataId: string, recurrenceId: string, contactId: string, periodKey: string) => hashed(["tuition", dataId, recurrenceId, contactId, periodKey]);

async function enrolmentFor(dataId: string, id: string): Promise<Enrolled | null> {
  return queryOne<Enrolled>(
    `SELECT e.id, e.recurrence_id, e.contact_id, e.name, e.status, e.from_at, e.to_at, r.timezone, r.status AS series_status, t.name AS class_name
       FROM class_enrolments e JOIN recurrences r ON r.id = e.recurrence_id AND r.user_id = e.user_id LEFT JOIN booking_types t ON t.id = r.booking_type_id AND t.user_id = r.user_id
      WHERE e.user_id = $1 AND e.id = $2`,
    [dataId, id]
  );
}

const settingsFor = (dataId: string, id: string) => queryOne<SettingsRow>(`SELECT ${S_COLS} FROM class_tuition WHERE user_id = $1 AND id = $2`, [dataId, id]);

/** The enrolment's first and last day in the class's own timezone. `to_at` is the instant after the last day. */
function bounds(e: Enrolled): { from: string | null; to: string | null } {
  return {
    from: e.from_at ? todayIn(e.timezone, new Date(e.from_at)) : null,
    to: e.to_at ? todayIn(e.timezone, new Date(new Date(e.to_at).getTime() - 1)) : null,
  };
}

function dayStart(day: string, timezone: string): Date {
  const p = parseYmd(day);
  if (!p) throw new EnrolmentError("invalid_date", "That is not a date");
  return zonedToUtc(p.y, p.m, p.d, 0, timezone);
}

/** A week or month with no class in it (a break, or the class is over) is not billed. */
async function hasClass(dataId: string, e: Enrolled, start: string, end: string): Promise<boolean> {
  return Boolean(
    await queryOne(`SELECT id FROM class_sessions WHERE user_id = $1 AND recurrence_id = $2 AND status <> 'cancelled' AND starts_at >= $3 AND starts_at < $4 LIMIT 1`, [dataId, e.recurrence_id, dayStart(start, e.timezone).toISOString(), dayStart(addDays(end, 1), e.timezone).toISOString()])
  );
}

function periodsOf(s: SettingsRow, e: Enrolled, through: string) {
  const { from, to } = bounds(e);
  return tuitionPeriods({ frequency: s.frequency as TuitionFrequency, billDay: Number(s.bill_day), amountMinor: Number(s.amount_minor), startDate: s.start_date, from, to }, through);
}

const describe = (e: Enrolled, start: string, end: string, partial: boolean) => `Tuition ${e.class_name ?? "class"}, ${start} to ${end}${partial ? " (part period)" : ""}`.slice(0, 300);

/** Plan the bills that are due within the lead time. Safe to run twice, or at the same time twice. */
export async function planTuition(dataId: string, enrolmentId: string, now: Date = new Date()): Promise<number> {
  const s = await settingsFor(dataId, enrolmentId);
  if (!s || s.status !== "on") return 0;
  const e = await enrolmentFor(dataId, enrolmentId);
  if (!e || e.status !== "active" || e.series_status !== "active") return 0;
  const today = todayIn(e.timezone, now);
  const have = await query<{ period_key: string; period_start: string; period_end: string }>(
    `SELECT period_key, period_start::text AS period_start, period_end::text AS period_end FROM class_tuition_charges WHERE user_id = $1 AND recurrence_id = $2 AND contact_id = $3 AND kind = 'tuition' LIMIT 2000`,
    [dataId, e.recurrence_id, e.contact_id]
  );
  let made = 0;
  for (const p of periodsOf(s, e, addDays(today, TUITION_LEAD_DAYS))) {
    // Days already billed (also under another frequency or an earlier enrolment) are never billed again.
    if (p.amount_minor <= 0 || have.some((h) => h.period_key === p.key || (p.start <= h.period_end && p.end >= h.period_start))) continue;
    if (!(await hasClass(dataId, e, p.start, p.end))) continue;
    const id = tuitionChargeId(dataId, e.recurrence_id, e.contact_id, p.key);
    const r = await withRetry(() =>
      query(
        `INSERT INTO class_tuition_charges (id, user_id, enrolment_id, recurrence_id, contact_id, kind, period_key, period_start, period_end, due_date, description, amount_minor, currency, status)
         VALUES ($1,$2,$3,$4,$5,'tuition',$6,$7,$8,$9,$10,$11,$12,'scheduled') ON CONFLICT (id) DO NOTHING RETURNING id`,
        [id, dataId, e.id, e.recurrence_id, e.contact_id, p.key, p.start, p.end, p.due < today ? today : p.due, describe(e, p.start, p.end, p.prorated), p.amount_minor, s.currency]
      )
    );
    made += r.length;
  }
  return made;
}

/** scheduled to invoiced. The conditional UPDATE lets one worker through; the marker lets a retry find its invoice. */
export async function invoiceTuitionCharge(dataId: string, chargeId: string): Promise<string | null> {
  const claimed = await withRetry(() =>
    query<ChargeRow>(
      `UPDATE class_tuition_charges SET status = 'invoicing', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND (status = 'scheduled' OR (status = 'invoicing' AND updated_at < NOW() - INTERVAL '10 minutes')) RETURNING ${C_COLS}`,
      [chargeId, dataId]
    )
  );
  const ch = claimed[0];
  if (!ch) return null;
  try {
    const s = await settingsFor(dataId, ch.enrolment_id);
    const e = ch.kind === "tuition" ? await enrolmentFor(dataId, ch.enrolment_id) : null;
    // A planned bill whose billing has stopped since is dropped, not sent.
    if (ch.kind === "tuition" && (!s || s.status !== "on" || !e || e.status !== "active")) {
      await query(`DELETE FROM class_tuition_charges WHERE id = $1 AND user_id = $2 AND status = 'invoicing' AND invoice_id IS NULL`, [ch.id, dataId]);
      return null;
    }
    const tax = ch.kind === "tuition" ? await defaultLabourTax(dataId) : { tax_rate_id: null, tax_rate_bp: 0 };
    const invoice = await issueInvoice(dataId, {
      marker: `tuition:${ch.id}`,
      contactId: ch.contact_id,
      currency: ch.currency,
      dueDate: ch.due_date,
      send: s?.auto_send ?? true,
      notes: ch.kind === "tuition" ? "Tuition" : "Late fee",
      items: [{ description: ch.description ?? "Tuition", qty: 1, unit_minor: Number(ch.amount_minor), tax_rate_bp: tax.tax_rate_bp, ...(tax.tax_rate_id ? { tax_rate_id: tax.tax_rate_id } : {}) }],
    });
    await withRetry(() => query(`UPDATE class_tuition_charges SET status = 'invoiced', invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [ch.id, dataId, invoice.id]));
    return invoice.id;
  } catch (err) {
    await query(`UPDATE class_tuition_charges SET status = 'scheduled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'invoicing'`, [ch.id, dataId]).catch(() => undefined);
    throw err;
  }
}

async function invoiceDue(dataId: string, enrolmentId: string): Promise<number> {
  const rows = await query<{ id: string }>(`SELECT id FROM class_tuition_charges WHERE user_id = $1 AND enrolment_id = $2 AND status = 'scheduled' ORDER BY due_date ASC LIMIT 100`, [dataId, enrolmentId]);
  let n = 0;
  for (const r of rows) if (await invoiceTuitionCharge(dataId, r.id)) n += 1;
  return n;
}

/**
 * Take back the bills of periods that had not started on `after` (the last day still owed): planned ones are
 * dropped, unpaid invoices are voided. A bill someone already paid on is left and the owner is told.
 */
export async function withdrawTuitionAfter(dataId: string, enrolmentId: string, after: string): Promise<{ withdrawn: number; paid: number }> {
  const out = { withdrawn: 0, paid: 0 };
  if (!(await ready())) return out;
  const rows = await query<ChargeRow>(`SELECT ${C_COLS} FROM class_tuition_charges WHERE user_id = $1 AND enrolment_id = $2 AND kind = 'tuition' AND period_start > $3::date LIMIT 200`, [dataId, enrolmentId, after]);
  for (const ch of rows) {
    if (ch.invoice_id) {
      if (!(await voidUnpaid(dataId, ch.invoice_id))) {
        out.paid += 1;
        continue;
      }
    } else if (ch.status !== "scheduled") continue;
    await query(`DELETE FROM class_tuition_charges WHERE id = $1 AND user_id = $2`, [ch.id, dataId]);
    out.withdrawn += 1;
  }
  return out;
}

async function tellOwnerPaidAhead(dataId: string, name: string, paid: number): Promise<void> {
  if (paid <= 0) return;
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, "Tuition paid ahead", `${name} paid for a period after their enrolment ended. Refund or credit it from the invoice.`]).catch(() => undefined);
}

/** The enrolment ended: stop billing it and take back bills for periods that had not started. */
export async function endTuition(dataId: string, enrolmentId: string, now: Date = new Date()): Promise<void> {
  if (!(await ready())) return;
  const stopped = await withRetry(() => query<{ id: string }>(`UPDATE class_tuition SET status = 'off', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'on' RETURNING id`, [dataId, enrolmentId]));
  if (stopped.length === 0) return;
  const e = await enrolmentFor(dataId, enrolmentId);
  const r = await withdrawTuitionAfter(dataId, enrolmentId, todayIn(e?.timezone, now));
  await tellOwnerPaidAhead(dataId, e?.name ?? "A student", r.paid);
}

/** The enrolment's dates changed: bills for periods after its new last day are taken back. */
export async function tuitionDatesChanged(dataId: string, enrolmentId: string): Promise<void> {
  if (!(await ready())) return;
  const e = await enrolmentFor(dataId, enrolmentId);
  if (!e) return;
  const { to } = bounds(e);
  if (!to) return;
  const r = await withdrawTuitionAfter(dataId, enrolmentId, to);
  await tellOwnerPaidAhead(dataId, e.name, r.paid);
}

/* ---------- the owner's screen ---------- */

export interface TuitionChargeDTO {
  id: string;
  kind: "tuition" | "late_fee";
  description: string;
  due_date: string;
  amount_minor: number;
  currency: string;
  status: string;
  invoice_id: string | null;
  invoice_number: string | null;
  invoice_status: string | null;
}

export interface TuitionView {
  enrolment: { id: string; name: string; active: boolean };
  currency: string;
  settings: (TuitionInput & { on: boolean }) | null;
  charges: TuitionChargeDTO[];
  /** The next bill still to be raised. */
  next: { due_date: string; amount_minor: number } | null;
}

async function nextBill(dataId: string, s: SettingsRow, e: Enrolled, now: Date): Promise<{ due_date: string; amount_minor: number } | null> {
  if (s.status !== "on" || e.status !== "active" || e.series_status !== "active") return null;
  const today = todayIn(e.timezone, now);
  const last = await queryOne<{ d: string | null }>(`SELECT MAX(period_end)::text AS d FROM class_tuition_charges WHERE user_id = $1 AND recurrence_id = $2 AND contact_id = $3 AND kind = 'tuition'`, [dataId, e.recurrence_id, e.contact_id]);
  for (const p of periodsOf(s, e, addDays(today, 100))) {
    if (p.due < today || (last?.d && p.start <= last.d)) continue;
    if (await hasClass(dataId, e, p.start, p.end)) return { due_date: p.due, amount_minor: p.amount_minor };
  }
  return null;
}

async function classCurrency(dataId: string, recurrenceId: string): Promise<string> {
  const t = await queryOne<{ currency: string | null }>(`SELECT t.currency FROM recurrences r JOIN booking_types t ON t.id = r.booking_type_id AND t.user_id = r.user_id WHERE r.user_id = $1 AND r.id = $2`, [dataId, recurrenceId]);
  return (t?.currency ?? (await getWorkspaceCurrency(dataId))).toUpperCase();
}

export async function tuitionView(dataId: string, enrolmentId: string, now: Date = new Date()): Promise<TuitionView> {
  const e = await enrolmentFor(dataId, enrolmentId);
  if (!e) throw new EnrolmentError("not_found", "Enrolment not found", 404);
  if (!(await ready())) throw new EnrolmentError("not_ready", "Automatic billing is not set up on this system yet.", 503);
  const s = await settingsFor(dataId, enrolmentId);
  const rows = await query<ChargeRow & { invoice_number: string | null; invoice_status: string | null }>(
    `SELECT ${C_COLS.split(", ").map((c) => `ch.${c}`).join(", ")}, i.number AS invoice_number, i.status AS invoice_status
       FROM class_tuition_charges ch LEFT JOIN invoices i ON i.id = ch.invoice_id AND i.user_id = ch.user_id
      WHERE ch.user_id = $1 AND ch.recurrence_id = $2 AND ch.contact_id = $3 ORDER BY ch.due_date DESC, ch.id DESC LIMIT 24`,
    [dataId, e.recurrence_id, e.contact_id]
  );
  return {
    enrolment: { id: e.id, name: e.name, active: e.status === "active" },
    currency: s?.currency ?? (await classCurrency(dataId, e.recurrence_id)),
    settings: s
      ? { on: s.status === "on", amount_minor: Number(s.amount_minor), frequency: s.frequency as TuitionFrequency, bill_day: Number(s.bill_day), start_date: s.start_date, late_fee_kind: s.late_fee_kind as LateFeeKind, late_fee_minor: Number(s.late_fee_minor), late_fee_bp: Number(s.late_fee_bp), late_grace_days: Number(s.late_grace_days), auto_send: s.auto_send }
      : null,
    charges: rows.map((r) => ({ id: r.id, kind: r.kind, description: r.description ?? "Tuition", due_date: r.due_date, amount_minor: Number(r.amount_minor), currency: r.currency, status: r.status, invoice_id: r.invoice_id, invoice_number: r.invoice_number, invoice_status: r.invoice_status })),
    next: s ? await nextBill(dataId, s, e, now) : null,
  };
}

/** Switch automatic billing on (or change it) and raise whatever is due now. */
export async function saveTuition(dataId: string, enrolmentId: string, input: TuitionInput, now: Date = new Date()): Promise<TuitionView> {
  const e = await enrolmentFor(dataId, enrolmentId);
  if (!e || !e.contact_id) throw new EnrolmentError("not_found", "Enrolment not found", 404);
  if (e.status !== "active") throw new EnrolmentError("ended", "This enrolment has ended, so there is nothing to bill.", 409);
  if (!(await ready())) throw new EnrolmentError("not_ready", "Automatic billing is not set up on this system yet.", 503);
  if (!parseYmd(input.start_date)) throw new EnrolmentError("invalid_date", "That is not a date");
  if (input.late_fee_kind === "fixed" && input.late_fee_minor <= 0) throw new EnrolmentError("invalid", "Enter the late fee.");
  if (input.late_fee_kind === "percent" && input.late_fee_bp <= 0) throw new EnrolmentError("invalid", "Enter the late fee.");
  const before = await settingsFor(dataId, enrolmentId);
  const keepsStart = before?.status === "on" && before.start_date === input.start_date;
  if (!keepsStart && input.start_date < addDays(todayIn(e.timezone, now), -TUITION_MAX_BACKDATE_DAYS)) throw new EnrolmentError("invalid_date", "Billing can start at most two months back.", 422);
  const currency = before?.currency ?? (await classCurrency(dataId, e.recurrence_id));
  await withRetry(() =>
    query(
      `INSERT INTO class_tuition (id, user_id, recurrence_id, contact_id, amount_minor, currency, frequency, bill_day, start_date, late_fee_kind, late_fee_minor, late_fee_bp, late_grace_days, auto_send, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'on')
       ON CONFLICT (id) DO UPDATE SET amount_minor = $5, frequency = $7, bill_day = $8, start_date = $9, late_fee_kind = $10, late_fee_minor = $11, late_fee_bp = $12, late_grace_days = $13, auto_send = $14, status = 'on', updated_at = NOW()
       WHERE class_tuition.user_id = $2`,
      [e.id, dataId, e.recurrence_id, e.contact_id, input.amount_minor, currency, input.frequency, input.bill_day, input.start_date, input.late_fee_kind, input.late_fee_minor, input.late_fee_bp, input.late_grace_days, input.auto_send]
    )
  );
  // Bills planned at the old price or dates, not invoiced yet, are planned again.
  await query(`DELETE FROM class_tuition_charges WHERE user_id = $1 AND enrolment_id = $2 AND kind = 'tuition' AND status = 'scheduled' AND invoice_id IS NULL`, [dataId, e.id]);
  await planTuition(dataId, e.id, now);
  await invoiceDue(dataId, e.id).catch((err) => console.error("[tuition] first bill not raised yet:", err instanceof Error ? err.message : err));
  void emitEvent(dataId, { type: "class.tuition_on", entity: "class_enrolment", entityId: e.id, data: { recurrenceId: e.recurrence_id, contactId: e.contact_id, amount_minor: input.amount_minor, currency, frequency: input.frequency } }).catch(() => undefined);
  return tuitionView(dataId, e.id, now);
}

/** Switch automatic billing off. Invoices already raised stay owed; planned ones are dropped. */
export async function stopTuition(dataId: string, enrolmentId: string, now: Date = new Date()): Promise<TuitionView> {
  if (await ready()) {
    await withRetry(() => query(`UPDATE class_tuition SET status = 'off', updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, enrolmentId]));
    await query(`DELETE FROM class_tuition_charges WHERE user_id = $1 AND enrolment_id = $2 AND kind = 'tuition' AND status = 'scheduled' AND invoice_id IS NULL`, [dataId, enrolmentId]);
  }
  return tuitionView(dataId, enrolmentId, now);
}

/* ---------- the customer's side ---------- */

export interface PortalClassFee {
  id: string;
  class_name: string;
  amount_minor: number;
  currency: string;
  frequency: TuitionFrequency;
  next_due: string | null;
}

export async function portalClassFees(dataId: string, contactId: string, now: Date = new Date()): Promise<PortalClassFee[]> {
  if (!(await ready())) return [];
  const rows = await query<SettingsRow>(`SELECT ${S_COLS} FROM class_tuition WHERE user_id = $1 AND contact_id = $2 AND status = 'on' LIMIT 20`, [dataId, contactId]);
  const out: PortalClassFee[] = [];
  for (const s of rows) {
    const e = await enrolmentFor(dataId, s.id);
    if (!e || e.status !== "active" || e.series_status !== "active") continue;
    const next = await nextBill(dataId, s, e, now);
    out.push({ id: s.id, class_name: e.class_name ?? "Class", amount_minor: Number(s.amount_minor), currency: s.currency, frequency: s.frequency as TuitionFrequency, next_due: next?.due_date ?? null });
  }
  return out;
}

/* ---------- cron ---------- */

/** One late fee per unpaid tuition bill, by the enrolment's rule. */
export async function applyTuitionLateFees(now: Date = new Date(), limit = 200): Promise<number> {
  if (!(await ready())) return 0;
  const today = now.toISOString().slice(0, 10);
  const rows = await query<ChargeRow & { total: string; paid: string; credited: string; late_fee_kind: string; late_fee_minor: string; late_fee_bp: number; late_grace_days: number; timezone: string }>(
    `SELECT ${C_COLS.split(", ").map((c) => `ch.${c}`).join(", ")}, i.total_minor AS total, i.paid_minor AS paid, ${creditedSql("i")} AS credited, s.late_fee_kind, s.late_fee_minor, s.late_fee_bp, s.late_grace_days, r.timezone
       FROM class_tuition_charges ch JOIN class_tuition s ON s.id = ch.enrolment_id AND s.user_id = ch.user_id JOIN recurrences r ON r.id = ch.recurrence_id AND r.user_id = ch.user_id JOIN invoices i ON i.id = ch.invoice_id AND i.user_id = ch.user_id
      WHERE ch.status = 'invoiced' AND ch.kind = 'tuition' AND ch.late_fee_checked_at IS NULL AND ((s.late_fee_kind = 'fixed' AND s.late_fee_minor > 0) OR (s.late_fee_kind = 'percent' AND s.late_fee_bp > 0)) AND ch.due_date < $1::date - s.late_grace_days AND i.status IN ('sent', 'partially_paid', 'overdue')
      ORDER BY ch.updated_at ASC, ch.id ASC LIMIT $2`,
    [addDays(today, 1), limit]
  );
  let added = 0;
  const checked = (id: string, userId: string) => query(`UPDATE class_tuition_charges SET late_fee_checked_at = NOW() WHERE id = $1 AND user_id = $2`, [id, userId]);
  for (const r of rows) {
    const local = todayIn(r.timezone, now);
    const fee = lateFee({ kind: r.late_fee_kind as LateFeeKind, fixed_minor: Number(r.late_fee_minor), percent_bp: Number(r.late_fee_bp), grace_days: Number(r.late_grace_days) }, r.due_date, Number(r.total) - Number(r.credited) - Number(r.paid), local);
    if (fee <= 0) {
      if (local > addDays(r.due_date, Number(r.late_grace_days))) await checked(r.id, r.user_id);
      continue;
    }
    try {
      const id = hashed(["late_fee", r.id]);
      await query(
        `INSERT INTO class_tuition_charges (id, user_id, enrolment_id, recurrence_id, contact_id, kind, period_key, due_date, description, amount_minor, currency, status)
         VALUES ($1,$2,$3,$4,$5,'late_fee',$6,$7,$8,$9,$10,'scheduled') ON CONFLICT (id) DO NOTHING`,
        [id, r.user_id, r.enrolment_id, r.recurrence_id, r.contact_id, r.period_key, local, `Late fee, tuition due ${r.due_date}`, fee, r.currency]
      );
      await invoiceTuitionCharge(r.user_id, id);
      await checked(r.id, r.user_id);
      added += 1;
    } catch (err) {
      console.error(`[tuition] late fee for ${r.id} failed:`, err instanceof Error ? err.message : err);
      await query(`UPDATE class_tuition_charges SET updated_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, r.user_id]).catch(() => undefined);
    }
  }
  return added;
}

/** Cron hook: plan and invoice tuition that falls due inside the lead time, then late fees. Bounded per tick. */
export async function runTuition(now: Date = new Date(), limit = 200): Promise<{ planned: number; invoiced: number; late_fees: number }> {
  const out = { planned: 0, invoiced: 0, late_fees: 0 };
  if (!(await ready())) return out;
  const rows = await query<{ id: string; user_id: string; enrolment_status: string | null }>(
    `SELECT s.id, s.user_id, e.status AS enrolment_status FROM class_tuition s LEFT JOIN class_enrolments e ON e.id = s.id AND e.user_id = s.user_id
      WHERE s.status = 'on' ORDER BY s.updated_at ASC, s.id ASC LIMIT $1`,
    [Math.min(Math.max(limit, 1), 1000)]
  );
  for (const r of rows) {
    try {
      // Ended some other way (a deleted customer, a step that failed at the time): stop it here.
      if (r.enrolment_status !== "active") await endTuition(r.user_id, r.id, now);
      else out.planned += await planTuition(r.user_id, r.id, now);
    } catch (err) {
      console.error(`[tuition] plan for ${r.id} failed:`, err instanceof Error ? err.message : err);
    }
    // Oldest-touched first: the next run starts with the ones this run did not reach.
    await query(`UPDATE class_tuition SET updated_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, r.user_id]).catch(() => undefined);
  }
  const due = await query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM class_tuition_charges WHERE status = 'scheduled' OR (status = 'invoicing' AND updated_at < NOW() - INTERVAL '10 minutes') ORDER BY updated_at ASC, due_date ASC, id ASC LIMIT $1`,
    [limit]
  );
  for (const c of due) {
    try {
      if (await invoiceTuitionCharge(c.user_id, c.id)) out.invoiced += 1;
    } catch (err) {
      console.error(`[tuition] invoice for ${c.id} failed:`, err instanceof Error ? err.message : err);
      await query(`UPDATE class_tuition_charges SET updated_at = NOW() WHERE id = $1 AND user_id = $2`, [c.id, c.user_id]).catch(() => undefined);
    }
  }
  out.late_fees = await applyTuitionLateFees(now, limit);
  return out;
}
