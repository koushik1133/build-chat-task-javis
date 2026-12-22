"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { blankFormSettings, CONDITION_OPS, definitionIssues, FIELD_TYPES, MAX_STEPS, starterDefinition } from "@/lib/forms/types.shared";
import type { ConditionOp, ConsentFieldPurpose, ContactRole, FieldType, FormDefinition, FormDTO, FormField, FormSettings } from "@/lib/forms/types";
import { errorText, type SalesMeta } from "./shared";

const TYPE_LABEL: Record<FieldType, string> = { text: "Short text", textarea: "Long text", email: "Email", phone: "Phone", number: "Number", choice: "One choice", multi: "Several choices", date: "Date", file: "File", consent: "Consent", hidden: "Hidden link value" };
const OP_LABEL: Record<ConditionOp, string> = { is: "is", is_not: "is not", contains: "contains", answered: "is answered", not_answered: "is not answered" };
const PURPOSE_LABEL: Record<ConsentFieldPurpose, string> = { marketing_email: "Marketing emails", marketing_sms: "Marketing texts", marketing_voice: "Marketing calls", terms: "Terms or service messages" };

function keyFrom(label: string, taken: ReadonlySet<string>): string {
  const base = (label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 30) || "field").replace(/^constructor$/, "field");
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
  return key;
}

