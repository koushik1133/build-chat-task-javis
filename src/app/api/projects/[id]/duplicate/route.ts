import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { duplicateProject } from "@/lib/projects/duplicate";
import { paramId, projectError, projectScope } from "@/lib/projects/http";
import { DuplicateProjectSchema } from "@/lib/projects/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/projects/[id]/duplicate {name, starts_on, contact_id?, keep_assignees?} — a new project from this one. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await projectScope(req, true);
  if (!s.ok) return s.res;
  const parsed = await parseBody(req, DuplicateProjectSchema, 16_384);
  if (!parsed.ok) return parsed.res;
  try {
    const id = await paramId(ctx);
    const project = await duplicateProject(s.scope.dataId, id, parsed.data, s.scope.userId);
    void recordAudit(s.scope, { action: "create", entity: "project", entityId: project.id, after: { name: project.name, status: project.status, copied_from: id }, req }).catch(() => undefined);
    return NextResponse.json({ project }, { status: 201 });
  } catch (err) {
    return projectError(err, "projects.duplicate");
  }
}
