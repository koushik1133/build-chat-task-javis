import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { cancelSession, completeSession, sessionRoster } from "@/lib/scheduling/classes";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/scheduling/sessions/[id] — session + roster + waitlist. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const roster = await sessionRoster(scope.dataId, await paramId(ctx));
    if (!roster) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(roster);
  } catch (err) {
    return schedulingError(err, "scheduling.session.GET");
  }
}

const Patch = z.object({ action: z.enum(["cancel", "complete"]), reason: z.string().trim().max(500).nullable().optional() }).strict();

/** PATCH /api/scheduling/sessions/[id] — { action: cancel|complete } */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Patch);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const session = body.data.action === "cancel" ? await cancelSession(scope.dataId, id, body.data.reason) : await completeSession(scope.dataId, id);
    if (!session) return NextResponse.json({ error: "not_found" }, { status: 404 });
    void recordAudit(scope, { action: `class.session_${body.data.action === "cancel" ? "cancelled" : "completed"}`, entity: "class_session", entityId: id, req });
    return NextResponse.json({ session });
  } catch (err) {
    return schedulingError(err, "scheduling.session.PATCH");
  }
}
