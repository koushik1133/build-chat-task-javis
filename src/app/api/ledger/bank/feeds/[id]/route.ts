import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { disconnectBank } from "@/lib/bankfeeds/feeds";
import { ledgerErrorResponse, requireOwnerAdmin } from "@/lib/ledger/http";
import { paramId } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE — disconnect a bank and erase its token. Imported lines stay. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const denied = requireOwnerAdmin(scope.role);
    if (denied) return denied;
    const id = await paramId(ctx);
    await disconnectBank(scope.dataId, id);
    void recordAudit(scope, { action: "ledger.bank_feed_disconnected", entity: "bank_feed", entityId: id, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.feeds.DELETE");
  }
}
