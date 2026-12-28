"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useLocale, useT } from "@/components/i18n/provider";
import { publicErrorText } from "@/components/i18n/public-error";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { majorToMinor } from "@/lib/i18n/format";
import type { MessageKey } from "@/lib/i18n";

const ERRORS: Partial<Record<string, MessageKey>> = { not_found: "public.home.notFoundText", payload_too_large: "public.home.err.files", files_too_large: "public.home.err.files" };

/** Enquiry or application. Documents only for an application; consent always. */
export function ApplyForm({ org, unit, currency }: { org: string; unit: string; currency: string }) {
  const t = useT();
  const locale = useLocale();
  const [kind, setKind] = useState<"enquiry" | "application">("enquiry");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ rejected: number } | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    const income = String(form.get("income") ?? "").trim();
    form.delete("income");
    if (income) form.set("income_minor", String(majorToMinor(Number(income), currency)));
    try {
      const res = await fetch(`/api/property/public/${encodeURIComponent(org)}/${encodeURIComponent(unit)}/apply`, { method: "POST", body: form });
      const body = (await res.json().catch(() => null)) as { files_rejected?: number; error?: string } | null;
      if (!res.ok) setError(publicErrorText(t, locale, res.status, body, ERRORS, "public.home.err.failed"));
      else setSent({ rejected: body?.files_rejected ?? 0 });
    } catch {
      setError(t("public.home.err.failed"));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <section role="status" className="h-fit rounded-xl border border-border bg-card p-5">
        <h2 className="font-semibold">{t("public.home.sentTitle")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("public.home.sentText")}</p>
        {sent.rejected > 0 && <p className="mt-2 text-sm text-destructive">{t("public.home.filesRejected")}</p>}
      </section>
    );
  }
  return (
    <section aria-labelledby="apply-h" className="h-fit rounded-xl border border-border bg-card p-5">
      <h2 id="apply-h" className="mb-3 font-semibold">{t("public.home.formTitle")}</h2>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <Field label={t("public.home.kind")}><Select name="kind" value={kind} onChange={(e) => setKind(e.target.value === "application" ? "application" : "enquiry")}><option value="enquiry">{t("public.home.kindEnquiry")}</option><option value="application">{t("public.home.kindApply")}</option></Select></Field>
        <Field label={t("public.home.name")} required><Input name="full_name" required maxLength={200} autoComplete="name" dir="auto" /></Field>
        <Field label={t("public.home.email")} required><Input name="email" type="email" required maxLength={320} autoComplete="email" dir="ltr" /></Field>
        <Field label={t("public.home.phone")}><Input name="phone" type="tel" maxLength={40} autoComplete="tel" dir="ltr" /></Field>
        <Field label={t("public.home.message")}><Textarea name="message" rows={3} maxLength={4000} dir="auto" /></Field>
        {kind === "application" && (
          <>
            <Field label={t("public.home.moveIn")}><Input name="move_in_date" type="date" /></Field>
            <Field label={t("public.home.household")}><Input name="household_size" type="number" min={1} max={50} inputMode="numeric" /></Field>
            <Field label={t("public.home.employment")}><Input name="employment" maxLength={500} dir="auto" /></Field>
            <Field label={t("public.home.income", { currency })}><Input name="income" type="number" min={0} step="any" inputMode="decimal" /></Field>
            <Field label={t("public.home.documents")} hint={t("public.home.documentsHint")}><Input name="documents" type="file" multiple accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp" className="h-auto py-2" /></Field>
            <p className="rounded-md bg-secondary/50 p-3 text-xs text-muted-foreground">{t("public.home.fair")}</p>
          </>
        )}
        {/* Hidden field for bots; people never see it. */}
        <div className="hidden" aria-hidden><label>Website<input name="website" type="text" tabIndex={-1} autoComplete="off" /></label></div>
        <Checkbox name="consent" value="true" required label={t("public.home.consent")} labelClassName="items-start" />
        {error && <Banner tone="error" onDismiss={() => setError(null)} className="mb-0">{error}</Banner>}
        <Button type="submit" touch className="w-full" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}{t("public.home.send")}</Button>
      </form>
    </section>
  );
}
