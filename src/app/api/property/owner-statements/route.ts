import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { z } from "zod";
import { finaliseStatements, listStatements, previewStatements } from "@/lib/property/owners";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ property_id: z.string().min(1).max(100), period_key: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict();

/** Statements of a property; with ?period=YYYY-MM also the month as it stands. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    const propertyId = sp.get("property_id");
    const period = sp.get("period");
    const preview = propertyId && period ? await previewStatements(scope.dataId, propertyId, period) : null;
    return NextResponse.json({ statements: await listStatements(scope.dataId, { propertyId, ownerId: sp.get("owner_id") }), preview });
  } catch (err) {
    return propertyErrorResponse(err, "property.owner-statements.GET");
  }
}

/** Close a finished month: one statement per owner. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const statements = await finaliseStatements(scope.dataId, body.data.property_id, body.data.period_key, scope.userId);
    await recordAudit(scope, { action: "owner_statement.finalise", entity: "prop_property", entityId: body.data.property_id, after: { period: body.data.period_key, statements: statements.length }, req });
    return NextResponse.json({ statements }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.owner-statements.POST");
  }
}
