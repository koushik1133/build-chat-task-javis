"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Check, Loader2, Lock, Store, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState } from "@/components/ui/feedback";
import { useT, useTn } from "@/components/i18n/provider";
import { CartSkeleton, PageState, readError, SHOP_WIDTH, ShopNav, StickyBar, TaxNote, Totals, useCart, useMoney, useShop } from "@/components/shop/shop-ui";
import { DiscountFields, refKey, type DiscountPreview, type DiscountSelection } from "@/components/shop/discount-fields";
import { cn } from "@/lib/utils";

type Delivery = "ship" | "pickup";
const FORM_ID = "checkout-form";

function readRef(org: string): string | undefined {
  try { return window.sessionStorage.getItem(refKey(org)) ?? undefined; } catch { return undefined; }
}

/** Visitor's browser language (BCP-47), saved on the new contact so emails reach them in it. */
function browserLanguage(): string | undefined {
  try { return navigator.language ? navigator.language.slice(0, 35) : undefined; } catch { return undefined; }
}

/** Render `template` with `{token}` replaced by a React node (keeps word order translatable). */
function withNode(template: string, token: string, node: React.ReactNode): React.ReactNode {
  const [before, after = ""] = template.split(`{${token}}`);
  return (
    <>
      {before}
      {node}
      {after}
    </>
  );
}

