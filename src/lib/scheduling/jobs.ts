import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { optedOutOf } from "@/lib/notifications/optouts";
import { emailText, renderEmail, renderSms } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { nextDocNumber } from "@/lib/docs/numbering";
import { createInvoice, getInvoice, voidInvoice, type InvoiceDTO } from "@/lib/money/invoices";
import { buildJobBill, defaultLabourTax, getJobBillingSettings, quoteInvoiceForJob } from "@/lib/money/job-invoice";
import { consumeLots, trackingFor } from "@/lib/manufacturing/lots";
import { getProductsByIds } from "@/lib/inventory/products";
import { issueAtLocation } from "@/lib/inventory/stock";
import { findDefaultLocationId } from "@/lib/inventory/locations";
import { createTimeEntry } from "@/lib/finance/time";
import { entityExists, uploadAttachment, listAttachments } from "@/lib/attachments/store";
import { getBranding } from "@/lib/branding";
import { getBooking, getBookingExtras, orgTimezone, upsertBookingContact } from "@/lib/calendar/booking";
import { appointmentCharge, linkBookingDeposits, linkBookingInvoice, linkDepositInvoice } from "@/lib/calendar/booking-invoice";
import { appOrigin, issueShareToken } from "@/lib/share-tokens";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { localMidnightUtc, addDays } from "@/lib/workforce/pure";
import { releaseAllocations, resourceConflicts, setAllocations, staffConflicts, type StaffConflict } from "./availability";
import { renderJobReportPdf } from "./job-report";
import { nearestNeighbourOrder, applyManualOrder } from "./routing";
import {
  JOB_PRIORITIES,
  JOB_STATUSES,
  canTransitionJob,
  checklistFromTemplate,
  etaText,
  formatAddress,
  isSafeSvgPath,
  labourMinutes,
  missingRequiredItems,
  parseAddress,
  parseChecklist,
  parseParts,
  parseSignature,
  parseStringArray,
  type ChecklistItem,
  type JobPart,
  type JobPriority,
  type JobSignature,
  type JobStatus,
  type SiteAddress,
} from "./pure";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";
import { fmtMinorMoney } from "@/lib/money/minor";
import { partialOf } from "@/lib/validation/partial";

/**
 * Field service jobs: create (manually or from a booking / quote / ticket), schedule and assign
 * with conflict checks, move through en route → on site → completed, then consume parts from the
 * van's stock location, log labour as time entries, raise the invoice and file a job report PDF.
 */

export class JobError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400, public readonly detail?: unknown) {
    super(message);
    this.name = "JobError";
  }
}

export interface JobRow {
  id: string;
  user_id: string;
  number: string;
  contact_id: string | null;
  site_address: string | null;
  lat: number | null;
  lng: number | null;
  record_id: string | null;
  project_id: string | null;
  booking_id: string | null;
  quote_id: string | null;
  ticket_id: string | null;
  title: string;
  description: string | null;
  priority: JobPriority;
  status: JobStatus;
  scheduled_start: string | null;
  scheduled_end: string | null;
  assigned_staff_ids: string;
  resource_id: string | null;
  route_order: number | null;
  checklist: string;
  parts: string;
  labour_minutes: number;
  customer_signature: string | null;
  en_route_at: string | null;
  on_site_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  invoice_id: string | null;
  report_attachment_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface JobDTO extends Omit<JobRow, "site_address" | "assigned_staff_ids" | "checklist" | "parts" | "customer_signature" | "user_id"> {
  /** Set by `getJob`: status and number of the linked invoice (`invoice_id` is null when that invoice was voided). */
  invoice_status?: string | null;
  invoice_number?: string | null;
  /** Set by `getJob` when the job's invoice was voided: its number, so the screen can offer to raise a new one. */
  voided_invoice_number?: string | null;
  site_address: SiteAddress | null;
  address_text: string;
  assigned_staff_ids: string[];
  checklist: ChecklistItem[];
  parts: JobPart[];
  customer_signature: JobSignature | null;
}

const COLS =
  "id, user_id, number, contact_id, site_address, lat, lng, record_id, project_id, booking_id, quote_id, ticket_id, title, description, priority, status, scheduled_start, scheduled_end, assigned_staff_ids, resource_id, route_order, checklist, parts, labour_minutes, customer_signature, en_route_at, on_site_at, completed_at, cancelled_at, invoice_id, report_attachment_id, created_by, created_at, updated_at";

const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

export function toJobDTO(r: JobRow): JobDTO {
  const { user_id: _u, ...rest } = r;
  void _u;
  const address = parseAddress(r.site_address);
  return {
    ...rest,
    lat: r.lat == null ? null : Number(r.lat),
    lng: r.lng == null ? null : Number(r.lng),
    labour_minutes: Number(r.labour_minutes ?? 0),
    scheduled_start: iso(r.scheduled_start),
    scheduled_end: iso(r.scheduled_end),
    en_route_at: iso(r.en_route_at),
    on_site_at: iso(r.on_site_at),
    completed_at: iso(r.completed_at),
    cancelled_at: iso(r.cancelled_at),
    created_at: iso(r.created_at) ?? r.created_at,
    updated_at: iso(r.updated_at) ?? r.updated_at,
    site_address: address,
    address_text: formatAddress(address),
    assigned_staff_ids: parseStringArray(r.assigned_staff_ids),
    checklist: parseChecklist(r.checklist),
    parts: parseParts(r.parts),
    customer_signature: parseSignature(r.customer_signature),
  };
}

/* ---------- schemas ---------- */

export const AddressSchema = z
  .object({
    line1: z.string().trim().max(200).nullable().optional(),
    line2: z.string().trim().max(200).nullable().optional(),
    city: z.string().trim().max(120).nullable().optional(),
    state: z.string().trim().max(120).nullable().optional(),
    postal_code: z.string().trim().max(20).nullable().optional(),
    country: z.string().trim().max(60).nullable().optional(),
  })
  .strict();

export const JobInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(5000).nullable().optional(),
    contact_id: z.string().max(100).nullable().optional(),
    site_address: AddressSchema.nullable().optional(),
    lat: z.number().min(-90).max(90).nullable().optional(),
    lng: z.number().min(-180).max(180).nullable().optional(),
    priority: z.enum(JOB_PRIORITIES).optional(),
    record_id: z.string().max(100).nullable().optional(),
    project_id: z.string().max(100).nullable().optional(),
    booking_id: z.string().max(100).nullable().optional(),
    quote_id: z.string().max(100).nullable().optional(),
    ticket_id: z.string().max(100).nullable().optional(),
    checklist_template_id: z.string().max(100).nullable().optional(),
    checklist: z.array(z.object({ label: z.string().trim().min(1).max(300), required: z.boolean().optional() }).strict()).max(100).optional(),
    parts: z.array(z.object({ product_id: z.string().min(1).max(100), qty: z.number().int().min(1).max(100_000) }).strict()).max(100).optional(),
    scheduled_start: z.string().datetime({ offset: true }).nullable().optional(),
    scheduled_end: z.string().datetime({ offset: true }).nullable().optional(),
    assigned_staff_ids: z.array(z.string().min(1).max(100)).max(20).optional(),
    resource_id: z.string().max(100).nullable().optional(),
  })
  .strict();
export type JobInput = z.infer<typeof JobInputSchema>;

export const JobPatchSchema = partialOf(JobInputSchema.omit({ checklist_template_id: true, scheduled_start: true, scheduled_end: true, assigned_staff_ids: true, resource_id: true, parts: true }))
  .extend({ labour_minutes: z.number().int().min(0).max(100_000).optional() })
  .strict();
export type JobPatch = z.infer<typeof JobPatchSchema>;

export const ScheduleSchema = z
  .object({
    scheduled_start: z.string().datetime({ offset: true }).nullable(),
    scheduled_end: z.string().datetime({ offset: true }).nullable().optional(),
    duration_minutes: z.number().int().min(5).max(24 * 60).optional(),
    assigned_staff_ids: z.array(z.string().min(1).max(100)).max(20).optional(),
    resource_id: z.string().max(100).nullable().optional(),
    /** Assign even though somebody is off shift / busy. */
    force: z.boolean().optional(),
  })
  .strict();
export type ScheduleInput = z.infer<typeof ScheduleSchema>;

