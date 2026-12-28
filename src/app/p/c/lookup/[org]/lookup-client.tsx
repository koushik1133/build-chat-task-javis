"use client";

import { useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Banner } from "@/components/ui/feedback";
import { useT } from "@/components/i18n/provider";
import type { MessageKey } from "@/lib/i18n";

/** What to say about an answer that is not a yes; null when the request was taken. */
export function lookupProblem(status: number): MessageKey | null {
  if (status >= 200 && status < 300) return null;
  if (status === 429) return "public.lookup.rateLimited";
  return status === 503 ? "public.lookup.unavailable" : "public.common.somethingWrong";
}

/** "Email me my portal link" — public, branded by the /p layout, never reveals whether an email is on file. */
export function LookupClient({ org }: { org: string }) {
  const t = useT();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/p/portal/request-link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ org, email }) });
      const problem = lookupProblem(r.status);
      if (problem) {
        setError(t(problem));
        return;
      }
      // Every accepted request gets the same generic message (no enumeration); show it in the reader's language.
      setDone(true);
    } catch {
      setError(t("public.common.somethingWrong"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md px-4 py-12">
      <h1 className="text-balance text-2xl font-semibold tracking-tight">{t("public.lookup.title")}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t("public.lookup.intro")}</p>
      <div className="mt-6" aria-live="polite" aria-atomic="true">
        {done ? (
          <>
            <Banner tone="success">{t("public.lookup.sent")}</Banner>
            <p className="text-sm text-muted-foreground">{t("public.lookup.spamHint")}</p>
            <Button variant="outline" touch className="mt-3" onClick={() => { setDone(false); setEmail(""); }}>{t("public.lookup.useDifferent")}</Button>
          </>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {error && <Banner tone="error">{error}</Banner>}
            <Field label={t("public.lookup.emailLabel")} required>
              <Input type="email" dir="ltr" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("public.doc.emailPlaceholder")} />
            </Field>
            <Button type="submit" touch disabled={busy || !email.trim()} className="w-full">
              {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Mail className="h-4 w-4" aria-hidden />} {t("public.lookup.submit")}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
