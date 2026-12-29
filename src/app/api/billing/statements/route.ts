import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { errorResponse, parseBody } from "@/lib/money/http";
import { listOwing, MAX_STATEMENTS, sendStatements } from "@/lib/money/statement-send";
import { isUuid } from "@/lib/uuid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({ contact_ids: z.array(z.string().refine(isUuid, "not a customer id")).min(1).max(MAX_STATEMENTS) }).strict();

const NO_CRM = { error: "forbidden", detail: "Your role cannot open customer records, which statements need." };

/** GET /api/billing/statements — customers with open invoices to pay, and whether each can be emailed now. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing" });
    if (!scope.can("crm")) return NextResponse.json(NO_CRM, { status: 403 });
    return NextResponse.json(await listOwing(scope.dataId), { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return errorResponse(err, "billing.statements.GET");
  }
}

/** POST /api/billing/statements { contact_ids } — email the chosen customers. The link in the email acts as the customer, so it needs billing edit and customers. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    if (!scope.can("crm")) return NextResponse.json(NO_CRM, { status: 403 });
    const body = await parseBody(req, Body, 8_000);
    if (!body.ok) return body.res;
    const out = await sendStatements(scope.dataId, body.data.contact_ids);
    await Promise.all(out.sent.map((s) => recordAudit(scope, { action: "send", entity: "statement", entityId: s.contact_id, after: { to: s.to }, req })));
    return NextResponse.json(out);
  } catch (err) {
    return errorResponse(err, "billing.statements.POST");
  }
}
