import { NextResponse, type NextRequest } from "next/server";
import { paramId, posError, posScope, NO_STORE } from "@/lib/pos/http";
import { sessionDrawer } from "@/lib/pos/reports";
import { getSessionRow, listCashMovements, toSessionDTO } from "@/lib/pos/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(false);
    const row = await getSessionRow(scope.dataId, await paramId(ctx));
    if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const [drawer, movements] = await Promise.all([sessionDrawer(scope.dataId, row), listCashMovements(scope.dataId, row.id)]);
    return NextResponse.json({ session: toSessionDTO(row), drawer, movements }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.sessions.id.GET");
  }
}
