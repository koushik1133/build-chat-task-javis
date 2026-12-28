import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { PlacementSchema, setPlacement } from "@/lib/people/directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/people/staff/[id]/placement — { manager_id?, department? } (team editors; loops refused). */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, PlacementSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ person: await setPlacement(s.scope.dataId, await paramId(ctx), body.data, s.scope.userId) });
  } catch (err) {
    return hrError(err, "people.placement.PATCH");
  }
}
