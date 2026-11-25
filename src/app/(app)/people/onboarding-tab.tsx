"use client";

import { useCallback, useEffect, useState } from "react";
import { ClipboardList, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { ASSIGNEE_LABELS, TASK_ASSIGNEES, type ChecklistDTO, type ChecklistTemplateDTO, type DirectoryEntry, type TaskAssignee } from "@/lib/people/types";
import { ProgressBar } from "./progress";
import { errText, type Me, type Notice } from "./shared";

export function OnboardingTab({ me, people, notify }: { me: Me; people: DirectoryEntry[]; notify: (n: Notice) => void }) {
  const [lists, setLists] = useState<ChecklistDTO[] | null>(null);
  const [templates, setTemplates] = useState<ChecklistTemplateDTO[]>([]);
  const [myTasks, setMyTasks] = useState(me.tasks);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [editingTpl, setEditingTpl] = useState(false);
  const [status, setStatus] = useState("open");

  const load = useCallback(async () => {
    if (!me.can_view_team) {
      setLists([]);
      return;
    }
    setError(null);
    try {
      const [c, t] = await Promise.all([api<{ checklists: ChecklistDTO[] }>(`/api/people/checklists?status=${status}`), api<{ templates: ChecklistTemplateDTO[] }>("/api/people/checklist-templates")]);
      setLists(c.checklists);
      setTemplates(t.templates);
    } catch (e) {
      setError(errText(e, "Could not load checklists"));
    }
  }, [me.can_view_team, status]);
  useEffect(() => {
    void load();
  }, [load]);

  async function tick(taskId: string, done: boolean) {
    try {
      await api(`/api/people/tasks/${taskId}`, { method: "PATCH", body: JSON.stringify({ done }) });
      setMyTasks((ts) => ts.filter((t) => t.id !== taskId || !done));
      void load();
    } catch (e) {
      notify({ tone: "error", text: errText(e, "Could not update the task") });
    }
  }

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="text-base font-semibold">My tasks</h2>
        {myTasks.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing assigned to you.</p>
        ) : (
          <ul className="space-y-1">
            {myTasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2 text-sm">
                <Checkbox label={<span>{t.title} <span className="text-xs text-muted-foreground">· {t.checklist_title}</span></span>} checked={Boolean(t.done_at)} onChange={(e) => void tick(t.id, e.target.checked)} />
                {t.due_on && <span className="text-xs text-muted-foreground">due {t.due_on}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {me.can_view_team && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Checklists</h2>
            <div className="flex flex-wrap gap-2">
              <label>
                <span className="sr-only">Status</span>
                <Select value={status} onChange={(e) => setStatus(e.target.value)} className="h-9">
                  <option value="open">Open</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option>
                </Select>
              </label>
              {me.can_manage_team && (
                <>
                  <Button variant="outline" size="sm" touch onClick={() => setEditingTpl(true)}>New template</Button>
                  <Button size="sm" touch onClick={() => setStarting(true)}><Plus className="h-4 w-4" aria-hidden /> Start checklist</Button>
                </>
              )}
            </div>
          </div>
          {error ? (
            <ErrorState message={error} onRetry={() => void load()} />
          ) : !lists ? (
            <Loading label="Loading checklists…" />
          ) : lists.length === 0 ? (
            <Empty icon={<ClipboardList className="h-5 w-5" aria-hidden />} title="No checklists" text="Hiring someone in Recruiting starts their onboarding checklist automatically." />
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {lists.map((c) => (
                <li key={c.id} className="space-y-2 rounded-lg border border-border bg-card p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate font-medium">{c.title}</h3>
                      <p className="text-xs text-muted-foreground">{c.kind === "onboarding" ? "Starts" : "Last day"} {c.anchor_date}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusPill status={c.status} />
                      {c.progress.overdue > 0 && <Pill tone="danger">{c.progress.overdue} overdue</Pill>}
                    </div>
                  </div>
                  <ProgressBar value={c.progress.total ? (c.progress.done / c.progress.total) * 100 : 0} label={`${c.title} progress`} />
                  <p className="text-xs text-muted-foreground">{c.progress.done} of {c.progress.total} done</p>
                  <details>
                    <summary className="cursor-pointer text-sm">Tasks</summary>
                    <ul className="mt-2 space-y-1">
                      {(c.tasks ?? []).map((t) => (
                        <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <Checkbox label={<span>{t.title} <span className="text-xs text-muted-foreground">· {ASSIGNEE_LABELS[t.assignee]}</span></span>} checked={Boolean(t.done_at)} disabled={!me.can_manage_team && t.assignee_user_id !== me.user_id} onChange={(e) => void tick(t.id, e.target.checked)} />
                          {t.due_on && <span className="text-xs text-muted-foreground">{t.due_on}</span>}
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {starting && <StartDialog people={people} templates={templates} onClose={() => setStarting(false)} onDone={() => { setStarting(false); notify({ tone: "success", text: "Checklist started." }); void load(); }} />}
      {editingTpl && <TemplateDialog onClose={() => setEditingTpl(false)} onDone={() => { setEditingTpl(false); notify({ tone: "success", text: "Template saved." }); void load(); }} />}
    </div>
  );
}

function StartDialog({ people, templates, onClose, onDone }: { people: DirectoryEntry[]; templates: ChecklistTemplateDTO[]; onClose: () => void; onDone: () => void }) {
  const [staff, setStaff] = useState(people[0]?.id ?? "");
  const [kind, setKind] = useState("onboarding");
  const [tpl, setTpl] = useState("");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/people/checklists", { method: "POST", body: JSON.stringify({ staff_id: staff, kind, template_id: tpl || null, ...(date ? { anchor_date: date } : {}) }) });
      onDone();
    } catch (err) {
      setError(errText(err, "Could not start the checklist"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Start a checklist" description="Tasks get due dates relative to the start date (or last day)." onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Person" required>
          <Select value={staff} onChange={(e) => setStaff(e.target.value)} required>
            {people.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Kind">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="onboarding">Onboarding</option><option value="offboarding">Offboarding</option></Select>
          </Field>
          <Field label={kind === "onboarding" ? "Start date" : "Last day"} hint="Defaults to the profile's date, else today."><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <Field label="Template">
          <Select value={tpl} onChange={(e) => setTpl(e.target.value)}>
            <option value="">Default for this kind</option>
            {templates.filter((t) => t.kind === kind).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !staff}>Start</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/** Tasks as lines: "Title | assignee | offset days" (assignee: staff, manager, it, hr). */
function parseTasks(text: string): Array<{ title: string; assignee: TaskAssignee; due_offset_days: number }> {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [title, who, off] = l.split("|").map((x) => x.trim());
      const assignee = (TASK_ASSIGNEES as readonly string[]).includes((who ?? "").toLowerCase()) ? ((who ?? "").toLowerCase() as TaskAssignee) : "manager";
      return { title: title.slice(0, 200), assignee, due_offset_days: Math.max(-365, Math.min(365, Number(off) || 0)) };
    });
}

function TemplateDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("onboarding");
  const [tasks, setTasks] = useState("Prepare laptop | it | -2\nWelcome lunch | manager | 0\nSign policies | staff | 1");
  const [isDefault, setIsDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/people/checklist-templates", { method: "POST", body: JSON.stringify({ name: name.trim(), kind, tasks: parseTasks(tasks), is_default: isDefault }) });
      onDone();
    } catch (err) {
      setError(errText(err, "Could not save the template"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="New checklist template" onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
          <Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="onboarding">Onboarding</option><option value="offboarding">Offboarding</option></Select></Field>
        </div>
        <Field label="Tasks" hint="One per line: title | assignee (staff, manager, it, hr) | days from the start date (negative = before).">
          <Textarea value={tasks} onChange={(e) => setTasks(e.target.value)} rows={8} />
        </Field>
        <Checkbox label="Use as the default for this kind" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !name.trim()}>Save template</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
