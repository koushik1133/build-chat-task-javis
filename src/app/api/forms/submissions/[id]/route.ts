import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { setSubmissionStatus } from "@/lib/forms/store";
import { SUBMISSION_STATUSES } from "@/lib/forms/types";
import { parseBody } from "@/lib/money/http";
import { idParam, salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Patch = z.object({ status: z.enum(SUBMISSION_STATUSES) }).strict();

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, Patch);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ submission: await setSubmissionStatus(s.scope.dataId, await idParam(ctx), body.data.status) });
  } catch (err) {
    return salesError(err, "form.submission.PATCH");
  }
}
