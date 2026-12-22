import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { paramId, parseBody } from "@/lib/money/http";
import { PaymentsNotSetUpError } from "@/lib/payments/errors";
import { emailInvoicePayLink } from "@/lib/memberships/pay-link-email";
import { schedulingError } from "@/lib/scheduling/http";
import { PAYMENT_METHODS, getPackView, packInvoiceToPay, recordPackPayment, releasePack, withoutMoney } from "@/lib/scheduling/packs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const pack = await getPackView(scope.dataId, await paramId(ctx));
    if (!pack) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ pack: scope.can("billing", false) ? pack : withoutMoney(pack) });
  } catch (err) {
    return schedulingError(err, "packs.id.GET");
  }
}

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("record_payment"), method: z.enum(PAYMENT_METHODS), reference: z.string().trim().max(120).nullable().optional() }).strict(),
  z.object({ action: z.literal("send_pay_link") }).strict(),
  z.object({ action: z.literal("release") }).strict(),
]);

/** POST /api/packs/[id] { action: record_payment | send_pay_link | release } */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    if (!scope.can("billing", true)) return NextResponse.json({ error: "forbidden", detail: "This needs billing access" }, { status: 403 });
    const id = await paramId(ctx);
    const body = await parseBody(req, Action);
    if (!body.ok) return body.res;
    const a = body.data;
    let payUrl: string | null = null;
    let emailed = false;
    let warning: string | null = null;
    let pack;
    if (a.action === "record_payment") {
      pack = await recordPackPayment(scope.dataId, id, { method: a.method, reference: a.reference ?? null });
    } else if (a.action === "release") {
      pack = await releasePack(scope.dataId, id);
    } else {
      const invoiceId = await packInvoiceToPay(scope.dataId, id);
      try {
        const sent = await emailInvoicePayLink(scope.dataId, invoiceId);
        payUrl = sent.url;
        emailed = sent.emailed;
        if (!sent.emailed) warning = "The customer has no email address. Copy the pay link and send it yourself.";
      } catch (err) {
        if (err instanceof PaymentsNotSetUpError) return NextResponse.json({ error: "payments_not_set_up", detail: err.message }, { status: 409 });
        throw err;
      }
      pack = await getPackView(scope.dataId, id);
    }
    await recordAudit(scope, { action: `session_pack.${a.action}`, entity: "session_pack", entityId: id, req });
    return NextResponse.json({ pack, pay_url: payUrl, emailed, warning });
  } catch (err) {
    return schedulingError(err, "packs.id.POST");
  }
}