/** Form editor: questions and steps, what happens afterwards, thank you. */
export function FormBuilder({ meta, form, onClose, onSaved }: { meta: SalesMeta; form: FormDTO | null; onClose: () => void; onSaved: (f: FormDTO) => void }) {
  const [name, setName] = useState(form?.name ?? "");
  const [slug, setSlug] = useState("");
  const [status, setStatus] = useState(form?.status ?? "draft");
  const [def, setDef] = useState<FormDefinition>(form?.definition ?? starterDefinition());
  const [settings, setSettings] = useState<FormSettings>(form?.settings ?? blankFormSettings());
  const [optionText, setOptionText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const all = def.steps.flatMap((s) => s.fields);
  const setStep = (i: number, fields: FormField[], title?: string) => setDef((d) => ({ ...d, steps: d.steps.map((s, n) => (n === i ? { ...s, fields, title: title ?? s.title } : s)) }));
  const patch = (si: number, fi: number, p: Partial<FormField>) => setStep(si, def.steps[si].fields.map((f, n) => (n === fi ? { ...f, ...p } : f)));
  const setActions = (p: Partial<FormSettings["actions"]>) => setSettings((s) => ({ ...s, actions: { ...s.actions, ...p } }));

  function addField(si: number, type: FieldType) {
    const label = type === "consent" ? "I agree" : type === "hidden" ? "Source" : TYPE_LABEL[type];
    const field: FormField = { key: keyFrom(label, new Set(all.map((f) => f.key))), type, label, help: "", required: false, options: type === "choice" || type === "multi" ? ["Option 1", "Option 2"] : [], min: null, max: null, purpose: type === "consent" ? "marketing_email" : null, param: type === "hidden" ? "utm_source" : null, contact_role: null, show_if: null };
    setStep(si, [...def.steps[si].fields, field]);
  }
  function moveField(si: number, fi: number, by: -1 | 1) {
    const fields = [...def.steps[si].fields];
    const to = fi + by;
    if (to < 0 || to >= fields.length) return;
    [fields[fi], fields[to]] = [fields[to], fields[fi]];
    setStep(si, fields);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const issues = definitionIssues(def.steps);
    if (issues.length) {
      setError(issues[0]);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), definition: def, settings: { ...settings, redirect_url: settings.redirect_url?.trim() || null }, status };
      const r = form
        ? await api<{ form: FormDTO }>(`/api/forms/${form.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : await api<{ form: FormDTO }>("/api/forms", { method: "POST", body: JSON.stringify({ ...body, ...(slug.trim() ? { slug: slug.trim().toLowerCase() } : {}) }) });
      onSaved(r.form);
    } catch (err) {
      setError(errorText(err, "Could not save the form"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={form ? `Edit ${form.name}` : "New form"} onClose={onClose} size="xl">
      <form onSubmit={save} className="space-y-5">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name (for your team)" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
          {form ? <Field label="Link name"><Input value={form.slug} disabled /></Field> : <Field label="Link name" hint="Optional. Fixed once created."><Input value={slug} onChange={(e) => setSlug(e.target.value)} maxLength={60} /></Field>}
          <Field label="Status"><Select value={status} onChange={(e) => setStatus(e.target.value as FormDTO["status"])}><option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option></Select></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Title people see" required><Input value={def.title} onChange={(e) => setDef({ ...def, title: e.target.value })} required maxLength={160} /></Field>
          <Field label="Button text" hint="Blank uses Send in the visitor's language."><Input value={def.submit_label} onChange={(e) => setDef({ ...def, submit_label: e.target.value })} maxLength={60} /></Field>
        </div>
        <Field label="Intro"><Textarea value={def.intro} onChange={(e) => setDef({ ...def, intro: e.target.value })} rows={2} maxLength={2000} /></Field>

        {def.steps.map((step, si) => (
          <fieldset key={si} className="space-y-3 rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-semibold">{def.steps.length > 1 ? `Step ${si + 1}` : "Questions"}</legend>
            {def.steps.length > 1 && (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Step title" className="min-w-0 flex-1"><Input value={step.title} onChange={(e) => setStep(si, step.fields, e.target.value)} maxLength={120} /></Field>
                <Button type="button" variant="outline" touch onClick={() => setDef({ ...def, steps: def.steps.filter((_, n) => n !== si) })}>Remove step</Button>
              </div>
            )}
            <ol className="space-y-3">
              {step.fields.map((f, fi) => {
                const earlier = all.slice(0, all.indexOf(f)).filter((x) => x.type !== "file" && x.type !== "hidden");
                return (
                  <li key={f.key} className="space-y-2 rounded-md border border-border bg-secondary/10 p-3">
                    <div className="grid gap-2 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
                      <Field label={f.type === "consent" ? "Consent wording" : "Question"}><Input value={f.label} onChange={(e) => patch(si, fi, { label: e.target.value })} maxLength={300} required /></Field>
                      <Field label="Type">
                        <Select value={f.type} onChange={(e) => { const type = e.target.value as FieldType; patch(si, fi, { type, options: (type === "choice" || type === "multi") && !f.options.length ? ["Option 1", "Option 2"] : f.options, purpose: type === "consent" ? f.purpose ?? "marketing_email" : null, param: type === "hidden" ? f.param ?? "utm_source" : null, contact_role: type === "text" ? f.contact_role : null }); }}>
                          {FIELD_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                        </Select>
                      </Field>
                      <div className="flex gap-1">
                        <Button type="button" variant="ghost" size="icon-sm" touch aria-label={`Move ${f.label} up`} disabled={fi === 0} onClick={() => moveField(si, fi, -1)}><ArrowUp className="h-4 w-4" aria-hidden /></Button>
                        <Button type="button" variant="ghost" size="icon-sm" touch aria-label={`Move ${f.label} down`} disabled={fi === step.fields.length - 1} onClick={() => moveField(si, fi, 1)}><ArrowDown className="h-4 w-4" aria-hidden /></Button>
                        <Button type="button" variant="ghost" size="icon-sm" touch aria-label={`Remove ${f.label}`} onClick={() => setStep(si, step.fields.filter((_, n) => n !== fi))}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                      </div>
                    </div>
                    {(f.type === "choice" || f.type === "multi") && (
                      <Field label="Options, one per line">
                        <Textarea rows={3} value={optionText[f.key] ?? f.options.join("\n")} onChange={(e) => { setOptionText({ ...optionText, [f.key]: e.target.value }); patch(si, fi, { options: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 40) }); }} />
                      </Field>
                    )}
                    <div className="grid gap-2 sm:grid-cols-3">
                      {f.type === "text" && (
                        <Field label="Saves to contact">
                          <Select value={f.contact_role ?? ""} onChange={(e) => patch(si, fi, { contact_role: (e.target.value || null) as ContactRole | null })}><option value="">Nothing</option><option value="full_name">Name</option><option value="company">Company</option><option value="role">Job title</option></Select>
                        </Field>
                      )}
                      {f.type === "consent" && <Field label="Consent for"><Select value={f.purpose ?? "terms"} onChange={(e) => patch(si, fi, { purpose: e.target.value as ConsentFieldPurpose })}>{Object.entries(PURPOSE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>}
                      {f.type === "hidden" && <Field label="Link parameter" hint="For example utm_source or ref."><Input value={f.param ?? ""} onChange={(e) => patch(si, fi, { param: e.target.value })} maxLength={40} /></Field>}
                      {f.type === "number" && (
                        <>
                          <Field label="Smallest"><Input type="number" value={f.min ?? ""} onChange={(e) => patch(si, fi, { min: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
                          <Field label="Largest"><Input type="number" value={f.max ?? ""} onChange={(e) => patch(si, fi, { max: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
                        </>
                      )}
                      {f.type !== "hidden" && f.type !== "consent" && <Field label="Help text"><Input value={f.help} onChange={(e) => patch(si, fi, { help: e.target.value })} maxLength={500} /></Field>}
                    </div>
                    {f.type !== "hidden" && (
                      <div className="flex flex-wrap items-end gap-3">
                        <Checkbox checked={f.required} onChange={(e) => patch(si, fi, { required: e.target.checked })} label="Required" />
                        {earlier.length > 0 && (
                          <Field label="Show only if" className="min-w-[10rem]">
                            <Select value={f.show_if?.field ?? ""} onChange={(e) => patch(si, fi, { show_if: e.target.value ? { field: e.target.value, op: f.show_if?.op ?? "is", value: f.show_if?.value ?? "" } : null })}>
                              <option value="">Always show</option>
                              {earlier.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                            </Select>
                          </Field>
                        )}
                        {f.show_if && (
                          <>
                            <Field label="Rule" className="min-w-[9rem]"><Select value={f.show_if.op} onChange={(e) => f.show_if && patch(si, fi, { show_if: { ...f.show_if, op: e.target.value as ConditionOp } })}>{CONDITION_OPS.map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}</Select></Field>
                            {f.show_if.op !== "answered" && f.show_if.op !== "not_answered" && <Field label="Value" className="min-w-[9rem]"><Input value={f.show_if.value} onChange={(e) => f.show_if && patch(si, fi, { show_if: { ...f.show_if, value: e.target.value } })} maxLength={200} /></Field>}
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            <Field label="Add a question" className="max-w-xs">
              <Select value="" onChange={(e) => e.target.value && addField(si, e.target.value as FieldType)}>
                <option value="">Choose a type…</option>
                {FIELD_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </Select>
            </Field>
          </fieldset>
        ))}
        <Button type="button" variant="outline" touch disabled={def.steps.length >= MAX_STEPS} onClick={() => setDef({ ...def, steps: [...def.steps, { title: "", fields: [] }] })}><Plus className="h-4 w-4" aria-hidden /> Add step</Button>

        <fieldset className="space-y-3 rounded-lg border border-border p-3">
          <legend className="px-1 text-sm font-semibold">After someone sends it</legend>
          <Field label="Thank you message" hint="Blank uses a short thank you in the visitor's language."><Textarea value={settings.thanks} onChange={(e) => setSettings({ ...settings, thanks: e.target.value })} rows={2} maxLength={1000} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Or send them to" hint="An https address, or a path on this site."><Input value={settings.redirect_url ?? ""} onChange={(e) => setSettings({ ...settings, redirect_url: e.target.value })} maxLength={500} /></Field>
            <Field label="Tags for new contacts" hint="Separate with commas."><Input value={settings.tags.join(", ")} onChange={(e) => setSettings({ ...settings, tags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 10) })} /></Field>
            <Field label="Offer a booking"><Select value={settings.actions.booking_type ?? ""} onChange={(e) => setActions({ booking_type: e.target.value || null })}><option value="">No</option>{meta.booking_types.map((b) => <option key={b.slug} value={b.slug}>{b.name}</option>)}</Select></Field>
            <Field label="Join a sequence" hint="Messages only go to people who agreed."><Select value={settings.actions.sequence_id ?? ""} onChange={(e) => setActions({ sequence_id: e.target.value || null })}><option value="">No</option>{meta.sequences.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            <Field label="Open a ticket">
              <Select value={settings.actions.ticket?.priority ?? ""} onChange={(e) => setActions({ ticket: e.target.value ? { priority: e.target.value as "low" | "normal" | "high" | "urgent" } : null })}><option value="">No</option><option value="low">Low priority</option><option value="normal">Normal priority</option><option value="high">High priority</option><option value="urgent">Urgent</option></Select>
            </Field>
            <Field label="Create a deal">
              <Select value={settings.actions.deal ? settings.actions.deal.pipeline_id ?? "default" : ""} onChange={(e) => setActions({ deal: e.target.value ? { pipeline_id: e.target.value === "default" ? null : e.target.value, stage_id: null } : null })}><option value="">No</option><option value="default">In the default pipeline</option>{meta.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
            </Field>
            <Field label="Create a follow-up task">
              <Select value={settings.actions.task ? String(settings.actions.task.due_days) : ""} onChange={(e) => setActions({ task: e.target.value ? { due_days: Number(e.target.value), assignee_id: settings.actions.task?.assignee_id ?? null } : null })}><option value="">No</option><option value="0">Due today</option><option value="1">Due in 1 day</option><option value="3">Due in 3 days</option><option value="7">Due in 7 days</option></Select>
            </Field>
            {settings.actions.task && (
              <Field label="Task for"><Select value={settings.actions.task.assignee_id ?? ""} onChange={(e) => settings.actions.task && setActions({ task: { ...settings.actions.task, assignee_id: e.target.value || null } })}><option value="">No one yet</option>{meta.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.label}</option>)}</Select></Field>
            )}
          </div>
          <Checkbox checked={settings.notify} onChange={(e) => setSettings({ ...settings, notify: e.target.checked })} label="Notify the team" />
        </fieldset>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
