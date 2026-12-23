import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { generateDocument, sendContract, submitContract, syncSignature } from "@/lib/contracts/lifecycle";
import { createContract, requireContract } from "@/lib/contracts/store";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import { formatMoney } from "@/lib/money/items";
import { recordConsent } from "@/lib/privacy/consent";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { ensureLeaseDeposit, moveDeposit } from "./deposits";
import { notFound, PropertyError } from "./errors";
import { assertUnitFree, claimUnit } from "./occupancy";
import { addDays, APPLICATION_CONSENT_TEXT, daysBetween, ymd, type ApplicationDecision, type ApplicationStatus, type LateFeeKind, type LeaseActionInput, type LeaseInput, type LeaseStatus, type PublicApplication } from "./pure";
import { creditRentAfterEnd, generateRentCharges, setRentBilling } from "./rent";
import { assertContact, intakeContact, iso, isoOrNull, matchOrCreateContact, requireUnit, setClause, type Ts, type UnitDTO } from "./store";

/** Leasing: enquiries and applications (always decided by a person), leases, e-sign, notice and renewal. */

/* ─── applications ──────────────────────────────────────────────────────── */

export interface ApplicationDTO {
  id: string;
  unit_id: string;
  unit_name: string;
  property_name: string;
  kind: string;
  status: ApplicationStatus;
  contact_id: string | null;
  full_name: string;
  email: string;
  phone: string | null;
  message: string | null;
  move_in_date: string | null;
  household_size: number | null;
  employment: string | null;
  income_minor: number | null;
  consent_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  lease_id: string | null;
  files: number;
  created_at: string;
}
interface AppRow extends Omit<ApplicationDTO, "income_minor" | "household_size" | "consent_at" | "decided_at" | "created_at" | "files" | "status"> {
  status: string; income_minor: string | null; household_size: number | null; consent_at: Ts | null; decided_at: Ts | null; created_at: Ts; files: string;
}
const A_SELECT = `SELECT a.id, a.unit_id, u.name AS unit_name, p.name AS property_name, a.kind, a.status, a.contact_id, a.full_name, a.email, a.phone, a.message, a.move_in_date::text AS move_in_date, a.household_size, a.employment, a.income_minor,
  a.consent_at, a.decided_by, a.decided_at, a.decision_reason, a.lease_id, a.created_at,
  (SELECT COUNT(*) FROM attachments f WHERE f.user_id = a.user_id AND f.entity_kind = 'property_application' AND f.entity_id = a.id AND f.deleted_at IS NULL) AS files
  FROM prop_applications a JOIN prop_units u ON u.id = a.unit_id AND u.user_id = a.user_id JOIN prop_properties p ON p.id = u.property_id AND p.user_id = u.user_id`;

function toApplication(r: AppRow): ApplicationDTO {
  return { ...r, status: r.status as ApplicationStatus, income_minor: r.income_minor === null ? null : Number(r.income_minor), household_size: r.household_size === null ? null : Number(r.household_size), consent_at: isoOrNull(r.consent_at), decided_at: isoOrNull(r.decided_at), created_at: iso(r.created_at), files: Number(r.files) };
}