export const StatusSchema = z
  .object({
    status: z.enum(JOB_STATUSES),
    note: z.string().trim().max(2000).nullable().optional(),
    /** Completion: skip invoice creation (invoice later from the job drawer). */
    skip_invoice: z.boolean().optional(),
    /** Completion: allow even when required checklist items are open. */
    force: z.boolean().optional(),
  })
  .strict();

export const ChecklistPatchSchema = z
  .object({
    item_id: z.string().min(1).max(100),
    done: z.boolean().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    photo_ids: z.array(z.string().min(1).max(100)).max(20).optional(),
  })
  .strict();
export type ChecklistPatch = z.infer<typeof ChecklistPatchSchema>;

export const PartsSchema = z.object({ parts: z.array(z.object({ product_id: z.string().min(1).max(100), qty: z.number().int().min(0).max(100_000) }).strict()).max(100) }).strict();

export const SignatureSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    svg_path: z.string().max(20_000).nullable().optional(),
    /** Keyboard-accessible alternative: typed name + confirmation checkbox. */
    typed_confirm: z.boolean().optional(),
  })
  .strict();
export type SignatureInput = z.infer<typeof SignatureSchema>;

/* ---------- reads ---------- */

export async function getJobRow(dataId: string, id: string): Promise<JobRow | null> {
  return queryOne<JobRow>(`SELECT ${COLS} FROM service_jobs WHERE user_id = $1 AND id = $2`, [dataId, id]);
}

export async function getJob(dataId: string, id: string): Promise<JobDTO | null> {
  const r = await getJobRow(dataId, id);
  if (!r) return null;
  const dto = toJobDTO(r);
  if (r.invoice_id) {
    const inv = await queryOne<{ status: string; number: string }>(`SELECT status, number FROM invoices WHERE user_id = $1 AND id = $2`, [dataId, r.invoice_id]).catch(() => null);
    dto.invoice_status = inv?.status ?? null;
    dto.invoice_number = inv?.number ?? null;
    // A voided invoice is never presented as the job's invoice: the job can raise a new one.
    if (!inv || inv.status === "void") {
      dto.invoice_id = null;
      dto.voided_invoice_number = inv?.number ?? null;
    }
  }
  return dto;
}

async function requireJob(dataId: string, id: string): Promise<JobRow> {
  const r = await getJobRow(dataId, id);
  if (!r) throw new JobError("not_found", "Job not found", 404);
  return r;
}

export interface ListJobsOpts {
  status?: JobStatus | null;
  staffId?: string | null;
  from?: Date | null;
  to?: Date | null;
  q?: string | null;
  cursor?: Cursor | null;
  limit?: number;
}

export async function listJobs(dataId: string, opts: ListJobsOpts = {}): Promise<JobDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM service_jobs WHERE user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND status = $${params.length}`;
  }
  if (opts.from) {
    params.push(opts.from.toISOString());
    sql += ` AND scheduled_start >= $${params.length}`;
  }
  if (opts.to) {
    params.push(opts.to.toISOString());
    sql += ` AND scheduled_start < $${params.length}`;
  }
  if (opts.staffId) {
    params.push(`%"${opts.staffId.replace(/[%_"\\]/g, "")}"%`);
    sql += ` AND assigned_staff_ids LIKE $${params.length}`;
  }
  if (opts.q) {
    params.push(`%${opts.q.replace(/[%_\\]/g, "").slice(0, 100)}%`);
    sql += ` AND (title ILIKE $${params.length} OR number ILIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 500));
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  return (await query<JobRow>(sql, params)).map(toJobDTO);
}

export interface JobEventRow {
  id: string;
  kind: string;
  note: string | null;
  actor: string | null;
  data: string | null;
  created_at: string;
}

export async function listJobEvents(dataId: string, jobId: string): Promise<JobEventRow[]> {
  return query<JobEventRow>(`SELECT id, kind, note, actor, data, created_at FROM service_job_events WHERE user_id = $1 AND job_id = $2 ORDER BY created_at ASC, id ASC LIMIT 500`, [dataId, jobId]);
}

async function logJobEvent(dataId: string, jobId: string, kind: string, note: string | null, actor: string | null, data?: Record<string, unknown>): Promise<void> {
  await query(`INSERT INTO service_job_events (id, user_id, job_id, kind, note, actor, data, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`, [
    randomUUID(), dataId, jobId, kind, note?.slice(0, 2000) ?? null, actor, data ? JSON.stringify(data) : null,
  ]).catch((err) => console.error("[jobs] timeline write failed:", err));
}

/* ---------- create ---------- */

async function assertStaff(dataId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const found = await query<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND active = TRUE AND id = ANY($2::text[])`, [dataId, [...new Set(ids)]]);
  if (found.length !== new Set(ids).size) throw new JobError("invalid", "Unknown or inactive staff member");
}

/** Every linked id must belong to this workspace (ids come from the request body). */
async function assertLinks(dataId: string, input: Pick<JobPatch, "contact_id" | "record_id" | "project_id" | "booking_id" | "quote_id" | "ticket_id">): Promise<void> {
  const checks = [["contact", "Contact", input.contact_id], ["record", "Record", input.record_id], ["project", "Project", input.project_id], ["booking", "Booking", input.booking_id], ["quote", "Quote", input.quote_id], ["ticket", "Ticket", input.ticket_id]] as const;
  for (const [kind, label, id] of checks) {
    if (id && !(await entityExists(dataId, kind, id))) throw new JobError("not_found", `${label} not found`, 404);
  }
}

export async function createJob(dataId: string, input: JobInput, actor: string | null = null): Promise<JobDTO> {
  await assertLinks(dataId, input);
  if (input.parts?.length) {
    const products = await getProductsByIds(dataId, input.parts.map((p) => p.product_id));
    if (input.parts.some((p) => !products.has(p.product_id))) throw new JobError("not_found", "Unknown product", 404);
  }
  let checklist: ChecklistItem[] = checklistFromTemplate(input.checklist ?? []);
  if (input.checklist_template_id) {
    const t = await queryOne<{ items: string }>(`SELECT items FROM job_checklist_templates WHERE user_id = $1 AND id = $2`, [dataId, input.checklist_template_id]);
    if (!t) throw new JobError("not_found", "Checklist template not found", 404);
    checklist = [...checklistFromTemplate(parseTemplateItems(t.items)), ...checklist].map((c, i) => ({ ...c, id: `item-${i + 1}` }));
  }
  const id = randomUUID();
  const number = await nextDocNumber(dataId, "job");
  await query(
    `INSERT INTO service_jobs (id, user_id, number, contact_id, site_address, lat, lng, record_id, project_id, booking_id, quote_id, ticket_id, title, description, priority, status,
       scheduled_start, scheduled_end, assigned_staff_ids, resource_id, checklist, parts, labour_minutes, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'unscheduled', NULL, NULL, '[]', NULL, $16, $17, 0, $18, NOW(), NOW())`,
    [
      id, dataId, number, input.contact_id ?? null, input.site_address ? JSON.stringify(input.site_address) : null, input.lat ?? null, input.lng ?? null,
      input.record_id ?? null, input.project_id ?? null, input.booking_id ?? null, input.quote_id ?? null, input.ticket_id ?? null,
      input.title, input.description ?? null, input.priority ?? "normal", JSON.stringify(checklist), JSON.stringify(parseParts(JSON.stringify(input.parts ?? []))), actor,
    ]
  );
  await logJobEvent(dataId, id, "created", null, actor, { booking_id: input.booking_id ?? null, quote_id: input.quote_id ?? null, ticket_id: input.ticket_id ?? null });
  await emitEvent(dataId, { type: "job.created", entity: "service_job", entityId: id, data: { number, title: input.title, contactId: input.contact_id ?? null, bookingId: input.booking_id ?? null } });
  if (input.scheduled_start) {
    await scheduleJob(dataId, id, { scheduled_start: input.scheduled_start, scheduled_end: input.scheduled_end ?? null, assigned_staff_ids: input.assigned_staff_ids, resource_id: input.resource_id ?? null }, actor);
  } else if (input.assigned_staff_ids?.length) {
    await assertStaff(dataId, input.assigned_staff_ids);
    await query(`UPDATE service_jobs SET assigned_staff_ids = $3 WHERE user_id = $1 AND id = $2`, [dataId, id, JSON.stringify([...new Set(input.assigned_staff_ids)])]);
  }
  const job = await getJob(dataId, id);
  if (!job) throw new Error("job insert failed");
  return job;
}

