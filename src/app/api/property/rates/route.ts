import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { RateRuleInput } from "@/lib/property/pure";
import { createRateRule, listRateRules } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/rates?unit_id= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json({ rates: await listRateRules(scope.dataId, req.nextUrl.searchParams.get("unit_id") ?? "") });
  } catch (err) {
    return propertyErrorResponse(err, "property.rates.GET");
  }
}

/** Add a season. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, RateRuleInput);
    if (!body.ok) return body.res;
    return NextResponse.json({ rate: await createRateRule(scope.dataId, body.data) }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.rates.POST");
  }
}