export async function listApplications(dataId: string, opts: { status?: string | null; unitId?: string | null; limit?: number } = {}): Promise<ApplicationDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${A_SELECT} WHERE a.user_id = $1`;
  if (opts.status) { params.push(opts.status); sql += ` AND a.status = $${params.length}`; }
  if (opts.unitId) { params.push(opts.unitId); sql += ` AND a.unit_id = $${params.length}`; }
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return (await query<AppRow>(`${sql} ORDER BY a.created_at DESC, a.id DESC LIMIT $${params.length}`, params)).map(toApplication);
}

export async function getApplication(dataId: string, id: string): Promise<ApplicationDTO | null> {
  const r = await queryOne<AppRow>(`${A_SELECT} WHERE a.user_id = $1 AND a.id = $2`, [dataId, id]);
  return r ? toApplication(r) : null;
}

/** Public enquiry / application for a listed unit. Nothing scores or rejects it: it waits for a person. */
export async function submitApplication(dataId: string, unit: UnitDTO, input: z.infer<typeof PublicApplication>, evidence: { ip: string | null; ua: string | null }): Promise<{ id: string; contactId: string }> {
  const contact = await intakeContact(dataId, { name: input.full_name, email: input.email, phone: input.phone ?? null, tag: "lettings" });
  const contactId = contact.id;
  const id = randomUUID();
  await query(
    `INSERT INTO prop_applications (id, user_id, unit_id, kind, status, contact_id, full_name, email, phone, message, move_in_date, household_size, employment, income_minor, consent_text, consent_at) VALUES ($1,$2,$3,$4,'new',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())`,
    [id, dataId, unit.id, input.kind, contactId, input.full_name, input.email, input.phone ?? null, input.message ?? null, input.move_in_date ?? null, input.household_size ?? null, input.employment ?? null, input.income_minor ?? null, APPLICATION_CONSENT_TEXT]
  );
  // The agreement is kept on the application. It reaches the contact only when this form created it: anyone can type someone else's address.
  if (contact.created) await recordConsent(dataId, { kind: "contact", id: contactId }, "transactional", "granted", "form", { ...evidence, text: APPLICATION_CONSENT_TEXT }).catch((err) => console.error("[property] consent record failed:", err));
  void emitEvent(dataId, { type: "property.application_received", entity: "prop_application", entityId: id, data: { kind: input.kind, unit_id: unit.id, unit: unit.name, contact_id: contactId } });
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, input.kind === "application" ? "New rental application" : "New rental enquiry", `${input.full_name} · ${unit.property_name}, ${unit.name}`]).catch(() => undefined);
  return { id, contactId };
}

/** Staff decision. `actor` is always a signed-in person; a decline needs a written reason. */
export async function decideApplication(dataId: string, id: string, input: z.infer<typeof ApplicationDecision>, actor: string): Promise<ApplicationDTO> {
  const rows = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE prop_applications SET status = $3, decision_reason = COALESCE($4, decision_reason), decided_by = $5, decided_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'converted' RETURNING id`,
      [id, dataId, input.status, input.reason ?? null, actor]
    )
  );
  const app = await getApplication(dataId, id);
  if (!app) throw notFound("Application");
  if (rows.length === 0) throw new PropertyError("conflict", "This application already became a lease", 409);
  return app;
}

/* ─── leases ────────────────────────────────────────────────────────────── */

export interface LeaseDTO {
  id: string;
  number: string;
  property_id: string;
  property_name: string;
  unit_id: string;
  unit_name: string;
  contact_id: string;
  tenant_name: string | null;
  tenant_email: string | null;
  application_id: string | null;
  status: LeaseStatus;
  start_date: string;
  end_date: string | null;
  frequency: "weekly" | "monthly";
  rent_day: number;
  rent_minor: number;
  deposit_minor: number;
  currency: string;
  late_fee_kind: LateFeeKind;
  late_fee_minor: number;
  late_fee_bp: number;
  late_grace_days: number;
  notice_days: number;
  notice_by: string | null;
  notice_given_on: string | null;
  auto_send: boolean;
  /** Rent invoices are raised automatically each period. */
  auto_bill: boolean;
  contract_id: string | null;
  renewed_from_id: string | null;
  notes: string | null;
  activated_at: string | null;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}