export const SOURCE_KINDS = ["booking", "quote", "ticket"] as const;
export type JobSourceKind = (typeof SOURCE_KINDS)[number];

/** Create a job from an existing booking (keeps its time + staff), accepted quote (parts from product lines) or ticket. */
export async function createJobFrom(dataId: string, kind: JobSourceKind, sourceId: string, extra: Partial<JobInput> = {}, actor: string | null = null): Promise<JobDTO> {
  const existing = await queryOne<{ id: string }>(`SELECT id FROM service_jobs WHERE user_id = $1 AND ${kind}_id = $2 AND status <> 'cancelled' LIMIT 1`, [dataId, sourceId]);
  if (existing) {
    const j = await getJob(dataId, existing.id);
    if (j) return j;
  }
  if (kind === "booking") {
    const b = await queryOne<{ id: string; name: string; email: string | null; phone: string | null; notes: string | null; contact_id: string | null; starts_at: string; ends_at: string; staff_id: string | null; booking_type_id: string | null }>(
      `SELECT id, name, email, phone, notes, contact_id, starts_at, ends_at, staff_id, booking_type_id FROM bookings WHERE user_id = $1 AND id = $2`,
      [dataId, sourceId]
    );
    if (!b) throw new JobError("not_found", "Booking not found", 404);
    const type = b.booking_type_id ? await queryOne<{ name: string }>(`SELECT name FROM booking_types WHERE user_id = $1 AND id = $2`, [dataId, b.booking_type_id]) : null;
    // The customer comes with the booking: a booking taken by hand with only a phone or email gets its contact now.
    let contactId = b.contact_id;
    if (!contactId && (b.email || b.phone)) {
      const c = await upsertBookingContact(dataId, { name: b.name, email: b.email, phone: b.phone });
      if (c) {
        contactId = c.id;
        await query(`UPDATE bookings SET contact_id = $3 WHERE user_id = $1 AND id = $2 AND contact_id IS NULL`, [dataId, b.id, c.id]).catch(() => undefined);
      }
    }
    // Home visits carry the address the customer gave when they booked.
    const where = (await getBookingExtras(dataId, [b.id])).get(b.id)?.site_address ?? null;
    return createJob(dataId, {
      title: `${type?.name ?? "Visit"}: ${b.name}`.slice(0, 200),
      description: b.notes,
      contact_id: contactId,
      booking_id: b.id,
      ...(where ? { site_address: where } : {}),
      scheduled_start: new Date(b.starts_at).toISOString(),
      scheduled_end: new Date(b.ends_at).toISOString(),
      assigned_staff_ids: b.staff_id ? [b.staff_id] : undefined,
      ...extra,
    }, actor);
  }
  if (kind === "quote") {
    const q = await queryOne<{ id: string; number: string; contact_id: string | null; notes: string | null }>(`SELECT id, number, contact_id, notes FROM quotes WHERE user_id = $1 AND id = $2`, [dataId, sourceId]);
    if (!q) throw new JobError("not_found", "Quote not found", 404);
    const v = await queryOne<{ items: string }>(`SELECT items FROM quote_versions WHERE quote_id = $1 ORDER BY version DESC LIMIT 1`, [q.id]).catch(() => null);
    const parts: Array<{ product_id: string; qty: number }> = [];
    try {
      const items: unknown = v?.items ? JSON.parse(v.items) : [];
      if (Array.isArray(items)) for (const it of items) if (it && typeof it === "object" && typeof (it as { product_id?: unknown }).product_id === "string") parts.push({ product_id: (it as { product_id: string }).product_id, qty: Math.max(1, Math.floor(Number((it as { qty?: unknown }).qty) || 1)) });
    } catch {
      // no parts
    }
    return createJob(dataId, { title: `Work for quote ${q.number}`, description: q.notes, contact_id: q.contact_id, quote_id: q.id, parts: parts.slice(0, 100), ...extra }, actor);
  }
  const t = await queryOne<{ id: string; number: number; subject: string; contact_id: string | null; priority: string }>(`SELECT id, number, subject, contact_id, priority FROM tickets WHERE user_id = $1 AND id = $2`, [dataId, sourceId]);
  if (!t) throw new JobError("not_found", "Ticket not found", 404);
  const priority = (JOB_PRIORITIES as readonly string[]).includes(t.priority) ? (t.priority as JobPriority) : "normal";
  return createJob(dataId, { title: `#${t.number}: ${t.subject}`.slice(0, 200), contact_id: t.contact_id, ticket_id: t.id, priority, ...extra }, actor);
}

export async function updateJob(dataId: string, id: string, patch: JobPatch, actor: string | null = null): Promise<JobDTO> {
  const job = await requireJob(dataId, id);
  if (job.status === "invoiced") throw new JobError("locked", "An invoiced job can no longer be edited.", 409);
  await assertLinks(dataId, patch);
  const sets: string[] = [];
  const params: unknown[] = [dataId, id];
  const set = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  for (const k of ["title", "description", "contact_id", "lat", "lng", "priority", "record_id", "project_id", "booking_id", "quote_id", "ticket_id", "labour_minutes"] as const) {
    if (patch[k] !== undefined) set(k, patch[k]);
  }
  if (patch.site_address !== undefined) set("site_address", patch.site_address ? JSON.stringify(patch.site_address) : null);
  if (patch.checklist !== undefined) set("checklist", JSON.stringify(checklistFromTemplate(patch.checklist)));
  if (sets.length > 0) await query(`UPDATE service_jobs SET ${sets.join(", ")}, updated_at = NOW() WHERE user_id = $1 AND id = $2`, params);
  await logJobEvent(dataId, id, "updated", null, actor, { fields: Object.keys(patch) });
  return (await getJob(dataId, id)) as JobDTO;
}

/* ---------- schedule / assign ---------- */

export interface ScheduleResult {
  job: JobDTO;
  conflicts: StaffConflict[];
  resourceConflicts: string[];
}

export async function scheduleJob(dataId: string, id: string, input: ScheduleInput, actor: string | null = null): Promise<ScheduleResult> {
  const job = await requireJob(dataId, id);
  if (!["unscheduled", "scheduled", "en_route", "cancelled"].includes(job.status)) throw new JobError("invalid_state", `A ${job.status.replace("_", " ")} job cannot be rescheduled.`, 409);
  const staffIds = [...new Set(input.assigned_staff_ids ?? parseStringArray(job.assigned_staff_ids))];
  const resourceId = input.resource_id !== undefined ? input.resource_id : job.resource_id;
  await assertStaff(dataId, staffIds);
  if (resourceId) {
    const r = await queryOne(`SELECT id FROM resources WHERE user_id = $1 AND id = $2`, [dataId, resourceId]);
    if (!r) throw new JobError("not_found", "Resource not found", 404);
  }

  if (!input.scheduled_start) {
    // Back to the tray.
    await query(`UPDATE service_jobs SET status = 'unscheduled', scheduled_start = NULL, scheduled_end = NULL, assigned_staff_ids = $3, resource_id = $4, route_order = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, JSON.stringify(staffIds), resourceId]);
    await releaseAllocations(dataId, { kind: "job", id });
    await logJobEvent(dataId, id, "scheduled", "Unscheduled", actor);
    return { job: (await getJob(dataId, id)) as JobDTO, conflicts: [], resourceConflicts: [] };
  }

  const start = new Date(input.scheduled_start);
  const prevSpan = job.scheduled_start && job.scheduled_end ? new Date(job.scheduled_end).getTime() - new Date(job.scheduled_start).getTime() : 60 * 60_000;
  const end = input.scheduled_end ? new Date(input.scheduled_end) : new Date(start.getTime() + (input.duration_minutes ? input.duration_minutes * 60_000 : prevSpan));
  if (!(end.getTime() > start.getTime())) throw new JobError("invalid", "scheduled_end must be after scheduled_start");

  const timezone = await orgTimezone(dataId);
  const conflicts = await staffConflicts(dataId, staffIds, start, end, timezone, { jobId: id, bookingId: job.booking_id });
  const resConflicts = resourceId ? await resourceConflicts(dataId, [resourceId], start, end, { kind: "job", id }) : [];
  if ((conflicts.length > 0 || resConflicts.length > 0) && !input.force) {
    throw new JobError("conflict", "Scheduling conflict: an assignee or the vehicle is not available.", 409, { conflicts, resourceConflicts: resConflicts });
  }
  const status: JobStatus = job.status === "en_route" ? "en_route" : "scheduled";
  await query(
    `UPDATE service_jobs SET status = $3, scheduled_start = $4, scheduled_end = $5, assigned_staff_ids = $6, resource_id = $7, cancelled_at = NULL, reminder_sent_at = CASE WHEN scheduled_start = $4::timestamptz THEN reminder_sent_at ELSE NULL END, updated_at = NOW() WHERE user_id = $1 AND id = $2`,
    [dataId, id, status, start.toISOString(), end.toISOString(), JSON.stringify(staffIds), resourceId]
  );
  if (resourceId) await setAllocations(dataId, { kind: "job", id }, [resourceId], start, end);
  else await releaseAllocations(dataId, { kind: "job", id });
  await logJobEvent(dataId, id, "scheduled", null, actor, { start: start.toISOString(), end: end.toISOString(), staff: staffIds, resourceId, forced: conflicts.length + resConflicts.length > 0 });
  await emitEvent(dataId, { type: "job.scheduled", entity: "service_job", entityId: id, data: { number: job.number, start: start.toISOString(), end: end.toISOString(), staffIds, resourceId } });
  return { job: (await getJob(dataId, id)) as JobDTO, conflicts, resourceConflicts: resConflicts };
}

/* ---------- status ---------- */

async function contactOf(dataId: string, contactId: string | null): Promise<{ name: string | null; email: string | null; phone: string | null } | null> {
  if (!contactId) return null;
  return queryOne<{ name: string | null; email: string | null; phone: string | null }>(`SELECT full_name AS name, email, phone FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, contactId]).catch(() => null);
}

