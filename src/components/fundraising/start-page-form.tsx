"use client";

import { useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import { majorToMinor } from "@/lib/i18n/format";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";

/** "Fundraise for this campaign": creates a pending page and emails the owner a confirmation link. */
export function StartPageForm({ org, campaign, currency }: { org: string; campaign: string; currency: string }) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("500");
  const [story, setStory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/give/${encodeURIComponent(org)}/${encodeURIComponent(campaign)}/pages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner: { name: name.trim(), email: email.trim() }, title: title.trim(), goal_minor: majorToMinor(Number(goal) || 0, currency), story_md: story.trim() || null }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string; detail?: unknown } | null;
      if (!res.ok) {
        throw new LocalizedError(publicErrorText(t, locale, res.status, data, { invalid_body: "public.give.start.invalid", email_unavailable: "public.give.start.emailFailed" }, "public.give.start.failed"));
      }
      setSent(true);
    } catch (err) {
      setError(localizedMessage(err, t("public.give.start.failed")));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="rounded-lg border border-border p-4 text-sm" role="status">
        <Mail className="mb-2 h-5 w-5 text-emerald-600" aria-hidden />
        {t("public.give.start.sent", { email })}
      </div>
    );
  }
  if (!open) return <Button variant="outline" touch onClick={() => setOpen(true)}>{t("public.give.start.open")}</Button>;
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-border p-4" aria-label={t("public.give.start.label")}>
      {error && <Banner tone="error">{error}</Banner>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("public.give.start.yourName")} required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" /></Field>
        <Field label={t("public.give.start.yourEmail")} required hint={t("public.give.start.emailHint")}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} autoComplete="email" /></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <Field label={t("public.give.start.pageTitle")} required><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder={t("public.give.start.pageTitlePlaceholder")} /></Field>
        <Field label={t("public.give.start.goal", { currency })} required><Input inputMode="decimal" value={goal} onChange={(e) => setGoal(e.target.value)} /></Field>
      </div>
      <Field label={t("public.give.start.why")}><Textarea value={story} onChange={(e) => setStory(e.target.value)} rows={3} maxLength={5000} /></Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" touch disabled={busy || !name.trim() || !email.trim() || title.trim().length < 3}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.give.start.create")}</Button>
        <Button type="button" variant="outline" touch onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
      </div>
    </form>
  );
}
