"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { minorToText, parseMinor } from "@/lib/money/minor";
import { errText, rfetch, type Notify } from "./shared";

/** One editor for every setup record: the fields describe the form, the route validates. */

export type Rec = { id: string } & Record<string, unknown>;
export interface Opt { id: string; label: string }
interface FieldBase { name: string; label: string; hint?: string; required?: boolean; initial?: unknown }
export type FieldDef =
  | (FieldBase & { type: "text" | "textarea" | "bool" | "days" | "time" | "options" })
  | (FieldBase & { type: "number"; min?: number; max?: number })
  | (FieldBase & { type: "money"; optional?: boolean })
  | (FieldBase & { type: "select" | "multi"; options: Opt[]; empty?: string });

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const clock = (min: number): string => `${String(Math.floor((min % 1440) / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const toMin = (v: string): number => {
  const [h, m] = v.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

interface OptionDraft { id?: string; name: string; price: string; product_id: string; sold_out: boolean }

export function SetupList({ entity, title, noun, fields, describe, currency, products, canEdit, notify, onChanged, text }: { entity: string; title: string; noun: string; fields: FieldDef[]; describe: (r: Rec) => string; currency: string; products?: Opt[]; canEdit: boolean; notify: Notify; onChanged?: () => void; text?: string }) {
  const [rows, setRows] = useState<Rec[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<Rec | "new" | null>(null);
  const load = useCallback(async () => {
    try {
      setRows((await rfetch<{ records: Rec[] }>(`/api/restaurant/setup/${entity}`)).records);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [entity]);
  useEffect(() => {
    void load();
  }, [load]);

  async function remove(r: Rec) {
    if (!(await confirmDialog({ title: `Delete ${String(r.name)}?`, confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      await rfetch(`/api/restaurant/setup/${entity}/${r.id}`, { method: "DELETE" });
      await load();
      onChanged?.();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }

  return (
    <section aria-label={title} className="rounded-lg border border-border bg-card p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="font-medium">{title}</h3>
        {canEdit && <Button size="sm" variant="outline" touch onClick={() => setEdit("new")}><Plus className="h-4 w-4" aria-hidden /> Add {noun}</Button>}
      </div>
      {text && <p className="mb-2 text-sm text-muted-foreground">{text}</p>}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !rows ? <Loading label={`Loading ${title.toLowerCase()}…`} /> : rows.length === 0 ? <Empty title={`No ${title.toLowerCase()} yet`} className="py-6" /> : (
        <ul className="divide-y divide-border text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex min-h-11 items-center justify-between gap-2 py-1">
              <span className="min-w-0"><span className="font-medium" dir="auto">{String(r.name)}</span> <span className="text-muted-foreground">{describe(r)}</span></span>
              {canEdit && (
                <span className="flex shrink-0">
                  <Button variant="ghost" size="sm" touch aria-label={`Edit ${String(r.name)}`} onClick={() => setEdit(r)}><Pencil className="h-4 w-4" aria-hidden /></Button>
                  <Button variant="ghost" size="sm" touch aria-label={`Delete ${String(r.name)}`} onClick={() => void remove(r)}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && (
        <SetupForm
          entity={entity}
          noun={noun}
          fields={fields}
          currency={currency}
          products={products ?? []}
          record={edit === "new" ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            void load();
            onChanged?.();
          }}
        />
      )}
    </section>
  );
}

export function SetupForm({ entity, noun, fields, currency, products, record, preset, onClose, onSaved }: { entity: string; noun: string; fields: FieldDef[]; currency: string; products: Opt[]; record: Rec | null; preset?: Record<string, unknown>; onClose: () => void; onSaved: () => void }) {
  const start = (): Record<string, unknown> =>
    Object.fromEntries(
      fields.map((f) => {
        const v = record ? record[f.name] : (preset?.[f.name] ?? f.initial);
        if (f.type === "money") return [f.name, typeof v === "number" ? minorToText(v, currency) : ""];
        if (f.type === "number") return [f.name, v === undefined || v === null ? "" : String(v)];
        if (f.type === "bool") return [f.name, v === true];
        if (f.type === "days") return [f.name, Array.isArray(v) ? v : [0, 1, 2, 3, 4, 5, 6]];
        if (f.type === "multi") return [f.name, Array.isArray(v) ? v : []];
        if (f.type === "time") return [f.name, typeof v === "number" ? v : 0];
        if (f.type === "options") return [f.name, Array.isArray(v) ? (v as Array<{ id: string; name: string; price_minor: number; product_id: string | null; sold_out: boolean }>).map((o): OptionDraft => ({ id: o.id, name: o.name, price: o.price_minor ? minorToText(o.price_minor, currency) : "", product_id: o.product_id ?? "", sold_out: o.sold_out === true })) : [{ name: "", price: "", product_id: "", sold_out: false }]];
        return [f.name, typeof v === "string" ? v : ""];
      })
    );
  const [form, setForm] = useState<Record<string, unknown>>(start);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (name: string, v: unknown) => setForm((s) => ({ ...s, [name]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body: Record<string, unknown> = {};
    for (const f of fields) {
      const v = form[f.name];
      if (f.type === "money") {
        const text = String(v).trim();
        if (text === "" && f.optional) body[f.name] = null;
        else {
          const minor = parseMinor(text === "" ? "0" : text, currency);
          if (minor === null) return setError(`${f.label}: enter an amount`);
          body[f.name] = minor;
        }
      } else if (f.type === "number") {
        const n = Number(v);
        if (String(v).trim() === "" || !Number.isInteger(n)) return setError(`${f.label}: enter a whole number`);
        body[f.name] = n;
      } else if (f.type === "options") {
        const out: Array<Record<string, unknown>> = [];
        for (const o of v as OptionDraft[]) {
          if (!o.name.trim()) continue;
          const neg = o.price.trim().startsWith("-");
          const minor = o.price.trim() ? parseMinor(o.price.trim().replace(/^-/, ""), currency) : 0;
          if (minor === null) return setError(`${o.name}: enter an amount`);
          out.push({ ...(o.id ? { id: o.id } : {}), name: o.name.trim(), price_minor: neg ? -minor : minor, product_id: o.product_id || null, sold_out: o.sold_out });
        }
        if (out.length === 0) return setError("Add at least one option");
        body[f.name] = out;
      } else if (f.type === "select") {
        if (v === "" && f.required) return setError(`${f.label}: choose one`);
        body[f.name] = v === "" ? null : v;
      } else if (f.type === "text" || f.type === "textarea") {
        const text = String(v).trim();
        body[f.name] = text === "" && !f.required ? null : text;
      } else body[f.name] = v;
    }
    setBusy(true);
    setError(null);
    try {
      await rfetch(record ? `/api/restaurant/setup/${entity}/${record.id}` : `/api/restaurant/setup/${entity}`, { method: record ? "PATCH" : "POST", json: body });
      onSaved();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={record ? `Edit ${noun}` : `Add ${noun}`} onClose={onClose} size="lg">
      <form onSubmit={(e) => void save(e)} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-4 sm:grid-cols-2">
          {fields.map((f) => {
            const v = form[f.name];
            if (f.type === "bool") return <div key={f.name} className="self-end"><Checkbox label={f.label} checked={v === true} onChange={(e) => set(f.name, e.target.checked)} /></div>;
            if (f.type === "days" || f.type === "multi") {
              const list = v as Array<string | number>;
              const choices: Array<{ id: string | number; label: string }> = f.type === "multi" ? f.options : DAYS.map((d, i) => ({ id: i, label: d }));
              return (
                <fieldset key={f.name} className="sm:col-span-2">
                  <legend className="mb-1 text-xs font-medium">{f.label}</legend>
                  {f.hint && <p className="mb-1 text-xs text-muted-foreground">{f.hint}</p>}
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {choices.length === 0 && <span className="text-sm text-muted-foreground">Nothing to choose yet</span>}
                    {choices.map((c) => <Checkbox key={String(c.id)} label={c.label} checked={list.includes(c.id)} onChange={(e) => set(f.name, e.target.checked ? [...list, c.id].sort() : list.filter((x) => x !== c.id))} />)}
                  </div>
                </fieldset>
              );
            }
            if (f.type === "options") {
              const list = v as OptionDraft[];
              const upd = (i: number, p: Partial<OptionDraft>) => set(f.name, list.map((o, j) => (j === i ? { ...o, ...p } : o)));
              return (
                <fieldset key={f.name} className="space-y-2 sm:col-span-2">
                  <legend className="mb-1 text-xs font-medium">{f.label}</legend>
                  {list.map((o, i) => (
                    <div key={o.id ?? i} className="grid grid-cols-2 items-end gap-2 rounded-md border border-border p-2 sm:grid-cols-[2fr_1fr_2fr_auto_auto]">
                      <Field label="Name"><Input value={o.name} maxLength={80} onChange={(e) => upd(i, { name: e.target.value })} /></Field>
                      <Field label="Price change"><Input value={o.price} inputMode="text" placeholder="0" onChange={(e) => upd(i, { price: e.target.value })} /></Field>
                      <Field label="Uses product"><Select value={o.product_id} onChange={(e) => upd(i, { product_id: e.target.value })}><option value="">None</option>{products.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</Select></Field>
                      <Checkbox label="Sold out" checked={o.sold_out} onChange={(e) => upd(i, { sold_out: e.target.checked })} />
                      <Button type="button" variant="ghost" size="sm" touch aria-label={`Remove option ${o.name || i + 1}`} onClick={() => set(f.name, list.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                    </div>
                  ))}
                  <Button type="button" variant="outline" size="sm" touch onClick={() => set(f.name, [...list, { name: "", price: "", product_id: "", sold_out: false }])}><Plus className="h-4 w-4" aria-hidden /> Add option</Button>
                </fieldset>
              );
            }
            return (
              <Field key={f.name} label={f.label} hint={f.hint} required={f.required} className={f.type === "textarea" ? "sm:col-span-2" : undefined}>
                {f.type === "textarea" ? <Textarea rows={2} value={String(v)} onChange={(e) => set(f.name, e.target.value)} /> : f.type === "select" ? (
                  <Select value={String(v)} onChange={(e) => set(f.name, e.target.value)}><option value="">{f.empty ?? "None"}</option>{f.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>
                ) : f.type === "time" ? <Input type="time" value={clock(Number(v))} onChange={(e) => set(f.name, toMin(e.target.value))} /> : f.type === "number" ? <Input type="number" inputMode="numeric" min={f.min} max={f.max} value={String(v)} onChange={(e) => set(f.name, e.target.value)} /> : f.type === "money" ? <Input inputMode="decimal" value={String(v)} placeholder={f.optional ? "Product price" : "0"} onChange={(e) => set(f.name, e.target.value)} /> : <Input value={String(v)} maxLength={120} required={f.required} onChange={(e) => set(f.name, e.target.value)} />}
              </Field>
            );
          })}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
