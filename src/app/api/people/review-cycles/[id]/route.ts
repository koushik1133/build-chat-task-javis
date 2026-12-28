import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { CyclePatchSchema, updateCycle } from "@/lib/people/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, CyclePatchSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ cycle: await updateCycle(s.scope.dataId, await paramId(ctx), body.data) });
  } catch (err) {
    return hrError(err, "people.cycle.PATCH");
  }
}
