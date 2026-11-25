import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { PackInputSchema, createPack, listPacks } from "@/lib/scheduling/packs";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/scheduling/packs?contact_id= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    return NextResponse.json({ packs: await listPacks(scope.dataId, { contactId: req.nextUrl.searchParams.get("contact_id") }) });
  } catch (err) {
    return schedulingError(err, "scheduling.packs.GET");
  }
}

/** POST /api/scheduling/packs — grant or sell (price_minor > 0 → draft invoice) session credits. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, PackInputSchema);
    if (!body.ok) return body.res;
    if (body.data.price_minor && !scope.can("billing", true)) return NextResponse.json({ error: "forbidden", detail: "Selling a pack needs billing access" }, { status: 403 });
    const pack = await createPack(scope.dataId, body.data);
    void recordAudit(scope, { action: "session_pack.created", entity: "session_pack", entityId: pack.id, after: { sessions: pack.total, invoice_id: pack.invoice_id }, req });
    return NextResponse.json({ pack }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "scheduling.packs.POST");
  }
}