export function CheckoutView() {
  const t = useT();
  const tn = useTn();
  const money = useMoney();
  const { org } = useParams<{ org: string }>();
  const { shop, loading: shopLoading, error: shopError, reload } = useShop(org);
  const [delivery, setDelivery] = useState<Delivery>("pickup");
  const effective: Delivery = shop ? (shop.collect_shipping ? (shop.pickup_enabled ? delivery : "ship") : "pickup") : delivery;
  const cart = useCart(org, { pickup: effective === "pickup" });
  const [form, setForm] = useState({ name: "", email: "", phone: "", line1: "", line2: "", city: "", region: "", postal_code: "", country: "", notes: "", marketing: false, terms: false });
  const [options, setOptions] = useState<Array<{ id: string; label: string; price_minor: number; days_min: number | null; days_max: number | null }> | null>(null);
  const [optionId, setOptionId] = useState("");
  const [taxBp, setTaxBp] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [termsError, setTermsError] = useState<string | null>(null);
  const [disc, setDisc] = useState<{ sel: DiscountSelection; preview: DiscountPreview | null }>({ sel: { voucher_codes: [], points: 0, gift_card: "", portal_token: "" }, preview: null });
  const base = `/shop/${encodeURIComponent(org)}`;
  const addrReady = effective === "ship" && form.line1.trim() !== "" && form.city.trim() !== "" && form.country.trim().length >= 2;
  useEffect(() => {
    if (!addrReady) { setOptions(null); return; }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/shop/${encodeURIComponent(org)}/shipping-quote`, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", signal: ctl.signal, body: JSON.stringify({ address: { line1: form.line1, line2: form.line2 || undefined, city: form.city, region: form.region || undefined, postal_code: form.postal_code || undefined, country: form.country } }) });
        if (!res.ok) return setOptions(null);
        const j = (await res.json()) as { rules_active: boolean; shipping_tax_bp: number; options: NonNullable<typeof options> };
        if (!j.rules_active) return setOptions(null);
        setOptions(j.options);
        setTaxBp(j.shipping_tax_bp);
        setOptionId((cur) => (j.options.some((o) => o.id === cur) ? cur : j.options[0]?.id ?? ""));
      } catch { /* aborted or offline: keep the flat charge display */ }
    }, 500);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [addrReady, org, form.line1, form.line2, form.city, form.region, form.postal_code, form.country]);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!shop) return;
    setError(null);
    setTermsError(null);
    if (shop.terms_md && !form.terms) {
      setTermsError(t("public.shop.checkout.acceptTermsError"));
      return;
    }
    setSubmitting(true);
    try {
      const shipping = effective === "ship" ? { line1: form.line1, line2: form.line2 || undefined, city: form.city, region: form.region || undefined, postal_code: form.postal_code || undefined, country: form.country } : null;
      const res = await fetch(`/api/shop/${encodeURIComponent(org)}/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ name: form.name, email: form.email, phone: form.phone || undefined, shipping, consent: { marketing: form.marketing }, shipping_option_id: effective === "ship" && options && optionId ? optionId : undefined, notes: form.notes || undefined, discounts: disc.sel.voucher_codes.length || disc.sel.points || disc.sel.gift_card ? { voucher_codes: disc.sel.voucher_codes, points: disc.sel.points || undefined, gift_card: disc.sel.gift_card || undefined, portal_token: disc.sel.portal_token || undefined } : undefined, ref: readRef(org), language: browserLanguage() }),
      });
      if (!res.ok) throw new Error(await readError(res, t, t("public.shop.checkout.placeFailed")));
      const json = (await res.json()) as { pay_url: string; status_url: string };
      window.location.assign(json.pay_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("public.shop.checkout.placeFailed"));
      setSubmitting(false);
    }
  }

  if (shopLoading || cart.loading) return <CartSkeleton label={t("public.shop.checkout.loading")} />;
  if (shopError || !shop) return <PageState><ErrorState message={shopError ?? t("public.shop.unavailable")} onRetry={reload} /></PageState>;
  const chosen = options?.find((o) => o.id === optionId) ?? null;
  const c0 = cart.cart;
  const c = c0 && chosen ? (() => { const tax = Math.round((chosen.price_minor * taxBp) / 10000); return { ...c0, shipping_minor: chosen.price_minor, tax_minor: c0.tax_minor + tax, total_minor: c0.total_minor - c0.shipping_minor + chosen.price_minor + tax }; })() : c0;
  if (!c || c.items.length === 0) {
    return (
      <>
        <ShopNav org={org} title={shop.name} units={0} current="checkout" />
        <div className={cn(SHOP_WIDTH, "py-8")}>
          <h1 className="sr-only">{t("public.shop.checkout.title")}</h1>
          <Empty
            title={t("public.shop.cart.emptyTitle")}
            text={t("public.shop.checkout.emptyText")}
            action={
              <Button asChild touch>
                <Link href={base}>{t("public.shop.cart.browse")}</Link>
              </Button>
            }
          />
        </div>
      </>
    );
  }
  const showDeliveryChoice = shop.collect_shipping && shop.pickup_enabled;
  const blocked = c.unavailable.length > 0;
  const dp = disc.preview;
  const payable = dp ? dp.payable_minor : c.total_minor;
  const payLabel = payable === 0 ? t("public.shop.checkout.placeOrder") : t("public.shop.payAmount", { amount: money(payable, c.currency) });
  const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

  return (
    <>
      <ShopNav org={org} title={shop.name} units={c.units} current="checkout" />
      <div className={cn(SHOP_WIDTH, "py-6 pb-32 sm:py-8 lg:pb-8")}>
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{t("public.shop.checkout.title")}</h1>
          <Link href={`${base}/cart`} className="inline-flex min-h-11 items-center rounded-md text-sm text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0">
            {t("public.shop.checkout.editCart")}
          </Link>
        </div>
        {blocked && <Banner tone="error">{t("public.shop.checkout.blocked")}</Banner>}
        <form id={FORM_ID} onSubmit={submit} noValidate className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-6">
            <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="co-details">
              <h2 id="co-details" className="mb-3 text-sm font-semibold">
                {t("public.shop.checkout.yourDetails")}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("public.shop.checkout.field.name")} required>
                  <Input value={form.name} onChange={set("name")} autoComplete="name" required maxLength={200} enterKeyHint="next" />
                </Field>
                <Field label={t("public.shop.checkout.field.email")} required hint={t("public.shop.checkout.field.emailHint")}>
                  <Input type="email" inputMode="email" value={form.email} onChange={set("email")} autoComplete="email" required maxLength={320} enterKeyHint="next" />
                </Field>
                <Field label={t("public.shop.checkout.field.phone")} hint={t("public.shop.checkout.field.phoneHint")}>
                  <Input type="tel" inputMode="tel" value={form.phone} onChange={set("phone")} autoComplete="tel" maxLength={40} enterKeyHint="next" />
                </Field>
              </div>
            </section>

            {shop.collect_shipping && (
              <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="co-delivery">
                <h2 id="co-delivery" className="mb-3 text-sm font-semibold">
                  {t("public.shop.checkout.delivery")}
                </h2>
                {showDeliveryChoice && (
                  <fieldset className="mb-4 grid gap-2 sm:grid-cols-2">
                    <legend className="sr-only">{t("public.shop.checkout.deliveryMethod")}</legend>
                    {(["pickup", "ship"] as const).map((d) => {
                      const on = effective === d;
                      return (
                        <label
                          key={d}
                          className={cn(
                            "flex min-h-11 cursor-pointer touch-manipulation items-center justify-between gap-3 rounded-lg border p-3 text-sm transition-colors motion-reduce:transition-none",
                            "focus-within:ring-2 focus-within:ring-ring",
                            on ? "border-primary bg-accent/40" : "border-border hover:bg-secondary/40"
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <input type="radio" name="delivery" value={d} checked={on} onChange={() => setDelivery(d)} className="h-4 w-4 shrink-0 accent-primary focus-visible:outline-none" />
                            {d === "pickup" ? <Store className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : <Truck className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
                            <span className="font-medium">{t(d === "pickup" ? "public.shop.checkout.pickup" : "public.shop.checkout.ship")}</span>
                          </span>
                          <span className="shrink-0 text-muted-foreground tabular-nums">{d === "ship" && shop.shipping_flat_minor > 0 ? money(shop.shipping_flat_minor, shop.currency) : t("public.shop.free")}</span>
                        </label>
                      );
                    })}
                  </fieldset>
                )}
                {effective === "ship" && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t("public.shop.checkout.field.line1")} required className="sm:col-span-2">
                      <Input value={form.line1} onChange={set("line1")} autoComplete="shipping address-line1" required maxLength={200} />
                    </Field>
                    <Field label={t("public.shop.checkout.field.line2")} className="sm:col-span-2">
                      <Input value={form.line2} onChange={set("line2")} autoComplete="shipping address-line2" maxLength={200} />
                    </Field>
                    <Field label={t("public.shop.checkout.field.city")} required>
                      <Input value={form.city} onChange={set("city")} autoComplete="shipping address-level2" required maxLength={100} />
                    </Field>
                    <Field label={t("public.shop.checkout.field.region")}>
                      <Input value={form.region} onChange={set("region")} autoComplete="shipping address-level1" maxLength={100} />
                    </Field>
                    <Field label={t("public.shop.checkout.field.postalCode")}>
                      <Input value={form.postal_code} onChange={set("postal_code")} autoComplete="shipping postal-code" maxLength={32} />
                    </Field>
                    <Field label={t("public.shop.checkout.field.country")} required>
                      <Input value={form.country} onChange={set("country")} autoComplete="shipping country-name" required maxLength={64} />
                    </Field>
                  </div>
                )}
                {effective === "ship" && options && (
                  <fieldset className="mt-4 space-y-2" aria-live="polite">
                    <legend className="mb-1 text-sm font-medium">{t("public.shop.checkout.shippingOption")}</legend>
                    {options.length === 0 ? <p className="text-sm text-muted-foreground">{t("public.shop.checkout.noShipping")}</p> : options.map((o) => (
                      <label key={o.id} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg border border-border p-3 text-sm touch-manipulation focus-within:ring-2 focus-within:ring-ring has-[:checked]:border-primary">
                        <span className="flex min-w-0 items-center gap-2"><input type="radio" name="ship-option" aria-label={t("public.shop.checkout.optionAria", { label: o.label, price: o.price_minor === 0 ? t("public.shop.free") : money(o.price_minor, shop.currency) })} checked={optionId === o.id} onChange={() => setOptionId(o.id)} className="h-4 w-4 accent-primary" /><span className="break-words font-medium">{o.label}</span>{o.days_min !== null && <span className="text-xs text-muted-foreground">{o.days_max === null || o.days_min === o.days_max ? tn("public.shop.checkout.deliveryDays", o.days_min) : t("public.shop.checkout.deliveryDaysRange", { min: o.days_min, max: o.days_max })}</span>}</span>
                        <span className="flex shrink-0 items-center gap-2 tabular-nums">{o.price_minor === 0 ? t("public.shop.free") : money(o.price_minor, shop.currency)}{optionId === o.id && <Check className="h-4 w-4 text-primary" aria-hidden />}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
              </section>
            )}

            <DiscountFields org={org} email={form.email} pickup={effective === "pickup"} onChange={(sel, preview) => setDisc({ sel, preview })} />

            <section className="rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="co-extra">
              <h2 id="co-extra" className="mb-3 text-sm font-semibold">
                {t("public.shop.checkout.anythingElse")}
              </h2>
              <Field label={t("public.shop.checkout.field.notes")} hint={t("public.shop.checkout.field.notesHint")}>
                <Textarea value={form.notes} onChange={set("notes")} rows={3} maxLength={2000} />
              </Field>
              <div className="mt-3 space-y-1">
                <Checkbox checked={form.marketing} onChange={set("marketing")} label={t("public.shop.checkout.marketing")} />
                {shop.terms_md && (
                  <div>
                    <Checkbox
                      checked={form.terms}
                      onChange={(e) => {
                        setTermsError(null);
                        set("terms")(e);
                      }}
                      required
                      aria-invalid={termsError ? true : undefined}
                      aria-describedby={termsError ? "co-terms-error" : undefined}
                      label={
                        <span>
                          {withNode(
                            t("public.shop.checkout.acceptTerms"),
                            "terms",
                            <Link href={`${base}#terms`} className="rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                              {t("public.shop.checkout.termsLink")}
                            </Link>
                          )}
                        </span>
                      }
                    />
                    {termsError && (
                      <p id="co-terms-error" role="alert" className="text-xs text-destructive">
                        {termsError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </section>
          </div>

          <aside className="h-fit rounded-xl border border-border bg-card p-4 lg:sticky lg:top-16" aria-labelledby="co-summary">
            <h2 id="co-summary" className="mb-3 text-sm font-semibold">
              {t("public.shop.orderSummary")}
            </h2>
            <ul className="mb-3 divide-y divide-border text-sm">
              {c.items.map((l) => (
                <li key={l.id} className="flex justify-between gap-3 py-1.5">
                  <span className="min-w-0 break-words">
                    <span className="tabular-nums text-muted-foreground">{t("public.shop.qtyTimes", { qty: l.qty })}</span> {l.name}
                  </span>
                  <span className="shrink-0 tabular-nums">{money(l.line_minor, l.currency)}</span>
                </li>
              ))}
            </ul>
            <Totals cart={c} showShipping={shop.collect_shipping} />
            {dp && (dp.discount_minor > 0 || dp.gift_card) && (
              <dl className="mt-2 space-y-1 border-t border-border pt-2 text-sm">
                {dp.discount_minor > 0 && <div className="flex justify-between"><dt>{t("public.shop.checkout.discounts")}</dt><dd className="tabular-nums text-emerald-700 dark:text-emerald-400">{t("public.shop.minusAmount", { amount: money(dp.discount_minor, dp.currency) })}</dd></div>}
                {dp.gift_card && <div className="flex justify-between"><dt>{t("public.shop.checkout.giftCard")}</dt><dd className="tabular-nums text-emerald-700 dark:text-emerald-400">{t("public.shop.minusAmount", { amount: money(dp.gift_card.applied_minor, dp.currency) })}</dd></div>}
                <div className="flex justify-between font-semibold"><dt>{t("public.shop.checkout.toPay")}</dt><dd className="tabular-nums">{money(dp.payable_minor, dp.currency)}</dd></div>
              </dl>
            )}
            <TaxNote inclusive={c.prices_include_tax} className="mt-2" />
            {error && (
              <Banner tone="error" className="mb-0 mt-3">
                {error}
              </Banner>
            )}
            <Button type="submit" size="lg" className="mt-4 hidden w-full lg:inline-flex" disabled={submitting || blocked} aria-busy={submitting || undefined}>
              {submitting ? spinner : <Lock className="h-4 w-4" aria-hidden />}
              {submitting ? t("public.shop.checkout.redirecting") : payLabel}
            </Button>
            <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {t("public.shop.checkout.secureNote", { brand: shop.brand_name })}
            </p>
          </aside>
        </form>
      </div>

      <StickyBar>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{t("public.common.total")}</p>
          <p className="text-base font-semibold tabular-nums">{money(payable, c.currency)}</p>
        </div>
        <Button type="submit" form={FORM_ID} size="lg" className="shrink-0" disabled={submitting || blocked} aria-busy={submitting || undefined}>
          {submitting ? spinner : <Lock className="h-4 w-4" aria-hidden />}
          {submitting ? t("public.shop.checkout.oneMoment") : payLabel}
        </Button>
      </StickyBar>
    </>
  );
}
