import { randomUUID } from "crypto";
import { z } from "zod";
import type { Scope } from "@/lib/auth/scope";
import { query, queryOne } from "@/lib/dsql";
import { deliverInAppNow, enqueueNotification } from "@/lib/notifications/outbox";
import { ProjectError } from "@/lib/projects/pure";
import { getProjectTask } from "@/lib/projects/store";
import { tableExists } from "@/lib/table-exists";
import { isUuid } from "@/lib/uuid";
import { MAX_TASK_COMMENT } from "./repeat.shared";
import { taskHref } from "./store";

/** Comments on a task: what happened, for whoever picks it up next. */

export const CommentInputSchema = z.object({ body: z.string().trim().min(1).max(MAX_TASK_COMMENT) }).strict();

/** Enough for any real task, and few enough that a task and its comments can always be deleted together. */
export const MAX_COMMENTS_PER_TASK = 1000;
const SHOWN = 200;

export interface TaskCommentDTO {
  id: string;
  author_id: string;
  body: string;
  created_at: string;
  can_delete: boolean;
}

/** Who is asking. `moderator` is an owner or admin, who may remove anybody's comment. */
export interface CommentActor {
  userId: string;
  moderator: boolean;
  canEdit: boolean;
}

export function commentActor(scope: Pick<Scope, "userId" | "role" | "can">): CommentActor {
  return { userId: scope.userId, moderator: scope.role === "owner" || scope.role === "admin", canEdit: scope.can("tasks", true) };
}

interface Row {
  id: string;
  author_id: string;
  body: string;
  created_at: string | Date;
}

const toDTO = (r: Row, who: CommentActor): TaskCommentDTO => ({
  id: r.id,
  author_id: r.author_id,
  body: r.body,
  created_at: new Date(r.created_at).toISOString(),
  can_delete: who.canEdit && (who.moderator || r.author_id === who.userId),
});

async function requireTask(dataId: string, taskId: string) {
  const task = isUuid(taskId) ? await getProjectTask(dataId, taskId) : null;
  if (!task) throw new ProjectError("Task not found", 404);
  return task;
}

/** Oldest first. A very long thread shows its latest 200. */
export async function listComments(dataId: string, taskId: string, who: CommentActor): Promise<TaskCommentDTO[]> {
  const task = await requireTask(dataId, taskId);
  if (!(await tableExists("task_comments"))) return [];
  const rows = await query<Row>(
    `SELECT id, author_id, body, created_at FROM task_comments WHERE user_id = $1 AND task_id = $2 ORDER BY created_at DESC, id DESC LIMIT ${SHOWN}`,
    [dataId, task.id]
  );
  return rows.reverse().map((r) => toDTO(r, who));
}

export async function addComment(dataId: string, taskId: string, body: string, who: CommentActor): Promise<TaskCommentDTO> {
  const task = await requireTask(dataId, taskId);
  if (!(await tableExists("task_comments"))) throw new ProjectError("Comments need a database update that has not been applied yet.", 409);
  const count = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM task_comments WHERE user_id = $1 AND task_id = $2`, [dataId, task.id]);
  if (Number(count?.n ?? 0) >= MAX_COMMENTS_PER_TASK) throw new ProjectError("This task has reached its limit of comments.", 409);
  const row = await queryOne<Row>(
    `INSERT INTO task_comments (id, user_id, task_id, author_id, body, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, author_id, body, created_at`,
    [randomUUID(), dataId, task.id, who.userId, body, new Date().toISOString()]
  );
  if (!row) throw new Error("Insert returned no row");
  if (task.assignee_id && task.assignee_id !== who.userId) await tellAssignee(dataId, { title: task.title, body, href: taskHref(task), assigneeId: task.assignee_id });
  return toDTO(row, who);
}

/** In the app only, to the person who has the task. Never throws: the comment is already saved. */
async function tellAssignee(dataId: string, n: { title: string; body: string; href: string; assigneeId: string }): Promise<void> {
  try {
    const id = await enqueueNotification(dataId, {
      channel: "in_app",
      recipient: dataId,
      subject: `New comment on "${n.title.slice(0, 120)}"`,
      body: n.body.slice(0, 300),
      data: { kind: "task.comment", category: "team", member_user_id: n.assigneeId, href: n.href },
    });
    await deliverInAppNow(dataId, id);
  } catch (err) {
    console.error("[tasks] could not tell the assignee about a comment:", err instanceof Error ? err.message : err);
  }
}

/** The author may delete their own comment; an owner or admin any of them. */
export async function deleteComment(dataId: string, taskId: string, commentId: string, who: CommentActor): Promise<"deleted" | "forbidden"> {
  const task = await requireTask(dataId, taskId);
  if (!(await tableExists("task_comments"))) throw new ProjectError("Comment not found", 404);
  const row = await queryOne<{ author_id: string }>(`SELECT author_id FROM task_comments WHERE id = $1 AND user_id = $2 AND task_id = $3`, [commentId, dataId, task.id]);
  if (!row) throw new ProjectError("Comment not found", 404);
  if (!who.moderator && row.author_id !== who.userId) return "forbidden";
  await query(`DELETE FROM task_comments WHERE id = $1 AND user_id = $2 AND task_id = $3`, [commentId, dataId, task.id]);
  return "deleted";
}
