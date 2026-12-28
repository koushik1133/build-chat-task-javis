import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { bookContact, ConvertError, draftQuoteForContact } from "@/lib/crm/convert";
import { contactForSubmission } from "@/lib/forms/convert";
import { getSubmission, setSubmissionStatus } from "@/lib/forms/store";
import { parseBody } from "@/lib/money/http";
import { idParam, salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z
  .object({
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

const refuse = (status: number, error: string, detail: string) => NextResponse.json({ error, detail }, { status });

/** POST {to: "customer" | "quote" | "booking"}: one click from a form answer to the next step. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, Body);
  if (!body.ok) return body.res;
  const { to, booking } = body.data;
  if (to === "booking" && !booking) return refuse(400, "invalid_body", "Pick a date and time.");
  const { scope } = s;
  if (to === "quote" && !scope.can("billing", true)) return refuse(403, "forbidden", "Your role cannot make quotes.");
  if (to === "booking" && !scope.can("calendar", true)) return refuse(403, "forbidden", "Your role cannot change the calendar.");

  try {
    const sub = await getSubmission(scope.dataId, await idParam(ctx));
    if (!sub) return refuse(404, "not_found", "That answer is no longer there.");
    if (sub.status === "spam") return refuse(409, "conflict", "This answer is marked as spam. Change its status first.");

    const { contact, created, message } = await contactForSubmission(scope.dataId, sub, to === "customer" ? "customer" : "prospect");
    let result: Record<string, unknown> = {};
    let href = `/crm/${encodeURIComponent(contact.id)}`;
    if (to === "quote") {
      const { quote } = await draftQuoteForContact(scope.dataId, contact.id, message);
      result = { quote: { id: quote.id, number: quote.number } };
      href = "/billing";
    } else if (to === "booking" && booking) {
      const { booking: made } = await bookContact(scope.dataId, contact.id, { startsAt: booking.startsAt, bookingTypeId: booking.bookingTypeId ?? null, durationMinutes: booking.durationMinutes, notes: message });
      result = { booking: { id: made.id, starts_at: made.starts_at } };
      href = "/calendar";
    }
    const submission = sub.status === "new" ? await setSubmissionStatus(scope.dataId, sub.id, "reviewed") : await getSubmission(scope.dataId, sub.id);
    void recordAudit(scope, { action: "convert", entity: "crm_contact", entityId: contact.id, after: { from: "form enquiry", submission: sub.id, to, created }, req });
    return NextResponse.json({ ok: true, to, created, contact: { id: contact.id, full_name: contact.full_name, lifecycle: contact.lifecycle }, href, submission, ...result }, { status: created ? 201 : 200 });
  } catch (err) {
    if (err instanceof ConvertError) return refuse(err.status, err.status === 409 ? "conflict" : err.status === 404 ? "not_found" : "invalid_request", err.message);
    return salesError(err, "form.submission.convert");
  }
}
