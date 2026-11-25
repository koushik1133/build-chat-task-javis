import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId } from "@/lib/recruiting/http";
import { closeCycle } from "@/lib/people/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — close the cycle; subjects can then read their submitted manager/self reviews (peer reviews anonymously). */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ cycle: await closeCycle(s.scope.dataId, await paramId(ctx), s.scope.userId) });
  } catch (err) {
    return hrError(err, "people.cycle.close");
  }
}
