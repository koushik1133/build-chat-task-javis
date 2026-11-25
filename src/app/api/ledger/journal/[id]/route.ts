import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { JournalInputSchema, deleteDraft, getEntry, updateDraft } from "@/lib/ledger/journal";
import { paramId, parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing" });
    const entry = await getEntry(scope.dataId, await paramId(ctx));
    if (!entry) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ entry });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.entry.GET");
  }
}

/** PATCH a draft (same body as create). */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, JournalInputSchema, 256_000);
    if (!body.ok) return body.res;
    const entry = await updateDraft(scope.dataId, id, body.data);
    void recordAudit(scope, { action: "ledger.journal_updated", entity: "journal_entry", entityId: id, after: { status: entry.status, entry_date: entry.entry_date }, req });
    return NextResponse.json({ entry });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.entry.PATCH");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const ok = await deleteDraft(scope.dataId, id);
    if (!ok) return NextResponse.json({ error: "not_found" }, { status: 404 });
    void recordAudit(scope, { action: "ledger.journal_deleted", entity: "journal_entry", entityId: id, req });
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.entry.DELETE");
  }
}