export interface StatusOptions {
  note?: string | null;
  actor?: string | null;
  now?: Date;
  skipInvoice?: boolean;
  force?: boolean;
}

export interface CompletionResult {
  partsConsumed: Array<{ product_id: string; qty: number }>;
  timeEntryIds: string[];
  invoice: InvoiceDTO | null;
  /** Plain-words account of the billing: why there is no invoice, what was left off, where the invoice came from. */
  invoiceNotes: string[];
  reportAttachmentId: string | null;
  warnings: string[];
}

export async function setJobStatus(dataId: string, id: string, to: JobStatus, opts: StatusOptions = {}): Promise<{ job: JobDTO; completion?: CompletionResult }> {
  const job = await requireJob(dataId, id);
  const now = opts.now ?? new Date();
  if (job.status === to) return { job: toJobDTO(job) };
  if (!canTransitionJob(job.status, to)) throw new JobError("invalid_transition", `Cannot move a ${job.status.replace("_", " ")} job to ${to.replace("_", " ")}.`, 409);
  if (to === "scheduled" && !job.scheduled_start) throw new JobError("invalid", "Schedule the job first.", 409);
  if (to === "completed" && !opts.force) {
    const missing = missingRequiredItems(parseChecklist(job.checklist));
    if (missing.length > 0) throw new JobError("checklist_incomplete", `Required checklist items are open: ${missing.map((m) => m.label).join(", ")}`, 409, { missing: missing.map((m) => m.id) });
  }
  if (to === "invoiced") {
    const billed = await billJob(dataId, id, opts.actor ?? null);
    if (!billed.invoice) throw new JobError("nothing_to_invoice", billed.reason ?? "There is nothing to bill on this job.", 422);
    return { job: (await getJob(dataId, id)) as JobDTO };
  }
  const stamp: Partial<Record<JobStatus, string>> = { en_route: "en_route_at", on_site: "on_site_at", completed: "completed_at", cancelled: "cancelled_at" };
  const col = stamp[to];
  // Conditional on the current status: two crew taps cannot both apply the same transition.
  const rows = await query<{ id: string }>(
    `UPDATE service_jobs SET status = $3, ${col ? `${col} = $5, ` : ""}updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = $4 RETURNING id`,
    col ? [dataId, id, to, job.status, now.toISOString()] : [dataId, id, to, job.status]
  );
  if (!rows[0]) throw new JobError("conflict", "The job changed while you were updating it. Refresh and try again.", 409);
  if (to === "cancelled" || to === "unscheduled") await releaseAllocations(dataId, { kind: "job", id });
  await logJobEvent(dataId, id, "status", opts.note ?? null, opts.actor ?? null, { from: job.status, to });

  const timezone = await orgTimezone(dataId);
  if (to === "en_route") {
    const c = await contactOf(dataId, job.contact_id);
    const eta = etaText(job.scheduled_start, now, timezone);
    if (c?.email) await enqueueNotification(dataId, { channel: "email", recipient: c.email, subject: `On the way: ${job.title}`, body: `Hi ${c.name ?? "there"},\n\n${eta}\n\nJob ${job.number}.\n`, data: { jobId: id, kind: "job.en_route" } }).catch(() => undefined);
    if (c?.phone) await enqueueNotification(dataId, { channel: "sms", recipient: c.phone, body: `${eta} (Job ${job.number})`, data: { jobId: id, kind: "job.en_route" } }).catch(() => undefined);
    await emitEvent(dataId, { type: "job.en_route", entity: "service_job", entityId: id, data: { number: job.number, eta } });
  } else if (to === "on_site") {
    await emitEvent(dataId, { type: "job.on_site", entity: "service_job", entityId: id, data: { number: job.number } });
  } else if (to === "cancelled") {
    await emitEvent(dataId, { type: "job.cancelled", entity: "service_job", entityId: id, data: { number: job.number, note: opts.note ?? null } });
  }

  let completion: CompletionResult | undefined;
  if (to === "completed") {
    completion = await runCompletion(dataId, id, opts.actor ?? null, { skipInvoice: opts.skipInvoice === true, timezone });
    await emitEvent(dataId, { type: "job.completed", entity: "service_job", entityId: id, data: { number: job.number, invoiceId: completion.invoice?.id ?? null, labourMinutes: (await getJobRow(dataId, id))?.labour_minutes ?? 0 } });
  }
  return { job: (await getJob(dataId, id)) as JobDTO, completion };
}

/* ---------- checklist / parts / signature ---------- */

function assertOpen(job: JobRow): void {
  if (job.status === "invoiced" || job.status === "cancelled") throw new JobError("locked", `This job is ${job.status}.`, 409);
}

export async function updateChecklistItem(dataId: string, id: string, patch: ChecklistPatch, actor: string | null = null): Promise<JobDTO> {
  const job = await requireJob(dataId, id);
  assertOpen(job);
  const list = parseChecklist(job.checklist);
  const item = list.find((i) => i.id === patch.item_id);
  if (!item) throw new JobError("not_found", "Checklist item not found", 404);
  if (patch.done !== undefined) item.done = patch.done;
  if (patch.notes !== undefined) item.notes = patch.notes || null;
  if (patch.photo_ids) {
    const ok = await query<{ id: string }>(`SELECT id FROM attachments WHERE user_id = $1 AND entity_kind = 'service_job' AND entity_id = $2 AND deleted_at IS NULL AND id = ANY($3::text[])`, [dataId, id, patch.photo_ids]);
    const valid = new Set(ok.map((r) => r.id));
    item.photo_ids = [...new Set([...item.photo_ids, ...patch.photo_ids.filter((p) => valid.has(p))])].slice(0, 20);
  }
  // Optimistic: only write when nobody else changed the checklist since we read it.
  const rows = await query<{ id: string }>(`UPDATE service_jobs SET checklist = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND checklist = $4 RETURNING id`, [dataId, id, JSON.stringify(list), job.checklist]);
  if (!rows[0]) throw new JobError("conflict", "The checklist changed; refresh and try again.", 409);
  await logJobEvent(dataId, id, "checklist", item.notes, actor, { item: item.id, done: item.done });
  return (await getJob(dataId, id)) as JobDTO;
}

