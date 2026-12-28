import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { clientIp } from "@/lib/money/http";
import { SignatureSchema, signJob } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/jobs/[id]/signature — { name, svg_path? | typed_confirm } */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, SignatureSchema, 32_000);
    if (!body.ok) return body.res;
    return NextResponse.json({ job: await signJob(scope.dataId, await paramId(ctx), body.data, clientIp(req), scope.userId) });
  } catch (err) {
    return schedulingError(err, "jobs.signature.POST");
  }
}
