import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, readJson } from "@/lib/recruiting/http";
import { createOneOnOne, listOneOnOnes, OneOnOneInputSchema } from "@/lib/people/one-on-ones";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/one-on-ones?with=&all= — the caller's 1:1s (owners/admins may pass all=true for the compliance view). */
export async function GET(req: NextRequest) {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ one_on_ones: await listOneOnOnes(s.scope.dataId, { userId: s.scope.userId, role: s.scope.role }, { with_user_id: sp.get("with")?.slice(0, 100) || null, all: sp.get("all") === "true" }) });
  } catch (err) {
    return hrError(err, "people.1on1.GET");
  }
}

export async function POST(req: NextRequest) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, OneOnOneInputSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ one_on_one: await createOneOnOne(s.scope.dataId, { userId: s.scope.userId, role: s.scope.role }, body.data) }, { status: 201 });
  } catch (err) {
    return hrError(err, "people.1on1.POST");
  }
}
