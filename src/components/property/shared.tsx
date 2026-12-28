"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { useDebouncedValue } from "@/components/ui/hooks";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import type { Tone } from "@/components/ui/pill";
import { useFormat } from "@/components/i18n/provider";
import { api } from "@/components/finance/shared";
import { majorToMinor, minorDigitsFor, minorToMajor } from "@/lib/i18n/format";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

/** Shared client bits for the property page (no server imports). */

export type Notice = { tone: "success" | "error"; text: string };
export type Notify = (n: Notice) => void;

export const label = (s: string): string => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
export const errText = (e: unknown, fallback = "Something went wrong"): string => (e instanceof Error && e.message ? e.message : fallback);

export const STATUS: Record<string, Tone> = {
  active: "success", archived: "neutral", draft: "neutral", out_for_signature: "info", signed: "violet", notice: "warning", ended: "neutral", cancelled: "neutral", new: "info", reviewing: "accent", viewing: "accent", offered: "violet", approved: "success", declined: "danger",
  withdrawn: "neutral", converted: "success", awaiting_approval: "warning", scheduled: "accent", done: "success", held: "warning", confirmed: "success", checked_in: "accent", checked_out: "neutral", expired: "neutral", no_show: "danger", reserved: "info", out: "accent", returned: "success",
  invoiced: "info", paid: "success", partially_paid: "warning", overdue: "danger", sent: "info", waived: "neutral", void: "neutral", final: "info", carried: "neutral", completed: "accent", todo: "warning", in_progress: "accent", inspected: "success", pending: "warning", rejected: "danger", not_required: "neutral", failed: "danger",
};

/** Calendar day, never shifted by the viewer's timezone. */
export function useDay(): (d: string | null | undefined) => string {
  const { date } = useFormat();
  return useCallback((d) => (d ? date(`${d}T00:00:00Z`, { dateStyle: "medium", timeZone: "UTC" }) : "—"), [date]);
}

export function useLoad<T>(path: string | null): { data: T | null; error: string | null; reload: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load"));
    }
  }, [path]);
  useEffect(() => {
    setData(null);
    void reload();
  }, [reload]);
  return { data, error, reload };
}

export const post = <T,>(path: string, body?: unknown, method = "POST"): Promise<T> => api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export interface PickedContact { id: string; full_name: string; email: string | null }

