import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { postDraft } from "@/lib/ledger/journal";
import { paramId } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — post a balanced draft (rejected with 409 period_closed when its period is closed). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const entry = await postDraft(scope.dataId, id);
    void recordAudit(scope, { action: "ledger.journal_posted", entity: "journal_entry", entityId: id, after: { number: entry.number, total_minor: entry.total_minor ?? 0 }, req });
    return NextResponse.json({ entry });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.entry.post");
  }
}
