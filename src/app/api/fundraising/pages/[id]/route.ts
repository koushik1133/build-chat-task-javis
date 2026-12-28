import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { setPageStatus } from "@/lib/fundraising/pages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ status: z.enum(["active", "hidden"]) }).strict();

/** PATCH /api/fundraising/pages/[id] — moderate a supporter page (hide / show). */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const p = await setPageStatus(scope.dataId, id, body.data.status);
    await recordAudit(scope, { action: `fund_page.${body.data.status === "hidden" ? "hide" : "show"}`, entity: "fund_page", entityId: id, after: { status: p.status }, req });
    return NextResponse.json({ page: p });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.page.PATCH");
  }
}
