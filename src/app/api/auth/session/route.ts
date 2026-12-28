import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase/server";

/**
 * GET /api/auth/session — is this browser signed in? Asked by the sign-in page before it sends someone on. The same
 * check as every other route, so a device signed out from another one is told no. A sign in that still owes its
 * second step counts as signed in: the pages it is sent to ask for that step.
 */
export async function GET() {
  try {
    const { user } = await requireUser({ allowPendingTwoStep: true });
    return NextResponse.json({ authenticated: true, email: user.email ?? null });
  } catch {
    return NextResponse.json({ authenticated: false, email: null });
  }
}
