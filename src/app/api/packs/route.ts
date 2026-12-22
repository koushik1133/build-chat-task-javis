import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { upsertBookingContact } from "@/lib/calendar/booking";
import { parseBody } from "@/lib/money/http";
import { PaymentsNotSetUpError } from "@/lib/payments/errors";
import { emailInvoicePayLink } from "@/lib/memberships/pay-link-email";
import { schedulingError } from "@/lib/scheduling/http";
import { PackInputSchema, PAYMENT_METHODS, PackError, createPack, getPackView, listPackViews, recordPackPayment, withoutMoney } from "@/lib/scheduling/packs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/packs?contact_id= : packs with the customer's name, price and whether they are paid. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const packs = await listPackViews(scope.dataId, { contactId: req.nextUrl.searchParams.get("contact_id") });
    // Prices and invoice numbers are billing's: a calendar-only role sees whether a pack is paid, not what it cost.
    return NextResponse.json({ packs: scope.can("billing", false) ? packs : packs.map(withoutMoney) });
  } catch (err) {
    return schedulingError(err, "packs.GET");
  }
}

const SellSchema = PackInputSchema.omit({ contact_id: true })
  .extend({
    contact_id: z.string().min(1).max(100).optional(),
    /** A customer typed in: matched by email, created when new. */
    contact: z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320), phone: z.string().trim().max(40).optional() }).strict().optional(),
    /** What happens to the invoice now: nothing yet, paid by hand (cash, bank, other), or a pay link is emailed. */
    payment: z.enum(["none", "pay_link", ...PAYMENT_METHODS]).default("none"),
    reference: z.string().trim().max(120).nullable().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.contact_id) !== Boolean(v.contact), { message: "Choose a customer, or type a new one" })
  .refine((v) => v.payment === "none" || (v.price_minor ?? 0) > 0, { message: "A pack without a price has nothing to pay" });

/** POST /api/packs: sell (or, with no price, grant) a pack to a customer and optionally take payment or send a pay link. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, SellSchema);
    if (!body.ok) return body.res;
    const { payment, reference, contact, ...rest } = body.data;
    if ((rest.price_minor ?? 0) > 0 && !scope.can("billing", true)) return NextResponse.json({ error: "forbidden", detail: "Selling a pack needs billing access" }, { status: 403 });
    let contactId = rest.contact_id;
    if (!contactId) {
      const c = contact as NonNullable<typeof contact>;
      const up = await upsertBookingContact(scope.dataId, { name: c.name, email: c.email, phone: c.phone ?? null });
      if (!up) throw new PackError("The customer could not be saved", 500);
      contactId = up.id;
    }
    const pack = await createPack(scope.dataId, { ...rest, contact_id: contactId });
    void recordAudit(scope, { action: "session_pack.sold", entity: "session_pack", entityId: pack.id, after: { sessions: pack.total, invoice_id: pack.invoice_id, payment }, req });
    let view = (await getPackView(scope.dataId, pack.id)) ?? pack;
    let warning: string | null = null;
    let payUrl: string | null = null;
    let emailed = false;
    if (payment === "pay_link") {
      try {
        const sent = await emailInvoicePayLink(scope.dataId, pack.invoice_id as string);
        payUrl = sent.url;
        emailed = sent.emailed;
        if (!sent.emailed) warning = "The customer has no email address. Copy the pay link and send it yourself.";
      } catch (err) {
        warning = err instanceof PaymentsNotSetUpError ? "The pack was created, but online payment is not set up, so no pay link was sent. Record the payment instead." : "The pack was created, but the pay link could not be made.";
      }
    } else if (payment !== "none") {
      view = await recordPackPayment(scope.dataId, pack.id, { method: payment, reference: reference ?? null });
    }
    return NextResponse.json({ pack: view, pay_url: payUrl, emailed, warning }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "packs.POST");
  }
}
