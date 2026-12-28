import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { bookContact, ConvertError, draftQuoteForContact } from "@/lib/crm/convert";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Body = z.union([
  z.object({ to: z.literal("quote") }).strict(),
  z.object({ to: z.literal("booking"), booking: z.object({ startsAt: z.string().min(10).max(40), bookingTypeId: z.string().max(100).nullable().optional(), durationMinutes: z.number().int().min(5).max(1440).optional() }).strict() }).strict(),
]);

/** POST /api/crm/contacts/:id/actions {to: "quote"} or {to: "booking", booking: {startsAt}} — start the next step for a customer. */
export async function POST(req: Request, { params }: Ctx) {
  let scope;
  try {
    scope = await requireScope({ area: "crm", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const area = parsed.data.to === "quote" ? "billing" : "calendar";
  if (!scope.can(area, true)) return NextResponse.json({ error: "forbidden", detail: `Your role cannot change ${area === "billing" ? "quotes" : "the calendar"}.` }, { status: 403 });
  const { id } = await params;
  try {
    if (parsed.data.to === "quote") {
      const { quote, contact } = await draftQuoteForContact(scope.dataId, id, null);
      void recordAudit(scope, { action: "create", entity: "quote", entityId: quote.id, after: { from: "customer record", contact: contact.id }, req });
      return NextResponse.json({ ok: true, href: "/billing", quote: { id: quote.id, number: quote.number } }, { status: 201 });
    }
    const b = parsed.data.booking;
    const { booking } = await bookContact(scope.dataId, id, { startsAt: b.startsAt, bookingTypeId: b.bookingTypeId ?? null, durationMinutes: b.durationMinutes });
    return NextResponse.json({ ok: true, href: "/calendar", booking: { id: booking.id, starts_at: booking.starts_at } }, { status: 201 });
  } catch (err) {
    if (err instanceof ConvertError) return NextResponse.json({ error: err.status === 409 ? "conflict" : err.status === 404 ? "not_found" : "invalid_request", detail: err.message }, { status: err.status });
    console.error("[crm:actions]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
