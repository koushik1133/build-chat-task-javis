"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { api } from "@/components/finance/shared";
import { majorToMinor, minorToText } from "@/lib/money/minor";
import {
  DEFAULT_CRITERIA,
  DEFAULT_STAGES,
  EMPLOYMENT_LABELS,
  FORM_FIELD_TYPES,
  HIRED_STAGE,
  POSTING_EMPLOYMENT_TYPES,
  REJECTED_STAGE,
  SALARY_PERIODS,
  type FormField,
  type FormFieldType,
  type PostingDTO,
} from "@/lib/recruiting/types";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

export interface RecruitingMeta {
  members: Array<{ user_id: string; name: string; role: string }>;
  booking_types: Array<{ id: string; name: string; duration_minutes: number }>;
  offer_templates: Array<{ id: string; name: string }>;
  checklist_templates: Array<{ id: string; name: string; kind: string }>;
  careers_slug: string | null;
  can_manage: boolean;
}

type FieldRow = { key?: string; label: string; type: FormFieldType; required: boolean; options: string };

/** Lines → labels (one per line), ignoring blanks. */
const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);

export function PostingDialog({ posting, meta, onClose, onSaved }: { posting: PostingDTO | null; meta: RecruitingMeta; onClose: () => void; onSaved: (p: PostingDTO) => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [title, setTitle] = useState(posting?.title ?? "");
  const [department, setDepartment] = useState(posting?.department ?? "");
  const [location, setLocation] = useState(posting?.location ?? "");
  const [type, setType] = useState<string>(posting?.employment_type ?? "full_time");
  const [remote, setRemote] = useState(posting?.remote ?? false);
  const [salMin, setSalMin] = useState(posting?.salary_min_minor != null ? minorToText(posting.salary_min_minor, posting.salary_currency ?? workspaceCurrency) : "");
  const [salMax, setSalMax] = useState(posting?.salary_max_minor != null ? minorToText(posting.salary_max_minor, posting.salary_currency ?? workspaceCurrency) : "");
  const [currency, setCurrency] = useState(posting?.salary_currency ?? workspaceCurrency);
  const [period, setPeriod] = useState<string>(posting?.salary_period ?? "year");
  const [description, setDescription] = useState(posting?.description_md ?? "");
  const [status, setStatus] = useState<string>(posting?.status ?? "draft");
  const [isPublic, setIsPublic] = useState(posting?.is_public ?? true);
  const middle = (posting?.stages ?? DEFAULT_STAGES).filter((s) => s.key !== "applied" && s.key !== HIRED_STAGE && s.key !== REJECTED_STAGE);
  const [stages, setStages] = useState(middle.map((s) => s.label).join("\n"));
  const [criteria, setCriteria] = useState((posting?.scorecard_criteria ?? DEFAULT_CRITERIA).map((c) => c.label).join("\n"));
  const [fields, setFields] = useState<FieldRow[]>((posting?.form_fields ?? []).map((f: FormField) => ({ key: f.key, label: f.label, type: f.type, required: f.required, options: (f.options ?? []).join(", ") })));
  const [manager, setManager] = useState(posting?.hiring_manager_id ?? "");
  const [panel, setPanel] = useState<string[]>(posting?.interviewer_ids ?? []);
  const [bookingType, setBookingType] = useState(posting?.booking_type_id ?? "");
  const [offerTpl, setOfferTpl] = useState(posting?.offer_template_id ?? "");
  const [onboardTpl, setOnboardTpl] = useState(posting?.onboarding_template_id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const middleStages = lines(stages).map((label) => {
      const existing = posting?.stages.find((s) => s.label === label);
      return existing ? { key: existing.key, label } : { label };
    });
    const body = {
      title: title.trim(),
      department: department.trim() || null,
      location: location.trim() || null,
      employment_type: type,
      remote,
      salary_min_minor: salMin.trim() ? majorToMinor(Number(salMin) || 0, currency.trim().toUpperCase()) : null,
      salary_max_minor: salMax.trim() ? majorToMinor(Number(salMax) || 0, currency.trim().toUpperCase()) : null,
      salary_currency: salMin.trim() || salMax.trim() ? currency.trim().toUpperCase() : null,
      salary_period: salMin.trim() || salMax.trim() ? period : null,
      description_md: description,
      status,
      is_public: isPublic,
      stages: [{ key: "applied", label: posting?.stages[0]?.label ?? "Applied" }, ...middleStages, { key: HIRED_STAGE, label: "Hired" }, { key: REJECTED_STAGE, label: "Rejected" }],
      scorecard_criteria: lines(criteria).map((label) => ({ key: posting?.scorecard_criteria.find((c) => c.label === label)?.key, label })),
      form_fields: fields
        .filter((f) => f.label.trim())
        .map((f) => ({ ...(f.key ? { key: f.key } : {}), label: f.label.trim(), type: f.type, required: f.required, ...(f.type === "select" ? { options: f.options.split(",").map((o) => o.trim()).filter(Boolean) } : {}) })),
      hiring_manager_id: manager || null,
      interviewer_ids: panel,
      booking_type_id: bookingType || null,
      offer_template_id: offerTpl || null,
      onboarding_template_id: onboardTpl || null,
    };
    try {
      const r = posting
        ? await api<{ posting: PostingDTO }>(`/api/recruiting/postings/${posting.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : await api<{ posting: PostingDTO }>("/api/recruiting/postings", { method: "POST", body: JSON.stringify(body) });
      onSaved(r.posting);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={posting ? `Edit ${posting.title}` : "New job posting"} description="What the role is, who interviews, and the pipeline candidates move through." onClose={onClose} size="xl">
      <form onSubmit={save} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Job title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={160} /></Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="draft">Draft</option>
              <option value="open">Open (accepting applications)</option>
              <option value="closed">Closed</option>
            </Select>
          </Field>
          <Field label="Department"><Input value={department} onChange={(e) => setDepartment(e.target.value)} maxLength={80} /></Field>
          <Field label="Location"><Input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={120} /></Field>
          <Field label="Employment type">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              {POSTING_EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_LABELS[t]}</option>)}
            </Select>
          </Field>
          <div className="flex flex-wrap items-end gap-4 pb-1">
            <Checkbox label="Remote friendly" checked={remote} onChange={(e) => setRemote(e.target.checked)} />
            <Checkbox label="List on the public careers page" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
          </div>
        </div>
        <fieldset className="grid gap-3 sm:grid-cols-4">
          <legend className="mb-1 text-sm font-medium">Salary range (optional)</legend>
          <Field label="Minimum"><Input inputMode="decimal" value={salMin} onChange={(e) => setSalMin(e.target.value)} /></Field>
          <Field label="Maximum"><Input inputMode="decimal" value={salMax} onChange={(e) => setSalMax(e.target.value)} /></Field>
          <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} /></Field>
          <Field label="Per">
            <Select value={period} onChange={(e) => setPeriod(e.target.value)}>
              {SALARY_PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          </Field>
        </fieldset>
        <Field label="Description" hint="Markdown: ## headings, - bullets, **bold**."><Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={8} maxLength={20_000} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Pipeline stages" hint="One per line, between Applied and Hired/Rejected (which are always present).">
            <Textarea value={stages} onChange={(e) => setStages(e.target.value)} rows={4} />
          </Field>
          <Field label="Scorecard criteria" hint="One per line; rated 1–5 by each interviewer.">
            <Textarea value={criteria} onChange={(e) => setCriteria(e.target.value)} rows={4} />
          </Field>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Extra application questions</legend>
          <p className="text-xs text-muted-foreground">Name, email, phone, links, CV and cover letter are always asked.</p>
          {fields.map((f, i) => (
            <div key={i} className="grid gap-2 rounded-md border border-border p-2 sm:grid-cols-[minmax(0,1fr)_9rem_auto_auto]">
              <Field label={`Question ${i + 1}`}><Input value={f.label} onChange={(e) => setFields((fs) => fs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} maxLength={120} /></Field>
              <Field label="Type">
                <Select value={f.type} onChange={(e) => setFields((fs) => fs.map((x, j) => (j === i ? { ...x, type: e.target.value as FormFieldType } : x)))}>
                  {FORM_FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
              </Field>
              <div className="flex items-end pb-1"><Checkbox label="Required" checked={f.required} onChange={(e) => setFields((fs) => fs.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)))} /></div>
              <div className="flex items-end pb-1">
                <Button type="button" variant="ghost" size="icon-sm" touch aria-label={`Remove question ${i + 1}`} onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></Button>
              </div>
              {f.type === "select" && (
                <Field label="Options (comma separated)" className="sm:col-span-4"><Input value={f.options} onChange={(e) => setFields((fs) => fs.map((x, j) => (j === i ? { ...x, options: e.target.value } : x)))} /></Field>
              )}
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" touch onClick={() => setFields((fs) => [...fs, { label: "", type: "text", required: false, options: "" }])} disabled={fields.length >= 20}>
            <Plus className="h-4 w-4" aria-hidden /> Add question
          </Button>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Hiring manager">
            <Select value={manager} onChange={(e) => setManager(e.target.value)}>
              <option value="">— None —</option>
              {meta.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}
            </Select>
          </Field>
          <Field label="Self-schedule booking type" hint="Interview invites can link to this booking page.">
            <Select value={bookingType} onChange={(e) => setBookingType(e.target.value)}>
              <option value="">— None —</option>
              {meta.booking_types.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.duration_minutes} min)</option>)}
            </Select>
          </Field>
          <Field label="Offer letter template">
            <Select value={offerTpl} onChange={(e) => setOfferTpl(e.target.value)}>
              <option value="">Built-in offer letter</option>
              {meta.offer_templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label="Onboarding checklist">
            <Select value={onboardTpl} onChange={(e) => setOnboardTpl(e.target.value)}>
              <option value="">Workspace default</option>
              {meta.checklist_templates.filter((t) => t.kind === "onboarding").map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Interview panel</legend>
          <div className="flex flex-wrap gap-x-4">
            {meta.members.map((m) => (
              <Checkbox key={m.user_id} label={m.name} checked={panel.includes(m.user_id)} onChange={(e) => setPanel((p) => (e.target.checked ? [...p, m.user_id] : p.filter((x) => x !== m.user_id)))} />
            ))}
          </div>
        </fieldset>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !title.trim()}>{busy ? "Saving…" : "Save posting"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
