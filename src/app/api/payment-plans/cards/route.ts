import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { queryOne } from "@/lib/dsql";
import { parseBody } from "@/lib/money/http";
import { CurrencySchema } from "@/lib/money/items";
import { listCharges, listMethods, requestCard } from "@/lib/payment-plans/cards";
import { PayFlexError, payFlexError } from "@/lib/payment-plans/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const contactId = req.nextUrl.searchParams.get("contact_id");
    const [methods, charges] = await Promise.all([listMethods(scope.dataId, { contactId, includeRemoved: true }), listCharges(scope.dataId)]);
    return NextResponse.json({ methods, charges });
  } catch (err) {
    return payFlexError(err, "payment-plans.cards.GET");
  }
}

const Body = z
  .object({ contact_id: z.string().min(1).max(100), max_charge_minor: z.number().int().min(1).max(1_000_000_000), currency: CurrencySchema, booking_id: z.string().min(1).max(100).nullable().optional() })
  .strict();

/** POST: ask a customer to save a card up to a stated amount. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const b = body.data;
    if (b.booking_id && !(await queryOne(`SELECT id FROM bookings WHERE id = $1 AND user_id = $2 AND contact_id = $3`, [b.booking_id, scope.dataId, b.contact_id]))) throw new PayFlexError("not_found", "Booking not found", 404);
    const out = await requestCard(scope.dataId, { contactId: b.contact_id, maxChargeMinor: b.max_charge_minor, currency: b.currency, bookingId: b.booking_id ?? null, createdBy: scope.userId, notify: true });
    await recordAudit(scope, { action: "card.request", entity: "saved_payment_method", entityId: out.method.id, after: { contact_id: b.contact_id, max_charge_minor: b.max_charge_minor }, req });
    return NextResponse.json({ method: out.method, url: out.url }, { status: 201 });
  } catch (err) {
    return payFlexError(err, "payment-plans.cards.POST");
  }
}
