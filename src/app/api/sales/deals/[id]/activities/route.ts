import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/money/http";
import { addActivity, setActivityDone } from "@/lib/sales/deals";
import { idParam, salesError, salesScope } from "@/lib/sales/http";
import { ActivityInputSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, ActivityInputSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ deal: await addActivity(s.scope.dataId, await idParam(ctx), body.data, s.scope.userId) }, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.deal.activities.POST");
  }
}

const Patch = z.object({ activity_id: z.string().min(1).max(100), done: z.boolean() }).strict();

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, Patch);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ deal: await setActivityDone(s.scope.dataId, await idParam(ctx), body.data.activity_id, body.data.done) });
  } catch (err) {
    return salesError(err, "sales.deal.activities.PATCH");
  }
}
