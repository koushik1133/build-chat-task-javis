"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { TASK_PRIORITIES } from "@/lib/projects/pure.shared";
import type { MilestoneDTO, ProjectTaskDTO, TaskPriority } from "@/lib/projects/pure";
import { MAX_TASK_NOTES, REPEAT_OPTION, TASK_REPEATS, type TaskRepeat } from "@/lib/tasks/repeat.shared";
import { cn } from "@/lib/utils";
import { cap, isoToLocal, jsonFetch, localToIso, type MemberOption } from "./shared";
import { TaskComments } from "./task-comments";

type Save = (body: Record<string, unknown>) => Promise<string | null>;

/**
 * One task: its fields, notes and comments. Used inside a project and on the Tasks page. Milestones and "Depends on"
 * are offered only when the project's lists are given. `onSave` answers with what went wrong, or null.
 */
export function TaskDialog({
  task,
  milestones,
  members,
  tasks = [],
  project,
  readOnly,
  onClose,
  onSave,
}: {
  task: ProjectTaskDTO;
  milestones?: MilestoneDTO[];
  members: MemberOption[];
  tasks?: ProjectTaskDTO[];
  /** Shown as a link when the dialog is opened from outside the project. */
  project?: { id: string; name: string } | null;
  readOnly: boolean;
  onClose: () => void;
  onSave: Save;
}) {
  const [title, setTitle] = useState(task.title);
  const [assignee, setAssignee] = useState(task.assignee_id ?? "");
  const [due, setDue] = useState(isoToLocal(task.due_at));
  const [priority, setPriority] = useState<TaskPriority | "">(task.priority ?? "");
  const [milestone, setMilestone] = useState(task.milestone_id ?? "");
  const [estimate, setEstimate] = useState(task.estimate_minutes ? String(task.estimate_minutes / 60) : "");
  const [dependsOn, setDependsOn] = useState<string[]>(task.depends_on);
  const [notes, setNotes] = useState(task.notes ?? "");
  const [repeat, setRepeat] = useState<TaskRepeat | "">(task.repeat_freq ?? "");
  const [until, setUntil] = useState(task.repeat_until ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const problem = await onSave({
        title: title.trim(),
        assignee_id: assignee || null,
        // The box shows minutes only: a due date nobody touched keeps its seconds.
        due_at: due === isoToLocal(task.due_at) ? task.due_at : localToIso(due),
        priority: priority || null,
        ...(milestones ? { milestone_id: milestone || null, depends_on: dependsOn } : {}),
        estimate_minutes: estimate ? Math.round(Number(estimate) * 60) : null,
        notes: notes.trim() || null,
        repeat_freq: repeat || null,
        repeat_until: repeat ? until || null : null,
      });
      if (problem) setError(problem);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={readOnly ? "Task" : "Edit task"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && (
          <Banner tone="error" onDismiss={() => setError(null)}>
            {error}
          </Banner>
        )}
        {project && (
          <p className="text-sm text-muted-foreground">
            Part of{" "}
            <Link href={`/projects/${encodeURIComponent(project.id)}?tab=tasks`} className="rounded font-medium text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {project.name}
            </Link>
          </p>
        )}
        <Field label="Title" required>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} disabled={readOnly} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Assignee">
            <Select value={assignee} onChange={(e) => setAssignee(e.target.value)} disabled={readOnly}>
              <option value="">Unassigned</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
              {assignee && !members.some((m) => m.id === assignee) && <option value={assignee}>A teammate</option>}
            </Select>
          </Field>
          <Field label="Due" required={Boolean(repeat)}>
            <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} required={Boolean(repeat)} disabled={readOnly} />
          </Field>
          <Field label="Priority">
            <Select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority | "")} disabled={readOnly}>
              <option value="">None</option>
              {TASK_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {cap(p)}
                </option>
              ))}
            </Select>
          </Field>
          {milestones && (
            <Field label="Milestone">
              <Select value={milestone} onChange={(e) => setMilestone(e.target.value)} disabled={readOnly}>
                <option value="">None</option>
                {milestones.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Repeat" hint={repeat ? "Finishing it adds the next one." : undefined}>
            <Select value={repeat} onChange={(e) => setRepeat(e.target.value as TaskRepeat | "")} disabled={readOnly}>
              <option value="">Does not repeat</option>
              {TASK_REPEATS.map((f) => (
                <option key={f} value={f}>
                  {REPEAT_OPTION[f]}
                </option>
              ))}
            </Select>
          </Field>
          {repeat && (
            <Field label="Repeat until" hint="Leave empty to keep going.">
              <Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} disabled={readOnly} />
            </Field>
          )}
        </div>
        <Field label="Notes">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={4} maxLength={MAX_TASK_NOTES} disabled={readOnly} />
        </Field>
        <Field label="Estimate (hours)">
          <Input type="number" min={0} step="any" inputMode="decimal" value={estimate} onChange={(e) => setEstimate(e.target.value)} disabled={readOnly} />
        </Field>
        {milestones && tasks.length > 1 && (
          <fieldset className="rounded-lg border border-border p-3">
            <legend className="px-1 text-xs font-medium text-muted-foreground">Depends on</legend>
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {tasks
                .filter((t) => t.id !== task.id)
                .map((t) => (
                  <Checkbox
                    key={t.id}
                    label={<span className={cn("text-sm", t.done && "text-muted-foreground line-through")}>{t.title}</span>}
                    checked={dependsOn.includes(t.id)}
                    onChange={(e) => setDependsOn((cur) => (e.target.checked ? [...cur, t.id] : cur.filter((x) => x !== t.id)))}
                    disabled={readOnly}
                  />
                ))}
            </div>
          </fieldset>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose} disabled={busy}>
            {readOnly ? "Close" : "Cancel"}
          </Button>
          {!readOnly && (
            <Button type="submit" touch disabled={busy || !title.trim()}>
              {busy ? "Saving…" : "Save"}
            </Button>
          )}
        </DialogFooter>
      </form>
      <TaskComments taskId={task.id} members={members} readOnly={readOnly} />
    </Dialog>
  );
}

interface TaskPayload {
  task: ProjectTaskDTO;
  project: { id: string; name: string } | null;
  can_edit: boolean;
}

/** Opens a task by id, for screens that hold only part of it. */
export function TaskDetails({ taskId, members, onClose, onSaved }: { taskId: string; members: MemberOption[]; onClose: () => void; onSaved: () => void }) {
  const [data, setData] = useState<TaskPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await jsonFetch<TaskPayload>(`/api/tasks/${encodeURIComponent(taskId)}`, { fallback: "Could not load the task" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the task");
    }
  }, [taskId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!data)
    return (
      <Dialog title="Task" onClose={onClose}>
        {error ? <ErrorState message={error} onRetry={load} /> : <Loading label="Loading task…" />}
      </Dialog>
    );
  return (
    <TaskDialog
      task={data.task}
      project={data.project}
      members={members}
      readOnly={!data.can_edit}
      onClose={onClose}
      onSave={async (body) => {
        try {
          await jsonFetch(`/api/projects/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body: JSON.stringify(body), fallback: "Could not update task" });
        } catch (err) {
          return err instanceof Error ? err.message : "Could not update task";
        }
        onSaved();
        return null;
      }}
    />
  );
}
