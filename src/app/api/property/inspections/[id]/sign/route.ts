import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { clientIp, parseBody } from "@/lib/money/http";
import { signInspection } from "@/lib/property/inspections";
import { Signature } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Tenant signature on the inspector's device. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, Signature);
    if (!body.ok) return body.res;
    return NextResponse.json({ inspection: await signInspection(scope.dataId, id, body.data, { ip: clientIp(req) }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.inspections.[id].sign.POST");
  }
}
