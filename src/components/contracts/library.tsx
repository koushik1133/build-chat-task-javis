"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, Gavel, LayoutTemplate, Plus, Trash2, X } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { useDebouncedValue } from "@/components/ui/hooks";
import { fmtMoney } from "@/lib/money/format";
import { cn } from "@/lib/utils";
import { CONTRACT_MERGE_FIELDS, CONTRACT_TYPES, CONTRACT_TYPE_LABELS, type ApprovalRuleDTO, type ClauseDTO, type ContractTemplateDTO, type ContractType } from "@/lib/contracts/types";
import { errText, inputToMinor, memberLabel, minorToInput, useMembers, type Notify } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

/* ─── clauses ─────────────────────────────────────────────────────────── */

export function ClausesTab({ notify }: { notify: Notify }) {
  const [clauses, setClauses] = useState<ClauseDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const query = useDebouncedValue(q, 250);
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<ClauseDTO | "new" | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const sp = new URLSearchParams();
      if (query.trim()) sp.set("q", query.trim());
      if (archived) sp.set("archived", "1");
      setClauses((await api<{ clauses: ClauseDTO[] }>(`/api/contracts/clauses?${sp.toString()}`)).clauses);
    } catch (e) {
      setError(errText(e, "Could not load clauses"));
    }
  }, [query, archived]);
  useEffect(() => {
    void load();
  }, [load]);

  async function toggleArchive(c: ClauseDTO) {
    try {
      await api(`/api/contracts/clauses/${c.id}`, { method: "PATCH", body: JSON.stringify({ archived: !c.archived }) });
      void load();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <SearchField value={q} onChange={setQ} label="Search clauses" placeholder="Title or text" className="w-full sm:w-72" />
          <Checkbox checked={archived} onChange={(e) => setArchived(e.target.checked)} label="Show archived" />
        </div>
        <Button touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> New clause</Button>
      </div>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !clauses ? <Loading label="Loading clauses…" /> : clauses.length === 0 ? (
        <Empty icon={<BookOpen className="h-5 w-5" aria-hidden />} title="No clauses yet" text="Add your standard wording (payment, liability, confidentiality…) with acceptable fallback positions." action={<Button data-creates touch onClick={() => setEditing("new")}>Add a clause</Button>} />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {clauses.map((c) => (
            <li key={c.id} className={cn("flex flex-col rounded-lg border border-border bg-card p-4", c.archived && "opacity-60")}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate font-semibold">{c.title}</h3>
                  <p className="text-xs capitalize text-muted-foreground">{c.category}</p>
                </div>
                <div className="flex flex-wrap justify-end gap-1">
                  {c.approved ? <Pill tone="success">approved</Pill> : <Pill tone="warning">draft</Pill>}
                  {c.archived && <Pill tone="neutral">archived</Pill>}
                </div>
              </div>
              <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-sm text-muted-foreground">{c.body_md}</p>
              {c.fallback_positions.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{c.fallback_positions.length} fallback position{c.fallback_positions.length === 1 ? "" : "s"}</p>}
              <div className="mt-auto flex gap-2 pt-3">
                <Button size="sm" variant="outline" touch onClick={() => setEditing(c)}>Edit</Button>
                <Button size="sm" variant="ghost" touch onClick={() => void toggleArchive(c)}>{c.archived ? "Restore" : "Archive"}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && <ClauseDialog clause={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notify({ tone: "success", text: "Clause saved." }); void load(); }} />}
    </div>
  );
}

function ClauseDialog({ clause, onClose, onSaved }: { clause: ClauseDTO | null; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(clause?.title ?? "");
  const [category, setCategory] = useState(clause?.category ?? "general");
  const [body, setBody] = useState(clause?.body_md ?? "");
  const [fallbacks, setFallbacks] = useState<string[]>(clause?.fallback_positions.length ? clause.fallback_positions : [""]);
  const [approved, setApproved] = useState(clause?.approved ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const payload = { title: title.trim(), category: category.trim() || "general", body_md: body.trim(), fallback_positions: fallbacks.map((f) => f.trim()).filter(Boolean), approved };
    try {
      if (clause) await api(`/api/contracts/clauses/${clause.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      else await api("/api/contracts/clauses", { method: "POST", body: JSON.stringify(payload) });
      onSaved();
    } catch (err) {
      setError(errText(err, "Could not save"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={clause ? `Edit ${clause.title}` : "New clause"} description="Standard wording plus the alternatives you would accept in negotiation." onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} /></Field>
          <Field label="Category"><Input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={60} /></Field>
        </div>
        <Field label="Standard wording" required hint="Markdown. Merge fields like {{contract.governing_law}} are filled when a document is built."><Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={6} required maxLength={50_000} /></Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Fallback positions</legend>
          {fallbacks.map((f, i) => (
            <div key={i} className="flex gap-2">
              <Textarea aria-label={`Fallback position ${i + 1}`} value={f} onChange={(e) => setFallbacks((list) => list.map((x, j) => (j === i ? e.target.value : x)))} rows={2} maxLength={5000} className="flex-1" />
              <Button type="button" variant="ghost" size="icon" touch aria-label={`Remove fallback ${i + 1}`} onClick={() => setFallbacks((list) => list.filter((_, j) => j !== i))}><X className="h-4 w-4" aria-hidden /></Button>
            </div>
          ))}
          {fallbacks.length < 10 && <Button data-creates type="button" variant="outline" size="sm" onClick={() => setFallbacks((l) => [...l, ""])}>Add fallback</Button>}
        </fieldset>
        <Checkbox checked={approved} onChange={(e) => setApproved(e.target.checked)} label="Approved for use (owners, admins, managers)" />
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save clause"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/* ─── templates ───────────────────────────────────────────────────────── */

export function TemplatesTab({ notify }: { notify: Notify }) {
  const [templates, setTemplates] = useState<ContractTemplateDTO[] | null>(null);
  const [clauses, setClauses] = useState<ClauseDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ContractTemplateDTO | "new" | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const [t, c] = await Promise.all([api<{ templates: ContractTemplateDTO[] }>("/api/contracts/templates"), api<{ clauses: ClauseDTO[] }>("/api/contracts/clauses")]);
      setTemplates(t.templates);
      setClauses(c.clauses);
    } catch (e) {
      setError(errText(e, "Could not load templates"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function remove(t: ContractTemplateDTO) {
    if (!(await confirmDialog({ title: `Delete "${t.name}"?`, body: "Existing contracts keep their documents.", confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      await api(`/api/contracts/templates/${t.id}`, { method: "DELETE" });
      void load();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!templates) return <Loading label="Loading templates…" />;
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> New template</Button></div>
      {templates.length === 0 ? (
        <Empty icon={<LayoutTemplate className="h-5 w-5" aria-hidden />} title="No contract templates" text="Assemble clauses from your library into a reusable template with merge fields." action={<Button data-creates touch onClick={() => setEditing("new")}>Create a template</Button>} />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {templates.map((t) => (
            <li key={t.id} className="flex flex-col rounded-lg border border-border bg-card p-4">
              <h3 className="truncate font-semibold">{t.name}</h3>
              <p className="text-xs text-muted-foreground">{CONTRACT_TYPE_LABELS[t.contract_type]} · {t.clause_ids.length} clause{t.clause_ids.length === 1 ? "" : "s"} · {t.fields.length} custom field{t.fields.length === 1 ? "" : "s"}</p>
              <ol className="mt-2 list-decimal space-y-0.5 ps-5 text-sm">
                {t.clause_ids.slice(0, 5).map((id) => <li key={id}>{clauses.find((c) => c.id === id)?.title ?? "Archived clause"}</li>)}
              </ol>
              <div className="mt-auto flex gap-2 pt-3">
                <Button size="sm" variant="outline" touch onClick={() => setEditing(t)}>Edit</Button>
                <Button size="sm" variant="ghost" touch aria-label={`Delete template ${t.name}`} onClick={() => void remove(t)}><Trash2 className="h-4 w-4" aria-hidden /></Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && <TemplateDialog template={editing === "new" ? null : editing} clauses={clauses} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notify({ tone: "success", text: "Template saved." }); void load(); }} />}
    </div>
  );
}

type FieldRow = { key: string; label: string; required: boolean };

function TemplateDialog({ template, clauses, onClose, onSaved }: { template: ContractTemplateDTO | null; clauses: ClauseDTO[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(template?.name ?? "");
  const [type, setType] = useState<ContractType>(template?.contract_type ?? "service_agreement");
  const [intro, setIntro] = useState(template?.intro_md ?? "This agreement is made between {{org.name}} and {{counterparty.name}} on {{org.today}}.");
  const [ids, setIds] = useState<string[]>(template?.clause_ids ?? []);
  const [fields, setFields] = useState<FieldRow[]>(template?.fields.filter((f) => f.source === "custom").map((f) => ({ key: f.key, label: f.label, required: Boolean(f.required) })) ?? []);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = clauses.filter((c) => !c.archived && !ids.includes(c.id));
  const move = (i: number, d: -1 | 1) => setIds((l) => { const n = [...l]; const j = i + d; if (j < 0 || j >= n.length) return l; [n[i], n[j]] = [n[j], n[i]]; return n; });
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const payload = {
      name: name.trim(),
      contract_type: type,
      intro_md: intro,
      clause_ids: ids,
      fields: fields.filter((f) => f.key.trim()).map((f) => ({ key: f.key.trim(), label: f.label.trim() || f.key.trim(), source: "custom" as const, required: f.required })),
    };
    try {
      if (template) await api(`/api/contracts/templates/${template.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      else await api("/api/contracts/templates", { method: "POST", body: JSON.stringify(payload) });
      onSaved();
    } catch (err) {
      setError(errText(err, "Could not save"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={template ? `Edit ${template.name}` : "New contract template"} description="Order clauses from the library and declare the custom merge fields a user must fill." onClose={onClose} size="xl">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
          <Field label="Contract type"><Select value={type} onChange={(e) => setType(e.target.value as ContractType)}>{CONTRACT_TYPES.map((t) => <option key={t} value={t}>{CONTRACT_TYPE_LABELS[t]}</option>)}</Select></Field>
        </div>
        <Field label="Preamble" hint={`Automatic fields: ${CONTRACT_MERGE_FIELDS.map((f) => `{{${f.key}}}`).join(", ")}, {{org.name}}, {{contact.full_name}}`}><Textarea value={intro} onChange={(e) => setIntro(e.target.value)} rows={3} maxLength={50_000} /></Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Clauses (in order)</legend>
          {ids.length === 0 && <p className="text-sm text-muted-foreground">No clauses yet.</p>}
          <ol className="space-y-1">
            {ids.map((id, i) => (
              <li key={id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm">
                <span className="w-6 text-muted-foreground">{i + 1}.</span>
                <span className="min-w-0 flex-1 truncate">{clauses.find((c) => c.id === id)?.title ?? "Archived clause"}</span>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Move up" onClick={() => move(i, -1)} disabled={i === 0}><ArrowUp className="h-4 w-4" aria-hidden /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Move down" onClick={() => move(i, 1)} disabled={i === ids.length - 1}><ArrowDown className="h-4 w-4" aria-hidden /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove clause" onClick={() => setIds((l) => l.filter((x) => x !== id))}><X className="h-4 w-4" aria-hidden /></Button>
              </li>
            ))}
          </ol>
          <div className="flex gap-2">
            <Select aria-label="Clause to add" value={pick} onChange={(e) => setPick(e.target.value)} className="flex-1">
              <option value="">Add a clause…</option>
              {available.map((c) => <option key={c.id} value={c.id}>{c.title}{c.approved ? "" : " (draft)"}</option>)}
            </Select>
            <Button data-creates type="button" variant="outline" disabled={!pick} onClick={() => { setIds((l) => [...l, pick]); setPick(""); }}>Add</Button>
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Custom merge fields</legend>
          {fields.map((f, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-center">
              <Input aria-label={`Field ${i + 1} key`} value={f.key} onChange={(e) => setFields((l) => l.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} placeholder="key, e.g. payment_days" maxLength={60} />
              <Input aria-label={`Field ${i + 1} label`} value={f.label} onChange={(e) => setFields((l) => l.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} placeholder="Label" maxLength={120} />
              <Checkbox checked={f.required} onChange={(e) => setFields((l) => l.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)))} label="Required" />
              <Button type="button" variant="ghost" size="icon" touch aria-label={`Remove field ${i + 1}`} onClick={() => setFields((l) => l.filter((_, j) => j !== i))}><X className="h-4 w-4" aria-hidden /></Button>
            </div>
          ))}
          <Button data-creates type="button" variant="outline" size="sm" onClick={() => setFields((l) => [...l, { key: "", label: "", required: false }])}>Add field</Button>
        </fieldset>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save template"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/* ─── approval rules ──────────────────────────────────────────────────── */

export function RulesTab({ notify }: { notify: Notify }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [rules, setRules] = useState<ApprovalRuleDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ApprovalRuleDTO | "new" | null>(null);
  const { members, me, role } = useMembers();
  const canEdit = role === "owner" || role === "admin";
  const load = useCallback(async () => {
    setError(null);
    try {
      setRules((await api<{ rules: ApprovalRuleDTO[] }>("/api/contracts/rules")).rules);
    } catch (e) {
      setError(errText(e, "Could not load rules"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function remove(r: ApprovalRuleDTO) {
    if (!(await confirmDialog({ title: `Delete rule "${r.name}"?`, body: "Contracts already in review keep their current chain.", confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      await api(`/api/contracts/rules/${r.id}`, { method: "DELETE" });
      void load();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!rules) return <Loading label="Loading rules…" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">The first matching active rule (lowest priority number) routes a contract to its approvers, one after another. No match = approved on submit.</p>
        {canEdit && <Button touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> New rule</Button>}
      </div>
      {rules.length === 0 ? (
        <Empty icon={<Gavel className="h-5 w-5" aria-hidden />} title="No approval rules" text="Without rules, submitted contracts are approved immediately." />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {rules.map((r) => (
            <li key={r.id} className={cn("flex flex-wrap items-center justify-between gap-3 p-3 text-sm", !r.active && "opacity-60")}>
              <div className="min-w-0">
                <p className="font-medium">{r.priority}. {r.name} {!r.active && <Pill tone="neutral">off</Pill>}</p>
                <p className="text-xs text-muted-foreground">
                  {r.contract_types.length ? r.contract_types.map((t) => CONTRACT_TYPE_LABELS[t]).join(", ") : "Any type"}
                  {r.min_value_minor !== null ? ` · from ${fmtMoney(r.min_value_minor, r.currency ?? workspaceCurrency)}` : ""}
                  {r.max_value_minor !== null ? ` · up to ${fmtMoney(r.max_value_minor, r.currency ?? workspaceCurrency)}` : ""}
                  {r.currency ? ` · ${r.currency} only` : ""}
                </p>
                <p className="text-xs text-muted-foreground">Approvers: {r.approver_user_ids.map((id) => memberLabel(members, id, me)).join(" → ")}</p>
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" touch onClick={() => setEditing(r)}>Edit</Button>
                  <Button size="sm" variant="ghost" touch aria-label={`Delete rule ${r.name}`} onClick={() => void remove(r)}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && <RuleDialog rule={editing === "new" ? null : editing} members={members} me={me} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notify({ tone: "success", text: "Rule saved." }); void load(); }} />}
    </div>
  );
}

function RuleDialog({ rule, members, me, onClose, onSaved }: { rule: ApprovalRuleDTO | null; members: ReturnType<typeof useMembers>["members"]; me: string | null; onClose: () => void; onSaved: () => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [name, setName] = useState(rule?.name ?? "");
  const [priority, setPriority] = useState(String(rule?.priority ?? 100));
  const [types, setTypes] = useState<ContractType[]>(rule?.contract_types ?? []);
  const [min, setMin] = useState(rule?.min_value_minor !== null && rule?.min_value_minor !== undefined ? minorToInput(rule.min_value_minor, rule.currency ?? workspaceCurrency) : "");
  const [max, setMax] = useState(rule?.max_value_minor !== null && rule?.max_value_minor !== undefined ? minorToInput(rule.max_value_minor, rule.currency ?? workspaceCurrency) : "");
  const [currency, setCurrency] = useState(rule?.currency ?? "");
  const [approvers, setApprovers] = useState<string[]>(rule?.approver_user_ids ?? []);
  const [active, setActive] = useState(rule?.active ?? true);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const payload = { name: name.trim(), priority: Number(priority) || 0, contract_types: types, min_value_minor: min.trim() ? inputToMinor(min, currency.trim() || workspaceCurrency) : null, max_value_minor: max.trim() ? inputToMinor(max, currency.trim() || workspaceCurrency) : null, currency: currency.trim() ? currency.trim().toUpperCase() : null, approver_user_ids: approvers, active };
    try {
      if (rule) await api(`/api/contracts/rules/${rule.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      else await api("/api/contracts/rules", { method: "POST", body: JSON.stringify(payload) });
      onSaved();
    } catch (err) {
      setError(errText(err, "Could not save"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={rule ? `Edit ${rule.name}` : "New approval rule"} onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
          <Field label="Priority" hint="Lower first"><Input type="number" min={0} max={10000} value={priority} onChange={(e) => setPriority(e.target.value)} /></Field>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Contract types (none = any)</legend>
          <div className="flex flex-wrap gap-x-4">
            {CONTRACT_TYPES.map((t) => <Checkbox key={t} checked={types.includes(t)} onChange={(e) => setTypes((l) => (e.target.checked ? [...l, t] : l.filter((x) => x !== t)))} label={CONTRACT_TYPE_LABELS[t]} />)}
          </div>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Min value"><Input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
          <Field label="Max value"><Input inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} /></Field>
          <Field label="Currency" hint="Blank = any"><Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} /></Field>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Approvers (in order)</legend>
          <ol className="space-y-1">
            {approvers.map((id, i) => (
              <li key={id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm">
                <span className="w-6 text-muted-foreground">{i + 1}.</span>
                <span className="min-w-0 flex-1 truncate">{memberLabel(members, id, me)}</span>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove approver" onClick={() => setApprovers((l) => l.filter((x) => x !== id))}><X className="h-4 w-4" aria-hidden /></Button>
              </li>
            ))}
          </ol>
          <div className="flex gap-2">
            <Select aria-label="Approver to add" value={pick} onChange={(e) => setPick(e.target.value)} className="flex-1">
              <option value="">Add an approver…</option>
              {members.filter((m) => !approvers.includes(m.user_id)).map((m) => <option key={m.user_id} value={m.user_id}>{memberLabel(members, m.user_id, me)} ({m.role})</option>)}
            </Select>
            <Button data-creates type="button" variant="outline" disabled={!pick} onClick={() => { setApprovers((l) => [...l, pick]); setPick(""); }}>Add</Button>
          </div>
        </fieldset>
        <Checkbox checked={active} onChange={(e) => setActive(e.target.checked)} label="Active" />
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || approvers.length === 0}>{busy ? "Saving…" : "Save rule"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
