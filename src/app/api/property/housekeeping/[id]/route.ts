import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { HousekeepingPatch } from "@/lib/property/pure";
import { updateHousekeeping } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Move a task, assign it, add a note. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, HousekeepingPatch);
    if (!body.ok) return body.res;
    await updateHousekeeping(scope.dataId, id, body.data);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return propertyErrorResponse(err, "property.housekeeping.[id].PATCH");
  }
}
