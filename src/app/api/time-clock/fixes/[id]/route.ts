import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { staffIdForUser } from "@/lib/people/access";
import { decideFix } from "@/lib/timeclock/fixes";
import { paramId, workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ decision: z.enum(["approve", "reject"]), note: z.string().trim().max(500).nullable().optional() }).strict();

/** POST { decision, note? } — decide a missed punch fix (never your own, the owner excepted). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await workforceScope(req, true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, Body, 4_096);
  if (!body.ok) return body.res;
  try {
    const staffId = await staffIdForUser(s.scope.dataId, s.scope.userId);
    const fix = await decideFix(s.scope.dataId, await paramId(ctx), body.data.decision, { userId: s.scope.userId, role: s.scope.role, staffId }, body.data.note);
    void recordAudit(s.scope, { action: body.data.decision, entity: "attendance_fix", entityId: fix.id, after: { attendance_id: fix.attendance_id, clock_in: fix.clock_in, clock_out: fix.clock_out }, req }).catch(() => undefined);
    return NextResponse.json({ fix });
  } catch (err) {
    return workforceError(err, "time-clock.fixes.decide");
  }
}