export function ContactPicker({ value, onChange, id }: { value: PickedContact | null; onChange: (c: PickedContact | null) => void; id?: string }) {
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 250);
  const [results, setResults] = useState<PickedContact[]>([]);
  useEffect(() => {
    if (value || dq.trim().length < 2) {
      setResults([]);
      return;
    }
    let live = true;
    fetch(`/api/crm/contacts?q=${encodeURIComponent(dq.trim())}&limit=8`)
      .then((r) => r.json())
      .then((d: { contacts?: PickedContact[] }) => live && setResults(d.contacts ?? []))
      .catch(() => live && setResults([]));
    return () => {
      live = false;
    };
  }, [dq, value]);
  if (value) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-md border border-border px-3 text-sm">
        <span className="min-w-0 truncate">{value.full_name}{value.email ? ` · ${value.email}` : ""}</span>
        <Button type="button" variant="ghost" size="icon-sm" touch aria-label="Choose someone else" onClick={() => onChange(null)}><X className="h-4 w-4" aria-hidden /></Button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or email" autoComplete="off" />
      {results.length > 0 && (
        <ul className="max-h-48 overflow-auto rounded-md border border-border" aria-label="Matching contacts">
          {results.map((c) => (
            <li key={c.id}>
              <button type="button" className="block min-h-11 w-full px-3 py-2 text-start text-sm hover:bg-secondary/60 focus-visible:bg-secondary/60 focus-visible:outline-none" onClick={() => onChange(c)}>
                <span className="font-medium">{c.full_name}</span> {c.email && <span className="text-muted-foreground">· {c.email}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export type Value = string | boolean | PickedContact | null;
export interface FormField {
  key: string;
  label: string;
  type?: "text" | "email" | "number" | "money" | "percent" | "date" | "datetime" | "time" | "select" | "textarea" | "checkbox" | "contact" | "list";
  options?: ReadonlyArray<{ value: string; label: string }>;
  required?: boolean;
  hint?: string;
  full?: boolean;
  initial?: Value;
  placeholder?: string;
  /** Left off the screen until the other answers make it matter; what it holds is still sent. */
  when?: (values: Readonly<Record<string, Value>>) => boolean;
}

/** Text a money field shows for a stored amount. */
export const moneyText = (minor: number, currency: string): string => minorToMajor(minor, currency).toFixed(minorDigitsFor(currency));

/** Convert one field to what the API expects; undefined leaves it out of the body. */
function toApi(f: FormField, v: Value, currency: string): unknown {
  if (f.type === "checkbox") return v === true;
  if (f.type === "contact") return v && typeof v === "object" ? v.id : undefined;
  const s = typeof v === "string" ? v.trim() : "";
  if (f.type === "list") return s.split(",").map((x) => x.trim()).filter(Boolean);
  if (!s) return f.required || f.type === "select" ? undefined : f.type === "money" || f.type === "number" || f.type === "percent" ? undefined : null;
  if (f.type === "money") return majorToMinor(Number(s), currency);
  if (f.type === "percent") return Math.round(Number(s) * 100);
  if (f.type === "number") return Math.trunc(Number(s));
  if (f.type === "datetime") return new Date(s).toISOString();
  return s;
}

/**
 * One dialog for the module's forms: labelled fields, money in the given currency, server errors shown in
 * place. `onSave` gets the body for the API.
 */
export function FormDialog({ title, fields, currency: currencyProp, saveLabel = "Save", intro, onSave, onClose }: { title: string; fields: readonly FormField[]; currency?: string; saveLabel?: string; intro?: React.ReactNode; onSave: (body: Record<string, unknown>) => Promise<void>; onClose: () => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const currency = currencyProp ?? workspaceCurrency;
  const [values, setValues] = useState<Record<string, Value>>(() => Object.fromEntries(fields.map((f) => [f.key, f.initial ?? (f.type === "checkbox" ? false : f.type === "contact" ? null : f.type === "select" ? f.options?.[0]?.value ?? "" : "")])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: string, v: Value) => setValues((prev) => ({ ...prev, [k]: v }));
  const missing = fields.some((f) => f.required && (values[f.key] === null || values[f.key] === ""));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {};
      for (const f of fields) {
        const v = toApi(f, values[f.key], currency);
        if (v !== undefined) body[f.key] = v;
      }
      await onSave(body);
    } catch (err) {
      setError(errText(err, "Could not save"));
      setBusy(false);
    }
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={(e) => void save(e)}>
        {intro && <div className="mb-3 text-sm text-muted-foreground">{intro}</div>}
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.filter((f) => !f.when || f.when(values)).map((f) => {
            const v = values[f.key];
            const text = typeof v === "string" ? v : "";
            const wide = f.full || f.type === "textarea" || f.type === "contact" ? "sm:col-span-2" : "";
            if (f.type === "checkbox") return <div key={f.key} className={wide || "sm:col-span-2"}><Checkbox label={f.label} checked={v === true} onChange={(e) => set(f.key, e.target.checked)} />{f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>}</div>;
            return (
              <Field key={f.key} label={f.type === "money" ? `${f.label} (${currency})` : f.label} required={f.required} hint={f.hint} className={wide}>
                {f.type === "select" ? (
                  <Select value={text} onChange={(e) => set(f.key, e.target.value)}>{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>
                ) : f.type === "textarea" ? (
                  <Textarea rows={3} value={text} dir="auto" onChange={(e) => set(f.key, e.target.value)} />
                ) : f.type === "contact" ? (
                  <ContactPicker value={v && typeof v === "object" ? v : null} onChange={(c) => set(f.key, c)} />
                ) : (
                  <Input
                    type={f.type === "money" || f.type === "percent" || f.type === "number" ? "number" : f.type === "datetime" ? "datetime-local" : f.type === "date" || f.type === "time" || f.type === "email" ? f.type : "text"}
                    inputMode={f.type === "money" || f.type === "percent" ? "decimal" : f.type === "number" ? "numeric" : undefined}
                    min={f.type === "money" || f.type === "percent" || f.type === "number" ? 0 : undefined}
                    step={f.type === "money" || f.type === "percent" ? "any" : undefined}
                    value={text}
                    placeholder={f.placeholder}
                    required={f.required}
                    onChange={(e) => set(f.key, e.target.value)}
                  />
                )}
              </Field>
            );
          })}
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || missing}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}{saveLabel}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/** Wrap an action: one at a time, with a success or error notice. */
export function useAction(notify: Notify): { busy: boolean; run: (fn: () => Promise<unknown>, done: string, after?: () => unknown) => Promise<void> } {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn: () => Promise<unknown>, done: string, after?: () => unknown) => {
    setBusy(true);
    try {
      await fn();
      notify({ tone: "success", text: done });
      await after?.();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }, [notify]);
  return { busy, run };
}

export function Facts({ items }: { items: ReadonlyArray<readonly [string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className="break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export const opts = (values: readonly string[]): Array<{ value: string; label: string }> => values.map((v) => ({ value: v, label: label(v) }));
