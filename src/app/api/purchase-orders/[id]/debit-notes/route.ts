import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { financeErrorResponse } from "@/lib/finance/http";
import { createDebitNote, DebitNoteInputSchema, listDebitNotes, returnableForPurchaseOrder } from "@/lib/procurement/debit-notes";
import { getPurchaseOrder } from "@/lib/procurement/purchase-orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** GET /api/purchase-orders/[id]/debit-notes — the order's debit notes and how many units of each product can still go back. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing" });
    const po = await getPurchaseOrder(scope.dataId, await paramId(ctx));
    if (!po) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const [debit_notes, returnable] = await Promise.all([listDebitNotes(scope.dataId, { purchaseOrderId: po.id }), returnableForPurchaseOrder(scope.dataId, po)]);
    return NextResponse.json({ debit_notes, returnable });
  } catch (err) {
    return financeErrorResponse(err, "purchase-orders.id.debit-notes.GET");
  }
}

/** POST /api/purchase-orders/[id]/debit-notes { lines: [{product_id, qty, unit_minor?}], reason?, location_id?, request_key? } — return goods to the supplier. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, DebitNoteInputSchema, 64_000);
    if (!body.ok) return body.res;
    const out = await createDebitNote(scope.dataId, await paramId(ctx), body.data, scope.userId);
    return NextResponse.json(out, { status: 201 });
  } catch (err) {
    return financeErrorResponse(err, "purchase-orders.id.debit-notes.POST");
  }
}
