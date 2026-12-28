import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope } from "@/lib/recruiting/http";
import { listCandidates } from "@/lib/recruiting/candidates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/recruiting/candidates?q= — candidate search (erased candidates excluded). */
export async function GET(req: NextRequest) {
  const s = await hrScope({ edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    const q = req.nextUrl.searchParams.get("q")?.slice(0, 100) ?? null;
    return NextResponse.json({ candidates: await listCandidates(s.scope.dataId, { q, limit: 100 }) });
  } catch (err) {
    return hrError(err, "recruiting.candidates.GET");
  }
}
