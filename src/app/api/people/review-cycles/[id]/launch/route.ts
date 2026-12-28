import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { launchCycle } from "@/lib/people/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ staff_ids: z.array(z.string().trim().min(1).max(100)).max(2000).optional() }).strict();

/** POST — create self + manager review forms (optionally for a subset of staff) and open the cycle. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, Body);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json(await launchCycle(s.scope.dataId, await paramId(ctx), body.data, s.scope.userId));
  } catch (err) {
    return hrError(err, "people.cycle.launch");
  }
}
