"use client";

import { useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { ATTACHMENT_ACCEPT, validateAttachmentMeta } from "@/lib/attachments/types";
import type { FormField } from "@/lib/recruiting/types";

type Answer = string | boolean;

/** Public application form → multipart POST /api/careers/[org]/[job]/apply. */
export function ApplyForm({ orgSlug, jobSlug, orgName, fields, turnstileSiteKey }: { orgSlug: string; jobSlug: string; orgName: string; fields: FormField[]; turnstileSiteKey: string }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [location, setLocation] = useState("");
  const [link, setLink] = useState("");
  const [cover, setCover] = useState("");
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [consent, setConsent] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const honeyRef = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    const file = fileRef.current?.files?.[0] ?? null;
    if (file) {
      const bad = validateAttachmentMeta({ name: file.name, size: file.size, type: file.type });
      if (bad) {
        setError(bad);
        return;
      }
    }
    if (!consent) {
      setError("Please confirm you agree to us processing your application.");
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.set("full_name", name.trim());
      form.set("email", email.trim());
      if (phone.trim()) form.set("phone", phone.trim());
      if (location.trim()) form.set("location", location.trim());
      if (link.trim()) form.append("links", link.trim());
      if (cover.trim()) form.set("cover_letter", cover.trim());
      form.set("answers", JSON.stringify(answers));
      form.set("consent", "true");
      form.set("website", honeyRef.current?.value ?? "");
      if (token) form.set("cf-turnstile-response", token);
      if (file) form.set("cv", file);
      const res = await fetch(`/api/careers/${encodeURIComponent(orgSlug)}/${encodeURIComponent(jobSlug)}/apply`, { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as { detail?: unknown; fieldErrors?: Record<string, string>; error?: string } | null;
      if (!res.ok) {
        if (data?.fieldErrors) setFieldErrors(data.fieldErrors);
        throw new Error(typeof data?.detail === "string" ? data.detail : res.status === 429 ? "Too many attempts — please try again later." : "We could not submit your application. Please check the form.");
      }
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div role="status" className="mt-4 flex items-start gap-3 rounded-md border border-border bg-secondary/30 p-4">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
        <div>
          <p className="font-medium">Application sent</p>
          <p className="text-sm text-muted-foreground">Thanks for applying. We&apos;ve emailed you a confirmation and will be in touch.</p>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-4" noValidate>
      {error && <Banner tone="error">{error}</Banner>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={160} autoComplete="name" /></Field>
        <Field label="Email" required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} autoComplete="email" /></Field>
        <Field label="Phone"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="tel" /></Field>
        <Field label="Location"><Input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={120} autoComplete="address-level2" /></Field>
        <Field label="LinkedIn or portfolio link" className="sm:col-span-2"><Input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" maxLength={500} /></Field>
      </div>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">CV / résumé</span>
        <input ref={fileRef} type="file" name="cv" accept={ATTACHMENT_ACCEPT} className="block w-full text-sm file:me-3 file:rounded-md file:border file:border-border file:bg-secondary file:px-3 file:py-1.5" aria-describedby="cv-hint" />
        <span id="cv-hint" className="mt-1 block text-xs text-muted-foreground">PDF, DOC, DOCX or TXT, up to 20 MB.</span>
      </label>
      {fields.map((f) => (
        <Field key={f.key} label={f.label} required={f.required} error={fieldErrors[f.key] ?? null}>
          {f.type === "textarea" ? (
            <Textarea value={String(answers[f.key] ?? "")} onChange={(e) => setAnswers((a) => ({ ...a, [f.key]: e.target.value }))} rows={4} maxLength={5000} required={f.required} />
          ) : f.type === "select" ? (
            <Select value={String(answers[f.key] ?? "")} onChange={(e) => setAnswers((a) => ({ ...a, [f.key]: e.target.value }))} required={f.required}>
              <option value="">Choose…</option>
              {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
            </Select>
          ) : f.type === "checkbox" ? (
            <Checkbox label="Yes" checked={answers[f.key] === true} onChange={(e) => setAnswers((a) => ({ ...a, [f.key]: e.target.checked }))} />
          ) : (
            <Input type={f.type === "number" ? "number" : f.type === "email" ? "email" : f.type === "url" ? "url" : f.type === "phone" ? "tel" : "text"} value={String(answers[f.key] ?? "")} onChange={(e) => setAnswers((a) => ({ ...a, [f.key]: e.target.value }))} required={f.required} maxLength={500} />
          )}
        </Field>
      ))}
      <Field label="Cover letter"><Textarea value={cover} onChange={(e) => setCover(e.target.value)} rows={5} maxLength={10_000} /></Field>
      {/* Honeypot: hidden from people and assistive tech; bots fill it. */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor="apply-website">Website</label>
        <input ref={honeyRef} id="apply-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      <Checkbox
        checked={consent}
        onChange={(e) => setConsent(e.target.checked)}
        required
        label={<span>I agree that {orgName} may store and process my application and CV to assess me for this and similar roles. I can ask for my data to be deleted at any time.</span>}
      />
      {turnstileSiteKey && <TurnstileWidget siteKey={turnstileSiteKey} onToken={setToken} />}
      <Button type="submit" touch disabled={busy || !name.trim() || !email.trim() || !consent || (Boolean(turnstileSiteKey) && !token)}>{busy ? "Sending…" : "Submit application"}</Button>
    </form>
  );
}