type LeaseRow = Omit<LeaseDTO, "rent_minor" | "deposit_minor" | "late_fee_minor" | "activated_at" | "ended_at" | "created_at" | "updated_at" | "status" | "frequency" | "late_fee_kind"> & {
  status: string; frequency: string; late_fee_kind: string; rent_minor: string; deposit_minor: string; late_fee_minor: string; activated_at: Ts | null; ended_at: Ts | null; created_at: Ts; updated_at: Ts;
};
const L_SELECT = `SELECT l.id, l.number, l.property_id, p.name AS property_name, l.unit_id, u.name AS unit_name, l.contact_id, c.full_name AS tenant_name, c.email AS tenant_email, l.application_id, l.status, l.start_date::text AS start_date,
  l.end_date::text AS end_date, l.frequency, l.rent_day, l.rent_minor, l.deposit_minor, l.currency, l.late_fee_kind, l.late_fee_minor, l.late_fee_bp, l.late_grace_days, l.notice_days, l.notice_by, l.notice_given_on::text AS notice_given_on,
  l.auto_send, l.auto_bill, l.contract_id, l.renewed_from_id, l.notes, l.activated_at, l.ended_at, l.created_at, l.updated_at
  FROM prop_leases l JOIN prop_units u ON u.id = l.unit_id AND u.user_id = l.user_id JOIN prop_properties p ON p.id = l.property_id AND p.user_id = l.user_id LEFT JOIN crm_contacts c ON c.id = l.contact_id AND c.user_id = l.user_id`;

function toLease(r: LeaseRow): LeaseDTO {
  return {
    ...r, auto_bill: r.auto_bill !== false, status: r.status as LeaseStatus, frequency: r.frequency === "weekly" ? "weekly" : "monthly", late_fee_kind: r.late_fee_kind as LateFeeKind, rent_minor: Number(r.rent_minor), deposit_minor: Number(r.deposit_minor), late_fee_minor: Number(r.late_fee_minor),
    activated_at: isoOrNull(r.activated_at), ended_at: isoOrNull(r.ended_at), created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}

export async function listLeases(dataId: string, opts: { status?: string | null; unitId?: string | null; contactId?: string | null; cursor?: Cursor | null; limit?: number } = {}): Promise<LeaseDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${L_SELECT} WHERE l.user_id = $1`;
  if (opts.status) { params.push(opts.status); sql += ` AND l.status = $${params.length}`; }
  if (opts.unitId) { params.push(opts.unitId); sql += ` AND l.unit_id = $${params.length}`; }
  if (opts.contactId) { params.push(opts.contactId); sql += ` AND l.contact_id = $${params.length}`; }
  sql += keysetClause(opts.cursor ?? null, params, { alias: "l." });
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return (await query<LeaseRow>(`${sql} ORDER BY ${keysetOrder("l.")} LIMIT $${params.length}`, params)).map(toLease);
}
export async function getLease(dataId: string, id: string): Promise<LeaseDTO | null> {
  const r = await queryOne<LeaseRow>(`${L_SELECT} WHERE l.user_id = $1 AND l.id = $2`, [dataId, id]);
  return r ? toLease(r) : null;
}
export async function requireLease(dataId: string, id: string): Promise<LeaseDTO> {
  const l = await getLease(dataId, id);
  if (!l) throw notFound("Lease");
  return l;
}

export async function createLease(dataId: string, input: z.infer<typeof LeaseInput>, actor: string | null, extra: { renewedFromId?: string } = {}): Promise<LeaseDTO> {
  const unit = await requireUnit(dataId, input.unit_id);
  let contactId = input.contact_id ?? null;
  if (input.application_id) {
    const app = await getApplication(dataId, input.application_id);
    if (!app || app.unit_id !== unit.id) throw notFound("Application");
    if (app.status !== "approved" && app.status !== "offered") throw new PropertyError("not_approved", "Approve the application first", 409);
    contactId = app.contact_id ?? (await matchOrCreateContact(dataId, { name: app.full_name, email: app.email, phone: app.phone, tag: "lettings" }));
  }
  if (!contactId) throw notFound("Contact");
  await assertContact(dataId, contactId);
  const rent = input.rent_minor ?? unit.rent_minor;
  if (rent <= 0) throw new PropertyError("rent_required", "Set the rent");
  const id = randomUUID();
  const number = await nextDocNumber(dataId, "lease");
  if (input.application_id) {
    // One lease per application: two people converting it at once cannot both win.
    const claimed = await withRetry(() => query(`UPDATE prop_applications SET status = 'converted', lease_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND lease_id IS NULL RETURNING id`, [input.application_id, dataId, id]));
    if (claimed.length === 0) throw new PropertyError("conflict", "This application already became a lease", 409);
  }
  try {
    await query(
      `INSERT INTO prop_leases (id, user_id, number, property_id, unit_id, contact_id, application_id, status, start_date, end_date, frequency, rent_day, rent_minor, deposit_minor, currency, late_fee_kind, late_fee_minor, late_fee_bp, late_grace_days, notice_days, auto_send, renewed_from_id, notes, created_by, auto_bill)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
      [
        id, dataId, number, unit.property_id, unit.id, contactId, input.application_id ?? null, input.start_date, input.end_date ?? null, input.frequency ?? "monthly", input.rent_day ?? Math.min(Number(input.start_date.slice(8)), 28), rent,
        input.deposit_minor ?? unit.deposit_minor, unit.currency, input.late_fee_kind ?? "none", input.late_fee_minor ?? 0, input.late_fee_bp ?? 0, input.late_grace_days ?? 5, input.notice_days ?? 30, input.auto_send ?? true, extra.renewedFromId ?? null, input.notes ?? null, actor, input.auto_bill ?? true,
      ]
    );
  } catch (err) {
    if (input.application_id) await query(`UPDATE prop_applications SET status = 'approved', lease_id = NULL WHERE id = $1 AND user_id = $2 AND lease_id = $3`, [input.application_id, dataId, id]).catch(() => undefined);
    throw err;
  }
  return requireLease(dataId, id);
}