export async function setJobParts(dataId: string, id: string, parts: Array<{ product_id: string; qty: number }>, actor: string | null = null): Promise<JobDTO> {
  const job = await requireJob(dataId, id);
  assertOpen(job);
  if (job.status === "completed") throw new JobError("locked", "Parts are consumed on completion and can no longer change.", 409);
  const clean = parseParts(JSON.stringify(parts));
  if (clean.length > 0) {
    const products = await getProductsByIds(dataId, clean.map((p) => p.product_id));
    const unknown = clean.find((p) => !products.has(p.product_id));
    if (unknown) throw new JobError("not_found", "Unknown product", 404);
  }
  await query(`UPDATE service_jobs SET parts = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, JSON.stringify(clean)]);
  await logJobEvent(dataId, id, "parts", null, actor, { parts: clean });
  return (await getJob(dataId, id)) as JobDTO;
}

export async function signJob(dataId: string, id: string, input: SignatureInput, ip: string | null, actor: string | null = null): Promise<JobDTO> {
  const job = await requireJob(dataId, id);
  assertOpen(job);
  const svg = input.svg_path?.trim() || null;
  if (svg && !isSafeSvgPath(svg)) throw new JobError("invalid", "Signature path contains unsupported data.");
  if (!svg && input.typed_confirm !== true) throw new JobError("invalid", "Draw a signature or confirm the typed name.");
  const sig: JobSignature = { name: input.name.trim(), svg_path: svg, signed_at: new Date().toISOString(), ip, typed: !svg };
  await query(`UPDATE service_jobs SET customer_signature = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, JSON.stringify(sig)]);
  await logJobEvent(dataId, id, "signature", `Signed by ${sig.name}`, actor, { typed: sig.typed });
  return (await getJob(dataId, id)) as JobDTO;
}

export async function addJobNote(dataId: string, id: string, note: string, actor: string | null = null): Promise<void> {
  await requireJob(dataId, id);
  const text = note.trim().slice(0, 2000);
  if (!text) throw new JobError("invalid", "Note is empty.");
  await logJobEvent(dataId, id, "note", text, actor);
}

/* ---------- completion side effects ---------- */

/**
 * What the customer is charged per hour of labour: the workspace's own labour rate setting (Dispatch > Billing
 * settings). It is never the staff member's pay rate, which drives payroll. Unset = 0, and labour is then left off the
 * invoice with a message saying why.
 */
async function chargeRate(dataId: string): Promise<{ rateMinor: number; currency: string }> {
  const s = await getJobBillingSettings(dataId);
  return { rateMinor: s.labour_rate_minor ?? 0, currency: s.labour_currency };
}

async function stockLocationFor(dataId: string, job: JobRow): Promise<string | null> {
  if (job.resource_id) {
    const r = await queryOne<{ location_id: string | null }>(`SELECT location_id FROM resources WHERE user_id = $1 AND id = $2`, [dataId, job.resource_id]).catch(() => null);
    if (r?.location_id) return r.location_id;
  }
  return findDefaultLocationId(dataId).catch(() => null);
}

async function consumeParts(dataId: string, job: JobRow, actor: string | null, warnings: string[]): Promise<Array<{ product_id: string; qty: number }>> {
  const parts = parseParts(job.parts);
  if (parts.length === 0) return [];
  const already = await query<{ product_id: string; qty: number | string }>(`SELECT product_id, qty FROM stock_movements WHERE user_id = $1 AND ref_kind = 'service_job' AND ref_id = $2 AND kind = 'consume'`, [dataId, job.id]);
  const done = new Map<string, number>();
  for (const a of already) done.set(a.product_id, (done.get(a.product_id) ?? 0) + Number(a.qty));
  const products = await getProductsByIds(dataId, parts.map((p) => p.product_id));
  const locationId = await stockLocationFor(dataId, job);
  const lots = await trackingFor(dataId, parts.map((p) => p.product_id)).catch(() => new Map<string, unknown>());
  const out: Array<{ product_id: string; qty: number }> = [];
  for (const p of parts) {
    const prod = products.get(p.product_id);
    if (!prod || !prod.track_stock) continue;
    const qty = p.qty - (done.get(p.product_id) ?? 0);
    if (qty <= 0) continue;
    try {
      await issueAtLocation(dataId, p.product_id, qty, locationId, 0, { kind: "service_job", id: job.id, note: `Job ${job.number}`, actorId: actor });
      if (lots.has(p.product_id)) await consumeLots(dataId, p.product_id, locationId, qty, { kind: "service_job", id: job.id }).catch((err) => console.error(`[jobs] lot pick failed for ${p.product_id}:`, err));
      out.push({ product_id: p.product_id, qty });
    } catch (err) {
      warnings.push(`Could not consume ${qty} × ${prod.name}: ${err instanceof Error ? err.message : "stock error"}`);
    }
  }
  return out;
}

