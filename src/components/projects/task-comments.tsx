"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { ErrorState, Loading } from "@/components/ui/feedback";
import { Textarea } from "@/components/ui/input";
import { MAX_TASK_COMMENT } from "@/lib/tasks/repeat.shared";
import type { TaskCommentDTO } from "@/lib/tasks/comments";
import { timeAgo } from "@/lib/utils";
import { jsonFetch, memberLabel, type MemberOption } from "./shared";

/** The comments on one task, oldest first, with a box to add one. Sits below the task form, never inside it. */
export function TaskComments({ taskId, members, readOnly }: { taskId: string; members: MemberOption[]; readOnly: boolean }) {
  const headingId = useId();
  const url = `/api/tasks/${encodeURIComponent(taskId)}/comments`;
  const [comments, setComments] = useState<TaskCommentDTO[] | null>(null);
  const [canComment, setCanComment] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const d = await jsonFetch<{ comments: TaskCommentDTO[]; can_comment: boolean }>(url, { fallback: "Could not load comments" });
      setComments(d.comments);
      setCanComment(d.can_comment);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load comments");
    }
  }, [url]);
  useEffect(() => {
    void load();
  }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      const d = await jsonFetch<{ comment: TaskCommentDTO }>(url, { method: "POST", body: JSON.stringify({ body }), fallback: "Could not add the comment" });
      setComments((cur) => [...(cur ?? []), d.comment]);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the comment");
    } finally {
      setBusy(false);
    }
  }

  async function remove(c: TaskCommentDTO) {
    if (!(await confirm({ title: "Delete this comment?", body: "It is removed for everyone.", confirmLabel: "Delete comment", tone: "danger" }))) return;
    setError(null);
    try {
      await jsonFetch(`${url}/${encodeURIComponent(c.id)}`, { method: "DELETE", fallback: "Could not delete the comment" });
      setComments((cur) => (cur ?? []).filter((x) => x.id !== c.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the comment");
    }
  }

  return (
    <section aria-labelledby={headingId} className="mt-8 border-t border-border pt-4">
      <h3 id={headingId} className="mb-2 text-sm font-semibold">
        Comments
      </h3>
      {loadError ? (
        <ErrorState message={loadError} onRetry={load} />
      ) : comments === null ? (
        <Loading label="Loading comments…" />
      ) : (
        <>
          {comments.length === 0 ? (
            <p className="text-xs text-muted-foreground">No comments yet.</p>
          ) : (
            <ul className="space-y-2">
              {comments.map((c) => (
                <li key={c.id} className="rounded-lg border border-border bg-background p-3">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{memberLabel(members, c.author_id)}</span> · <time dateTime={c.created_at} title={new Date(c.created_at).toLocaleString()}>{timeAgo(c.created_at)}</time>
                    </p>
                    {c.can_delete && !readOnly && (
                      <Button variant="ghost" size="icon" touch onClick={() => void remove(c)} aria-label="Delete comment" className="-me-2 -mt-2">
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    )}
                  </div>
                  <p className="whitespace-pre-wrap break-words text-sm">{c.body}</p>
                </li>
              ))}
            </ul>
          )}
          {canComment && !readOnly && (
            <form onSubmit={add} className="mt-3 space-y-2">
              <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} maxLength={MAX_TASK_COMMENT} placeholder="Write a comment…" aria-label="Comment" />
              <div className="flex justify-end">
                <Button type="submit" variant="outline" touch disabled={busy || !draft.trim()}>
                  {busy ? "Adding…" : "Add comment"}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
