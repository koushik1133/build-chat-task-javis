import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { pdfResponse } from "@/lib/pdf/documents";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { buildReceiptPdf, getReceiptRow, reissueReceipt, resendReceipt, toReceiptDTO, voidReceipt } from "@/lib/fundraising/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/fundraising/receipts/[id] — JSON, or the PDF with ?format=pdf. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const id = await paramId(ctx);
    const r = await getReceiptRow(scope.dataId, id);
    if (!r) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (new URL(req.url).searchParams.get("format") === "pdf") {
      const built = await buildReceiptPdf(scope.dataId, r);
      return pdfResponse({ ...built, signed: false }, "inline");
    }
    return NextResponse.json({ receipt: toReceiptDTO(r) });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.receipt.GET");
  }
}

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("void"), reason: z.string().trim().min(1).max(300) }).strict(),
  z.object({ action: z.literal("reissue"), reason: z.string().trim().max(300).optional() }).strict(),
  z.object({ action: z.literal("resend") }).strict(),
]);

/** POST /api/fundraising/receipts/[id] { action: void | reissue | resend } */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Action);
    if (!body.ok) return body.res;
    const a = body.data;
    if (a.action === "void") {
      const receipt = await voidReceipt(scope.dataId, id, a.reason);
      await recordAudit(scope, { action: "fund_receipt.void", entity: "fund_receipt", entityId: id, after: { number: receipt.number, reason: a.reason }, req });
      return NextResponse.json({ receipt });
    }
    if (a.action === "reissue") {
      const out = await reissueReceipt(scope.dataId, id, a.reason ?? "Re-issued");
      await recordAudit(scope, { action: "fund_receipt.reissue", entity: "fund_receipt", entityId: id, after: { new_receipt_id: out.receipt.id, number: out.receipt.number }, req });
      return NextResponse.json({ receipt: out.receipt }, { status: 201 });
    }
    const sent = await resendReceipt(scope.dataId, id);
    await recordAudit(scope, { action: "fund_receipt.resend", entity: "fund_receipt", entityId: id, after: { sent: sent.sent }, req });
    return NextResponse.json({ sent: sent.sent });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.receipt.POST");
  }
}
