"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Heart, Loader2 } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import { majorToMinor } from "@/lib/i18n/format";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { feeBreakdown, isUkPostcode } from "@/lib/fundraising/pure";
import type { PublicCampaign } from "@/lib/fundraising/public";

type Freq = "none" | "month" | "year";
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

/** Public donate form: amount chips, regular giving, cover fees, tribute, Gift Aid, consent. Real payments continue on the provider's page. */
export function DonateForm({ org, campaign, page }: { org: string; campaign: PublicCampaign; page?: string | null }) {
  const t = useT();
  const locale = useLocale();
  const { money } = useFormat();
  const c = campaign;
  const chips = c.suggested_amounts.length ? c.suggested_amounts : [2500, 5000, 10000];
  const [amount, setAmount] = useState<number>(chips[1] ?? chips[0]);
  const [custom, setCustom] = useState("");
  const [freq, setFreq] = useState<Freq>("none");
  const [fundId, setFundId] = useState(c.default_fund_id ?? "");
  const [cover, setCover] = useState(c.allow_cover_fees && c.default_cover_fees);
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [email, setEmail] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [message, setMessage] = useState("");
  const [tribute, setTribute] = useState(false);
  const [tKind, setTKind] = useState<"honour" | "memory">("honour");
  const [tName, setTName] = useState("");
  const [tEmail, setTEmail] = useState("");
  const [tMessage, setTMessage] = useState("");
  const [giftAid, setGiftAid] = useState(false);
  const [house, setHouse] = useState("");
  const [postcode, setPostcode] = useState("");
  const [address, setAddress] = useState("");
  const [taxId, setTaxId] = useState("");
  const [marketing, setMarketing] = useState(false);
  const [terms, setTerms] = useState(false);
  const [phone, setPhone] = useState("");
  const [card, setCard] = useState<"success" | "decline">("success");
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ total: number; recurring: Freq } | null>(null);

  const [back, setBack] = useState<{ ok: boolean; text: string } | null>(null);
  // Back from the payment provider's page.
  const asked = useRef(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const setup = q.get("setup");
    if (q.get("gift") === "done") setBack({ ok: true, text: t("public.common.thankYou") });
    else if (q.get("gift") === "cancelled" || q.get("outcome") === "cancel") setBack({ ok: false, text: t("public.give.paymentCancelled") });
    if (!setup || asked.current) return;
    asked.current = true;
    let tries = 0;
    const ask = async (): Promise<void> => {
      const res = await fetch(`/api/give/${encodeURIComponent(org)}/${encodeURIComponent(c.slug)}/setup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ setup }) }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as { status?: string; declined?: boolean } | null;
      if (data?.status === "pending") {
        setBack({ ok: true, text: t("public.card.confirming") });
        if (++tries < 12) window.setTimeout(() => void ask(), 5_000);
        return;
      }
      const ok = data?.status === "completed";
      setBack({ ok, text: t(ok ? "public.give.regularSaved" : data?.declined ? "public.give.form.declined" : "public.card.notSaved") });
    };
    void ask();
  }, [org, c.slug, t]);

  const chosen = custom.trim() ? majorToMinor(Number(custom.replace(/,/g, "")) || 0, c.currency) : amount;
  const breakdown = useMemo(() => feeBreakdown(chosen, { pct_bp: c.fee.pct_bp, fixed_minor: c.fee.fixed_minor }, cover), [chosen, cover, c.fee.pct_bp, c.fee.fixed_minor]);
  const coverAdds = feeBreakdown(chosen, { pct_bp: c.fee.pct_bp, fixed_minor: c.fee.fixed_minor }, true).total_minor - chosen;
  const tooSmall = chosen < c.min_amount_minor;
  const gaInvalid = giftAid && (!house.trim() || !isUkPostcode(postcode));
  const canSubmit = !busy && !tooSmall && first.trim() && last.trim() && /.+@.+\..+/.test(email) && (freq === "none" || terms) && (freq === "none" || !c.payment.needs_phone || phone.trim()) && (!tribute || tName.trim()) && !gaInvalid;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/give/${encodeURIComponent(org)}/${encodeURIComponent(c.slug)}/donate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount_minor: chosen,
          currency: c.currency,
          fund_id: fundId || null,
          page: page ?? null,
          recurring: freq,
          cover_fees: cover,
          donor: { first_name: first.trim(), last_name: last.trim(), email: email.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}) },
          anonymous,
          message: message.trim() || null,
          tribute: tribute ? { kind: tKind, name: tName.trim(), notify_email: tEmail.trim() || null, message: tMessage.trim() || null } : null,
          gift_aid: giftAid ? { declared: true, house: house.trim(), postcode: postcode.trim(), address: address.trim() || null } : null,
          donor_tax_id: taxId.trim() || null,
          consent: { marketing, recurring_terms: freq !== "none" ? terms : undefined },
          ...(c.payment.simulated ? { payment: { simulate: card } } : {}),
          idempotency_key: key,
        }),
      });
      const data = (await res.json().catch(() => null)) as { status?: string; url?: string; total_minor?: number; error?: string; detail?: unknown } | null;
      if (res.ok && data?.status === "succeeded") {
        setDone({ total: data.total_minor ?? breakdown.total_minor, recurring: freq });
        return;
      }
      if (res.ok && data?.status === "redirect" && data.url) {
        window.location.href = data.url;
        return;
      }
      setKey(newKey());
      if (res.status === 402) throw new LocalizedError(t("public.give.form.declined"));
      throw new LocalizedError(publicErrorText(t, locale, res.status, data, { invalid_body: "public.give.form.invalid" }, "public.give.form.failed"));
    } catch (err) {
      setError(localizedMessage(err, t("public.give.form.failed")));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="rounded-lg border border-border p-6 text-center" role="status">
        <Check className="mx-auto h-8 w-8 text-emerald-600" aria-hidden />
        <h2 className="mt-3 text-xl font-semibold">{t("public.common.thankYou")}</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t(done.recurring === "month" ? "public.give.form.doneMonth" : done.recurring === "year" ? "public.give.form.doneYear" : "public.give.form.doneOnce", { amount: money(done.total, c.currency), campaign: c.title, email })}
        </p>
      </div>
    );
  }

  if (!c.payment.checkout) {
    return <div className="rounded-lg border border-border p-4 text-sm text-muted-foreground" role="status">{t("public.pay.unavailable")}</div>;
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg border border-border bg-card p-4" aria-label={t("public.give.form.label", { campaign: c.title })} noValidate>
      {back && <div role="status"><Banner tone={back.ok ? "success" : "info"}>{back.text}</Banner></div>}
      {error && <Banner tone="error">{error}</Banner>}
      {c.recurring_options.length === 0 && !c.payment.recurring && <p className="text-xs text-muted-foreground">{t("public.give.regularUnavailable")}</p>}
      {c.recurring_options.length > 0 && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium">{t("public.give.form.howOften")}</legend>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t("public.give.form.howOften")}>
            {(["none", ...c.recurring_options] as Freq[]).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={freq === f} onClick={() => setFreq(f)} className={cn("min-h-11 rounded-md border px-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", freq === f ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary/60")}>
                {t(f === "none" ? "public.give.form.once" : f === "month" ? "public.give.form.monthly" : "public.give.form.yearly")}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend className="mb-1 text-xs font-medium">{t("public.give.form.amountIn", { currency: c.currency })}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("public.give.form.amount")}>
          {chips.map((a) => (
            <button key={a} type="button" role="radio" aria-checked={!custom.trim() && amount === a} onClick={() => { setAmount(a); setCustom(""); }} className={cn("min-h-11 rounded-md border px-2 text-sm font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", !custom.trim() && amount === a ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary/60")}>
              {money(a, c.currency)}
            </button>
          ))}
        </div>
        {c.allow_custom && (
          <Field label={t("public.give.form.otherAmount")} className="mt-2" error={custom.trim() && tooSmall ? t("public.give.form.minimum", { amount: money(c.min_amount_minor, c.currency) }) : null}>
            <Input inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="0.00" />
          </Field>
        )}
      </fieldset>
      {c.funds.length > 1 && (
        <Field label={t("public.give.form.fund")}>
          <Select value={fundId} onChange={(e) => setFundId(e.target.value)}>
            {c.funds.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </Select>
        </Field>
      )}
      {c.allow_cover_fees && chosen > 0 && <Checkbox checked={cover} onChange={(e) => setCover(e.target.checked)} label={t("public.give.form.coverFees", { amount: money(coverAdds, c.currency) })} />}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("public.give.form.firstName")} required><Input value={first} onChange={(e) => setFirst(e.target.value)} autoComplete="given-name" maxLength={60} required /></Field>
        <Field label={t("public.give.form.lastName")} required><Input value={last} onChange={(e) => setLast(e.target.value)} autoComplete="family-name" maxLength={60} required /></Field>
      </div>
      <Field label={t("public.give.form.email")} required hint={t("public.give.form.emailHint")}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" maxLength={320} required /></Field>
      {c.tax_id_label && <Field label={c.tax_id_label}><Input value={taxId} onChange={(e) => setTaxId(e.target.value.toUpperCase())} maxLength={20} autoComplete="off" /></Field>}
      <Checkbox checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} label={t("public.give.form.anonymous")} />

      {c.allow_tribute && (
        <div className="space-y-2">
          <Checkbox checked={tribute} onChange={(e) => setTribute(e.target.checked)} label={t("public.give.form.tribute")} />
          {tribute && (
            <div className="space-y-3 rounded-md border border-border p-3">
              <Field label={t("public.give.form.dedication")}>
                <Select value={tKind} onChange={(e) => setTKind(e.target.value === "memory" ? "memory" : "honour")}>
                  <option value="honour">{t("public.give.form.inHonour")}</option><option value="memory">{t("public.give.form.inMemory")}</option>
                </Select>
              </Field>
              <Field label={t("public.give.form.theirName")} required><Input value={tName} onChange={(e) => setTName(e.target.value)} maxLength={120} /></Field>
              <Field label={t("public.give.form.notify")} hint={t("public.give.form.notifyHint")}><Input type="email" value={tEmail} onChange={(e) => setTEmail(e.target.value)} maxLength={320} /></Field>
              <Field label={t("public.give.form.messageForThem")}><Textarea value={tMessage} onChange={(e) => setTMessage(e.target.value)} rows={2} maxLength={500} /></Field>
            </div>
          )}
        </div>
      )}

      {c.gift_aid_available && (
        <div className="space-y-2">
          <Checkbox checked={giftAid} onChange={(e) => setGiftAid(e.target.checked)} label={t("public.give.form.giftAid")} />
          {giftAid && (
            <div className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2">
              <Field label={t("public.give.form.house")} required><Input value={house} onChange={(e) => setHouse(e.target.value)} maxLength={40} autoComplete="address-line1" /></Field>
              <Field label={t("public.give.form.postcode")} required error={postcode.trim() && !isUkPostcode(postcode) ? t("public.give.form.postcodeInvalid") : null}><Input value={postcode} onChange={(e) => setPostcode(e.target.value.toUpperCase())} maxLength={10} autoComplete="postal-code" /></Field>
              <Field label={t("public.give.form.street")} className="sm:col-span-2"><Input value={address} onChange={(e) => setAddress(e.target.value)} maxLength={200} autoComplete="street-address" /></Field>
            </div>
          )}
        </div>
      )}

      <Field label={t("public.give.form.message")}><Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={2} maxLength={500} /></Field>
      <div className="flex flex-col items-start gap-2">
        <Checkbox checked={marketing} onChange={(e) => setMarketing(e.target.checked)} label={t("public.give.form.marketing")} />
        {freq !== "none" && <Checkbox checked={terms} onChange={(e) => setTerms(e.target.checked)} label={t(freq === "month" ? "public.give.form.termsMonth" : "public.give.form.termsYear", { amount: money(breakdown.total_minor, c.currency) })} />}
      </div>

      {freq !== "none" && c.payment.needs_phone && <Field label={t("public.give.phoneRegular")} required><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" maxLength={40} required /></Field>}
      {c.payment.simulated ? (
        <Field label={t("public.give.form.testCard")} hint={t("public.give.form.testCardHint")}>
          <Select value={card} onChange={(e) => setCard(e.target.value === "decline" ? "decline" : "success")}>
            <option value="success">{t("public.give.form.testCardOk")}</option><option value="decline">{t("public.give.form.testCardDecline")}</option>
          </Select>
        </Field>
      ) : (
        <p className="text-xs text-muted-foreground">{t("public.give.nextPage")}</p>
      )}
      <div className="rounded-md bg-secondary/40 p-3 text-sm">
        <div className="flex justify-between"><span>{t("public.give.form.yourGift")}</span><span className="tabular-nums">{money(breakdown.amount_minor, c.currency)}</span></div>
        {cover && <div className="flex justify-between text-muted-foreground"><span>{t("public.give.form.fees")}</span><span className="tabular-nums">{money(breakdown.total_minor - breakdown.amount_minor, c.currency)}</span></div>}
        <div className="mt-1 flex justify-between font-semibold"><span>{t(freq === "none" ? "public.common.total" : freq === "month" ? "public.give.form.totalMonth" : "public.give.form.totalYear")}</span><span className="tabular-nums">{money(breakdown.total_minor, c.currency)}</span></div>
      </div>
      <Button type="submit" className="w-full" touch disabled={!canSubmit}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Heart className="h-4 w-4" aria-hidden />}
        {t(freq === "none" ? "public.give.form.give" : freq === "month" ? "public.give.form.giveMonth" : "public.give.form.giveYear", { amount: money(breakdown.total_minor, c.currency) })}
      </Button>
    </form>
  );
}
