"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, CheckCircle2 } from "lucide-react";
import { useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import type { MessageKey } from "@/lib/i18n";
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENT_BYTES, validateAttachmentMeta } from "@/lib/attachments/types";
import { validateAnswers, visibleKeys, visibleSteps, wantedParams } from "@/lib/forms/types.shared";
import type { Answers, AnswerValue, FieldErrorCode, FormDefinition, FormField } from "@/lib/forms/types";

const FIELD_TEXT: Record<FieldErrorCode, MessageKey> = {
  required: "public.forms.errRequired",
  email: "public.forms.errEmail",
  phone: "public.forms.errPhone",
  number: "public.forms.errNumber",
  range: "public.forms.errRange",
  choice: "public.forms.errChoice",
  date: "public.forms.errDate",
  too_long: "public.forms.errTooLong",
  file: "public.forms.fileInvalid",
};

const API_TEXT: Partial<Record<string, MessageKey>> = {
  not_found: "public.forms.closed",
  payload_too_large: "public.forms.fileTooLarge",
  invalid_file: "public.forms.fileInvalid",
  bot_check_failed: "public.forms.botCheck",
  invalid_body: "public.forms.fix",
};

interface Done {
  thanks: string;
  redirect_url: string | null;
  booking_url: string | null;
}

function newKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
}

