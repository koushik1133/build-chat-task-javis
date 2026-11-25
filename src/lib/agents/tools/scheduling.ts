import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { availableSlots, describeInstant, getBookingType, getBookingTypeBySlug } from "@/lib/calendar/booking";
import { advancedSlots, isAdvanced, loadTypeConfig } from "@/lib/scheduling/availability";
import { bookSeat, joinWaitlist, ClassError } from "@/lib/scheduling/classes";
import { JOB_PRIORITIES } from "@/lib/scheduling/pure";
import { JobError, addJobNote, createJob, createJobFrom, getJob, scheduleJob, setJobStatus } from "@/lib/scheduling/jobs";

/**
 * Scheduling 2.0 + field service tools. Reads are free; every write pauses for approval
 * except `jobs.status` with a plain note (no status change), which only appends to the timeline.
 */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/* ---------- scheduling.find_slot ---------- */
const FindInput = z.object({
  booking_type: z.string().min(1).max(100).describe("Booking type id or slug"),
  from: z.string().datetime({ offset: true }).optional(),
  days: z.number().int().min(1).max(31).optional(),
  staff_id: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
registerTool<z.infer<typeof FindInput>>({
  name: "scheduling.find_slot",
  module: "scheduling",
  description: "Find open appointment slots for a booking type, honouring staff shifts, leave, existing bookings, required rooms/equipment, buffers, notice and group seats. Optionally restrict to one staff member.",
  input: FindInput,
  parameters: {
    type: "object",
    properties: {
      booking_type: { type: "string", description: "Booking type id or slug" },
      from: { type: "string", description: "ISO start of the search window (default now)" },
      days: { type: "integer", description: "Days to search (default 7)" },
      staff_id: { type: "string", description: "Only slots this staff member can take" },
      limit: { type: "integer" },
    },
    required: ["booking_type"],
  },
  scope: "read",
  preview: (i) => `Find slots for ${i.booking_type}`,
  async run(ctx, input) {
    try {
      const type = (await getBookingType(ctx.userId, input.booking_type)) ?? (await getBookingTypeBySlug(ctx.userId, input.booking_type));
      if (!type) return fail("Unknown booking type");
      const from = input.from ? new Date(input.from) : new Date();
      const to = new Date(from.getTime() + (input.days ?? 7) * 86_400_000);
      const cfg = await loadTypeConfig(ctx.userId, type.id);
      const limit = input.limit ?? 12;
      if (!isAdvanced(cfg)) {
        const r = await availableSlots(type, from, to);
        const slots = r.slots.slice(0, limit).map((s) => ({ start: s, local: describeInstant(s, r.timezone) }));
        return { ok: true, summary: `${r.slots.length} open slot(s) for ${type.name}`, data: { timezone: r.timezone, slots } };
      }
      const r = await advancedSlots(type, cfg, from, to, new Date(), { staffId: input.staff_id ?? null });
      const slots = r.slots.slice(0, limit).map((s) => ({ start: s.start, local: describeInstant(s.start, r.timezone), staff_ids: s.staffIds, resource_ids: s.resourceIds, seats_left: s.seatsLeft }));
      return { ok: true, summary: `${r.slots.length} open slot(s) for ${type.name}`, data: { timezone: r.timezone, staff_mode: cfg.staffMode, slots } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- scheduling.book_class ---------- */
const BookClassInput = z.object({
  session_id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320).optional(),
  phone: z.string().trim().max(40).optional(),
  contact_id: z.string().max(100).optional(),
  waitlist_if_full: z.boolean().optional(),
});
registerTool<z.infer<typeof BookClassInput>>({
  name: "scheduling.book_class",
  module: "scheduling",
  description: "Book a seat in a class session for a customer (uses a session-pack credit when they have one). When the class is full and waitlist_if_full is true, adds them to the waitlist instead. Needs approval.",
  input: BookClassInput,
  parameters: {
    type: "object",
    properties: {
      session_id: { type: "string" },
      name: { type: "string" },
      email: { type: "string" },
      phone: { type: "string" },
      contact_id: { type: "string" },
      waitlist_if_full: { type: "boolean" },
    },
    required: ["session_id", "name"],
  },
  scope: "write",
  risk: "medium",
  requiresApproval: () => true,
  preview: (i) => `Book ${i.name} into class session ${i.session_id}`,
  async run(ctx, input) {
    const who = { name: input.name, email: input.email ?? null, phone: input.phone ?? null, contactId: input.contact_id ?? null };
    try {
      const booked = await bookSeat(ctx.userId, input.session_id, { ...who, source: "agent" });
      return { ok: true, summary: `Seat booked for ${input.name}${booked.packId ? " (pack credit used)" : ""}`, data: { seat_id: booked.seat.id, pack_id: booked.packId } };
    } catch (err) {
      if (err instanceof ClassError && err.code === "full" && input.waitlist_if_full) {
        try {
          const entry = await joinWaitlist(ctx.userId, { sessionId: input.session_id, ...who });
          return { ok: true, summary: `Class full: ${input.name} is #${entry.position} on the waitlist`, data: { waitlist_id: entry.id, position: entry.position } };
        } catch (e) {
          return fail(errMsg(e));
        }
      }
      return fail(errMsg(err));
    }
  },
});

/* ---------- jobs.create ---------- */
const CreateInput = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
  contact_id: z.string().max(100).optional(),
  priority: z.enum(JOB_PRIORITIES).optional(),
  address: z.string().max(300).optional(),
  from_kind: z.enum(["booking", "quote", "ticket"]).optional(),
  from_id: z.string().max(100).optional(),
  checklist_template_id: z.string().max(100).optional(),
});
registerTool<z.infer<typeof CreateInput>>({
  name: "jobs.create",
  module: "jobs",
  description: "Create a field-service job, either from scratch (title, address, priority) or from an existing booking, quote or ticket (from_kind + from_id). Needs approval.",
  input: CreateInput,
  parameters: {
    type: "object",
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      contact_id: { type: "string" },
      priority: { type: "string", enum: [...JOB_PRIORITIES] },
      address: { type: "string", description: "Site address on one line" },
      from_kind: { type: "string", enum: ["booking", "quote", "ticket"] },
      from_id: { type: "string" },
      checklist_template_id: { type: "string" },
    },
  },
  scope: "write",
  risk: "low",
  requiresApproval: () => true,
  preview: (i) => (i.from_kind ? `Create a job from ${i.from_kind} ${i.from_id ?? ""}` : `Create job "${i.title ?? ""}"`),
  async run(ctx, input) {
    try {
      const extra = { ...(input.checklist_template_id ? { checklist_template_id: input.checklist_template_id } : {}) };
      const job = input.from_kind && input.from_id
        ? await createJobFrom(ctx.userId, input.from_kind, input.from_id, extra, "agent")
        : input.title
          ? await createJob(ctx.userId, { title: input.title, description: input.description ?? null, contact_id: input.contact_id ?? null, priority: input.priority, site_address: input.address ? { line1: input.address } : null, ...extra }, "agent")
          : null;
      if (!job) return fail("Give a title, or from_kind + from_id");
      return { ok: true, summary: `Created ${job.number}: ${job.title}`, data: { job_id: job.id, number: job.number, status: job.status } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- jobs.assign ---------- */
const AssignInput = z.object({
  job_id: z.string().min(1).max(100),
  starts_at: z.string().datetime({ offset: true }),
  duration_minutes: z.number().int().min(5).max(1440).optional(),
  staff_ids: z.array(z.string().min(1).max(100)).min(1).max(10),
  resource_id: z.string().max(100).optional(),
});
registerTool<z.infer<typeof AssignInput>>({
  name: "jobs.assign",
  module: "jobs",
  description: "Schedule a job and assign technicians (and optionally a vehicle). Refuses when someone is off shift, on leave or busy, and returns the conflicts so you can pick another time. Needs approval.",
  input: AssignInput,
  parameters: {
    type: "object",
    properties: {
      job_id: { type: "string" },
      starts_at: { type: "string", description: "ISO start" },
      duration_minutes: { type: "integer" },
      staff_ids: { type: "array", items: { type: "string" } },
      resource_id: { type: "string" },
    },
    required: ["job_id", "starts_at", "staff_ids"],
  },
  scope: "write",
  risk: "medium",
  requiresApproval: () => true,
  preview: (i) => `Assign job ${i.job_id} to ${i.staff_ids.length} technician(s) at ${i.starts_at}`,
  async run(ctx, input) {
    try {
      const r = await scheduleJob(ctx.userId, input.job_id, { scheduled_start: input.starts_at, duration_minutes: input.duration_minutes, assigned_staff_ids: input.staff_ids, resource_id: input.resource_id ?? null }, "agent");
      return { ok: true, summary: `${r.job.number} scheduled for ${r.job.scheduled_start}`, data: { job_id: r.job.id, status: r.job.status } };
    } catch (err) {
      if (err instanceof JobError && err.code === "conflict") return { ok: false, summary: err.message, error: err.message, data: { conflicts: err.detail } };
      return fail(errMsg(err));
    }
  },
});

/* ---------- jobs.status ---------- */
const StatusInput = z.object({
  job_id: z.string().min(1).max(100),
  status: z.enum(["en_route", "on_site", "completed", "cancelled"]).optional(),
  note: z.string().trim().max(2000).optional(),
});
registerTool<z.infer<typeof StatusInput>>({
  name: "jobs.status",
  module: "jobs",
  description: "Read a job, add a timeline note, or move it en_route / on_site / completed / cancelled. A note alone runs immediately; any status change needs approval (completion consumes parts, logs labour and files the report).",
  input: StatusInput,
  parameters: {
    type: "object",
    properties: {
      job_id: { type: "string" },
      status: { type: "string", enum: ["en_route", "on_site", "completed", "cancelled"] },
      note: { type: "string" },
    },
    required: ["job_id"],
  },
  scope: "write",
  risk: "low",
  requiresApproval: (i) => Boolean(i.status),
  preview: (i) => (i.status ? `Move job ${i.job_id} to ${i.status}` : `Note on job ${i.job_id}`),
  async run(ctx, input) {
    try {
      if (input.status) {
        const r = await setJobStatus(ctx.userId, input.job_id, input.status, { note: input.note ?? null, actor: "agent", skipInvoice: true });
        return { ok: true, summary: `${r.job.number} is now ${r.job.status}${r.completion?.warnings.length ? ` (warnings: ${r.completion.warnings.join("; ")})` : ""}`, data: { job_id: r.job.id, status: r.job.status } };
      }
      if (input.note) await addJobNote(ctx.userId, input.job_id, input.note, "agent");
      const job = await getJob(ctx.userId, input.job_id);
      if (!job) return fail("Job not found");
      return { ok: true, summary: `${job.number} (${job.status})${input.note ? ": note added" : ""}`, data: { job_id: job.id, number: job.number, status: job.status, scheduled_start: job.scheduled_start, assigned_staff_ids: job.assigned_staff_ids, checklist_open: job.checklist.filter((c) => !c.done).length } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
