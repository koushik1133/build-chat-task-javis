"use client";

import { useState } from "react";
import { useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input } from "@/components/ui/input";
import type { PublicCourse } from "@/lib/learning/public";

/** Landing-page call to action: buy on the storefront, join a membership plan, or enrol for free. */
export function CourseCta({ orgSlug, courseSlug, access }: { orgSlug: string; courseSlug: string; access: PublicCourse["access"] }) {
  const t = useT();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [marketing, setMarketing] = useState(false);

  if (access.kind === "buy") {
    const buy = async () => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`/api/shop/${encodeURIComponent(access.shop_slug)}/cart`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ product_id: access.product_id, qty: 1 }) });
        if (!res.ok && res.status !== 409) throw new LocalizedError(t("public.learn.addToCartFailed"));
        window.location.href = `/shop/${encodeURIComponent(access.shop_slug)}/cart`;
      } catch (e) {
        setError(localizedMessage(e, t("public.learn.checkoutFailed")));
        setBusy(false);
      }
    };
    return (
      <div className="space-y-2">
        {error && <Banner tone="error">{error}</Banner>}
        <Button className="w-full" touch disabled={busy} onClick={() => void buy()}>{busy ? t("public.learn.adding") : t("public.learn.buy")}</Button>
        <p className="text-xs text-muted-foreground">{t("public.learn.buyNote")}</p>
      </div>
    );
  }
  if (access.kind === "membership") {
    if (access.plans.length === 0) return <p className="text-sm text-muted-foreground">{t("public.learn.membersOnly")}</p>;
    return (
      <div className="space-y-2">
        {access.plans.map((p) => (
          <Button key={p.slug} asChild variant="outline" className="w-full" touch><a href={`/join/${encodeURIComponent(orgSlug)}/${encodeURIComponent(p.slug)}`}>{t("public.learn.joinPlan", { plan: p.name })}</a></Button>
        ))}
        <p className="text-xs text-muted-foreground">{t("public.learn.membersNote")}</p>
      </div>
    );
  }
  if (access.kind === "contact") return <p className="text-sm text-muted-foreground">{t("public.learn.invitationOnly")}</p>;
  if (done) return <Banner tone="success">{done}</Banner>;
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const res = await fetch(`/api/learn/${encodeURIComponent(orgSlug)}/${encodeURIComponent(courseSlug)}/enroll`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim(), email: email.trim(), consent: { marketing } }) });
          const d = (await res.json().catch(() => null)) as { error?: string; detail?: unknown } | null;
          if (!res.ok) throw new LocalizedError(publicErrorText(t, locale, res.status, d, {}, "public.learn.enrolFailed"));
          setDone(t("public.learn.checkEmail"));
        } catch (err) {
          setError(localizedMessage(err, t("public.learn.enrolFailed")));
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Banner tone="error">{error}</Banner>}
      <Field label={t("public.learn.yourName")} required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoComplete="name" /></Field>
      <Field label={t("public.learn.email")} required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} autoComplete="email" /></Field>
      <Checkbox checked={marketing} onChange={(e) => setMarketing(e.target.checked)} label={t("public.learn.marketing")} />
      <Button type="submit" className="w-full" touch disabled={busy || !name.trim() || !email.trim()}>{busy ? t("public.learn.enrolling") : t("public.learn.enrol")}</Button>
    </form>
  );
}
