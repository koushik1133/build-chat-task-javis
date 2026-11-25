import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { ReverseSchema, reverseEntry } from "@/lib/ledger/journal";
import { paramId, parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { entry_date?, memo? } — mirror entry; the original becomes `reversed`. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, ReverseSchema);
    if (!body.ok) return body.res;
    const entry = await reverseEntry(scope.dataId, id, { entry_date: body.data.entry_date, memo: body.data.memo, actorId: scope.userId });
    void recordAudit(scope, { action: "ledger.journal_reversed", entity: "journal_entry", entityId: id, after: { reversal_id: entry.id, number: entry.number }, req });
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.entry.reverse");
  }
}
