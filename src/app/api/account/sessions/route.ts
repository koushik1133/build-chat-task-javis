import { NextResponse } from "next/server";
import { listSessions } from "@/lib/security/devices";
import { accountErrorResponse, requireAccount } from "@/lib/security/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — where I am signed in, as far as this app has seen. */
export async function GET() {
  try {
    const { user, security } = await requireAccount();
    return NextResponse.json({ sessions: await listSessions(user.id, security.sessionId) }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return accountErrorResponse(err, "account.sessions.GET");
  }
}
