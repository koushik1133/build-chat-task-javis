"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, FileDown, Loader2, PenLine, RefreshCw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner, Skeleton } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { MarkdownView } from "@/components/documents/markdown-view";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docDate, docErrorMessage, docList, docStatusLabel, PublicApiError } from "@/lib/billing/doc-view";
import type { MessageKey } from "@/lib/i18n";
// Evidence text: stamped into the signed PDF and stored with the signature — shown verbatim, never translated.
import { CONSENT_TEXT } from "@/lib/pdf/consent-text";
import type { DocumentKind, PublicDocument } from "@/lib/documents/types";

/*
 * Public e-sign page. Phone first: a reading view, then a short OTP flow
 * (email → 6-digit code → typed signature + consent) with full-width 44px
 * buttons. Everything announces through the Banner live regions.
 */

type Step = "read" | "email" | "otp" | "decline" | "signed" | "declined";
const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;
const TONE = { pending: "neutral", viewed: "info", signed: "success", declined: "danger" } as const;
const KIND_KEY: Record<DocumentKind, MessageKey> = {
  contract: "public.sign.kind.contract",
  proposal: "public.sign.kind.proposal",
  nda: "public.sign.kind.nda",
  letter: "public.sign.kind.letter",
  form: "public.sign.kind.form",
  other: "public.sign.kind.other",
};

function OtpInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Input
      dir="ltr"
      inputMode="numeric"
      pattern="[0-9]{6}"
      maxLength={6}
      autoComplete="one-time-code"
      enterKeyHint="done"
      autoFocus
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      required
      className="h-14 text-center text-2xl font-semibold tracking-[0.5em] tabular-nums sm:h-12"
    />
  );
}

