import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, readJson } from "@/lib/recruiting/http";
import { createCycle, CycleInputSchema, listCycles } from "@/lib/people/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/review-cycles — cycle names, dates and completion counts (no review content). */
export async function GET() {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ cycles: await listCycles(s.scope.dataId) });
  } catch (err) {
    return hrError(err, "people.cycles.GET");
  }
}

export async function POST(req: NextRequest) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, CycleInputSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ cycle: await createCycle(s.scope.dataId, body.data, s.scope.userId) }, { status: 201 });
  } catch (err) {
    return hrError(err, "people.cycles.POST");
  }
}
