import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { arrears, rentRoll } from "@/lib/property/rent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Rent roll and arrears by age. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const [rows, owed] = await Promise.all([rentRoll(scope.dataId), arrears(scope.dataId)]);
    return NextResponse.json({ rows, arrears: owed });
  } catch (err) {
    return propertyErrorResponse(err, "property.rent-roll.GET");
  }
}
