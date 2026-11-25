import { z } from "zod";
import { Id, ListQuery } from "./schemas";
import { JOB_PRIORITIES, JOB_STATUSES, RESOURCE_KINDS, SESSION_STATUSES } from "@/lib/scheduling/pure";

/** API v1 schemas for scheduling 2.0 (resources, class sessions) and field service jobs (Phase 12 lane C). */

const Iso = z.string().min(1).max(40).describe("ISO-8601 timestamp");

export const Resource = z.object({
  id: Id,
  kind: z.enum(RESOURCE_KINDS),
  name: z.string(),
  location_id: z.string().nullable().describe("Inventory location (a vehicle's van stock)"),
  capacity: z.number().int(),
  active: z.boolean(),
  created_at: Iso,
  updated_at: Iso,
});
export const ResourceListQuery = ListQuery.extend({ kind: z.enum(RESOURCE_KINDS).optional() });

export const ClassSession = z.object({
  id: Id,
  booking_type_id: z.string(),
  type_name: z.string(),
  starts_at: Iso,
  ends_at: Iso,
  staff_id: z.string().nullable(),
  staff_name: z.string().nullable(),
  resource_id: z.string().nullable(),
  resource_name: z.string().nullable(),
  capacity: z.number().int(),
  booked_count: z.number().int(),
  waitlist_count: z.number().int(),
  status: z.enum(SESSION_STATUSES),
  recurrence_id: z.string().nullable(),
});
export const ClassSessionListQuery = ListQuery.extend({
  from: z.string().datetime({ offset: true }).optional().describe("Sessions starting at/after (default: yesterday)"),
  to: z.string().datetime({ offset: true }).optional().describe("Sessions starting before (default: from + 30 days)"),
  booking_type_id: Id.optional(),
  status: z.enum(SESSION_STATUSES).optional(),
});

export const ServiceJob = z.object({
  id: Id,
  number: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  contact_id: z.string().nullable(),
  address_text: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  priority: z.enum(JOB_PRIORITIES),
  status: z.enum(JOB_STATUSES),
  scheduled_start: Iso.nullable(),
  scheduled_end: Iso.nullable(),
  assigned_staff_ids: z.array(z.string()),
  resource_id: z.string().nullable(),
  booking_id: z.string().nullable(),
  quote_id: z.string().nullable(),
  ticket_id: z.string().nullable(),
  project_id: z.string().nullable(),
  record_id: z.string().nullable(),
  checklist: z.array(z.object({ id: z.string(), label: z.string(), required: z.boolean(), done: z.boolean(), notes: z.string().nullable(), photo_ids: z.array(z.string()) })),
  parts: z.array(z.object({ product_id: z.string(), qty: z.number().int() })),
  labour_minutes: z.number().int(),
  en_route_at: Iso.nullable(),
  on_site_at: Iso.nullable(),
  completed_at: Iso.nullable(),
  invoice_id: z.string().nullable(),
  report_attachment_id: z.string().nullable(),
  created_at: Iso,
  updated_at: Iso,
});
export const ServiceJobListQuery = ListQuery.extend({
  status: z.enum(JOB_STATUSES).optional(),
  staff_id: Id.optional().describe("Jobs assigned to this staff member"),
  q: z.string().max(200).optional().describe("Search title / number"),
});