/** Move a lease between statuses; when it starts to occupy the unit the dates are checked under the unit's claim. */
async function moveLease(dataId: string, lease: LeaseDTO, from: readonly LeaseStatus[], to: LeaseStatus, extra: Record<string, unknown> = {}, occupy = false): Promise<void> {
  let moved = false;
  await withRetry(() =>
    transaction(async (c) => {
      moved = false;
      if (occupy) {
        await claimUnit(c, dataId, lease.unit_id);
        await assertUnitFree(c, dataId, lease.unit_id, { from: lease.start_date, to: lease.end_date ? addDays(lease.end_date, 1) : null, excludeLeaseId: lease.id });
      }
      const set = setClause(extra, 5);
      const r = await c.query(`UPDATE prop_leases SET status = $3, ${set.sql ? `${set.sql}, ` : ""}updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = ANY($4::text[]) RETURNING id`, [lease.id, dataId, to, [...from], ...set.params]);
      moved = (r.rowCount ?? 0) > 0;
    })
  );
  if (!moved) throw new PropertyError("conflict", `A ${lease.status.replace(/_/g, " ")} lease cannot do that`, 409);
}

function leaseMerge(l: LeaseDTO, unit: UnitDTO): Record<string, string> {
  return {
    "lease.number": l.number, "lease.unit": unit.name, "lease.property": unit.property_name, "lease.start_date": l.start_date, "lease.end_date": l.end_date ?? "", "lease.rent": formatMoney(l.rent_minor, l.currency),
    "lease.frequency": l.frequency, "lease.rent_day": String(l.rent_day), "lease.deposit": formatMoney(l.deposit_minor, l.currency), "lease.notice_days": String(l.notice_days),
  };
}

