"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, MessageSquare, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { PublicShell } from "@/components/billing/shared";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docErrorMessage, PublicApiError } from "@/lib/billing/doc-view";

interface Page { business: string; public_url: string | null; feedback_sent: boolean }

/** The same page for every customer: the public link always shows, the private form is an extra. */
export function ReviewClient({ token }: { token: string }) {
  const { t } = useDocI18n();
  const [p, setP] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setP((await publicRequest<{ page: Page }>(`/api/p/review/${token}`)).page);
    } catch (e) {
      setError(e instanceof PublicApiError && e.code === "not_found" ? t("public.review.unavailable") : t("public.review.failed"));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await publicRequest(`/api/p/review/${token}`, { json: { action: "feedback", message } });
      setP((x) => (x ? { ...x, feedback_sent: true } : x));
    } catch (err) {
      setError(docErrorMessage(err, t, "public.review.failed"));
    } finally {
      setBusy(false);
    }
  }

  if (!p) {
    return (
      <PublicShell title={t("public.review.title")}>
        {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : <div role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("public.doc.loading")}</div>}
      </PublicShell>
    );
  }
  return (
    <PublicShell business={p.business} title={t("public.review.title")}>
      <p className="text-sm text-muted-foreground">{t("public.review.intro", { org: p.business })}</p>
      {p.public_url && (
        <Button asChild touch className="mt-5">
          <a href={p.public_url} target="_blank" rel="noopener noreferrer" onClick={() => void publicRequest(`/api/p/review/${token}`, { json: { action: "click" }, keepalive: true }).catch(() => undefined)}>
            <Star className="h-4 w-4" aria-hidden /> {t("public.review.publicButton")}
          </a>
        </Button>
      )}
      <section className="mt-8 rounded-lg border border-border p-5" aria-labelledby="private-title">
        <h2 id="private-title" className="flex items-center gap-2 font-medium"><MessageSquare className="h-4 w-4" aria-hidden /> {t("public.review.privateTitle")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("public.review.privateHint", { org: p.business })}</p>
        {p.feedback_sent ? (
          <p role="status" className="mt-4 text-sm">{t("public.review.sent", { org: p.business })}</p>
        ) : (
          <form onSubmit={send} className="mt-4 space-y-3">
            <label htmlFor="feedback" className="block text-sm font-medium">{t("public.review.message")}</label>
            <Textarea id="feedback" required rows={4} maxLength={4000} value={message} onChange={(e) => setMessage(e.target.value)} />
            <Button type="submit" touch variant="outline" disabled={busy || !message.trim()}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.review.send")}</Button>
          </form>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      </section>
    </PublicShell>
  );
}