/** Public form → multipart POST /api/f/[org]/[slug]. Validation is the same function the server runs. */
export function PublicFormClient({ org, slug, definition, turnstileSiteKey }: { org: string; slug: string; definition: FormDefinition; turnstileSiteKey: string }) {
  const t = useT();
  const locale = useLocale();
  const [answers, setAnswers] = useState<Answers>({});
  const [files, setFiles] = useState<Record<string, File>>({});
  const [at, setAt] = useState(0);
  const [errors, setErrors] = useState<Record<string, FieldErrorCode>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const honey = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const key = useRef("");
  const started = useRef(false);
  const api = `/api/f/${encodeURIComponent(org)}/${encodeURIComponent(slug)}`;

  const count = useRef((type: "view" | "start") => {
    void fetch(`${api}/event`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type }), keepalive: true }).catch(() => undefined);
  });
  useEffect(() => {
    key.current = newKey();
    count.current("view");
  }, []);

  const steps = useMemo(() => visibleSteps(definition, answers), [definition, answers]);
  const shown = useMemo(() => visibleKeys(definition, answers), [definition, answers]);
  const pos = Math.max(0, Math.min(at, steps.length - 1));
  const step = definition.steps[steps[pos] ?? 0];
  const last = pos >= steps.length - 1;
  const fields = step.fields.filter((f) => f.type !== "hidden" && shown.has(f.key));

  function set(k: string, v: AnswerValue | undefined) {
    if (!started.current) {
      started.current = true;
      count.current("start");
    }
    setAnswers((a) => {
      const next = { ...a };
      if (v === undefined || v === "") delete next[k];
      else next[k] = v;
      return next;
    });
    setErrors((e) => {
      if (!(k in e)) return e;
      const next = { ...e };
      delete next[k];
      return next;
    });
  }

  function pickFile(k: string, file: File | null) {
    setFiles((f) => {
      const next = { ...f };
      if (file) next[k] = file;
      else delete next[k];
      return next;
    });
    setErrors((e) => {
      const next = { ...e };
      delete next[k];
      if (file && validateAttachmentMeta({ name: file.name, size: file.size, type: file.type })) next[k] = "file";
      return next;
    });
  }

  function focusFirstError(errs: Record<string, FieldErrorCode>) {
    const first = fields.find((f) => errs[f.key]);
    if (first) requestAnimationFrame(() => top.current?.querySelector<HTMLElement>(`[data-field="${first.key}"] input, [data-field="${first.key}"] textarea, [data-field="${first.key}"] select`)?.focus());
  }

  function stepErrors(): Record<string, FieldErrorCode> {
    const r = validateAnswers(definition, answers, new Set(Object.keys(files)), new Set(fields.map((f) => f.key)));
    const bad = { ...r.errors };
    for (const f of fields) {
      const file = files[f.key];
      if (file && validateAttachmentMeta({ name: file.name, size: file.size, type: file.type })) bad[f.key] = "file";
    }
    return bad;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const bad = stepErrors();
    setErrors(bad);
    if (Object.keys(bad).length) {
      setError(t("public.forms.fix"));
      focusFirstError(bad);
      return;
    }
    if (!last) {
      setAt(pos + 1);
      top.current?.scrollIntoView({ block: "start" });
      return;
    }
    const sent = Object.entries(files).filter(([k]) => shown.has(k));
    if (sent.reduce((n, [, f]) => n + f.size, 0) > MAX_ATTACHMENT_BYTES) {
      setError(t("public.forms.fileTooLarge"));
      return;
    }
    setBusy(true);
    try {
      const query = new URLSearchParams(window.location.search);
      const form = new FormData();
      form.set("answers", JSON.stringify(answers));
      form.set("params", JSON.stringify(Object.fromEntries(wantedParams(definition).flatMap((p) => (query.get(p) ? [[p, query.get(p)]] : [])))));
      form.set("submit_key", key.current);
      form.set("language", locale);
      form.set("website", honey.current?.value ?? "");
      if (token) form.set("cf-turnstile-response", token);
      for (const [k, f] of sent) form.set(`file:${k}`, f);
      const res = await fetch(api, { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as (Done & { error?: string; detail?: unknown; field_errors?: Record<string, FieldErrorCode> }) | null;
      if (!res.ok || !data) {
        if (data?.field_errors) {
          const errs = data.field_errors;
          setErrors(errs);
          const idx = steps.findIndex((i) => definition.steps[i].fields.some((f) => errs[f.key]));
          if (idx >= 0) setAt(idx);
        }
        throw new LocalizedError(publicErrorText(t, locale, res.status, data, API_TEXT, "public.forms.failed"));
      }
      if (data.redirect_url) {
        // An embedded form leaves the frame, so the visitor ends up on the page, not inside the box.
        if (window.top && window.top !== window.self) window.open(data.redirect_url, "_top");
        else window.location.assign(data.redirect_url);
      }
      setDone(data);
    } catch (err) {
      setError(localizedMessage(err, t("public.forms.failed")));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div role="status" className="mt-6 flex items-start gap-3 rounded-md border border-border bg-secondary/30 p-4">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0">
          <p className="font-medium">{t("public.forms.sentTitle")}</p>
          <p className="whitespace-pre-line text-sm text-muted-foreground" dir="auto">{done.thanks || t("public.forms.sentText")}</p>
          {done.booking_url && (
            <a href={done.booking_url} target="_top" rel="noopener" className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <CalendarDays className="h-4 w-4" aria-hidden /> {t("public.forms.book")}
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div ref={top}>
      <form onSubmit={submit} className="mt-6 space-y-5" noValidate>
        {steps.length > 1 && <p className="text-sm text-muted-foreground" aria-live="polite">{t("public.forms.step", { current: pos + 1, total: steps.length })}</p>}
        {step.title && <h2 className="text-lg font-semibold" dir="auto">{step.title}</h2>}
        {error && <Banner tone="error">{error}</Banner>}
        {fields.map((f) => (
          <div key={f.key} data-field={f.key}>
            <FieldControl field={f} value={answers[f.key]} file={files[f.key] ?? null} error={errors[f.key] ? t(FIELD_TEXT[errors[f.key]]) : null} onChange={(v) => set(f.key, v)} onFile={(x) => pickFile(f.key, x)} />
          </div>
        ))}
        {/* Trap: hidden from people and assistive tech; bots fill it. */}
        <div className="hidden" aria-hidden="true">
          <label htmlFor="form-website">Website</label>
          <input ref={honey} id="form-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
        </div>
        {last && turnstileSiteKey && <TurnstileWidget siteKey={turnstileSiteKey} onToken={setToken} />}
        <div className="flex flex-wrap gap-2">
          {pos > 0 && <Button type="button" variant="outline" touch onClick={() => { setError(null); setAt(pos - 1); }}>{t("public.forms.back")}</Button>}
          <Button type="submit" touch disabled={busy || (last && Boolean(turnstileSiteKey) && !token)}>{busy ? t("public.common.sending") : last ? definition.submit_label || t("public.forms.submit") : t("public.forms.next")}</Button>
        </div>
      </form>
    </div>
  );
}

function FieldControl({ field: f, value, file, error, onChange, onFile }: { field: FormField; value: AnswerValue | undefined; file: File | null; error: string | null; onChange: (v: AnswerValue | undefined) => void; onFile: (f: File | null) => void }) {
  const t = useT();
  const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const label = <bdi>{f.label}</bdi>;
  if (f.type === "consent") {
    return (
      <div>
        <Checkbox checked={value === true} onChange={(e) => onChange(e.target.checked)} required={f.required} label={<span>{label}{f.required && <span aria-hidden> *</span>}</span>} />
        {f.help && <p className="mt-1 text-xs text-muted-foreground" dir="auto">{f.help}</p>}
        {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
      </div>
    );
  }
  if (f.type === "multi" || f.type === "choice") {
    if (f.type === "choice" && f.options.length > 6) {
      return (
        <Field label={label} hint={f.help || undefined} required={f.required} error={error}>
          <Select value={text} onChange={(e) => onChange(e.target.value)} required={f.required}>
            <option value="">{t("public.forms.choose")}</option>
            {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
          </Select>
        </Field>
      );
    }
    const picked = Array.isArray(value) ? value : [];
    return (
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{label}{f.required && <span aria-hidden> *</span>}</legend>
        {f.help && <p className="mb-1 text-xs text-muted-foreground" dir="auto">{f.help}</p>}
        <div className="space-y-1">
          {f.options.map((o) =>
            f.type === "multi" ? (
              <Checkbox key={o} checked={picked.includes(o)} onChange={(e) => onChange(e.target.checked ? [...picked, o] : picked.filter((x) => x !== o))} label={<bdi>{o}</bdi>} />
            ) : (
              <label key={o} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9">
                <input type="radio" name={f.key} value={o} checked={text === o} onChange={() => onChange(o)} required={f.required} className="h-4 w-4 accent-[var(--brand-primary,currentColor)]" />
                <bdi>{o}</bdi>
              </label>
            )
          )}
        </div>
        {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
      </fieldset>
    );
  }
  if (f.type === "file") {
    return (
      <label className="block text-sm">
        <span className="mb-1 block font-medium">{label}{f.required && <span aria-hidden> *</span>}</span>
        <input type="file" accept={ATTACHMENT_ACCEPT} onChange={(e) => onFile(e.target.files?.[0] ?? null)} className="block w-full text-sm file:me-3 file:min-h-11 file:rounded-md file:border file:border-border file:bg-secondary file:px-3" />
        <span className="mt-1 block text-xs text-muted-foreground">{file ? <bdi>{file.name}</bdi> : f.help || t("public.forms.fileHint")}</span>
        {error && <span role="alert" className="mt-1 block text-xs text-destructive">{error}</span>}
      </label>
    );
  }
  return (
    <Field label={label} hint={f.help || undefined} required={f.required} error={error}>
      {f.type === "textarea" ? (
        <Textarea value={text} onChange={(e) => onChange(e.target.value)} rows={4} maxLength={5000} required={f.required} dir="auto" />
      ) : (
        <Input
          type={f.type === "email" ? "email" : f.type === "phone" ? "tel" : f.type === "date" ? "date" : f.type === "number" ? "number" : "text"}
          inputMode={f.type === "number" ? "decimal" : undefined}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          required={f.required}
          maxLength={500}
          min={f.type === "number" && f.min !== null ? f.min : undefined}
          max={f.type === "number" && f.max !== null ? f.max : undefined}
          step={f.type === "number" ? "any" : undefined}
          autoComplete={f.type === "email" ? "email" : f.type === "phone" ? "tel" : f.contact_role === "full_name" ? "name" : f.contact_role === "company" ? "organization" : undefined}
          dir={f.type === "email" || f.type === "phone" ? "ltr" : "auto"}
        />
      )}
    </Field>
  );
}