async function logLabour(dataId: string, job: JobRow, minutes: number, rate: { rateMinor: number; currency: string }, actor: string | null): Promise<string[]> {
  if (minutes <= 0) return [];
  const prior = await queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM time_entries WHERE user_id = $1 AND ref_kind = 'service_job' AND ref_id = $2`, [dataId, job.id]);
  if (Number(prior?.n ?? 0) > 0) return [];
  const staff = parseStringArray(job.assigned_staff_ids);
  const started = job.on_site_at ? new Date(job.on_site_at).toISOString() : new Date(Date.now() - minutes * 60_000).toISOString();
  const ids: string[] = [];
  for (const sid of staff.length > 0 ? staff : [null]) {
    const e = await createTimeEntry(dataId, { ref_kind: "service_job", ref_id: job.id, description: `Job ${job.number}: ${job.title}`.slice(0, 2000), started_at: started, minutes, rate_minor: rate.rateMinor, currency: rate.currency, billable: true }, actor);
    if (sid) await query(`UPDATE time_entries SET staff_id = $3 WHERE user_id = $1 AND id = $2`, [dataId, e.id, sid]).catch(() => undefined);
    ids.push(e.id);
  }
  return ids;
}

export type JobBillingSource = "existing" | "appointment" | "quote" | "labour_parts";

export interface JobBillingResult {
  invoice: InvoiceDTO | null;
  /** Where the invoice came from; null when there was nothing to bill. */
  source: JobBillingSource | null;
  /** Things the owner should know (labour left off, quote not accepted, no customer…). */
  notes: string[];
  /** Why no invoice was raised (set only when `invoice` is null). */
  reason: string | null;
}

/**
 * Raise the job's invoice (idempotent). Moves a completed job to `invoiced`.
 *
 * 1. A live (not void) invoice already on the job is returned as it is.
 * 2. A job made from an appointment that is already invoiced, or from an accepted quote, uses that invoice instead of a
 *    second one.
 * 3. A job made from an appointment with a price charges that price, plus parts.
 *    Otherwise labour (customer rate, not pay rate) and parts are priced, with the workspace tax setup.
 * 4. A voided earlier invoice is replaced: the new one takes over the job's link.
 * Never silent: when nothing can be billed the result says why.
 */
export async function billJob(dataId: string, id: string, actor: string | null = null): Promise<JobBillingResult> {
  const job = await requireJob(dataId, id);
  let replacing: string | null = null;
  if (job.invoice_id) {
    const cur = await getInvoice(dataId, job.invoice_id);
    if (cur && cur.status !== "void") return { invoice: cur, source: "existing", notes: [], reason: null };
    replacing = job.invoice_id;
  }
  if (job.status !== "completed" && !(job.status === "invoiced" && replacing)) throw new JobError("invalid_state", "Only completed jobs can be invoiced.", 409);

  const notes: string[] = [];
  let invoice: InvoiceDTO | null = null;
  let created = false;
  let labourBilled = false;
  let source: JobBillingSource = "labour_parts";

  // The visit may already be invoiced as an appointment: billing the job as well would charge the customer twice.
  const apptId = job.booking_id ? (await getBookingExtras(dataId, [job.booking_id])).get(job.booking_id)?.invoice_id ?? null : null;
  const appt = apptId && apptId !== replacing ? await getInvoice(dataId, apptId) : null;
  if (appt && appt.status !== "void") {
    const holder = await queryOne<{ number: string }>(`SELECT number FROM service_jobs WHERE user_id = $1 AND invoice_id = $2 AND id <> $3 LIMIT 1`, [dataId, appt.id, id]);
    if (holder) throw new JobError("conflict", `Invoice ${appt.number} from this appointment is already billed on job ${holder.number}.`, 409);
    invoice = appt;
    source = "appointment";
    notes.push(`Billed from the appointment's invoice ${appt.number}. Extra labour or parts are not added to it: edit it in Billing if needed.`);
  }

  const fromQuote = invoice ? ({ kind: "none" } as const) : await quoteInvoiceForJob(dataId, job.quote_id);
  if (fromQuote.kind === "invoice") {
    const holder = await queryOne<{ number: string }>(`SELECT number FROM service_jobs WHERE user_id = $1 AND invoice_id = $2 AND id <> $3 LIMIT 1`, [dataId, fromQuote.invoice.id, id]);
    if (holder) throw new JobError("conflict", `Invoice ${fromQuote.invoice.number} from quote ${fromQuote.quoteNumber} is already billed on job ${holder.number}.`, 409);
    invoice = fromQuote.invoice;
    source = "quote";
    notes.push(`Billed from accepted quote ${fromQuote.quoteNumber} (invoice ${invoice.number}). Extra labour or parts are not added to it: edit the draft in Billing if needed.`);
  } else if (fromQuote.kind === "skip") {
    notes.push(fromQuote.reason);
  }

  // The price the customer booked at, when this visit is still a live appointment with one.
  const visit = !invoice && job.booking_id ? await getBooking(dataId, job.booking_id) : null;
  const booked = visit && visit.status !== "cancelled" && visit.status !== "no_show" ? await appointmentCharge(dataId, visit) : null;

  if (!invoice) {
    const parts = parseParts(job.parts);
    const [rate, labourTax, products, fallbackCurrency] = await Promise.all([
      chargeRate(dataId),
      defaultLabourTax(dataId),
      getProductsByIds(dataId, parts.map((p) => p.product_id)),
      getWorkspaceCurrency(dataId),
    ]);
    const bill = buildJobBill({
      number: job.number,
      title: job.title,
      minutes: labourMinutes(job),
      rate,
      parts,
      products: new Map([...products].map(([k, p]) => [k, { id: p.id, name: p.name, unit_price_minor: Number(p.unit_price_minor) || 0, tax_rate_bp: Number(p.tax_rate_bp) || 0, currency: p.currency }])),
      labourTax,
      fallbackCurrency,
      booked,
    });
    notes.push(...bill.notes);
    if (bill.lines.length === 0) return { invoice: null, source: null, notes, reason: bill.emptyReason };
    invoice = await createInvoice(dataId, { contact_id: job.contact_id, currency: bill.currency, items: bill.lines, notes: `Job ${job.number}: ${job.title}` });
    created = true;
    labourBilled = bill.labourBilled;
    if (booked && job.booking_id) {
      source = "appointment";
      // The appointment takes this invoice too. If staff invoiced it from the calendar in the same moment, theirs stands.
      if (!(await linkBookingInvoice(dataId, job.booking_id, invoice.id, apptId))) {
        const theirs = (await getBookingExtras(dataId, [job.booking_id])).get(job.booking_id)?.invoice_id ?? null;
        const won = theirs && theirs !== invoice.id ? await getInvoice(dataId, theirs) : null;
        if (won && won.status !== "void") {
          await voidInvoice(dataId, invoice.id).catch(() => undefined);
          invoice = won;
          created = false;
        }
      }
    }
    if (!job.contact_id) notes.push("This job has no customer, so the invoice has none either. Add the customer to the invoice in Billing before sending it.");
  }

  // Claim the link conditionally so a double click never yields two invoices for one job.
  const claimed = await query<{ id: string }>(
    `UPDATE service_jobs SET invoice_id = $3, status = 'invoiced', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND invoice_id IS NOT DISTINCT FROM $4::text AND status IN ('completed', 'invoiced') RETURNING id`,
    [dataId, id, invoice.id, replacing]
  );
  if (!claimed[0]) {
    if (created) await voidInvoice(dataId, invoice.id).catch(() => undefined);
    const again = await requireJob(dataId, id);
    const won = again.invoice_id && again.invoice_id !== replacing ? await getInvoice(dataId, again.invoice_id) : null;
    // Two presses at once on a quote job can each raise a draft for the quote: the one that lost is taken back.
    if (!created && source === "quote" && won && won.id !== invoice.id && invoice.status === "draft") await voidInvoice(dataId, invoice.id).catch(() => undefined);
    if (won && won.status !== "void") return { invoice: won, source: "existing", notes: [], reason: null };
    throw new JobError("conflict", "The job changed while the invoice was being raised. Refresh and try again.", 409);
  }
  // Time is marked billed when this invoice covers it (a labour line, or the fixed price of a quote or appointment). Labour
  // left off a priced-by-the-hour invoice stays unbilled, so it can still be charged.
  if (labourBilled || source !== "labour_parts") await query(`UPDATE time_entries SET invoice_id = $3 WHERE user_id = $1 AND ref_kind = 'service_job' AND ref_id = $2 AND (invoice_id IS NULL OR invoice_id = $4::text)`, [dataId, id, invoice.id, replacing]).catch(() => undefined);
  else if (replacing) await query(`UPDATE time_entries SET invoice_id = NULL WHERE user_id = $1 AND ref_kind = 'service_job' AND ref_id = $2 AND invoice_id = $3`, [dataId, id, replacing]).catch(() => undefined);
  // A deposit the customer paid when booking this visit comes off the invoice that bills it.
  if (created && job.booking_id) {
    const held = await linkBookingDeposits(dataId, job.booking_id, invoice.id, invoice.currency);
    if (held > 0) notes.push(`A deposit of ${fmtMinorMoney(held, invoice.currency)} was paid for this visit. It is credited when you send the invoice or record a payment.`);
  }
  await logJobEvent(dataId, id, "invoiced", invoice.number, actor, { invoiceId: invoice.id, source, replaced: replacing });
  await emitEvent(dataId, { type: "job.invoiced", entity: "service_job", entityId: id, data: { number: job.number, invoiceId: invoice.id, totalMinor: invoice.total_minor } });
  return { invoice, source, notes, reason: null };
}

/** Same as `billJob`, returning only the invoice (null when there was nothing to bill). */
export async function generateJobInvoice(dataId: string, id: string, actor: string | null = null): Promise<InvoiceDTO | null> {
  return (await billJob(dataId, id, actor)).invoice;
}

