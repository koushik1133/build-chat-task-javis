import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { DETAIL_LIMITS, getBusinessDetails, saveBusinessDetails } from "@/lib/business-details";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LOAD_FAILED = "Your business details could not be loaded. Try again.";

/** GET /api/orgs/business — the words about the business that AI Studio writes from. */
export async function GET() {
  let scope;
  try {
    scope = await requireScope({ area: "settings", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ details: await getBusinessDetails(scope.dataId), canEdit: scope.can("settings", true) });
  } catch (err) {
    // Empty boxes would invite the owner to save over what is there.
    console.error("[business-details] load failed:", err);
    return NextResponse.json({ error: LOAD_FAILED }, { status: 500 });
  }
}

const Body = z
  .object({
    description: z.string().trim().max(DETAIL_LIMITS.description),
    kind: z.string().trim().max(DETAIL_LIMITS.kind),
    area: z.string().trim().max(DETAIL_LIMITS.area),
  })
  .strict();

export async function PUT(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "settings", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await rateLimitAsync(`business-details:${scope.dataId}`, 60, 60 * 60 * 1000)).allowed) {
    return NextResponse.json({ error: "Saved many times in the last hour. Try again later." }, { status: 429 });
  }
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Check the boxes: one of them is too long." }, { status: 400 });
  try {
    await saveBusinessDetails(scope.dataId, scope.orgName, parsed.data);
  } catch (err) {
    console.error("[business-details] save failed:", err);
    return NextResponse.json({ error: "Your changes could not be saved. Try again." }, { status: 500 });
  }
  void recordAudit(scope, { action: "update", entity: "workspace", entityId: scope.dataId, after: parsed.data, req });
  return NextResponse.json({ details: parsed.data });
}
