import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { query } from "@/lib/dsql";
import { schedulingError } from "@/lib/scheduling/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/jobs/contacts?q= — customer type-ahead for the job screens. Needs only calendar access (the people who
 * dispatch jobs), returns just name, email and phone, at most 8 matches of this workspace.
 */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const q = (req.nextUrl.searchParams.get("q") ?? "").replace(/[%_\\]/g, "").trim().slice(0, 100);
    if (q.length < 2) return NextResponse.json({ contacts: [] });
    const like = `%${q}%`;
    const contacts = await query<{ id: string; full_name: string; email: string | null; phone: string | null }>(
      `SELECT id, full_name, email, phone FROM crm_contacts WHERE user_id = $1 AND deleted_at IS NULL AND (full_name ILIKE $2 OR email ILIKE $2 OR phone ILIKE $2) ORDER BY full_name ASC LIMIT 8`,
      [scope.dataId, like]
    );
    return NextResponse.json({ contacts });
  } catch (err) {
    return schedulingError(err, "jobs.contacts.GET");
  }
}
