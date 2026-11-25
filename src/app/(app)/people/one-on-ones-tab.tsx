"use client";

import { useCallback, useEffect, useState } from "react";
import { Lock, MessagesSquare, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { api } from "@/components/finance/shared";
import type { OneOnOneDTO } from "@/lib/people/types";
import { errText, type Me, type Notice } from "./shared";

export function OneOnOnesTab({ me, notify }: { me: Me; notify: (n: Notice) => void }) {
  const [rows, setRows] = useState<OneOnOneDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<OneOnOneDTO | "new" | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await api<{ one_on_ones: OneOnOneDTO[] }>("/api/people/one-on-ones")).one_on_ones);
    } catch (e) {
      setError(errText(e, "Could not load 1:1s"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Lock className="h-4 w-4" aria-hidden /> Only the two people in a 1:1 can read its notes.</p>
        <Button size="sm" touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> New 1:1</Button>
      </div>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !rows ? <Loading label="Loading 1:1s…" /> : rows.length === 0 ? (
        <Empty icon={<MessagesSquare className="h-5 w-5" aria-hidden />} title="No 1:1s yet" text="Keep agendas, private notes and action items for each check-in." />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rows.map((r) => {
            const other = r.manager_user_id === me.user_id ? r.report_name : r.manager_name;
            const open = r.action_items.filter((a) => !a.done).length;
            return (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{r.title ?? "1:1"} <span className="font-normal text-muted-foreground">with {other ?? "team member"}</span></p>
                  <p className="text-xs text-muted-foreground">{r.held_on}{open ? ` · ${open} open action item${open === 1 ? "" : "s"}` : ""}</p>
                </div>
                <Button variant="outline" size="sm" touch onClick={() => setEditing(r)}>Open</Button>
              </li>
            );
          })}
        </ul>
      )}
      {editing && <OneOnOneDialog me={me} row={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={(msg) => { setEditing(null); notify({ tone: "success", text: msg }); void load(); }} />}
    </div>
  );
}

function OneOnOneDialog({ me, row, onClose, onDone }: { me: Me; row: OneOnOneDTO | null; onClose: () => void; onDone: (msg: string) => void }) {
  const others = me.members.filter((m) => m.user_id !== me.user_id);
  const [withUser, setWithUser] = useState(others[0]?.user_id ?? "");
  const [asReport, setAsReport] = useState(false);
  const [date, setDate] = useState(row?.held_on ?? new Date().toISOString().slice(0, 10));
  const [title, setTitle] = useState(row?.title ?? "");
  const [agenda, setAgenda] = useState(row?.agenda ?? "");
  const [notes, setNotes] = useState(row?.notes ?? "");
  const [items, setItems] = useState(row?.action_items ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const participant = !row || row.manager_user_id === me.user_id || row.report_user_id === me.user_id;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const shared = { held_on: date, title: title.trim() || null, agenda: agenda.trim() || null, notes: notes.trim() || null, action_items: items.filter((i) => i.text.trim()).map((i) => ({ text: i.text.trim(), done: i.done })) };
    try {
      if (row) await api(`/api/people/one-on-ones/${row.id}`, { method: "PATCH", body: JSON.stringify(shared) });
      else await api("/api/people/one-on-ones", { method: "POST", body: JSON.stringify({ ...shared, with_user_id: withUser, as_report: asReport }) });
      onDone("1:1 saved.");
    } catch (err) {
      setError(errText(err, "Could not save"));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!row) return;
    setBusy(true);
    try {
      await api(`/api/people/one-on-ones/${row.id}`, { method: "DELETE" });
      onDone("1:1 deleted.");
    } catch (err) {
      setError(errText(err, "Could not delete"));
      setBusy(false);
    }
  }
  return (
    <Dialog title={row ? row.title ?? "1:1" : "New 1:1"} description={row ? `${row.manager_name ?? "Manager"} ↔ ${row.report_name ?? "Report"}` : "Private to the two of you."} onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        {!row && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="With" required>
              <Select value={withUser} onChange={(e) => setWithUser(e.target.value)} required>
                {others.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}
              </Select>
            </Field>
            <div className="flex items-end pb-1"><Checkbox label="They are my manager" checked={asReport} onChange={(e) => setAsReport(e.target.checked)} /></div>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date" required><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required disabled={!participant} /></Field>
          <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} disabled={!participant} /></Field>
        </div>
        <Field label="Agenda"><Textarea value={agenda} onChange={(e) => setAgenda(e.target.value)} rows={3} maxLength={8000} readOnly={!participant} /></Field>
        <Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={5} maxLength={20_000} readOnly={!participant} /></Field>
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Action items</legend>
          {items.map((it, i) => (
            <div key={i} className="flex items-center gap-2">
              <Checkbox label={<span className="sr-only">Done</span>} checked={it.done} disabled={!participant} onChange={(e) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, done: e.target.checked } : x)))} />
              <label className="sr-only" htmlFor={`ai-${i}`}>Action item {i + 1}</label>
              <Input id={`ai-${i}`} value={it.text} onChange={(e) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} maxLength={300} disabled={!participant} />
              {participant && <Button type="button" variant="ghost" size="icon-sm" touch aria-label={`Remove action item ${i + 1}`} onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></Button>}
            </div>
          ))}
          {participant && <Button type="button" variant="outline" size="sm" touch onClick={() => setItems((xs) => [...xs, { text: "", done: false }])} disabled={items.length >= 30}>Add action item</Button>}
        </fieldset>
        <DialogFooter start={row && participant ? <Button type="button" variant="ghost" touch onClick={() => void remove()} disabled={busy}>Delete</Button> : undefined}>
          <Button type="button" variant="outline" touch onClick={onClose}>Close</Button>
          {participant && <Button type="submit" touch disabled={busy || (!row && !withUser)}>Save</Button>}
        </DialogFooter>
      </form>
    </Dialog>
  );
}
