import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { errorResponse } from "@/lib/helpdesk/http";
import { salesMembers } from "@/lib/sales/refs";

export const runtime = "nodejs";

/**
 * GET /api/helpdesk/members: who a ticket can be assigned to, as id and name only. Support staff have no access to
 * the Team area, so the full member list there is not open to them.
 */
export async function GET() {
  try {
    const scope = await requireScope({ area: "helpdesk" });
    const members = await salesMembers(scope.dataId);
    return NextResponse.json({ me: scope.userId, members: members.map((m) => ({ id: m.user_id, name: m.label })) });
  } catch (err) {
    return errorResponse(err, "helpdesk.members.GET");
  }
}
