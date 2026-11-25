import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { attachDocument } from "@/lib/sales/deals";
import { idParam, missingArea, salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ kind: z.enum(["quote", "invoice"]), ref_id: z.string().trim().min(1).max(100) }).strict();

/** POST /api/sales/deals/[id]/links: attach an existing quote or invoice. It decides who earns commission, so it needs billing. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const denied = missingArea(s.scope, "billing", true);
  if (denied) return denied;
  const body = await parseBody(req, Body);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    const deal = await attachDocument(s.scope.dataId, id, body.data.kind, body.data.ref_id);
    void recordAudit(s.scope, { action: "deal.link", entity: "deal", entityId: id, after: body.data, req });
    return NextResponse.json({ deal }, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.deal.links");
  }
}