async function sendLeaseContract(dataId: string, lease: LeaseDTO, templateId: string, message: string | null, actor: string): Promise<LeaseDTO> {
  const unit = await requireUnit(dataId, lease.unit_id);
  await moveLease(dataId, lease, ["draft"], "out_for_signature", {}, true);
  try {
    let contractId = lease.contract_id;
    const prior = contractId ? await requireContract(dataId, contractId).catch(() => null) : null;
    if (!prior || prior.status !== "draft") {
      const c = await createContract(
        dataId,
        {
          title: `Lease ${lease.number}: ${unit.property_name}, ${unit.name}`.slice(0, 200), counterparty_kind: "customer", counterparty_id: lease.contact_id, contract_type: "lease", value_minor: lease.rent_minor, currency: lease.currency, start_date: lease.start_date,
          end_date: lease.end_date, notice_period_days: lease.notice_days,
        },
        actor
      );
      contractId = c.id;
      await query(`UPDATE prop_leases SET contract_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [lease.id, dataId, contractId]);
    }
    if (!contractId) throw notFound("Contract");
    await generateDocument(dataId, contractId, templateId, { merge_data: leaseMerge(lease, unit) }, actor);
    const submitted = await submitContract(dataId, contractId, actor);
    // When an approval rule matches, the contract goes out from the contracts page once approved.
    if (submitted.auto_approved) await sendContract(dataId, contractId, { message }, actor);
  } catch (err) {
    await query(`UPDATE prop_leases SET status = 'draft', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'out_for_signature'`, [lease.id, dataId]).catch(() => undefined);
    throw err;
  }
  return requireLease(dataId, lease.id);
}

/** Pull the e-sign outcome. Signed → signed (and active once the start date arrives); declined or expired → draft. */
export async function syncLease(dataId: string, id: string, now: Date = new Date()): Promise<LeaseDTO> {
  const lease = await requireLease(dataId, id);
  if (lease.status === "out_for_signature" && lease.contract_id) {
    const c = await syncSignature(dataId, lease.contract_id, now).catch(() => null);
    if (c && ["signed", "active", "renewed"].includes(c.status)) await markSigned(dataId, lease, null);
    else if (c && c.status === "draft") await query(`UPDATE prop_leases SET status = 'draft', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'out_for_signature'`, [id, dataId]);
  }
  const fresh = await requireLease(dataId, id);
  if (fresh.status === "signed" && fresh.start_date <= ymd(now)) return activateLease(dataId, fresh);
  return fresh;
}

async function markSigned(dataId: string, lease: LeaseDTO, note: string | null): Promise<void> {
  await moveLease(dataId, lease, ["draft", "out_for_signature"], "signed", note ? { notes: [lease.notes, note].filter(Boolean).join("\n").slice(0, 5000) } : {}, true);
  void emitEvent(dataId, { type: "lease.signed", entity: "prop_lease", entityId: lease.id, data: { number: lease.number, unit_id: lease.unit_id, contact_id: lease.contact_id, start_date: lease.start_date, end_date: lease.end_date } });
}

export async function activateLease(dataId: string, lease: LeaseDTO): Promise<LeaseDTO> {
  await moveLease(dataId, lease, ["signed"], "active", { activated_at: new Date().toISOString() }, true);
  await query(`UPDATE prop_units SET listed = FALSE, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [lease.unit_id, dataId]);
  if (lease.renewed_from_id) await moveDeposit(dataId, lease.renewed_from_id, lease.id);
  await ensureLeaseDeposit(dataId, lease.id);
  await generateRentCharges(dataId, lease.id);
  return requireLease(dataId, lease.id);
}

export async function runLeaseAction(dataId: string, id: string, input: LeaseActionInput, actor: string): Promise<LeaseDTO> {
  const lease = await requireLease(dataId, id);
  switch (input.action) {
    case "send_contract":
      if (lease.status !== "draft") throw new PropertyError("conflict", "Only a draft lease can be sent", 409);
      return sendLeaseContract(dataId, lease, input.template_id, input.message ?? null, actor);
    case "sync":
      return syncLease(dataId, id);
    case "billing":
      if (["ended", "cancelled"].includes(lease.status)) throw new PropertyError("conflict", "This lease is over, so there is nothing to bill", 409);
      await setRentBilling(dataId, id, input.on);
      return requireLease(dataId, id);
    case "mark_signed":
      await markSigned(dataId, lease, `Signed outside KernelHub: ${input.note}`);
      return syncLease(dataId, id);
    case "activate":
      if (lease.status !== "signed") throw new PropertyError("conflict", "The lease has to be signed first", 409);
      return activateLease(dataId, lease);
    case "request_deposit":
      await ensureLeaseDeposit(dataId, id);
      return requireLease(dataId, id);
    case "cancel":
      await moveLease(dataId, lease, ["draft", "out_for_signature", "signed"], "cancelled");
      await query(`UPDATE prop_applications SET status = 'approved', lease_id = NULL, updated_at = NOW() WHERE user_id = $1 AND lease_id = $2`, [dataId, id]);
      return requireLease(dataId, id);
    case "give_notice": {
      if (input.end_date < input.given_on) throw new PropertyError("invalid", "The last day must be on or after the notice date");
      if (lease.end_date && input.end_date > lease.end_date) throw new PropertyError("invalid", `The lease already ends on ${lease.end_date}`);
      const earliest = addDays(input.given_on, lease.notice_days);
      if (input.end_date < earliest) throw new PropertyError("notice_too_short", `The notice period is ${lease.notice_days} days, so the last day cannot be before ${earliest}`, 409, { earliest });
      await moveLease(dataId, lease, ["active", "notice"], "notice", { notice_by: input.by, notice_given_on: input.given_on, end_date: input.end_date });
      // Rent not billed yet is planned again for the shorter term; rent already billed past the last day is credited.
      await generateRentCharges(dataId, id);
      await creditRentAfterEnd(dataId, id);
      return requireLease(dataId, id);
    }
    case "renew": {
      if (!["active", "notice"].includes(lease.status) || !lease.end_date) throw new PropertyError("conflict", "Only a running lease with an end date can be renewed", 409);
      if (input.end_date <= lease.end_date) throw new PropertyError("invalid", "The new end date must be after the current one");
      const open = await queryOne<{ id: string }>(`SELECT id FROM prop_leases WHERE user_id = $1 AND renewed_from_id = $2 AND status <> 'cancelled' LIMIT 1`, [dataId, id]);
      if (open) throw new PropertyError("conflict", "A renewal already exists", 409, { lease_id: open.id });
      return createLease(
        dataId,
        {
          unit_id: lease.unit_id, contact_id: lease.contact_id, start_date: addDays(lease.end_date, 1), end_date: input.end_date, frequency: lease.frequency, rent_day: lease.rent_day, rent_minor: input.rent_minor ?? lease.rent_minor, deposit_minor: lease.deposit_minor,
          late_fee_kind: lease.late_fee_kind, late_fee_minor: lease.late_fee_minor, late_fee_bp: lease.late_fee_bp, late_grace_days: lease.late_grace_days, notice_days: lease.notice_days, auto_send: lease.auto_send, auto_bill: lease.auto_bill,
        },
        actor,
        { renewedFromId: lease.id }
      );
    }
    case "end":
      if (input.ended_on < lease.start_date) throw new PropertyError("invalid", "The end date is before the lease started");
      await moveLease(dataId, lease, ["active", "notice"], "ended", { end_date: input.ended_on, ended_at: new Date().toISOString() });
      await afterLeaseEnded(dataId, lease, input.ended_on);
      return requireLease(dataId, id);
  }
}

async function afterLeaseEnded(dataId: string, lease: LeaseDTO, endedOn: string): Promise<void> {
  // Rent that has not been invoiced yet and starts after the last day is not owed.
  await query(`UPDATE prop_charges SET status = 'void', updated_at = NOW() WHERE user_id = $1 AND lease_id = $2 AND kind = 'rent' AND status = 'scheduled' AND period_start > $3::date`, [dataId, lease.id, endedOn]);
  void emitEvent(dataId, { type: "lease.ended", entity: "prop_lease", entityId: lease.id, data: { number: lease.number, unit_id: lease.unit_id, contact_id: lease.contact_id, ended_on: endedOn } });
}

/** Next dates worth knowing: last day to give notice, and the end of the term. */
export function leaseDates(l: Pick<LeaseDTO, "end_date" | "notice_days" | "status">, today: string): { notice_by: string | null; days_to_end: number | null } {
  if (!l.end_date || !["active", "notice", "signed"].includes(l.status)) return { notice_by: null, days_to_end: null };
  return { notice_by: l.status === "notice" ? null : addDays(l.end_date, -l.notice_days), days_to_end: daysBetween(today, l.end_date) };
}

/* ─── sweep ─────────────────────────────────────────────────────────────── */

export async function sweepLeases(now: Date = new Date(), limit = 100): Promise<{ signed: number; ended: number; reminded: number }> {
  const out = { signed: 0, ended: 0, reminded: 0 };
  const today = ymd(now);
  const pending = await query<{ id: string; user_id: string }>(
    `SELECT l.id, l.user_id FROM prop_leases l LEFT JOIN contracts c ON c.id = l.contract_id AND c.user_id = l.user_id LEFT JOIN documents d ON d.id = c.document_id AND d.user_id = c.user_id
      WHERE (l.status = 'signed' AND l.start_date <= $1::date) OR (l.status = 'out_for_signature' AND (c.status IN ('signed', 'active', 'renewed') OR d.status IN ('signed', 'declined', 'void', 'expired'))) ORDER BY l.updated_at ASC LIMIT $2`,
    [today, limit]
  );
  for (const r of pending) {
    try {
      await syncLease(r.user_id, r.id, now);
      out.signed++;
    } catch (err) {
      console.error(`[property] lease ${r.id} sync failed:`, err instanceof Error ? err.message : err);
      // Push it to the back of the queue so one stuck lease cannot hold up the rest.
      await query(`UPDATE prop_leases SET updated_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, r.user_id]).catch(() => undefined);
    }
  }
  const over = await query<{ id: string; user_id: string; end_date: string }>(`SELECT id, user_id, end_date::text AS end_date FROM prop_leases WHERE status IN ('active', 'notice') AND end_date < $1::date ORDER BY end_date ASC LIMIT $2`, [today, limit]);
  for (const r of over) {
    const moved = await withRetry(() => query(`UPDATE prop_leases SET status = 'ended', ended_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('active', 'notice') AND end_date < $3::date RETURNING id`, [r.id, r.user_id, today]));
    if (moved.length === 0) continue;
    const lease = await getLease(r.user_id, r.id);
    if (lease) await afterLeaseEnded(r.user_id, lease, r.end_date);
    out.ended++;
  }
  const due = await query<{ id: string; user_id: string; number: string; end_date: string; unit_id: string; contact_id: string; notice_days: number }>(
    `UPDATE prop_leases SET renewal_reminded_at = NOW() WHERE id IN (SELECT id FROM prop_leases WHERE status = 'active' AND renewal_reminded_at IS NULL AND end_date IS NOT NULL AND end_date - notice_days - 30 <= $1::date ORDER BY end_date ASC LIMIT $2)
      AND renewal_reminded_at IS NULL RETURNING id, user_id, number, end_date::text AS end_date, unit_id, contact_id, notice_days`,
    [today, limit]
  );
  for (const r of due) {
    out.reminded++;
    void emitEvent(r.user_id, { type: "lease.renewal_due", entity: "prop_lease", entityId: r.id, data: { number: r.number, end_date: r.end_date, notice_by: addDays(r.end_date, -Number(r.notice_days)), unit_id: r.unit_id, contact_id: r.contact_id } });
    await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [r.user_id, `Lease ${r.number} ends ${r.end_date}`, `Renew it, or give notice by ${addDays(r.end_date, -Number(r.notice_days))}.`]).catch(() => undefined);
  }
  return out;
}
