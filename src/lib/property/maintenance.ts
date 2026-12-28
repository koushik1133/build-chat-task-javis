import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { createExpense } from "@/lib/finance/expenses";
import { createTicket, addMessage } from "@/lib/helpdesk/tickets";
import { createJob, getJob, scheduleJob } from "@/lib/scheduling/jobs";
import { notFound, PropertyError } from "./errors";
import { ymd, type MaintenanceActionInput, type MaintenanceInput, type MaintenanceStatus, type PortalMaintenance } from "./pure";
import { createCharge } from "./rent";
import { assertStaff, iso, isoOrNull, parseJson, requireProperty, requireUnit, type Ts } from "./store";

/** Maintenance: tenant or staff request → ticket → job for staff or a vendor → cost, billed to the owner, the tenant or the business. */

export interface MaintenanceDTO {
  id: string;
  property_id: string;
  property_name: string;
  unit_id: string | null;
  unit_name: string | null;
  lease_id: string | null;
  contact_id: string | null;
  reporter_name: string | null;
  title: string;
  description: string | null;
  category: string;
  priority: string;
  status: MaintenanceStatus;
  source: string;
  ticket_id: string | null;
  job_id: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  staff_id: string | null;
  staff_name: string | null;
  estimate_minor: number;
  approved_minor: number;
  approval_status: string;
  limit_minor: number;
  cost_minor: number;
  currency: string;
  bill_to: "owner" | "tenant" | "business";
  expense_id: string | null;
  charge_id: string | null;
  completed_at: string | null;
  created_at: string;
}
type Row = Omit<MaintenanceDTO, "estimate_minor" | "approved_minor" | "cost_minor" | "limit_minor" | "completed_at" | "created_at" | "status" | "bill_to"> & { status: string; bill_to: string; estimate_minor: string; approved_minor: string; cost_minor: string; limit_minor: string; completed_at: Ts | null; created_at: Ts };
const SELECT = `SELECT m.id, m.property_id, p.name AS property_name, m.unit_id, u.name AS unit_name, m.lease_id, m.contact_id, c.full_name AS reporter_name, m.title, m.description, m.category, m.priority, m.status, m.source, m.ticket_id, m.job_id, m.supplier_id, s.name AS supplier_name,
  m.staff_id, sp.display_name AS staff_name, m.estimate_minor, m.approved_minor, m.approval_status, p.maintenance_limit_minor AS limit_minor, m.cost_minor, m.currency, m.bill_to, m.expense_id, m.charge_id, m.completed_at, m.created_at
  FROM prop_maintenance m JOIN prop_properties p ON p.id = m.property_id AND p.user_id = m.user_id LEFT JOIN prop_units u ON u.id = m.unit_id AND u.user_id = m.user_id LEFT JOIN crm_contacts c ON c.id = m.contact_id AND c.user_id = m.user_id
  LEFT JOIN suppliers s ON s.id = m.supplier_id AND s.user_id = m.user_id LEFT JOIN staff_profiles sp ON sp.id = m.staff_id AND sp.user_id = m.user_id`;
function toDTO(r: Row): MaintenanceDTO {
  return { ...r, status: r.status as MaintenanceStatus, bill_to: r.bill_to === "tenant" ? "tenant" : r.bill_to === "business" ? "business" : "owner", estimate_minor: Number(r.estimate_minor), approved_minor: Number(r.approved_minor), cost_minor: Number(r.cost_minor), limit_minor: Number(r.limit_minor), completed_at: isoOrNull(r.completed_at), created_at: iso(r.created_at) };
}

