"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileLock2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Drawer } from "@/components/ui/dialog";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { useFormat } from "@/components/i18n/provider";
import { ATTACHMENT_ACCEPT, formatBytes } from "@/lib/attachments/types";
import { EMPLOYEE_DOC_KINDS, type DirectoryEntry, type EmployeeDocDTO } from "@/lib/people/types";
import { errText, type Me } from "./shared";

/** Person drawer: profile, manager/department (team editors) and restricted employee documents (admins; the employee sees what is shared). */
export function PersonDrawer({ person, people, me, onClose, onChanged }: { person: DirectoryEntry; people: DirectoryEntry[]; me: Me; onClose: () => void; onChanged: (msg: string) => void }) {
  const [manager, setManager] = useState(person.manager_id ?? "");
  const [department, setDepartment] = useState(person.department ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSelf = person.id === me.staff_id;
  const canDocs = me.is_admin || isSelf;
  const headingId = `person-${person.id}`;
  const { date } = useFormat();
  const managerName = people.find((p) => p.id === person.manager_id)?.display_name;

  async function savePlacement(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/people/staff/${person.id}/placement`, { method: "PATCH", body: JSON.stringify({ manager_id: manager || null, department: department.trim() || null }) });
      onChanged("Reporting line updated.");
    } catch (err) {
      setError(errText(err, "Could not update"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer labelledBy={headingId} onClose={onClose} header={<div className="min-w-0"><h2 id={headingId} className="truncate text-lg font-semibold">{person.display_name}</h2><p className="truncate text-sm text-muted-foreground">{person.role_title ?? "—"}</p></div>}>
      <div className="space-y-6">
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Department</dt><dd>{person.department ?? "—"}</dd>
          <dt className="text-muted-foreground">Manager</dt><dd>{managerName ?? "—"}</dd>
          <dt className="text-muted-foreground">Email</dt><dd className="[overflow-wrap:anywhere]">{person.email ?? "—"}</dd>
          <dt className="text-muted-foreground">Phone</dt><dd>{person.phone ?? "—"}</dd>
          <dt className="text-muted-foreground">Location</dt><dd>{person.location ?? "—"}</dd>
          <dt className="text-muted-foreground">Started</dt><dd>{person.start_date ? date(person.start_date, { dateStyle: "medium", timeZone: "UTC" }) : "—"}</dd>
        </dl>
        {me.can_manage_team && (
          <form onSubmit={savePlacement} className="space-y-2 rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">Reporting line</h3>
            {error && <Banner tone="error">{error}</Banner>}
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Manager">
                <Select value={manager} onChange={(e) => setManager(e.target.value)}>
                  <option value="">— No manager —</option>
                  {people.filter((p) => p.id !== person.id).map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
                </Select>
              </Field>
              <Field label="Department"><Input value={department} onChange={(e) => setDepartment(e.target.value)} maxLength={80} /></Field>
            </div>
            <Button type="submit" size="sm" touch disabled={busy}>Save</Button>
          </form>
        )}
        {canDocs && <Documents staffId={person.id} canManage={me.is_admin} />}
      </div>
    </Drawer>
  );
}

const docKind = (k: string) => (k === "id" ? "ID" : k.charAt(0).toUpperCase() + k.slice(1));

function Documents({ staffId, canManage }: { staffId: string; canManage: boolean }) {
  const [docs, setDocs] = useState<EmployeeDocDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<string>("contract");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setDocs((await api<{ documents: EmployeeDocDTO[] }>(`/api/people/documents?staff_id=${encodeURIComponent(staffId)}`)).documents);
    } catch (e) {
      setError(errText(e, "Could not load documents"));
    }
  }, [staffId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    setBusy(true);
    setNotice(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("staff_id", staffId);
      form.set("kind", kind);
      form.set("title", title.trim() || file.name);
      form.set("employee_visible", visible ? "true" : "false");
      const res = await fetch("/api/people/documents", { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as { detail?: unknown; error?: string } | null;
      if (!res.ok) throw new Error(typeof data?.detail === "string" ? data.detail : data?.error ?? `Upload failed (${res.status})`);
      setTitle("");
      if (fileRef.current) fileRef.current.value = "";
      setNotice("Document uploaded.");
      void load();
    } catch (err) {
      setError(errText(err, "Upload failed"));
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    if (!(await confirmDialog({ title: "Delete this document?", body: "This cannot be undone.", confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      await api(`/api/people/documents/${id}`, { method: "DELETE" });
      void load();
    } catch (err) {
      setError(errText(err, "Could not delete"));
    }
  }

  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><FileLock2 className="h-4 w-4" aria-hidden /> Employee documents</h3>
      <p className="text-xs text-muted-foreground">Restricted: owners and admins only. The employee sees documents marked as shared with them.</p>
      {notice && <Banner tone="success" onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !docs ? <Loading label="Loading documents…" /> : docs.length === 0 ? <p className="text-sm text-muted-foreground">No documents.</p> : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {docs.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm">
              <div className="min-w-0">
                <a href={`/api/people/documents/${d.id}`} className="font-medium text-primary underline-offset-2 hover:underline">{d.title}</a>
                <p className="text-xs text-muted-foreground">{docKind(d.kind)}{d.size_bytes != null ? ` · ${formatBytes(d.size_bytes)}` : ""}{d.expires_on ? ` · expires ${d.expires_on}` : ""}</p>
              </div>
              <div className="flex items-center gap-2">
                {d.employee_visible && <Pill tone="info">Shared</Pill>}
                {canManage && <Button variant="ghost" size="sm" touch onClick={() => void remove(d.id)}>Delete</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form onSubmit={upload} className="space-y-2 rounded-md border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} /></Field>
            <Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{EMPLOYEE_DOC_KINDS.map((k) => <option key={k} value={k}>{docKind(k)}</option>)}</Select></Field>
          </div>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">File</span>
            <input ref={fileRef} type="file" accept={ATTACHMENT_ACCEPT} className="block w-full text-sm" />
          </label>
          <div>
            <Checkbox label="Share with the employee" checked={visible} onChange={(e) => setVisible(e.target.checked)} />
          </div>
          <Button type="submit" size="sm" touch disabled={busy}><Upload className="h-4 w-4" aria-hidden /> Upload</Button>
        </form>
      )}
    </section>
  );
}
