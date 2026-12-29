"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { LayoutGrid, List, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import type { MilestoneDTO, ProjectDTO, ProjectTaskDTO } from "@/lib/projects/pure";
import { REPEAT_LABEL } from "@/lib/tasks/repeat.shared";
import { cn } from "@/lib/utils";
import type { Notice } from "./types";
import { PRIORITY_TONE, cap, fmtDue, hours, isPast, jsonFetch, memberLabel, type MemberOption } from "./shared";
import { TaskDialog } from "./task-dialog";

type View = "board" | "list";
type Column = "todo" | "overdue" | "done";
const COLUMNS: ReadonlyArray<{ id: Column; label: string }> = [
  { id: "overdue", label: "Overdue" },
  { id: "todo", label: "To do" },
  { id: "done", label: "Done" },
];

function columnOf(t: ProjectTaskDTO): Column {
  if (t.done) return "done";
  return isPast(t.due_at) ? "overdue" : "todo";
}

export function TasksTab({ project, milestones, members, reloadProject, notify }: { project: ProjectDTO; milestones: MilestoneDTO[]; members: MemberOption[]; reloadProject: () => Promise<void>; notify: (tone: Notice["tone"], text: string) => void }) {
  const [tasks, setTasks] = useState<ProjectTaskDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("board");
  const [quick, setQuick] = useState("");
  const [editing, setEditing] = useState<ProjectTaskDTO | null>(null);
  const [filterMilestone, setFilterMilestone] = useState("");
  const [filterAssignee, setFilterAssignee] = useState("");
  const readOnly = Boolean(project.archived_at);

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await jsonFetch<{ tasks: ProjectTaskDTO[] }>(`/api/projects/${encodeURIComponent(project.id)}/tasks`, { fallback: "Could not load tasks" });
      setTasks(d.tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load tasks");
    }
  }, [project.id]);
  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(
    () => (tasks ?? []).filter((t) => (!filterMilestone || t.milestone_id === filterMilestone) && (!filterAssignee || t.assignee_id === filterAssignee)),
    [tasks, filterMilestone, filterAssignee]
  );
  const milestoneName = (id: string | null) => (id ? milestones.find((m) => m.id === id)?.name ?? "—" : "—");

  /** Null when saved, otherwise what went wrong. The task window shows that itself, so its text is not lost. */
  async function patch(t: ProjectTaskDTO, body: Record<string, unknown>, okText?: string): Promise<string | null> {
    const prev = tasks;
    setTasks((cur) => (cur ?? []).map((x) => (x.id === t.id ? { ...x, ...(body as Partial<ProjectTaskDTO>) } : x)));
    try {
      const d = await jsonFetch<{ task: ProjectTaskDTO }>(`/api/projects/tasks/${encodeURIComponent(t.id)}`, { method: "PATCH", body: JSON.stringify(body), fallback: "Could not update task" });
      setTasks((cur) => (cur ?? []).map((x) => (x.id === t.id ? d.task : x)));
      if (okText) notify("success", okText);
      // Finishing a repeating task adds the next one.
      if (body.done === true && t.repeat_freq) void load();
      void reloadProject();
      return null;
    } catch (err) {
      setTasks(prev);
      const text = err instanceof Error ? err.message : "Could not update task";
      if (!okText) notify("error", text);
      return text;
    }
  }

  async function quickAdd(e: React.FormEvent) {
    e.preventDefault();
    const title = quick.trim();
    if (!title) return;
    setQuick("");
    try {
      const d = await jsonFetch<{ task: ProjectTaskDTO }>(`/api/projects/${encodeURIComponent(project.id)}/tasks`, { method: "POST", body: JSON.stringify({ title, ...(filterMilestone ? { milestone_id: filterMilestone } : {}), ...(filterAssignee ? { assignee_id: filterAssignee } : {}) }), fallback: "Could not add task" });
      setTasks((cur) => [...(cur ?? []), d.task]);
      void reloadProject();
    } catch (err) {
      setQuick(title);
      notify("error", err instanceof Error ? err.message : "Could not add task");
    }
  }

  function move(t: ProjectTaskDTO, to: Column) {
    if (to === "done") return void patch(t, { done: true });
    if (to === "todo" && t.done) return void patch(t, { done: false });
    if (to === "todo" && isPast(t.due_at)) return setEditing(t); // needs a new due date
    if (to === "overdue") return setEditing(t);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {!readOnly && (
          <form onSubmit={quickAdd} className="flex flex-1 gap-2 sm:max-w-md">
            <Input value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="Quick add a task and press Enter" aria-label="New task title" maxLength={200} />
            <Button type="submit" touch disabled={!quick.trim()} aria-label="Add task">
              <Plus className="h-4 w-4" aria-hidden />
            </Button>
          </form>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Select value={filterMilestone} onChange={(e) => setFilterMilestone(e.target.value)} aria-label="Filter by milestone" className="w-auto">
            <option value="">All milestones</option>
            {milestones.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
          <Select value={filterAssignee} onChange={(e) => setFilterAssignee(e.target.value)} aria-label="Filter by assignee" className="w-auto">
            <option value="">Everyone</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
          <div className="inline-flex rounded-md border border-border" role="group" aria-label="View">
            <button type="button" onClick={() => setView("board")} aria-pressed={view === "board"} className={cn("inline-flex min-h-11 touch-manipulation items-center gap-1 rounded-l-md px-3 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9", view === "board" && "bg-secondary")}>
              <LayoutGrid className="h-4 w-4" aria-hidden /> Board
            </button>
            <button type="button" onClick={() => setView("list")} aria-pressed={view === "list"} className={cn("inline-flex min-h-11 touch-manipulation items-center gap-1 rounded-r-md border-l border-border px-3 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9", view === "list" && "bg-secondary")}>
              <List className="h-4 w-4" aria-hidden /> List
            </button>
          </div>
        </div>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : tasks === null ? (
        <SkeletonList count={4} itemClassName="h-12" label="Loading tasks…" />
      ) : visible.length === 0 ? (
        <Empty
          title={tasks.length === 0 ? "No tasks yet" : "No tasks match"}
          text={tasks.length === 0 ? "Quick add the first task above, then set owners and due dates." : "Try clearing the filters."}
          action={
            tasks.length > 0 ? (
              <Button
                variant="outline"
                touch
                onClick={() => {
                  setFilterMilestone("");
                  setFilterAssignee("");
                }}
              >
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : view === "board" ? (
        <div className="grid gap-3 md:grid-cols-3">
          {COLUMNS.map((col) => {
            const items = visible.filter((t) => columnOf(t) === col.id);
            return (
              <section key={col.id} aria-labelledby={`col-${col.id}`} className="rounded-xl border border-border bg-card p-3">
                <h3 id={`col-${col.id}`} className="mb-2 flex items-center justify-between text-sm font-semibold">
                  <span className={cn(col.id === "overdue" && items.length > 0 && "text-red-600 dark:text-red-400")}>{col.label}</span>
                  <span className="text-xs font-normal text-muted-foreground">{items.length}</span>
                </h3>
                <ul className="space-y-2">
                  {items.map((t) => (
                    <li key={t.id} className="rounded-lg border border-border bg-background p-3">
                      <div className="flex items-start gap-2">
                        <Checkbox label={<span className="sr-only">Mark {t.title} {t.done ? "open" : "done"}</span>} checked={t.done} onChange={() => void patch(t, { done: !t.done })} disabled={readOnly} />
                        <button type="button" onClick={() => setEditing(t)} className={cn("min-w-0 flex-1 break-words rounded text-left text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", t.done && "text-muted-foreground line-through")}>
                          {t.title}
                        </button>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        {t.priority && <Pill tone={PRIORITY_TONE[t.priority]}>{cap(t.priority)}</Pill>}
                        <span className={cn(!t.done && isPast(t.due_at) && "font-medium text-red-600 dark:text-red-400")}>{fmtDue(t.due_at)}</span>
                        <span>· {memberLabel(members, t.assignee_id)}</span>
                        {t.estimate_minutes ? <span>· {hours(t.estimate_minutes)}</span> : null}
                        {t.repeat_freq ? <Pill tone="neutral">{REPEAT_LABEL[t.repeat_freq]}</Pill> : null}
                      </div>
                      {!readOnly && (
                        <label className="mt-2 block text-xs text-muted-foreground">
                          <span className="sr-only">Move {t.title} to</span>
                          <Select value={col.id} onChange={(e) => move(t, e.target.value as Column)} className="sm:h-8 sm:text-xs">
                            {COLUMNS.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.label}
                              </option>
                            ))}
                          </Select>
                        </label>
                      )}
                    </li>
                  ))}
                  {items.length === 0 && <li className="rounded-lg border border-dashed border-border p-3 text-center text-xs text-muted-foreground">Nothing here yet</li>}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <TableScroller label="Project tasks">
          <table className="w-full min-w-[720px] text-sm">
            <thead className={THEAD}>
              <tr>
                <th scope="col" className={cn(TH, "w-8")}>
                  <span className="sr-only">Done</span>
                </th>
                <th scope="col" className={TH}>Task</th>
                <th scope="col" className={TH}>Assignee</th>
                <th scope="col" className={TH}>Due</th>
                <th scope="col" className={TH}>Priority</th>
                <th scope="col" className={TH}>Milestone</th>
                <th scope="col" className={cn(TH, "text-right")}>Estimate</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((t) => (
                <tr key={t.id} className="border-t border-border">
                  <td className="px-3 py-2">
                    <Checkbox label={<span className="sr-only">Mark {t.title} {t.done ? "open" : "done"}</span>} checked={t.done} onChange={() => void patch(t, { done: !t.done })} disabled={readOnly} />
                  </td>
                  <td className="px-3 py-2">
                    <button type="button" onClick={() => setEditing(t)} className={cn("rounded text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", t.done && "text-muted-foreground line-through")}>
                      {t.title}
                    </button>
                    {t.repeat_freq ? <Pill tone="neutral" className="ms-2">{REPEAT_LABEL[t.repeat_freq]}</Pill> : null}
                  </td>
                  <td className="px-3 py-2">{memberLabel(members, t.assignee_id)}</td>
                  <td className={cn("px-3 py-2 tabular-nums", !t.done && isPast(t.due_at) && "font-medium text-red-600 dark:text-red-400")}>{fmtDue(t.due_at)}</td>
                  <td className="px-3 py-2">{t.priority ? <Pill tone={PRIORITY_TONE[t.priority]}>{cap(t.priority)}</Pill> : "—"}</td>
                  <td className="px-3 py-2">{milestoneName(t.milestone_id)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{t.estimate_minutes ? hours(t.estimate_minutes) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}

      {editing && (
        <TaskDialog
          task={editing}
          milestones={milestones}
          members={members}
          tasks={tasks ?? []}
          readOnly={readOnly}
          onClose={() => setEditing(null)}
          onSave={async (body) => {
            const problem = await patch(editing, body, "Task updated.");
            if (!problem) setEditing(null);
            return problem;
          }}
        />
      )}
    </div>
  );
}
