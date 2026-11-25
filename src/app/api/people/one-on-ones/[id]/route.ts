import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { deleteOneOnOne, getOneOnOne, OneOnOnePatchSchema, updateOneOnOne } from "@/lib/people/one-on-ones";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ one_on_one: await getOneOnOne(s.scope.dataId, await paramId(ctx), { userId: s.scope.userId, role: s.scope.role }) });
  } catch (err) {
    return hrError(err, "people.1on1.id.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, OneOnOnePatchSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ one_on_one: await updateOneOnOne(s.scope.dataId, await paramId(ctx), { userId: s.scope.userId, role: s.scope.role }, body.data) });
  } catch (err) {
    return hrError(err, "people.1on1.PATCH");
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    await deleteOneOnOne(s.scope.dataId, await paramId(ctx), { userId: s.scope.userId, role: s.scope.role });
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return hrError(err, "people.1on1.DELETE");
  }
}
