import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { contractErrorResponse } from "@/lib/contracts/http";
import { SavedViewCreateSchema } from "@/lib/contracts/schemas";
import { createSavedView, listSavedViews } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/contracts/views — the caller's saved repository views. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    return NextResponse.json({ views: await listSavedViews(scope.dataId, scope.userId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.views.GET");
  }
}

export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const body = await parseBody(req, SavedViewCreateSchema, 8_192);
    if (!body.ok) return body.res;
    return NextResponse.json({ view: await createSavedView(scope.dataId, scope.userId, body.data.name, body.data.filters) }, { status: 201 });
  } catch (err) {
    return contractErrorResponse(err, "contracts.views.POST");
  }
}
