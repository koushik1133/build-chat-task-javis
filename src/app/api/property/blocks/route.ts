import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { BlockInput } from "@/lib/property/pure";
import { createBlock } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Block dates (maintenance, owner use). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, BlockInput);
    if (!body.ok) return body.res;
    return NextResponse.json({ block: await createBlock(scope.dataId, body.data, scope.userId) }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.blocks.POST");
  }
}
