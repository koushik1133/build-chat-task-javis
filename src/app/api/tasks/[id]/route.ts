import { NextResponse, type NextRequest } from "next/server";
import { paramId, projectError, projectScope } from "@/lib/projects/http";
import { ProjectError } from "@/lib/projects/pure";
import { getProject, getProjectTask } from "@/lib/projects/store";
import { isUuid } from "@/lib/uuid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/tasks/[id] — one task with its planning fields and project, for the task window. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await projectScope(req, false);
  if (!s.ok) return s.res;
  try {
    const id = await paramId(ctx);
    const task = isUuid(id) ? await getProjectTask(s.scope.dataId, id) : null;
    if (!task) throw new ProjectError("Task not found", 404);
    const project = task.project_id ? await getProject(s.scope.dataId, task.project_id) : null;
    return NextResponse.json({
      task,
      project: project ? { id: project.id, name: project.name } : null,
      can_edit: s.scope.can("tasks", true) && !project?.archived_at,
    });
  } catch (err) {
    return projectError(err, "tasks.get");
  }
}
