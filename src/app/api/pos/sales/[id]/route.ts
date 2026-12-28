import { NextResponse, type NextRequest } from "next/server";
import { paramId, posError, posScope, NO_STORE } from "@/lib/pos/http";
import { discardParkedSale, getSale } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(false);
    const sale = await getSale(scope.dataId, await paramId(ctx));
    if (!sale) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ sale }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.sales.id.GET");
  }
}

/** DELETE — discard a parked sale (completed sales are voided or refunded instead). */
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    const ok = await discardParkedSale(scope.dataId, await paramId(ctx));
    if (!ok) return NextResponse.json({ error: "not_found", detail: "No parked sale with that id" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return posError(err, "pos.sales.id.DELETE");
  }
}
