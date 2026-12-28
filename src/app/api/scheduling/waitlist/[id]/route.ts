import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { leaveWaitlist } from "@/lib/scheduling/classes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** DELETE /api/scheduling/waitlist/[id] — remove from the waitlist (the next person may be offered the seat). */
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const ok = await leaveWaitlist(scope.dataId, await paramId(ctx));
    if (!ok) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return schedulingError(err, "scheduling.waitlist.DELETE");
  }
}
