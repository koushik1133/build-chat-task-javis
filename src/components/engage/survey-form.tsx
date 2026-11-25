"use client";

import { useEffect, useState } from "react";
import { Check, CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Textarea } from "@/components/ui/input";
import { Banner, Empty, Loading } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";
import { useFormat, useT } from "@/components/i18n/provider";
import type { Question } from "@/lib/engagement/pure";

interface PublicSurvey {
  org_name: string;
  name: string;
  kind: "nps" | "csat" | "custom";
  questions: Question[];
  already_completed: boolean;
}
type Answers = Record<string, string | number>;

/** English default stored on new surveys; shown translated instead of verbatim. */
const DEFAULT_THANK_YOU = "Thank you for your feedback!";

/** Required-question marker: a visual asterisk plus a spoken "(required)". */
function RequiredMark() {
  const t = useT();
  return (
    <>
      <span className="text-destructive" aria-hidden> *</span>
      <span className="sr-only"> {t("public.survey.required")}</span>
    </>
  );
}

/** One scale question as an accessible radio group (arrow keys move the choice, each option is a 44px target). */
function Scale({ q, min, max, value, onChange, lowLabel, highLabel }: { q: Question; min: number; max: number; value: number | undefined; onChange: (n: number) => void; lowLabel: string; highLabel: string }) {
  const t = useT();
  const fmt = useFormat();
  const options = Array.from({ length: max - min + 1 }, (_, i) => min + i);
  return (
    <fieldset className="space-y-2">
      <legend className="text-base font-medium">
        {q.label}
        {q.required && <RequiredMark />}
      </legend>
      <div role="radiogroup" aria-label={t("public.survey.scaleLabel", { question: q.label, low: lowLabel, high: highLabel })} className={cn("grid gap-1.5", max > 5 ? "grid-cols-6 sm:grid-cols-11" : "grid-cols-5")}>
        {options.map((n) => (
          <label
            key={n}
            className={cn(
              "flex min-h-12 cursor-pointer touch-manipulation items-center justify-center rounded-md border text-sm font-medium tabular-nums transition-colors motion-reduce:transition-none",
              "focus-within:ring-2 focus-within:ring-ring",
              value === n ? "border-primary bg-primary font-semibold text-primary-foreground ring-2 ring-primary/40" : "border-border bg-secondary/40 hover:bg-secondary"
            )}
          >
            <input type="radio" name={q.id} value={n} checked={value === n} onChange={() => onChange(n)} className="sr-only" />
            <span aria-hidden className="inline-flex items-center gap-0.5">{value === n && <Check className="h-3.5 w-3.5" />}{fmt.number(n)}</span>
            <span className="sr-only">{t("public.survey.scaleOption", { value: fmt.number(n), max: fmt.number(max) })}</span>
          </label>
        ))}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground" aria-hidden>
        <span>{lowLabel}</span>
        <span>{highLabel}</span>
      </div>
    </fieldset>
  );
}

/**
 * Public survey form. Questions, options and the thank-you text are written by
 * the business; everything around them follows the recipient's language.
 * Rendered by src/app/s/[token]/page.tsx.
 */