/** Build the job report PDF bytes. */
export async function buildJobReport(dataId: string, id: string): Promise<{ bytes: Uint8Array; filename: string }> {
  const job = await requireJob(dataId, id);
  const dto = toJobDTO(job);
  const [branding, timezone, contact, staff, photos] = await Promise.all([
    getBranding(dataId),
    orgTimezone(dataId),
    contactOf(dataId, job.contact_id),
    dto.assigned_staff_ids.length ? query<{ id: string; display_name: string }>(`SELECT id, display_name FROM staff_profiles WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, dto.assigned_staff_ids]) : Promise.resolve([] as Array<{ id: string; display_name: string }>),
    listAttachments(dataId, "service_job", id),
  ]);
  const products = await getProductsByIds(dataId, dto.parts.map((p) => p.product_id));
  const itemOf = new Map<string, string>();
  for (const c of dto.checklist) for (const p of c.photo_ids) itemOf.set(p, c.label);
  const bytes = renderJobReportPdf(
    {
      number: job.number,
      title: job.title,
      description: job.description,
      customer: contact?.name ?? null,
      address: dto.address_text,
      technicians: staff.map((s) => s.display_name),
      scheduled: dto.scheduled_start,
      enRouteAt: dto.en_route_at,
      onSiteAt: dto.on_site_at,
      completedAt: dto.completed_at,
      labourMinutes: labourMinutes(job),
      checklist: dto.checklist,
      parts: dto.parts.map((p) => ({ name: products.get(p.product_id)?.name ?? p.product_id, qty: p.qty })),
      photos: photos.filter((a) => a.id !== job.report_attachment_id && a.content_type.startsWith("image/")).map((a) => ({ file_name: a.file_name, item: itemOf.get(a.id) ?? null })),
      signature: dto.customer_signature,
      timezone,
    },
    { brand_name: branding.brand_name, primary_color: branding.primary_color, support_email: branding.support_email }
  );
  return { bytes, filename: `job-report-${job.number}.pdf` };
}

async function attachReport(dataId: string, job: JobRow, actor: string | null): Promise<string | null> {
  const { bytes, filename } = await buildJobReport(dataId, job.id);
  // On the contact (portal-visible) so the customer sees it; on the job when there is no contact.
  const att = await uploadAttachment(dataId, {
    entityKind: job.contact_id ? "contact" : "service_job",
    entityId: job.contact_id ?? job.id,
    fileName: filename,
    declaredType: "application/pdf",
    bytes: Buffer.from(bytes),
    visibility: job.contact_id ? "portal" : "internal",
    uploadedBy: actor,
  });
  await query(`UPDATE service_jobs SET report_attachment_id = $3 WHERE user_id = $1 AND id = $2`, [dataId, job.id, att.id]);
  await logJobEvent(dataId, job.id, "report", filename, actor, { attachmentId: att.id });
  return att.id;
}

async function runCompletion(dataId: string, id: string, actor: string | null, opts: { skipInvoice: boolean; timezone: string }): Promise<CompletionResult> {
  const warnings: string[] = [];
  let job = await requireJob(dataId, id);
  const minutes = labourMinutes(job);
  await query(`UPDATE service_jobs SET labour_minutes = $3 WHERE user_id = $1 AND id = $2`, [dataId, id, minutes]);
  job = await requireJob(dataId, id);
  const partsConsumed = await consumeParts(dataId, job, actor, warnings);
  const rate = await chargeRate(dataId);
  let timeEntryIds: string[] = [];
  try {
    timeEntryIds = await logLabour(dataId, job, minutes, rate, actor);
  } catch (err) {
    warnings.push(`Labour time was not logged: ${err instanceof Error ? err.message : "error"}`);
  }
  let reportAttachmentId: string | null = null;
  try {
    reportAttachmentId = await attachReport(dataId, job, actor);
  } catch (err) {
    warnings.push(`Job report could not be filed: ${err instanceof Error ? err.message : "error"}`);
  }
  let invoice: InvoiceDTO | null = null;
  let billed = false;
  const invoiceNotes: string[] = [];
  if (opts.skipInvoice) {
    invoiceNotes.push("No invoice was raised yet. Use Generate invoice on the job when you are ready (it needs billing access).");
  } else {
    try {
      const result = await billJob(dataId, id, actor);
      billed = true;
      invoice = result.invoice;
      // The reason is often one of the notes too (labour left off): say it once.
      invoiceNotes.push(...result.notes.filter((n) => n !== result.reason));
      if (!result.invoice && result.reason) invoiceNotes.unshift(`No invoice was raised. ${result.reason}`);
    } catch (err) {
      const why = err instanceof Error ? err.message : "error";
      warnings.push(`Invoice was not created: ${why}`);
      invoiceNotes.push(`No invoice was raised: ${why}`);
    }
  }
  if (job.booking_id) {
    try {
      await closeAppointment(dataId, job, job.booking_id, { invoice, billed, notes: invoiceNotes });
    } catch (err) {
      console.error("[jobs] appointment not closed:", err);
      warnings.push("The appointment for this job may still need finishing. Open it in Calendar to check.");
    }
  }
  const c = await contactOf(dataId, job.contact_id);
  if (c?.email) {
    // The report is only mentioned when there is a way to open it.
    const link = reportAttachmentId && job.contact_id ? await portalLink(dataId, job.contact_id) : null;
    const report = link ? ` You can read the job report under Files in your customer portal:\n${link}` : "";
    await enqueueNotification(dataId, { channel: "email", recipient: c.email, subject: `Job complete: ${job.title}`, body: `Hi ${c.name ?? "there"},\n\nJob ${job.number} is complete.${report}\n`, data: { jobId: id, kind: "job.completed" } }).catch(() => undefined);
  }
  return { partsConsumed, timeEntryIds, invoice, invoiceNotes, reportAttachmentId, warnings };
}

async function portalLink(dataId: string, contactId: string): Promise<string | null> {
  try {
    const { token } = await issueShareToken(dataId, "portal", contactId, 14);
    return `${appOrigin()}/p/c/${token}`;
  } catch (err) {
    console.error("[jobs] portal link failed:", err);
    return null;
  }
}

/**
 * The visit is over once its job is done, so its appointment is marked completed (unless another job for it is still
 * open). Deliberately not `setBookingStatus`: that drafts an invoice for a held deposit before knowing whether the job
 * has already billed the visit, which could charge the customer twice.
 */
async function closeAppointment(
  dataId: string,
  job: JobRow,
  bookingId: string,
  bill: { invoice: InvoiceDTO | null; billed: boolean; notes: string[] }
): Promise<void> {
  const closed = await query<{ id: string }>(
    `UPDATE bookings SET status = 'completed', updated_at = NOW()
      WHERE user_id = $1 AND id = $2 AND status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM service_jobs WHERE user_id = $1 AND booking_id = $2 AND id <> $3 AND status NOT IN ('completed', 'invoiced', 'cancelled'))
      RETURNING id`,
    [dataId, bookingId, job.id]
  );
  if (!closed[0]) return;
  if (bill.invoice) {
    // An invoice that came from a quote has not picked up this visit's deposit yet.
    if (bill.invoice.status !== "draft") return;
    const held = await linkBookingDeposits(dataId, bookingId, bill.invoice.id, bill.invoice.currency);
    if (held > 0) bill.notes.push(`A deposit of ${fmtMinorMoney(held, bill.invoice.currency)} was paid for this visit. It is credited when you send the invoice or record a payment.`);
    return;
  }
  // Nothing was billed (no price, rate or parts). Finishing the appointment in Calendar would draft the deposit's
  // invoice; that button is gone now, so do it here. Skipped when billing was not attempted or did not finish.
  if (!bill.billed) return;
  if ((await getBookingExtras(dataId, [bookingId])).get(bookingId)?.invoice_id) return;
  const other = await queryOne<{ id: string }>(`SELECT id FROM service_jobs WHERE user_id = $1 AND booking_id = $2 AND invoice_id IS NOT NULL LIMIT 1`, [dataId, bookingId]);
  if (other) return;
  const deposits = await import("@/lib/payment-plans/deposits");
  const depositInvoice = await deposits.invoiceForBookingDeposit(dataId, bookingId);
  if (!depositInvoice) return;
  await linkDepositInvoice(dataId, bookingId, depositInvoice);
  bill.notes.push("A draft invoice was made for the deposit paid for this visit. Check it in Billing.");
}

/* ---------- dispatch ---------- */

export interface DispatchDay {
  date: string;
  timezone: string;
  staff: Array<{ id: string; name: string; role_title: string | null; shifts: Array<{ starts_at: string; ends_at: string }>; on_leave: boolean }>;
  jobs: JobDTO[];
  bookings: Array<{ id: string; name: string; staff_id: string | null; starts_at: string; ends_at: string; type_name: string | null }>;
  unscheduled: JobDTO[];
}

export async function dispatchDay(dataId: string, date: string): Promise<DispatchDay> {
  const timezone = await orgTimezone(dataId);
  const start = localMidnightUtc(date, timezone);
  const end = localMidnightUtc(addDays(date, 1), timezone);
  const [staff, shifts, leave, jobs, bookings, unscheduled] = await Promise.all([
    query<{ id: string; display_name: string; role_title: string | null }>(`SELECT id, display_name, role_title FROM staff_profiles WHERE user_id = $1 AND active = TRUE ORDER BY display_name ASC LIMIT 200`, [dataId]),
    query<{ staff_id: string; starts_at: string; ends_at: string }>(`SELECT staff_id, starts_at, ends_at FROM shifts WHERE user_id = $1 AND status IN ('published','confirmed','swapped') AND starts_at < $3 AND ends_at > $2`, [dataId, start.toISOString(), end.toISOString()]).catch(() => []),
    query<{ staff_id: string }>(`SELECT staff_id FROM leave_requests WHERE user_id = $1 AND status = 'approved' AND starts_on <= $2::date AND ends_on >= $2::date`, [dataId, date]).catch(() => []),
    query<JobRow>(`SELECT ${COLS} FROM service_jobs WHERE user_id = $1 AND scheduled_start >= $2 AND scheduled_start < $3 AND status <> 'cancelled' ORDER BY route_order ASC NULLS LAST, scheduled_start ASC LIMIT 500`, [dataId, start.toISOString(), end.toISOString()]),
    query<{ id: string; name: string; staff_id: string | null; starts_at: string; ends_at: string; type_name: string | null }>(
      `SELECT b.id, b.name, b.staff_id, b.starts_at, b.ends_at, t.name AS type_name FROM bookings b LEFT JOIN booking_types t ON t.id = b.booking_type_id AND t.user_id = b.user_id
        WHERE b.user_id = $1 AND b.status = 'confirmed' AND b.starts_at >= $2 AND b.starts_at < $3 ORDER BY b.starts_at ASC LIMIT 500`,
      [dataId, start.toISOString(), end.toISOString()]
    ),
    query<JobRow>(`SELECT ${COLS} FROM service_jobs WHERE user_id = $1 AND status = 'unscheduled' ORDER BY created_at DESC LIMIT 200`, [dataId]),
  ]);
  const onLeave = new Set(leave.map((l) => l.staff_id));
  return {
    date,
    timezone,
    staff: staff.map((s) => ({ id: s.id, name: s.display_name, role_title: s.role_title, shifts: shifts.filter((x) => x.staff_id === s.id).map((x) => ({ starts_at: new Date(x.starts_at).toISOString(), ends_at: new Date(x.ends_at).toISOString() })), on_leave: onLeave.has(s.id) })),
    jobs: jobs.map(toJobDTO),
    bookings: bookings.map((b) => ({ ...b, starts_at: new Date(b.starts_at).toISOString(), ends_at: new Date(b.ends_at).toISOString() })),
    unscheduled: unscheduled.map(toJobDTO),
  };
}

/** Order a staff member's (or the whole team's) jobs for a day: nearest-neighbour when coordinates exist, else a manual order. */
export async function orderRoute(dataId: string, date: string, opts: { staffId?: string | null; manual?: string[] | null } = {}): Promise<string[]> {
  const day = await dispatchDay(dataId, date);
  const jobs = day.jobs.filter((j) => !opts.staffId || j.assigned_staff_ids.includes(opts.staffId)).sort((a, b) => (a.scheduled_start ?? "").localeCompare(b.scheduled_start ?? ""));
  const ids = jobs.map((j) => j.id);
  const order = opts.manual && opts.manual.length > 0 ? applyManualOrder(ids, opts.manual) : nearestNeighbourOrder(jobs.map((j) => ({ id: j.id, lat: j.lat, lng: j.lng })));
  for (let i = 0; i < order.length; i++) await query(`UPDATE service_jobs SET route_order = $3 WHERE user_id = $1 AND id = $2`, [dataId, order[i], i + 1]);
  return order;
}

/* ---------- templates ---------- */

export function parseTemplateItems(raw: string | null | undefined): Array<{ label: string; required: boolean }> {
  try {
    const v: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(v)) return [];
    return v.filter((i): i is { label: string; required?: boolean } => !!i && typeof i === "object" && typeof (i as { label?: unknown }).label === "string").map((i) => ({ label: i.label, required: i.required === true })).slice(0, 100);
  } catch {
    return [];
  }
}

export const TemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    items: z.array(z.object({ label: z.string().trim().min(1).max(300), required: z.boolean().optional() }).strict()).min(1).max(100),
  })
  .strict();

export interface TemplateDTO {
  id: string;
  name: string;
  items: Array<{ label: string; required: boolean }>;
  active: boolean;
  created_at: string;
}

export async function listTemplates(dataId: string): Promise<TemplateDTO[]> {
  const rows = await query<{ id: string; name: string; items: string; active: boolean; created_at: string }>(`SELECT id, name, items, active, created_at FROM job_checklist_templates WHERE user_id = $1 AND active = TRUE ORDER BY name ASC LIMIT 200`, [dataId]);
  return rows.map((r) => ({ ...r, items: parseTemplateItems(r.items) }));
}

export async function createTemplate(dataId: string, input: z.infer<typeof TemplateSchema>): Promise<TemplateDTO> {
  const id = randomUUID();
  const items = input.items.map((i) => ({ label: i.label, required: i.required === true }));
  await query(`INSERT INTO job_checklist_templates (id, user_id, name, items, active, created_at, updated_at) VALUES ($1, $2, $3, $4, TRUE, NOW(), NOW())`, [id, dataId, input.name, JSON.stringify(items)]);
  return { id, name: input.name, items, active: true, created_at: new Date().toISOString() };
}

export async function archiveTemplate(dataId: string, id: string): Promise<boolean> {
  const rows = await query<{ id: string }>(`UPDATE job_checklist_templates SET active = FALSE, updated_at = NOW() WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, id]);
  return Boolean(rows[0]);
}

