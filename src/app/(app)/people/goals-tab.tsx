"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Target } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { StatusPill, type Tone } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { GOAL_STATUSES, type DirectoryEntry, type GoalDTO } from "@/lib/people/types";
import { ProgressBar } from "./progress";
import { errText, type Me, type Notice } from "./shared";

const GOAL_TONE: Record<string, Tone> = { on_track: "success", at_risk: "warning", off_track: "danger", done: "info" };

export function GoalsTab({ me, people, notify }: { me: Me; people: DirectoryEntry[]; notify: (n: Notice) => void }) {
  const [staff, setStaff] = useState<string>(me.staff_id ?? "");
  const [goals, setGoals] = useState<GoalDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ parent: GoalDTO | null } | null>(null);
  const [checkIn, setCheckIn] = useState<GoalDTO | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ goals: GoalDTO[] }>(`/api/people/goals${staff ? `?staff_id=${encodeURIComponent(staff)}` : ""}`);
      setGoals(r.goals);
    } catch (e) {
      setError(errText(e, "Could not load goals"));
    }
  }, [staff]);
  useEffect(() => {
    void load();
  }, [load]);

  const card = (g: GoalDTO, nested = false) => (
    <li key={g.id} className={nested ? "rounded-md border border-border p-2" : "space-y-2 rounded-lg border border-border bg-card p-3"}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{g.title}</p>
          <p className="text-xs text-muted-foreground">{[g.kind.replace("_", " "), g.staff_name ?? (g.staff_id ? null : "Team objective"), g.due_on ? `due ${g.due_on}` : null, g.target_value != null ? `${g.current_value ?? g.start_value ?? 0} / ${g.target_value}${g.unit ? ` ${g.unit}` : ""}` : null].filter(Boolean).join(" · ")}</p>
        </div>
        <StatusPill status={g.status} map={GOAL_TONE} />
      </div>
      <ProgressBar value={g.progress} label={`${g.title} progress`} />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" touch onClick={() => setCheckIn(g)}>Check in</Button>
        {!nested && g.kind === "objective" && <Button data-creates variant="ghost" size="sm" touch onClick={() => setEditing({ parent: g })}>Add key result</Button>}
      </div>
      {g.key_results && g.key_results.length > 0 && <ul className="space-y-2">{g.key_results.map((k) => card(k, true))}</ul>}
    </li>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <label className="block min-w-[14rem]">
          <span className="mb-1 block text-sm font-medium">Whose goals</span>
          <Select value={staff} onChange={(e) => setStaff(e.target.value)}>
            <option value="">Everyone</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.display_name}{p.id === me.staff_id ? " (you)" : ""}</option>)}
          </Select>
        </label>
        <Button size="sm" touch onClick={() => setEditing({ parent: null })} disabled={!me.staff_id && !me.can_manage_team}><Plus className="h-4 w-4" aria-hidden /> New goal</Button>
      </div>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !goals ? <Loading label="Loading goals…" /> : goals.length === 0 ? (
        <Empty icon={<Target className="h-5 w-5" aria-hidden />} title="No goals yet" text="Set goals or OKRs (objective + measurable key results) and check in on progress." />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">{goals.map((g) => card(g))}</ul>
      )}
      {editing && <GoalDialog me={me} people={people} parent={editing.parent} defaultStaff={staff || me.staff_id || ""} onClose={() => setEditing(null)} onDone={() => { setEditing(null); notify({ tone: "success", text: "Goal saved." }); void load(); }} />}
      {checkIn && <CheckInDialog goal={checkIn} onClose={() => setCheckIn(null)} onDone={() => { setCheckIn(null); notify({ tone: "success", text: "Progress updated." }); void load(); }} />}
    </div>
  );
}

function GoalDialog({ me, people, parent, defaultStaff, onClose, onDone }: { me: Me; people: DirectoryEntry[]; parent: GoalDTO | null; defaultStaff: string; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState(parent ? "key_result" : "goal");
  const [staff, setStaff] = useState(parent?.staff_id ?? defaultStaff);
  const [desc, setDesc] = useState("");
  const [start, setStart] = useState("");
  const [target, setTarget] = useState("");
  const [unit, setUnit] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/people/goals", {
        method: "POST",
        body: JSON.stringify({ title: title.trim(), kind: parent ? "key_result" : kind, parent_id: parent?.id ?? null, staff_id: staff || null, description: desc.trim() || null, start_value: start.trim() ? Number(start) : null, target_value: target.trim() ? Number(target) : null, unit: unit.trim() || null, due_on: due || null }),
      });
      onDone();
    } catch (err) {
      setError(errText(err, "Could not save the goal"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={parent ? `Key result for "${parent.title}"` : "New goal"} onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} /></Field>
        {!parent && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="goal">Goal</option><option value="objective">Objective (OKR)</option></Select></Field>
            <Field label="Owner">
              <Select value={staff} onChange={(e) => setStaff(e.target.value)}>
                {me.can_manage_team && <option value="">Team / company</option>}
                {people.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
              </Select>
            </Field>
          </div>
        )}
        <Field label="Description"><Textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={2} maxLength={4000} /></Field>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Start value"><Input inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Target value"><Input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} /></Field>
          <Field label="Unit"><Input value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={20} placeholder="%, $, deals" /></Field>
          <Field label="Due"><Input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !title.trim()}>Save</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function CheckInDialog({ goal, onClose, onDone }: { goal: GoalDTO; onClose: () => void; onDone: () => void }) {
  const measurable = goal.target_value != null;
  const [current, setCurrent] = useState(goal.current_value != null ? String(goal.current_value) : "");
  const [progress, setProgress] = useState(String(goal.progress));
  const [status, setStatus] = useState<string>(goal.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/people/goals/${goal.id}`, { method: "PATCH", body: JSON.stringify(measurable ? { current_value: current.trim() ? Number(current) : null, status } : { progress: Math.max(0, Math.min(100, Number(progress) || 0)), status }) });
      onDone();
    } catch (err) {
      setError(errText(err, "Could not update the goal"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Check in: ${goal.title}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        {measurable ? (
          <Field label={`Current value (target ${goal.target_value}${goal.unit ? ` ${goal.unit}` : ""})`}><Input inputMode="decimal" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        ) : (
          <Field label="Progress (%)"><Input type="number" min={0} max={100} value={progress} onChange={(e) => setProgress(e.target.value)} /></Field>
        )}
        <Field label="Status"><Select value={status} onChange={(e) => setStatus(e.target.value)}>{GOAL_STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</Select></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>Save</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