export function SurveyForm({ token }: { token: string }) {
  const t = useT();
  const [survey, setSurvey] = useState<PublicSurvey | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "done">("loading");
  const [answers, setAnswers] = useState<Answers>({});
  const [publicOk, setPublicOk] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ thank_you: string; review_url: string | null } | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/s/${encodeURIComponent(token)}`, { signal: ac.signal, cache: "no-store" });
        if (!res.ok) { setState("missing"); return; }
        const json = (await res.json()) as { survey: PublicSurvey };
        setSurvey(json.survey);
        setState(json.survey.already_completed ? "done" : "ready");
      } catch (err) {
        if ((err as { name?: string }).name !== "AbortError") setState("missing");
      }
    })();
    return () => ac.abort();
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!survey) return;
    setError(null);
    const missing = survey.questions.find((q) => q.required && (answers[q.id] === undefined || answers[q.id] === ""));
    if (missing) { setError(t("public.survey.pleaseAnswer", { question: missing.label })); return; }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/s/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers, public_ok: publicOk }) });
      const json = (await res.json().catch(() => ({}))) as { thank_you?: string; review_url?: string | null; detail?: string; error?: string };
      if (res.status === 409) { setState("done"); return; }
      if (!res.ok) {
        // The server's `detail` is English; show the translated message for its error code.
        setError(
          json.error === "invalid_token" ? t("public.survey.invalidLink")
          : json.error === "expired" ? t("public.survey.closed")
          : json.error === "invalid_answer" ? t("public.survey.invalidAnswer")
          : json.error === "rate_limited" ? t("public.common.tooManyRequests")
          : t("public.survey.sendFailed")
        );
        return;
      }
      const thankYou = json.thank_you?.trim();
      setResult({ thank_you: thankYou && thankYou !== DEFAULT_THANK_YOU ? thankYou : t("public.survey.thankYouDefault"), review_url: json.review_url ?? null });
      setState("done");
    } catch {
      setError(t("public.common.networkError"));
    } finally {
      setSubmitting(false);
    }
  }

  if (state === "loading") return <Loading label={t("public.survey.loading")} />;
  if (state === "missing" || !survey) return <Empty title={t("public.survey.unavailableTitle")} text={t("public.survey.unavailableText")} />;
  if (state === "done") {
    return (
      <div className="space-y-4 text-center" role="status">
        <CheckCircle2 className="mx-auto h-10 w-10 text-primary" aria-hidden />
        <h1 className="text-xl font-semibold">{result ? t("public.survey.thankYouTitle") : t("public.survey.alreadyTitle")}</h1>
        <p className="whitespace-pre-line text-sm text-muted-foreground">{result?.thank_you ?? t("public.survey.alreadyText")}</p>
        {result?.review_url && (
          <Button asChild touch>
            <a href={result.review_url} target="_blank" rel="noopener noreferrer">
              {t("public.survey.sharePublicly")} <ExternalLink className="ms-1 h-4 w-4 rtl:-scale-x-100" aria-hidden />
              <span className="sr-only"> {t("public.survey.opensInNewTab")}</span>
            </a>
          </Button>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-6" aria-describedby={error ? "survey-error" : undefined}>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{survey.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("public.survey.intro", { org: survey.org_name })}</p>
      </div>
      {survey.questions.map((q) => {
        if (q.type === "nps") return <Scale key={q.id} q={q} min={0} max={10} value={answers[q.id] as number | undefined} onChange={(n) => setAnswers((a) => ({ ...a, [q.id]: n }))} lowLabel={t("public.survey.npsLow")} highLabel={t("public.survey.npsHigh")} />;
        if (q.type === "rating") return <Scale key={q.id} q={q} min={1} max={5} value={answers[q.id] as number | undefined} onChange={(n) => setAnswers((a) => ({ ...a, [q.id]: n }))} lowLabel={t("public.survey.ratingLow")} highLabel={t("public.survey.ratingHigh")} />;
        if (q.type === "choice")
          return (
            <fieldset key={q.id} className="space-y-2">
              <legend className="text-base font-medium">{q.label}{q.required && <RequiredMark />}</legend>
              {(q.options ?? []).map((o) => (
                <label key={o} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm focus-within:ring-2 focus-within:ring-ring">
                  <input type="radio" name={q.id} value={o} checked={answers[q.id] === o} onChange={() => setAnswers((a) => ({ ...a, [q.id]: o }))} className="h-4 w-4 accent-primary" />
                  {o}
                </label>
              ))}
            </fieldset>
          );
        return (
          <div key={q.id} className="space-y-1.5">
            <label htmlFor={`q-${q.id}`} className="text-base font-medium">{q.label}{q.required && <RequiredMark />}</label>
            <Textarea id={`q-${q.id}`} rows={4} maxLength={2000} value={(answers[q.id] as string | undefined) ?? ""} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} />
          </div>
        );
      })}
      <Checkbox checked={publicOk} onChange={(e) => setPublicOk(e.target.checked)} label={t("public.survey.publicConsent")} />
      <div id="survey-error" aria-live="assertive">{error && <Banner tone="error">{error}</Banner>}</div>
      <Button type="submit" size="lg" className="w-full" disabled={submitting} aria-busy={submitting || undefined}>
        {submitting && <Loader2 className="me-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
        {submitting ? t("public.survey.sending") : t("public.survey.send")}
      </Button>
    </form>
  );
}
