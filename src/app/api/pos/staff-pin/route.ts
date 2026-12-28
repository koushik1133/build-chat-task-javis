import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { rateLimitAsync, clientIp } from "@/lib/request-limits";
import { parseBody, posError, posScope, NO_STORE } from "@/lib/pos/http";
import { listPosStaff, verifyStaffPin } from "@/lib/pos/pins";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ staff_id: z.string().min(1).max(100), pin: z.string().min(1).max(12) }).strict();

/** GET — staff who can sign in on the till (no hashes). */
export async function GET() {
  try {
    const scope = await posScope(false);
    return NextResponse.json({ staff: await listPosStaff(scope.dataId) }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.staff-pin.GET");
  }
}

/**
 * POST — quick cashier switch: verify a staff PIN and return a signed cashier
 * token (12 h). Rate limited per device ip and per staff member; five wrong
 * PINs lock the profile for 15 minutes.
 */
export async function POST(req: NextRequest) {
  try {
    const scope = await posScope(true);
    const rl = await rateLimitAsync(`pos:pinip:${scope.dataId}:${clientIp(req)}`, 30, 60_000);
    if (!rl.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } });
    const body = await parseBody(req, Body, 1_000);
    if (!body.ok) return body.res;
    try {
      const staff = await verifyStaffPin(scope.dataId, body.data.staff_id, body.data.pin);
      return NextResponse.json({ staff: { id: staff.id, name: staff.name, manager: staff.manager }, token: staff.token, expires_at: staff.token_expires_at }, { headers: NO_STORE });
    } catch (err) {
      void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "pos.pin.failed", entity: "staff", entityId: body.data.staff_id, req });
      throw err;
    }
  } catch (err) {
    return posError(err, "pos.staff-pin.POST");
  }
}
