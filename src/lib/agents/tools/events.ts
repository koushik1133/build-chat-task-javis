import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { formatMoney } from "@/lib/money/items";
import { EVENT_KINDS, LOCATION_KINDS, formatTicketCode } from "@/lib/ticketing/pure";
import { createEvent, getEvent, getEventBySlug, listEvents } from "@/lib/ticketing/store";
import { salesSummary } from "@/lib/ticketing/lifecycle";
import { listAttendees } from "@/lib/ticketing/tickets";

/** Events & ticketing tools: sales summary and attendee lookup (read); create a draft event (approval-gated). Scoped to ctx.userId (org data id). */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function findEvent(dataId: string, ref: { event_id?: string; slug?: string }) {
  if (ref.event_id) return getEvent(dataId, ref.event_id);
  if (ref.slug) return getEventBySlug(dataId, ref.slug);
  return null;
}

/* ---------- events.sales_summary ---------- */
const SalesInput = z.object({ event_id: z.string().max(100).optional(), slug: z.string().max(64).optional() });
registerTool<z.infer<typeof SalesInput>>({
  name: "events.sales_summary",
  module: "events",
  description: "Ticket sales for one event (by event_id or slug): tickets sold, checked in, remaining capacity, net revenue, refunds, per ticket type, and a 30-day daily series. Without an event, lists upcoming events with sold counts.",
  input: SalesInput,
  parameters: {
    type: "object",
    properties: {
      event_id: { type: "string", description: "Event id" },
      slug: { type: "string", description: "Event link name (slug)" },
    },
  },
  scope: "read",
  preview: (i) => (i.event_id || i.slug ? `Read ticket sales for ${i.slug ?? i.event_id}` : "List upcoming events"),
  async run(ctx, input) {
    try {
      if (!input.event_id && !input.slug) {
        const events = await listEvents(ctx.userId, { upcoming: true, limit: 20 });
        return { ok: true, summary: `${events.length} upcoming event${events.length === 1 ? "" : "s"}`, data: { events: events.map((e) => ({ id: e.id, slug: e.slug, title: e.title, status: e.status, starts_at: e.starts_at, capacity: e.capacity, seats_taken: e.seats_taken })) } };
      }
      const e = await findEvent(ctx.userId, input);
      if (!e) return fail("Event not found");
      const s = await salesSummary(ctx.userId, e.id);
      return {
        ok: true,
        summary: `${e.title}: ${s.sold} sold${s.capacity ? ` of ${s.capacity}` : ""}, ${s.checked_in} checked in, net ${formatMoney(s.revenue_minor, s.currency)}${s.refunded_minor > 0 ? `, ${formatMoney(s.refunded_minor, s.currency)} refunded` : ""}`,
        data: { event: { id: e.id, slug: e.slug, title: e.title, status: e.status, starts_at: e.starts_at }, sales: s },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- events.attendee_lookup ---------- */
const LookupInput = z.object({ q: z.string().trim().min(2).max(120), event_id: z.string().max(100).optional(), slug: z.string().max(64).optional(), limit: z.number().int().min(1).max(50).optional() });
registerTool<z.infer<typeof LookupInput>>({
  name: "events.attendee_lookup",
  module: "events",
  description: "Find ticket holders of an event by name, email or ticket code. Returns status (valid, checked_in, refunded, transferred, void), ticket type and check-in time.",
  input: LookupInput,
  parameters: {
    type: "object",
    properties: {
      q: { type: "string", description: "Name, email or ticket code" },
      event_id: { type: "string", description: "Event id" },
      slug: { type: "string", description: "Event link name (slug)" },
      limit: { type: "integer", description: "Max rows (default 20)" },
    },
    required: ["q"],
  },
  scope: "read",
  preview: (i) => `Look up attendees matching "${i.q}"`,
  async run(ctx, input) {
    try {
      const e = await findEvent(ctx.userId, input);
      if (!e) return fail("Event not found (pass event_id or slug)");
      const rows = await listAttendees(ctx.userId, e.id, { q: input.q, limit: input.limit ?? 20 });
      return {
        ok: true,
        summary: `${rows.length} attendee${rows.length === 1 ? "" : "s"} matching "${input.q}" at ${e.title}`,
        data: { attendees: rows.map((t) => ({ id: t.id, code: formatTicketCode(t.code), name: t.holder_name, email: t.holder_email, ticket_type: t.ticket_type_name, status: t.status, checked_in_at: t.checked_in_at, gate: t.checked_in_gate })) },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- events.create_draft ---------- */
const CreateInput = z.object({
  title: z.string().trim().min(1).max(200),
  starts_at: z.string().datetime({ offset: true }),
  ends_at: z.string().datetime({ offset: true }),
  timezone: z.string().max(64).optional(),
  kind: z.enum(EVENT_KINDS).optional(),
  location_kind: z.enum(LOCATION_KINDS).optional(),
  venue_name: z.string().max(200).optional(),
  venue_address: z.string().max(500).optional(),
  summary: z.string().max(300).optional(),
  capacity: z.number().int().min(1).max(1_000_000).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
});
registerTool<z.infer<typeof CreateInput>>({
  name: "events.create_draft",
  module: "events",
  description: "Create a DRAFT event (not on sale, nothing public). Ticket types, the description and publishing are done by a person on the Events page. Always needs approval.",
  input: CreateInput,
  parameters: {
    type: "object",
    properties: {
      title: { type: "string" },
      starts_at: { type: "string", description: "ISO 8601 with offset" },
      ends_at: { type: "string", description: "ISO 8601 with offset" },
      timezone: { type: "string", description: "IANA time zone, e.g. Europe/London" },
      kind: { type: "string", enum: [...EVENT_KINDS] },
      location_kind: { type: "string", enum: [...LOCATION_KINDS] },
      venue_name: { type: "string" },
      venue_address: { type: "string" },
      summary: { type: "string", description: "One-line teaser" },
      capacity: { type: "integer", description: "Total seats (omit for no event-wide cap)" },
      currency: { type: "string", description: "ISO 4217, e.g. EUR; defaults to the workspace currency" },
    },
    required: ["title", "starts_at", "ends_at"],
  },
  scope: "write",
  risk: "medium",
  requiresApproval: true,
  preview: (i) => `Create draft event "${i.title}" on ${i.starts_at.slice(0, 10)}`,
  async run(ctx, input) {
    try {
      const e = await createEvent(ctx.userId, { ...input, capacity: input.capacity ?? null }, null);
      return { ok: true, summary: `Draft event "${e.title}" created (${e.slug}); add ticket types and publish it from the Events page`, data: { id: e.id, slug: e.slug, status: e.status, url: `/events?event=${e.id}` } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