export function SignClient({ token }: { token: string }) {
  const i18n = useDocI18n();
  const { t, tag, locale } = i18n;
  const date = (iso: string | null) => docDate(iso, i18n, "long");
  const [doc, setDoc] = useState<PublicDocument | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("read");
  const [intent, setIntent] = useState<"sign" | "decline">("sign");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [signature, setSignature] = useState("");
  const [reason, setReason] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await publicRequest<{ document: PublicDocument }>(`/api/p/sign/${token}`);
      const d = data.document;
      setDoc(d);
      setSignature((s) => s || d.signer.name);
      if (d.signer.status === "signed") setStep("signed");
      else if (d.status === "declined" || d.signer.status === "declined") setStep("declined");
    } catch (e) {
      setLoadError(
        e instanceof PublicApiError
          ? e.code === "expired"
            ? t("public.sign.linkExpired")
            : e.code === "not_found"
              ? t("public.sign.linkInvalid")
              : e.code === "rate_limited"
                ? t("public.doc.err.rateLimited")
                : t("public.sign.loadError")
          : t("public.sign.loadNetworkError")
      );
    }
  }, [token, t]);
  useEffect(() => {
    void load();
  }, [load]);

  const post = <T,>(path: string, body: unknown) => publicRequest<T>(path, { json: body });

  async function requestOtp() {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/p/sign/${token}/otp`, { email, purpose: intent });
      setNotice(t("public.doc.otpSent", { email }));
      setStep(intent === "sign" ? "otp" : "decline");
    } catch (e) {
      setError(docErrorMessage(e, t, "public.doc.sendCodeError"));
    } finally {
      setBusy(false);
    }
  }

  async function sign() {
    if (!agree) {
      setError(t("public.sign.agreeRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const out = await post<{ document: PublicDocument; completed?: boolean }>(`/api/p/sign/${token}/sign`, { otp, email, signature_text: signature.trim() || doc?.signer.name, consent: true });
      setDoc(out.document);
      setStep("signed");
      setNotice(out.completed ? t("public.sign.completed") : t("public.sign.recorded"));
    } catch (e) {
      setError(docErrorMessage(e, t, "public.sign.signError"));
    } finally {
      setBusy(false);
    }
  }

  async function decline() {
    setBusy(true);
    setError(null);
    try {
      const out = await post<{ document: PublicDocument }>(`/api/p/sign/${token}/decline`, { otp, email, reason: reason.trim() || null });
      setDoc(out.document);
      setStep("declined");
      setNotice(t("public.sign.declinedNotice"));
    } catch (e) {
      setError(docErrorMessage(e, t, "public.sign.declineError"));
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center px-4 py-16 text-center">
        <AlertTriangle className="mb-3 h-8 w-8 text-muted-foreground" aria-hidden />
        <h1 className="text-lg font-semibold">{t("public.sign.unavailableTitle")}</h1>
        <p role="alert" className="mt-2 text-sm text-muted-foreground">{loadError}</p>
        <Button variant="outline" touch className="mt-6 w-full sm:w-auto" onClick={() => void load()}>
          <RefreshCw className="h-4 w-4" aria-hidden /> {t("public.common.tryAgain")}
        </Button>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12" aria-busy="true">
        <div role="status" aria-live="polite" className="space-y-5">
          <div className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-7 w-3/4" />
            <Skeleton className="h-4 w-40" />
          </div>
          <Skeleton className="h-72 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
          <span className="sr-only">{t("public.sign.loading")}</span>
        </div>
      </div>
    );
  }

  const closed = doc.status === "expired" || doc.status === "void" || doc.status === "declined";
  const fullySigned = doc.status === "signed";
  const pending = doc.others.filter((o) => o.status !== "signed").map((o) => o.name);
  const codeField = (
    <Field label={t("public.doc.otpLabel")} hint={t("public.doc.otpHint")} required>
      <OtpInput value={otp} onChange={setOtp} />
    </Field>
  );

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-8 sm:py-12">
      <header className="mb-6">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{doc.business}</p>
        <h1 className="mt-1 break-words text-2xl font-semibold tracking-tight">{doc.title}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>{t(KIND_KEY[doc.kind] ?? "public.sign.kind.other")}</span>
          <Pill tone={fullySigned ? "success" : closed ? "danger" : "info"}>{docStatusLabel(doc.status, t)}</Pill>
          {doc.expires_at && !fullySigned && !closed && (
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" aria-hidden /> {t("public.sign.signBy", { date: date(doc.expires_at) })}
            </span>
          )}
        </p>
      </header>

      {notice && <Banner tone="success" className="mb-4" onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {error && <Banner tone="error" className="mb-4" onDismiss={() => setError(null)}>{error}</Banner>}

      <article aria-label={t("public.sign.documentLabel")} className="rounded-xl border border-border bg-card p-5 sm:p-8">
        <MarkdownView body={doc.body_md} className="text-base leading-7 sm:text-sm sm:leading-relaxed" />
      </article>

      <section aria-labelledby="signers-heading" className="mt-5 rounded-xl border border-border bg-card p-5">
        <h2 id="signers-heading" className="mb-3 text-sm font-semibold">{t("public.sign.signers")}</h2>
        <ul className="space-y-2 text-sm">
          <li className="flex items-center justify-between gap-3">
            <span className="min-w-0 break-words">
              <span className="font-medium">{doc.signer.name}</span>{" "}
              <span className="text-muted-foreground">
                {doc.signer.role ? t("public.sign.youWithRole", { role: doc.signer.role }) : t("public.sign.you")} · <bdi dir="ltr">{doc.signer.email_hint}</bdi>
              </span>
            </span>
            <Pill tone={TONE[doc.signer.status]} className="shrink-0">{docStatusLabel(doc.signer.status, t)}</Pill>
          </li>
          {doc.others.map((o, i) => (
            <li key={i} className="flex items-center justify-between gap-3">
              <span className="min-w-0 break-words">
                <span className="font-medium">{o.name}</span>
                {o.role && <span className="text-muted-foreground"> · {o.role}</span>}
              </span>
              <Pill tone={TONE[o.status]} className="shrink-0">{docStatusLabel(o.status, t)}</Pill>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="actions-heading" className="mt-5 rounded-xl border border-border bg-card p-5 sm:p-6">
        <h2 id="actions-heading" className="sr-only">{t("public.sign.actionsHeading")}</h2>
        {step === "signed" || fullySigned ? (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden /> {fullySigned ? t("public.sign.fullySigned") : t("public.sign.yourSignatureRecorded")}
              {doc.signer.signed_at ? ` · ${date(doc.signer.signed_at)}` : ""}
            </p>
            {fullySigned ? (
              <Button asChild touch size="lg" className="w-full sm:w-auto">
                <a href={`/api/p/sign/${token}/pdf`}>
                  <FileDown className="h-4 w-4" aria-hidden /> {t("public.sign.downloadSigned")}
                </a>
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("public.sign.waitingOnParties", { names: pending.length > 0 ? docList(pending, tag) : t("public.sign.otherParties") })}
              </p>
            )}
            {doc.signed_pdf_hash && (
              <p className="break-all text-[11px] text-muted-foreground">
                {t("public.sign.signedHash")}{" "}
                <bdi dir="ltr">{doc.signed_pdf_hash}</bdi>
              </p>
            )}
          </div>
        ) : step === "declined" || doc.status === "declined" ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <XCircle className="h-5 w-5 shrink-0" aria-hidden /> {t("public.sign.declinedText")}
          </p>
        ) : closed ? (
          <p className="text-sm text-muted-foreground">{t("public.sign.closedText", { status: docStatusLabel(doc.status, t), business: doc.business })}</p>
        ) : !doc.your_turn ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Clock className="h-5 w-5 shrink-0" aria-hidden /> {t("public.sign.waitingTurn", { name: doc.waiting_on ?? t("public.sign.anotherSigner") })}
          </p>
        ) : step === "read" ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">{t("public.sign.reviewPrompt")}</p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:shrink-0">
              <Button variant="outline" touch size="lg" className="w-full sm:w-auto" onClick={() => { setIntent("decline"); setStep("email"); }}>
                {t("public.sign.decline")}
              </Button>
              <Button touch size="lg" className="w-full sm:w-auto" onClick={() => { setIntent("sign"); setStep("email"); }}>
                <PenLine className="h-4 w-4" aria-hidden /> {t("public.sign.signDocument")}
              </Button>
            </div>
          </div>
        ) : step === "email" ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void requestOtp(); }}>
            <Field label={t("public.doc.yourEmail")} hint={t("public.sign.emailHint", { hint: doc.signer.email_hint })} required>
              <Input type="email" dir="ltr" inputMode="email" autoComplete="email" enterKeyHint="send" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required />
            </Field>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="ghost" touch size="lg" className="w-full sm:w-auto" onClick={() => setStep("read")}>
                {t("common.back")}
              </Button>
              <Button type="submit" touch size="lg" className="w-full sm:w-auto" disabled={busy || !email}>
                {busy ? spinner : null} {t("public.sign.emailMeCode")}
              </Button>
            </div>
          </form>
        ) : step === "otp" ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void sign(); }}>
            {codeField}
            <Field label={t("public.sign.signatureLabel")} required>
              <Input value={signature} onChange={(e) => setSignature(e.target.value)} maxLength={200} autoComplete="name" required className="h-14 font-serif text-xl italic sm:h-12" />
            </Field>
            <Checkbox
              checked={agree}
              onChange={(e) => setAgree(e.target.checked)}
              labelClassName="items-start"
              label={
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {locale !== "en" && <span className="mb-1 block">{t("public.sign.consentIntro")}</span>}
                  <span lang="en" dir="ltr" className="block text-start">{CONSENT_TEXT}</span>
                </span>
              }
            />
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="ghost" touch size="lg" className="w-full sm:w-auto" onClick={() => void requestOtp()} disabled={busy}>
                {t("public.doc.resendCode")}
              </Button>
              <Button type="submit" touch size="lg" className="w-full sm:w-auto" disabled={busy || otp.length !== 6 || !agree}>
                {busy ? spinner : <PenLine className="h-4 w-4" aria-hidden />} {t("public.sign.sign")}
              </Button>
            </div>
          </form>
        ) : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void decline(); }}>
            {codeField}
            <Field label={t("public.doc.reasonOptional")}>
              <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
            </Field>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="ghost" touch size="lg" className="w-full sm:w-auto" onClick={() => setStep("read")}>
                {t("common.back")}
              </Button>
              <Button type="submit" variant="destructive" touch size="lg" className="w-full sm:w-auto" disabled={busy || otp.length !== 6}>
                {busy ? spinner : <XCircle className="h-4 w-4" aria-hidden />} {t("public.sign.declineToSign")}
              </Button>
            </div>
          </form>
        )}
      </section>

      {doc.pdf_hash && (
        <p className="mt-4 break-all text-[11px] text-muted-foreground">
          {t("public.sign.fingerprint")}{" "}
          <bdi dir="ltr">{doc.pdf_hash}</bdi>
        </p>
      )}
    </div>
  );
}