export async function listMaintenance(dataId: string, opts: { status?: string | null; contactId?: string | null; propertyId?: string | null; limit?: number } = {}): Promise<MaintenanceDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${SELECT} WHERE m.user_id = $1`;
  if (opts.status === "open") sql += ` AND m.status NOT IN ('done', 'declined', 'cancelled')`;
  else if (opts.status) { params.push(opts.status); sql += ` AND m.status = $${params.length}`; }
  if (opts.contactId) { params.push(opts.contactId); sql += ` AND m.contact_id = $${params.length}`; }
  if (opts.propertyId) { params.push(opts.propertyId); sql += ` AND m.property_id = $${params.length}`; }
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return (await query<Row>(`${sql} ORDER BY m.created_at DESC, m.id DESC LIMIT $${params.length}`, params)).map(toDTO);
}
export async function getMaintenance(dataId: string, id: string): Promise<MaintenanceDTO | null> {
  const r = await queryOne<Row>(`${SELECT} WHERE m.user_id = $1 AND m.id = $2`, [dataId, id]);
  return r ? toDTO(r) : null;
}
async function need(dataId: string, id: string): Promise<MaintenanceDTO> {
  const m = await getMaintenance(dataId, id);
  if (!m) throw notFound("Request");
  return m;
}

async function insert(dataId: string, o: { propertyId: string; unitId: string | null; leaseId: string | null; contactId: string | null; title: string; description: string | null; category: string; priority: string; source: "staff" | "portal"; currency: string; billTo: string; actor: string | null }): Promise<string> {
  const id = randomUUID();
  await query(
    `INSERT INTO prop_maintenance (id, user_id, property_id, unit_id, lease_id, contact_id, title, description, category, priority, status, source, currency, bill_to, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'new',$11,$12,$13,$14)`,
    [id, dataId, o.propertyId, o.unitId, o.leaseId, o.contactId, o.title, o.description, o.category, o.priority, o.source, o.currency, o.billTo, o.actor]
  );
  try {
    const contact = o.contactId ? await queryOne<{ full_name: string; email: string | null }>(`SELECT full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2`, [o.contactId, dataId]) : null;
    const ticket = await createTicket(dataId, {
      subject: `Maintenance: ${o.title}`.slice(0, 300), body: o.description ?? o.title, priority: o.priority === "low" ? "low" : o.priority === "high" ? "high" : o.priority === "urgent" ? "urgent" : "normal", source: o.source === "portal" ? "portal" : "manual",
      contact_id: o.contactId, requester_email: contact?.email ?? null, requester_name: contact?.full_name ?? null, tags: ["maintenance"],
    });
    await query(`UPDATE prop_maintenance SET ticket_id = $3 WHERE id = $1 AND user_id = $2`, [id, dataId, ticket.id]);
  } catch (err) {
    console.error(`[property] ticket for maintenance ${id} failed:`, err instanceof Error ? err.message : err);
  }
  void emitEvent(dataId, { type: "maintenance.requested", entity: "prop_maintenance", entityId: id, data: { title: o.title, property_id: o.propertyId, unit_id: o.unitId, contact_id: o.contactId, priority: o.priority } });
  return id;
}

async function applyEstimate(dataId: string, m: MaintenanceDTO, estimate: number, billTo?: string): Promise<MaintenanceDTO> {
  const needs = m.limit_minor > 0 && estimate > m.limit_minor && estimate > m.approved_minor;
  const rows = await query(
    `UPDATE prop_maintenance SET estimate_minor = $3, bill_to = COALESCE($4, bill_to), approval_status = CASE WHEN $5 THEN 'pending' WHEN approval_status = 'pending' THEN 'not_required' ELSE approval_status END,
        status = CASE WHEN $5 THEN 'awaiting_approval' WHEN status = 'awaiting_approval' THEN 'new' ELSE status END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status NOT IN ('done', 'declined', 'cancelled') RETURNING id`,
    [m.id, dataId, estimate, billTo ?? null, needs]
  );
  if (rows.length === 0) throw new PropertyError("conflict", "This request is closed", 409);
  return need(dataId, m.id);
}

export async function createMaintenance(dataId: string, input: z.infer<typeof MaintenanceInput>, actor: string): Promise<MaintenanceDTO> {
  const p = await requireProperty(dataId, input.property_id);
  if (input.unit_id && (await requireUnit(dataId, input.unit_id)).property_id !== p.id) throw notFound("Unit");
  let contactId: string | null = null;
  if (input.lease_id) {
    const l = await queryOne<{ contact_id: string; unit_id: string; property_id: string }>(`SELECT contact_id, unit_id, property_id FROM prop_leases WHERE user_id = $1 AND id = $2`, [dataId, input.lease_id]);
    if (!l || l.property_id !== p.id || (input.unit_id && l.unit_id !== input.unit_id)) throw notFound("Lease");
    contactId = l.contact_id;
  }
  if (input.bill_to === "tenant" && !input.lease_id) throw new PropertyError("lease_required", "Choose the lease to bill the tenant");
  const id = await insert(dataId, { propertyId: p.id, unitId: input.unit_id ?? null, leaseId: input.lease_id ?? null, contactId, title: input.title, description: input.description ?? null, category: input.category ?? "general", priority: input.priority ?? "normal", source: "staff", currency: p.currency, billTo: input.bill_to ?? "owner", actor });
  const m = await need(dataId, id);
  return input.estimate_minor ? applyEstimate(dataId, m, input.estimate_minor) : m;
}

/** From the tenant portal. The lease must be the caller's own and running. */
export async function createFromPortal(dataId: string, contactId: string, input: z.infer<typeof PortalMaintenance>): Promise<MaintenanceDTO> {
  const l = await queryOne<{ id: string; unit_id: string; property_id: string; currency: string }>(`SELECT id, unit_id, property_id, currency FROM prop_leases WHERE user_id = $1 AND id = $2 AND contact_id = $3 AND status IN ('signed', 'active', 'notice')`, [dataId, input.lease_id, contactId]);
  if (!l) throw notFound("Lease");
  const p = await requireProperty(dataId, l.property_id);
  return need(dataId, await insert(dataId, { propertyId: p.id, unitId: l.unit_id, leaseId: l.id, contactId, title: input.title, description: input.description, category: input.category ?? "general", priority: input.priority ?? "normal", source: "portal", currency: p.currency, billTo: "owner", actor: null }));
}

export interface ActorRights {
  userId: string;
  /** Owners, admins and managers may approve spending above the limit. */
  canApprove: boolean;
}

export async function runMaintenanceAction(dataId: string, id: string, input: MaintenanceActionInput, actor: ActorRights): Promise<MaintenanceDTO> {
  const m = await need(dataId, id);
  if (["done", "declined", "cancelled"].includes(m.status) && input.action !== "complete") throw new PropertyError("conflict", "This request is closed", 409);
  switch (input.action) {
    case "estimate":
      if (input.bill_to === "tenant" && !m.lease_id) throw new PropertyError("lease_required", "This request has no lease to bill");
      return applyEstimate(dataId, m, input.estimate_minor, input.bill_to);
    case "approve": {
      if (!actor.canApprove) throw new PropertyError("forbidden", "Ask an owner, admin or manager to approve this", 403);
      const rows = await withRetry(() => query(`UPDATE prop_maintenance SET approval_status = 'approved', approved_minor = estimate_minor, approval_by = $3, approval_at = NOW(), status = CASE WHEN status = 'awaiting_approval' THEN 'approved' ELSE status END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND approval_status = 'pending' AND estimate_minor = $4 RETURNING id`, [id, dataId, actor.userId, m.estimate_minor]));
      if (rows.length === 0) throw new PropertyError("conflict", "Nothing is waiting for approval, or the estimate changed", 409);
      return need(dataId, id);
    }
    case "decline": {
      if (!actor.canApprove) throw new PropertyError("forbidden", "Ask an owner, admin or manager to decline this", 403);
      await query(`UPDATE prop_maintenance SET approval_status = CASE WHEN approval_status = 'pending' THEN 'rejected' ELSE approval_status END, status = 'declined', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status NOT IN ('done', 'cancelled')`, [id, dataId]);
      if (m.ticket_id) await addMessage(dataId, m.ticket_id, { body: input.reason, author_kind: "agent", author_id: actor.userId, is_internal: true }).catch(() => undefined);
      return need(dataId, id);
    }
    case "assign":
      return assign(dataId, m, input, actor.userId);
    case "complete":
      return complete(dataId, m, input.cost_minor, actor.userId);
    case "cancel":
      await query(`UPDATE prop_maintenance SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'done'`, [id, dataId]);
      return need(dataId, id);
  }
}

async function assign(dataId: string, m: MaintenanceDTO, input: Extract<MaintenanceActionInput, { action: "assign" }>, actor: string): Promise<MaintenanceDTO> {
  if (m.approval_status === "pending") throw new PropertyError("approval_required", "The estimate is above the limit. Get it approved first.", 409);
  if (input.staff_id) await assertStaff(dataId, input.staff_id);
  if (input.supplier_id && !(await queryOne(`SELECT id FROM suppliers WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`, [dataId, input.supplier_id]))) throw notFound("Supplier");
  let jobId = m.job_id;
  if (input.staff_id && !jobId) {
    const p = await requireProperty(dataId, m.property_id);
    const job = await createJob(dataId, {
      title: `${m.title} (${[m.property_name, m.unit_name].filter(Boolean).join(", ")})`.slice(0, 200), description: m.description, contact_id: m.contact_id, ticket_id: m.ticket_id, priority: m.priority === "low" ? "low" : m.priority === "high" ? "high" : m.priority === "urgent" ? "urgent" : "normal",
      site_address: p.address ? parseJson(JSON.stringify(p.address), {}) : null, assigned_staff_ids: [input.staff_id], scheduled_start: input.scheduled_start ?? null, scheduled_end: input.scheduled_end ?? null,
    }, actor);
    const linked = await query(`UPDATE prop_maintenance SET job_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND job_id IS NULL RETURNING id`, [m.id, dataId, job.id]);
    if (linked.length === 0) console.warn(`[property] maintenance ${m.id} already had a job`);
    jobId = job.id;
  } else if (jobId && input.scheduled_start) {
    const j = await getJob(dataId, jobId);
    if (j && !["completed", "cancelled"].includes(j.status)) await scheduleJob(dataId, jobId, { scheduled_start: input.scheduled_start, scheduled_end: input.scheduled_end ?? null, assigned_staff_ids: input.staff_id ? [input.staff_id] : undefined }, actor);
  }
  await query(`UPDATE prop_maintenance SET staff_id = $3, supplier_id = $4, status = 'scheduled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status NOT IN ('done', 'declined', 'cancelled')`, [m.id, dataId, input.staff_id ?? null, input.supplier_id ?? null]);
  return need(dataId, m.id);
}

