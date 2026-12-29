import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { restoreRecord } from "@/lib/records/store";
import { recordsErrorResponse, resolveType, type TypeIdCtx } from "@/lib/records/http";

export const runtime = "nodejs";

/** Bring back a deleted record. 404 when it is not in this workspace, not of this type, or not deleted. */
export async function POST(req: NextRequest, ctx: TypeIdCtx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { type: typeParam, id } = await ctx.params;
    const t = await resolveType(scope.dataId, typeParam);
    if (!t.ok) return t.res;
    const record = await restoreRecord(scope.dataId, t.type, id, scope.userId);
    if (!record) return NextResponse.json({ error: "not_found" }, { status: 404 });
    void recordAudit(scope, { action: "record.restored", entity: "record", entityId: id, after: { type: t.type.slug }, req }).catch(() => undefined);
    return NextResponse.json({ record });
  } catch (err) {
    return recordsErrorResponse(err, "records.type.id.restore.POST");
  }
}
