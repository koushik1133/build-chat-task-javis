import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { memberErrorResponse } from "@/lib/memberships/http";
import { listAccessRules } from "@/lib/memberships/class-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/memberships/class-access: which classes need a membership or give members something. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    return NextResponse.json({ rules: await listAccessRules(scope.dataId) });
  } catch (err) {
    return memberErrorResponse(err, "memberships.class-access.GET");
  }
}