async function chargeTenant(dataId: string, m: MaintenanceDTO, cost: number): Promise<MaintenanceDTO> {
  const ch = await createCharge(dataId, { leaseId: m.lease_id as string, kind: "maintenance", key: `repair:${m.id}`, description: `Repair: ${m.title}`, amountMinor: cost, dueDate: ymd(new Date()) });
  await query(`UPDATE prop_maintenance SET charge_id = $3 WHERE id = $1 AND user_id = $2`, [m.id, dataId, ch.id]);
  return need(dataId, m.id);
}

/** Close with the real cost. The expense and the tenant's charge are made once, whoever clicks. */
async function complete(dataId: string, m: MaintenanceDTO, cost: number, actor: string): Promise<MaintenanceDTO> {
  if (m.status === "done") {
    // Interrupted after the repair was closed: the tenant's charge (once, by its key) is all that is missing.
    if (m.bill_to === "tenant" && m.lease_id && m.cost_minor > 0 && !m.charge_id) return chargeTenant(dataId, m, m.cost_minor);
    throw new PropertyError("conflict", "This request is already done", 409);
  }
  if (["declined", "cancelled"].includes(m.status)) throw new PropertyError("conflict", "This request is closed", 409);
  if (m.limit_minor > 0 && cost > m.limit_minor && cost > m.approved_minor) {
    await applyEstimate(dataId, m, cost);
    throw new PropertyError("approval_required", "The cost is above the limit and needs approval first", 409, { limit_minor: m.limit_minor, approved_minor: m.approved_minor });
  }
  const claimed = await withRetry(() =>
    query(`UPDATE prop_maintenance SET status = 'done', cost_minor = $3, completed_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status NOT IN ('done', 'declined', 'cancelled') AND approved_minor = $4 AND approval_status <> 'pending' RETURNING id`, [m.id, dataId, cost, m.approved_minor])
  );
  if (claimed.length === 0) throw new PropertyError("conflict", "This request changed. Reload and try again.", 409);
  if (cost > 0) {
    try {
      const e = await createExpense(dataId, { category: "subcontractor", vendor: m.supplier_name, description: `Repair: ${m.title} (${m.property_name})`.slice(0, 2000), amount_minor: cost, currency: m.currency, tax_minor: 0, ref_kind: "property_repair", ref_id: m.id, billable: false }, actor);
      await query(`UPDATE prop_maintenance SET expense_id = $3 WHERE id = $1 AND user_id = $2`, [m.id, dataId, e.id]);
    } catch (err) {
      // Nothing was recorded: reopen so it can be completed again.
      await query(`UPDATE prop_maintenance SET status = 'scheduled', completed_at = NULL, cost_minor = 0, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND expense_id IS NULL`, [m.id, dataId]).catch(() => undefined);
      throw err;
    }
    if (m.bill_to === "tenant" && m.lease_id) await chargeTenant(dataId, m, cost);
  }
  if (m.ticket_id) {
    const { setStatus } = await import("@/lib/helpdesk/tickets");
    await setStatus(dataId, m.ticket_id, "resolved", { actorId: actor }).catch(() => undefined);
  }
  void emitEvent(dataId, { type: "maintenance.completed", entity: "prop_maintenance", entityId: m.id, data: { title: m.title, property_id: m.property_id, cost_minor: cost, currency: m.currency, bill_to: m.bill_to } });
  return need(dataId, m.id);
}
