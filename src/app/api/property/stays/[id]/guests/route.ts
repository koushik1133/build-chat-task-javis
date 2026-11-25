import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { GuestRegister } from "@/lib/property/pure";
import { saveGuests } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Replace the guest register. */
export async function PUT(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, GuestRegister);
    if (!body.ok) return body.res;
    return NextResponse.json({ guests: await saveGuests(scope.dataId, id, body.data) });
  } catch (err) {
    return propertyErrorResponse(err, "property.stays.[id].guests.PUT");
  }
}
