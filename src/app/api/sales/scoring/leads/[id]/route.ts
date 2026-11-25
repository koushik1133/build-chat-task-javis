import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { setLeadOwner } from "@/lib/sales/assign";
import { idParam, salesError, salesScope } from "@/lib/sales/http";
import { orgIdsBelong } from "@/lib/sales/refs";
import { getScore, scoreContacts } from "@/lib/sales/scoring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const missing = () => NextResponse.json({ error: "not_found", detail: "This contact has no score yet" }, { status: 404 });

/** GET: the score of one contact, worked out now, with its breakdown. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    await scoreContacts(s.scope.dataId, [id]);
    const lead = await getScore(s.scope.dataId, id);
    return lead ? NextResponse.json({ lead }) : missing();
  } catch (err) {
    return salesError(err, "sales.lead.GET");
  }
}

const Patch = z.object({ owner_user_id: z.string().trim().min(1).max(100).nullable() }).strict();

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, Patch);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    const problem = await orgIdsBelong(s.scope.dataId, { memberId: body.data.owner_user_id });
    if (problem) return NextResponse.json({ error: "invalid_body", detail: problem }, { status: 400 });
    if (!(await setLeadOwner(s.scope.dataId, id, body.data.owner_user_id, { actorId: s.scope.userId }))) return missing();
    void recordAudit(s.scope, { action: "lead.assign", entity: "contact", entityId: id, after: body.data, req });
    return NextResponse.json({ lead: await getScore(s.scope.dataId, id) });
  } catch (err) {
    return salesError(err, "sales.lead.PATCH");
  }
}
