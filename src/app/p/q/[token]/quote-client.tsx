"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, FileDown, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { ItemsTable, PublicShell, StatusPill } from "@/components/billing/shared";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docMoney, buildQuoteView, docErrorMessage, PublicApiError, type PublicQuoteData, type QuoteStep } from "@/lib/billing/doc-view";

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

export function QuoteClient({ token }: { token: string }) {
  const i18n = useDocI18n();
  const { t } = i18n;
  const [quote, setQuote] = useState<PublicQuoteData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<QuoteStep>("view");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [name, setName] = useState("");
  const [signature, setSignature] = useState("");
  const [reason, setReason] = useState("");
  const [agree, setAgree] = useState(false);
  const [depositUrl, setDepositUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [intent, setIntent] = useState<"accept" | "decline">("accept");

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await publicRequest<{ quote: PublicQuoteData }>(`/api/p/quotes/${token}`);
      setQuote(data.quote);
      if (data.quote.status === "accepted") setStep("done");
      else if (data.quote.status === "declined") setStep("declined");
    } catch (e) {
      setLoadError(
        e instanceof PublicApiError
          ? e.code === "expired"
            ? t("public.doc.linkExpired")
            : e.code === "not_found"
              ? t("public.doc.linkInvalid")
              : e.code === "rate_limited"
                ? t("public.doc.err.rateLimited")
                : t("public.quote.loadError")
          : t("public.quote.loadNetworkError")
      );
    }
  }, [token, t]);
  useEffect(() => {
    void load();
  }, [load]);

  const post = <T,>(path: string, body: unknown) => publicRequest<T>(path, { json: body });

  async function requestOtp(purpose: "accept" | "decline" = intent) {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/p/quotes/${token}/otp`, { email, purpose });
      setNotice(t("public.doc.otpSent", { email }));
      setStep("otp");
    } catch (e) {
      setError(docErrorMessage(e, t, "public.doc.sendCodeError"));
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    if (!agree) {
      setError(t("public.quote.agreeRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const data = await post<{ quote: PublicQuoteData; deposit_url?: string | null }>(`/api/p/quotes/${token}/accept`, { otp, name, email, signature_text: signature.trim() || name, accept_terms: true });
      setQuote(data.quote);
      setDepositUrl(data.deposit_url ?? null);
      setNotice(null);
      setStep("done");
    } catch (e) {
      setError(docErrorMessage(e, t, "public.quote.acceptError"));
    } finally {
      setBusy(false);
    }
  }

  async function decline() {
    setBusy(true);
    setError(null);
    try {
      const data = await post<{ quote: PublicQuoteData }>(`/api/p/quotes/${token}/decline`, { otp, email, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      setQuote(data.quote);
      setNotice(null);
      setStep("declined");
    } catch (e) {
      setError(docErrorMessage(e, t, "public.quote.declineError"));
    } finally {
      setBusy(false);
    }
  }

  function go(next: QuoteStep, nextIntent?: "accept" | "decline") {
    setError(null);
    if (nextIntent) setIntent(nextIntent);
    setStep(next);
  }

  const view = useMemo(() => (quote ? buildQuoteView(quote, i18n, step) : null), [quote, i18n, step]);

  if (loadError && !quote) {
    return (
      <PublicShell title={t("public.quote.title")}>
        <ErrorState message={loadError} onRetry={() => void load()} />
      </PublicShell>
    );
  }
  if (!quote || !view) {
    return (
      <PublicShell title={t("public.quote.title")}>
        <Loading label={t("public.quote.loading")} />
      </PublicShell>
    );
  }

  const L = view.labels;
  const pdfHref = `/api/p/quotes/${token}/pdf`;
  const errorBanner = error && (
    <Banner tone="error" className="mb-0" onDismiss={() => setError(null)}>
      {error}
    </Banner>
  );
  const emailInput = (
    <Input type="email" dir="ltr" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={L.emailPlaceholder} />
  );
  const otpInput = (
    <Input dir="ltr" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} className="tabular-nums" />
  );

  return (
    <PublicShell business={view.business} title={view.title}>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
        {/* "Sent" and "Viewed" are the business's own tracking; a customer is shown only what concerns them. */}
        {view.status !== "sent" && view.status !== "viewed" && <StatusPill status={view.status} />}
        {view.meta.map((m) => (
          <span key={m}>{m}</span>
        ))}
        <Button asChild variant="outline" size="sm" touch className="ms-auto">
          <a href={pdfHref} target="_blank" rel="noopener">
            <FileDown className="h-4 w-4" aria-hidden /> {view.downloadLabel}
          </a>
        </Button>
      </div>

      <ItemsTable view={view.table} />

      {quote.notes && <p className="mt-4 whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">{quote.notes}</p>}

      {view.termsTitle && (
        <details className="mt-6 rounded-lg border border-border p-3 text-sm">
          <summary className="cursor-pointer rounded-md font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{view.termsTitle}</summary>
          <p className="mt-2 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{quote.terms_text}</p>
        </details>
      )}

      <section className="mt-8 rounded-lg border border-border p-4" aria-live="polite" aria-busy={busy || undefined} aria-label={L.respond}>
        {view.state === "accepted" && view.outcome ? (
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden />
            <div>
              <p className="font-medium">{view.outcome.title}</p>
              <p className="text-sm text-muted-foreground">{view.outcome.text}</p>
              {depositUrl && <Button asChild touch className="mt-3"><a href={depositUrl}>{t("public.deposit.pay")}</a></Button>}
            </div>
          </div>
        ) : view.state === "declined" && view.outcome ? (
          <div className="flex items-start gap-3">
            <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-700 dark:text-red-300" aria-hidden />
            <div>
              <p className="font-medium">{view.outcome.title}</p>
              <p className="text-sm text-muted-foreground">{view.outcome.text}</p>
            </div>
          </div>
        ) : view.state === "closed" && view.outcome ? (
          <p className="text-sm text-muted-foreground">{view.outcome.text}</p>
        ) : step === "view" ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">{L.readyTitle}</p>
              <p className="text-sm text-muted-foreground">{L.readyText}</p>
              {quote.deposit && <p className="mt-1 text-sm">{t("public.quote.depositNotice", { amount: docMoney(quote.deposit.amount_minor, quote.currency, i18n.tag) })}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button touch onClick={() => go("email", "accept")}>
                {L.accept}
              </Button>
              <Button touch variant="outline" onClick={() => go("decline", "decline")}>
                {L.decline}
              </Button>
            </div>
          </div>
        ) : step === "decline" ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void requestOtp("decline");
            }}
          >
            <p className="font-medium">{L.declineTitle}</p>
            <p className="text-sm text-muted-foreground">{L.declineText}</p>
            <Field label={L.yourEmail} required>
              {emailInput}
            </Field>
            <Field label={L.reason} hint={L.reasonHint}>
              <Textarea rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            {errorBanner}
            <div className="flex flex-wrap gap-2">
              <Button touch type="submit" variant="destructive" disabled={busy || !email}>
                {busy && spinner} {L.sendDeclineCode}
              </Button>
              <Button touch type="button" variant="ghost" disabled={busy} onClick={() => go("view")}>
                {L.cancel}
              </Button>
            </div>
          </form>
        ) : step === "email" ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void requestOtp();
            }}
          >
            <Field label={L.yourEmail} hint={L.emailHint} required>
              {emailInput}
            </Field>
            {errorBanner}
            <div className="flex flex-wrap gap-2">
              <Button touch type="submit" disabled={busy || !email}>
                {busy && spinner} {L.sendCode}
              </Button>
              <Button touch type="button" variant="ghost" onClick={() => go("view")}>
                {L.cancel}
              </Button>
            </div>
          </form>
        ) : intent === "decline" ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void decline();
            }}
          >
            {notice && <Banner tone="info">{notice}</Banner>}
            <Field label={L.otp} required>
              {otpInput}
            </Field>
            {errorBanner}
            <div className="flex flex-wrap gap-2">
              <Button touch type="submit" variant="destructive" disabled={busy || otp.length !== 6}>
                {busy && spinner} {L.declineQuote}
              </Button>
              <Button touch type="button" variant="ghost" disabled={busy} onClick={() => void requestOtp("decline")}>
                {L.resendCode}
              </Button>
              <Button touch type="button" variant="ghost" disabled={busy} onClick={() => go("view")}>
                {L.cancel}
              </Button>
            </div>
          </form>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void accept();
            }}
          >
            {notice && <Banner tone="info">{notice}</Banner>}
            <Field label={L.otp} required>
              {otpInput}
            </Field>
            <Field label={L.fullName} required>
              <Input required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={L.signature} required hint={L.signatureHint}>
              <Input required maxLength={200} value={signature} onChange={(e) => setSignature(e.target.value)} placeholder={name || L.signaturePlaceholder} className="font-serif text-lg italic" />
            </Field>
            <Checkbox checked={agree} onChange={(e) => setAgree(e.target.checked)} labelClassName="items-start" className="mt-0.5" label={L.agree} />
            {errorBanner}
            <div className="flex flex-wrap gap-2">
              <Button touch type="submit" disabled={busy || otp.length !== 6 || !name || !signature.trim() || !agree}>
                {busy && spinner} {L.signAndAccept}
              </Button>
              <Button touch type="button" variant="ghost" disabled={busy} onClick={() => void requestOtp("accept")}>
                {L.resendCode}
              </Button>
            </div>
          </form>
        )}
      </section>
    </PublicShell>
  );
}
