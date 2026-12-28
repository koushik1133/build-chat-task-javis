import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { hireApplication, HireSchema } from "@/lib/recruiting/offers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/recruiting/applications/[id]/hire — mark hired: staff profile + optional team invite + onboarding checklist. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, HireSchema);
  if (!body.ok) return body.res;
  try {
    const result = await hireApplication(s.scope.dataId, await paramId(ctx), body.data, { actorId: s.scope.userId, orgId: s.scope.orgId });
    return NextResponse.json({ hire: result }, { status: 201 });
  } catch (err) {
    return hrError(err, "recruiting.hire.POST");
  }
}
