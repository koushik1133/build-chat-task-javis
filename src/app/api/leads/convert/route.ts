import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse, type Scope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { rateLimitAsync } from "@/lib/request-limits";
import { parseLeadData } from "@/lib/leads/parse";
import { bookContact, contactForLead, ConvertError, draftQuoteForContact, loadLead, type WantedStage } from "@/lib/crm/convert";

export const dynamic = "force-dynamic";

const Body = z
  .object({
    leadId: z.string().min(1).max(100),
    to: z.enum(["customer", "quote", "booking"]),
    booking: z
      .object({
        startsAt: z.string().min(10).max(40),
        bookingTypeId: z.string().max(100).nullable().optional(),
        durationMinutes: z.number().int().min(5).max(1440).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

function forbidden(scope: Scope, area: "crm" | "billing" | "calendar"): NextResponse | null {
  return scope.can(area, true) ? null : NextResponse.json({ error: "forbidden", detail: `Your role cannot change ${area === "crm" ? "customers" : area === "billing" ? "quotes" : "the calendar"}.` }, { status: 403 });
}

/**
 * POST /api/leads/convert {leadId, to: "customer" | "quote" | "booking"} — one click from an enquiry to the next step.
 * It reuses the customer already linked or with the same email, never makes a second one, and returns where to look.
 */
export async function POST(req: Request) {
  let scope: Scope;
  try {
    scope = await requireScope({ area: "leads", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const { leadId, to, booking } = parsed.data;
  if (to === "booking" && !booking) return NextResponse.json({ error: "invalid_body", detail: "Pick a date and time." }, { status: 400 });

  const denied = forbidden(scope, "crm") ?? (to === "quote" ? forbidden(scope, "billing") : to === "booking" ? forbidden(scope, "calendar") : null);
  if (denied) return denied;
  if (!(await rateLimitAsync(`lead-convert:${scope.dataId}`, 120, 60 * 60 * 1000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

  try {
    const lead = await loadLead(scope.dataId, leadId);
    if (!lead) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const fields = parseLeadData(lead.data);
    const { contact, created } = await contactForLead(scope.dataId, lead, fields, to === "customer" ? "customer" : ("prospect" as WantedStage));

    let result: Record<string, unknown> = {};
    let href = `/crm/${encodeURIComponent(contact.id)}`;
    if (to === "quote") {
      const { quote } = await draftQuoteForContact(scope.dataId, contact.id, fields.message);
      result = { quote: { id: quote.id, number: quote.number } };
      href = "/billing";
    } else if (to === "booking" && booking) {
      const { booking: made } = await bookContact(scope.dataId, contact.id, { startsAt: booking.startsAt, bookingTypeId: booking.bookingTypeId ?? null, durationMinutes: booking.durationMinutes, notes: fields.message });
      result = { booking: { id: made.id, starts_at: made.starts_at } };
      href = "/calendar";
    }
    void recordAudit(scope, { action: "convert", entity: "crm_contact", entityId: contact.id, after: { from: "website enquiry", lead: leadId, to, created }, req });
    return NextResponse.json({ ok: true, to, created, contact: { id: contact.id, full_name: contact.full_name, lifecycle: contact.lifecycle }, href, ...result }, { status: created ? 201 : 200 });
  } catch (err) {
    if (err instanceof ConvertError) return NextResponse.json({ error: err.status === 409 ? "conflict" : err.status === 404 ? "not_found" : "invalid_request", detail: err.message }, { status: err.status });
    console.error("[leads:convert]", err);
    return NextResponse.json({ error: "internal_error", detail: "Could not do that. Nothing was lost; try again." }, { status: 500 });
  }
}
