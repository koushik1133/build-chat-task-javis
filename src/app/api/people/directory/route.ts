import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope } from "@/lib/recruiting/http";
import { listDirectory } from "@/lib/people/directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/directory?department=&all= — employee directory (work contact details only; every member may read it). */
export async function GET(req: NextRequest) {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const sp = req.nextUrl.searchParams;
    const includeInactive = sp.get("all") === "true" && s.scope.can("team", false);
    return NextResponse.json({ people: await listDirectory(s.scope.dataId, { includeInactive, department: sp.get("department")?.slice(0, 80) || null }) });
  } catch (err) {
    return hrError(err, "people.directory.GET");
  }
}
