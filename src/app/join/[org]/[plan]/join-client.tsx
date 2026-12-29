"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Check, Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input } from "@/components/ui/input";
import { useFormat, useT, useTn } from "@/components/i18n/provider";
import type { PluralKey } from "@/lib/i18n";
import { priceWithTax, totalWithTax, type PublicTax } from "@/lib/money/public-tax.shared";
import { renderMarkdown } from "@/lib/privacy/markdown";

interface JoinPlan {
  slug: string;
  name: string;
  description_md: string | null;
  amount_minor: number;
  currency: string;
  interval: string;
  interval_count: number;
  trial_days: number;
  setup_fee_minor: number;
  benefits: Array<{ label: string }>;
  allow_quantity: boolean;
  full: boolean;
  /** Tax still to be added to the prices; null when there is none or the prices already include it. */
  tax: PublicTax | null;
  tax_included: boolean;
}

/** Billing period phrase ("month", "3 months") per plan interval. */
const PERIOD_KEYS: Record<string, PluralKey> = {
  week: "public.join.per.week",
  month: "public.join.per.month",
  quarter: "public.join.per.quarter",
  year: "public.join.per.year",
};

/** Error carrying an already-translated message. */
class ShownError extends Error {}

export function JoinClient({ businessName }: { businessName?: string | null }) {
  const { org, plan: planSlug } = useParams<{ org: string; plan: string }>();
  const t = useT();
  const tn = useTn();
  const fmt = useFormat();
  const [plan, setPlan] = useState<JoinPlan | null>(null);
  const [orgName, setOrgName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [terms, setTerms] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The address the next step was emailed to; set once the sign-up is sent. */
  const [sentTo, setSentTo] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/join/${encodeURIComponent(org)}/${encodeURIComponent(planSlug)}`);
      const data = await res.json().catch(() => null);
      if (res.status === 429) throw new ShownError(t("public.common.tooManyRequests"));
      if (!res.ok || !data?.plan) throw new ShownError(res.status === 404 ? t("public.join.notAvailable") : t("public.join.loadFailed"));
      setPlan(data.plan);
      setOrgName(data.org?.name ?? "");
    } catch (e) {
      setLoadError(e instanceof ShownError ? e.message : t("public.join.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [org, planSlug, t]);
  useEffect(() => {
    void load();
  }, [load]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      let res: Response;
      try {
        res = await fetch(`/api/join/${encodeURIComponent(org)}/${encodeURIComponent(planSlug)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contact: { name, email, ...(phone.trim() ? { phone } : {}) }, quantity, consent: { terms: true, marketing } }),
        });
      } catch {
        throw new ShownError(t("public.common.networkError"));
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const code = typeof data?.error === "string" ? data.error : "";
        if (code === "rate_limited" || code === "busy" || res.status === 429) throw new ShownError(t("public.common.tooManyRequests"));
        if (code === "invalid_body") throw new ShownError(t("public.join.invalidBody"));
        if (code === "plan_full") throw new ShownError(t("public.join.planFull"));
        if (code === "plan_unavailable" || code === "not_found") throw new ShownError(t("public.join.notAvailable"));
        if (code === "quantity_not_allowed") throw new ShownError(t("public.join.quantityNotAllowed"));
        throw new ShownError(t("public.join.startFailed"));
      }
      setSentTo(email.trim());
    } catch (err) {
      setError(err instanceof ShownError ? err.message : t("public.join.startFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
        <Loading label={t("public.join.loading")} />
      </div>
    );
  }
  if (loadError || !plan) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/5 p-8 text-center">
          <p className="text-sm font-medium text-red-700 dark:text-red-300">{loadError ?? t("public.join.notAvailable")}</p>
          <Button size="sm" variant="outline" touch className="mt-3" onClick={() => void load()}>
            {t("public.common.tryAgain")}
          </Button>
        </div>
      </div>
    );
  }

  const period = (count: number) => tn(PERIOD_KEYS[plan.interval] ?? "public.join.per.month", count);

  if (sentTo) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
        <div className="rounded-lg border border-border p-6 text-center" role="status">
          <Mail className="mx-auto h-8 w-8 text-emerald-600" aria-hidden />
          <h1 className="mt-3 text-xl font-semibold">{t("public.join.checkEmailTitle")}</h1>
          <p className="mt-2 break-words text-sm text-muted-foreground">{t("public.join.checkEmail", { email: sentTo })}</p>
        </div>
      </div>
    );
  }

  const seats = plan.allow_quantity ? quantity : 1;
  // The same lines the first invoice carries, so the amounts shown are the amounts charged.
  const periodLine = { qty: seats, unit_minor: plan.amount_minor, tax: plan.tax };
  const setupLine = { qty: 1, unit_minor: plan.setup_fee_minor, tax: plan.tax };
  const total = totalWithTax([periodLine]);
  const todayDue = totalWithTax(plan.trial_days > 0 ? [setupLine] : [setupLine, periodLine]);
  const headlineWithTax = priceWithTax(plan.amount_minor, plan.tax);
  const notes = [
    ...(plan.tax?.rates.map((r) => t("public.join.taxPlus", { tax: r.name, rate: fmt.number(r.rate_bp / 10_000, { style: "percent", maximumFractionDigits: 2 }) })) ?? []),
    plan.tax_included ? t("public.shop.tax.inclusive") : null,
    plan.trial_days > 0 ? tn("public.join.freeTrial", plan.trial_days) : null,
    plan.setup_fee_minor > 0 ? t("public.join.setupFee", { amount: fmt.money(plan.setup_fee_minor, plan.currency) }) : null,
  ].filter(Boolean);

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-8 px-4 py-8 sm:px-6 md:grid-cols-[1fr_320px]">
      <section aria-labelledby="plan-name" className="min-w-0">
        {(businessName || orgName) && <p className="text-sm text-muted-foreground">{businessName || orgName}</p>}
        <h1 id="plan-name" className="mt-1 text-2xl font-semibold">
          {plan.name}
        </h1>
        <p className="mt-2 text-3xl font-semibold tabular-nums">
          {fmt.money(plan.amount_minor, plan.currency)}{" "}
          <span className="text-base font-normal text-muted-foreground">{t("public.join.perPeriod", { period: period(plan.interval_count) })}</span>
        </p>
        {headlineWithTax && <p className="text-sm font-medium tabular-nums">{t("public.common.withTax", { total: fmt.money(headlineWithTax, plan.currency) })}</p>}
        <p className="mt-1 text-xs text-muted-foreground">{notes.join(" ")}</p>
        {plan.description_md && (
          <div className="prose prose-sm mt-4 max-w-prose dark:prose-invert" dangerouslySetInnerHTML={{ __html: renderMarkdown(plan.description_md) }} />
        )}
        {plan.benefits.length > 0 && (
          <ul className="mt-4 space-y-2" aria-label={t("public.join.included")}>
            {plan.benefits.map((b, i) => (
              <li key={`${i}-${b.label}`} className="flex items-start gap-2 text-sm">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                <span>{b.label}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form onSubmit={submit} className="space-y-3 rounded-lg border border-border p-4" aria-label={t("public.join.formLabel")} noValidate>
        {plan.full && <Banner tone="warn">{t("public.join.planFull")}</Banner>}
        {error && <Banner tone="error">{error}</Banner>}
        <Field label={t("public.common.fullName")} required>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={200} />
        </Field>
        <Field label={t("common.email")} required>
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required maxLength={320} dir="ltr" />
        </Field>
        <Field label={t("common.phone")}>
          <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" maxLength={40} dir="ltr" />
        </Field>
        {plan.allow_quantity && (
          <Field label={t("public.common.quantity")}>
            <Input type="number" min={1} max={100} value={quantity} onChange={(e) => setQuantity(Math.min(100, Math.max(1, Number(e.target.value) || 1)))} />
          </Field>
        )}
        <div className="rounded-md bg-secondary/40 p-3 text-sm">
          <div className="flex justify-between gap-3">
            <span>{t("public.join.dueToday")}</span>
            <strong className="tabular-nums">{fmt.money(todayDue, plan.currency)}</strong>
          </div>
          {plan.trial_days > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("public.join.thenEvery", { amount: fmt.money(total, plan.currency), period: period(plan.interval_count) })}
            </p>
          )}
        </div>
        <div className="flex flex-col items-start gap-2">
          <Checkbox checked={terms} onChange={(e) => setTerms(e.target.checked)} label={t("public.join.agreeTerms")} required />
          <Checkbox checked={marketing} onChange={(e) => setMarketing(e.target.checked)} label={t("public.join.marketingOptIn")} />
        </div>
        {!terms && <p className="text-xs text-muted-foreground">{t("public.join.tickAgreement")}</p>}
        <Button type="submit" className="w-full" disabled={busy || plan.full || !terms || !name.trim() || !email.trim()} touch>
          {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
          {plan.trial_days > 0 ? t("public.join.startTrial") : t("public.join.startMembership")}
        </Button>
      </form>
    </div>
  );
}