/* ---------- cron / playbook ---------- */

export const JOB_REMINDER_WINDOW_HOURS = 24;

function visitWhen(at: Date, timeZone: string, i18n: { locale: string; tag: string }): string {
  try {
    return new Intl.DateTimeFormat(i18n.locale === "en" ? "en-US" : i18n.tag, { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(at);
  } catch {
    return at.toISOString();
  }
}

/** Cron hook: remind customers about tomorrow's visits (claimed once per job). */
export async function remindUpcomingJobs(now = new Date(), limit = 200): Promise<{ reminded: number }> {
  const due = await query<JobRow>(
    `SELECT ${COLS} FROM service_jobs WHERE status = 'scheduled' AND reminder_sent_at IS NULL AND scheduled_start > $1 AND scheduled_start <= $2 ORDER BY scheduled_start ASC LIMIT $3`,
    [now.toISOString(), new Date(now.getTime() + JOB_REMINDER_WINDOW_HOURS * 3_600_000).toISOString(), Math.min(Math.max(limit, 1), 1000)]
  );
  let reminded = 0;
  for (const j of due) {
    const claimed = await query<{ id: string }>(`UPDATE service_jobs SET reminder_sent_at = NOW() WHERE user_id = $1 AND id = $2 AND reminder_sent_at IS NULL RETURNING id`, [j.user_id, j.id]);
    if (!claimed[0]) continue;
    const c = await contactOf(j.user_id, j.contact_id);
    if (!c?.email && !c?.phone) continue;
    const tz = await orgTimezone(j.user_id);
    const i18n = await getRecipientI18n(j.user_id, { contactId: j.contact_id, email: c.email });
    const who = { contactId: j.contact_id, email: c.email, phone: c.phone };
    const vars = { name: c.name ?? emailText("email.jobReminder.fallbackName", i18n.locale), title: j.title, number: j.number, when: visitWhen(new Date(j.scheduled_start ?? now), tz, i18n) };
    if (c.email && !(await optedOutOf(j.user_id, "email", who))) {
      const mail = renderEmail("jobReminder", i18n.locale, vars);
      await enqueueNotification(j.user_id, { channel: "email", recipient: c.email, subject: mail.subject, body: mail.body, data: { jobId: j.id, kind: "job.reminder", locale: i18n.locale } }).catch(() => undefined);
    }
    if (c.phone && !(await optedOutOf(j.user_id, "sms", who))) await enqueueNotification(j.user_id, { channel: "sms", recipient: c.phone, body: renderSms("jobReminder", i18n.locale, vars), data: { jobId: j.id, kind: "job.reminder", locale: i18n.locale } }).catch(() => undefined);
    reminded += 1;
  }
  return { reminded };
}

/** Jobs that are booked for tomorrow (org timezone) but have nobody assigned, plus unscheduled urgent jobs. */
export async function unassignedJobsTomorrow(dataId: string, now = new Date()): Promise<JobDTO[]> {
  const tz = await orgTimezone(dataId);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const tomorrow = addDays(today, 1);
  const lo = localMidnightUtc(tomorrow, tz);
  const hi = localMidnightUtc(addDays(tomorrow, 1), tz);
  const rows = await query<JobRow>(
    `SELECT ${COLS} FROM service_jobs WHERE user_id = $1 AND status = 'scheduled' AND scheduled_start >= $2 AND scheduled_start < $3 AND (assigned_staff_ids IS NULL OR assigned_staff_ids = '[]') ORDER BY scheduled_start ASC LIMIT 100`,
    [dataId, lo.toISOString(), hi.toISOString()]
  );
  return rows.map(toJobDTO);
}
