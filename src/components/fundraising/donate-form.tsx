"use client";

import { useMemo, useState } from "react";
import { Check, Heart, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { fmtMoney } from "@/lib/money/format";
import { cn } from "@/lib/utils";
import { feeBreakdown, isUkPostcode } from "@/lib/fundraising/pure";
import type { PublicCampaign } from "@/lib/fundraising/public";

type Freq = "none" | "month" | "year";
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

/** Public donate form: amount chips, regular giving, cover fees, tribute, Gift Aid, consent, simulated payment. */
export function DonateForm({ org, campaign, page }: { org: string; campaign: PublicCampaign; page?: string | null }) {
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
  const [card, setCard] = useState<"success" | "decline">("success");
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ total: number; recurring: Freq } | null>(null);

  const chosen = custom.trim() ? Math.round((Number(custom.replace(/,/g, "")) || 0) * 100) : amount;
  const breakdown = useMemo(() => feeBreakdown(chosen, { pct_bp: c.fee.pct_bp, fixed_minor: c.fee.fixed_minor }, cover), [chosen, cover, c.fee.pct_bp, c.fee.fixed_minor]);
  const coverAdds = feeBreakdown(chosen, { pct_bp: c.fee.pct_bp, fixed_minor: c.fee.fixed_minor }, true).total_minor - chosen;
  const tooSmall = chosen < c.min_amount_minor;
  const gaInvalid = giftAid && (!house.trim() || !isUkPostcode(postcode));
  const canSubmit = !busy && !tooSmall && first.trim() && last.trim() && /.+@.+\..+/.test(email) && (freq === "none" || terms) && (!tribute || tName.trim()) && !gaInvalid;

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
          donor: { first_name: first.trim(), last_name: last.trim(), email: email.trim() },
          anonymous,
          message: message.trim() || null,
          tribute: tribute ? { kind: tKind, name: tName.trim(), notify_email: tEmail.trim() || null, message: tMessage.trim() || null } : null,
          gift_aid: giftAid ? { declared: true, house: house.trim(), postcode: postcode.trim(), address: address.trim() || null } : null,
          donor_tax_id: taxId.trim() || null,
          consent: { marketing, recurring_terms: freq !== "none" ? terms : undefined },
          payment: { simulate: card },
          idempotency_key: key,
        }),
      });
      const data = (await res.json().catch(() => null)) as { status?: string; total_minor?: number; error?: string; detail?: string } | null;
      if (res.ok && data?.status === "succeeded") {
        setDone({ total: data.total_minor ?? breakdown.total_minor, recurring: freq });
        return;
      }
      setKey(newKey());
      if (res.status === 402) throw new Error("Your payment was declined. No money was taken. Please try another card.");
      if (data?.error === "rate_limited") throw new Error("Too many attempts. Please wait a moment and try again.");
      if (data?.error === "invalid_body") throw new Error("Please check your details and try again.");
      throw new Error(data?.detail ?? "Your gift could not be completed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your gift could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="rounded-lg border border-border p-6 text-center" role="status">
        <Check className="mx-auto h-8 w-8 text-emerald-600" aria-hidden />
        <h2 className="mt-3 text-xl font-semibold">Thank you!</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Your gift of {fmtMoney(done.total, c.currency)}{done.recurring !== "none" ? ` every ${done.recurring}` : ""} to {c.title} went through. A thank-you and your receipt are on their way to {email}.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg border border-border bg-card p-4" aria-label={`Donate to ${c.title}`} noValidate>
      {error && <Banner tone="error">{error}</Banner>}
      {c.recurring_options.length > 0 && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium">How often</legend>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="How often">
            {(["none", ...c.recurring_options] as Freq[]).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={freq === f} onClick={() => setFreq(f)} className={cn("min-h-11 rounded-md border px-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", freq === f ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary/60")}>
                {f === "none" ? "Once" : f === "month" ? "Monthly" : "Yearly"}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend className="mb-1 text-xs font-medium">Amount ({c.currency})</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Amount">
          {chips.map((a) => (
            <button key={a} type="button" role="radio" aria-checked={!custom.trim() && amount === a} onClick={() => { setAmount(a); setCustom(""); }} className={cn("min-h-11 rounded-md border px-2 text-sm font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", !custom.trim() && amount === a ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary/60")}>
              {fmtMoney(a, c.currency)}
            </button>
          ))}
        </div>
        {c.allow_custom && (
          <Field label="Other amount" className="mt-2" error={custom.trim() && tooSmall ? `The minimum gift is ${fmtMoney(c.min_amount_minor, c.currency)}` : null}>
            <Input inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="0.00" />
          </Field>
        )}
      </fieldset>
      {c.funds.length > 1 && (
        <Field label="Where should it go?">
          <Select value={fundId} onChange={(e) => setFundId(e.target.value)}>
            {c.funds.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </Select>
        </Field>
      )}
      {c.allow_cover_fees && chosen > 0 && <Checkbox checked={cover} onChange={(e) => setCover(e.target.checked)} label={`Add ${fmtMoney(coverAdds, c.currency)} to cover processing fees so 100% of my gift goes to the cause`} />}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First name" required><Input value={first} onChange={(e) => setFirst(e.target.value)} autoComplete="given-name" maxLength={60} required /></Field>
        <Field label="Last name" required><Input value={last} onChange={(e) => setLast(e.target.value)} autoComplete="family-name" maxLength={60} required /></Field>
      </div>
      <Field label="Email" required hint="For your thank-you and receipt."><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" maxLength={320} required /></Field>
      {c.tax_id_label && <Field label={c.tax_id_label}><Input value={taxId} onChange={(e) => setTaxId(e.target.value.toUpperCase())} maxLength={20} autoComplete="off" /></Field>}
      <Checkbox checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} label="Hide my name on the public page" />

      {c.allow_tribute && (
        <div className="space-y-2">
          <Checkbox checked={tribute} onChange={(e) => setTribute(e.target.checked)} label="Dedicate this gift in honour or memory of someone" />
          {tribute && (
            <div className="space-y-3 rounded-md border border-border p-3">
              <Field label="Dedication">
                <Select value={tKind} onChange={(e) => setTKind(e.target.value === "memory" ? "memory" : "honour")}>
                  <option value="honour">In honour of</option><option value="memory">In memory of</option>
                </Select>
              </Field>
              <Field label="Their name" required><Input value={tName} onChange={(e) => setTName(e.target.value)} maxLength={120} /></Field>
              <Field label="Let someone know (email)" hint="Optional. We tell them about the gift, never the amount."><Input type="email" value={tEmail} onChange={(e) => setTEmail(e.target.value)} maxLength={320} /></Field>
              <Field label="Message for them"><Textarea value={tMessage} onChange={(e) => setTMessage(e.target.value)} rows={2} maxLength={500} /></Field>
            </div>
          )}
        </div>
      )}

      {c.gift_aid_available && (
        <div className="space-y-2">
          <Checkbox checked={giftAid} onChange={(e) => setGiftAid(e.target.checked)} label="Boost my gift by 25% with Gift Aid: I am a UK taxpayer and understand that if I pay less Income or Capital Gains Tax than the amount of Gift Aid claimed on all my donations in the tax year, it is my responsibility to pay any difference." />
          {giftAid && (
            <div className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2">
              <Field label="House name or number" required><Input value={house} onChange={(e) => setHouse(e.target.value)} maxLength={40} autoComplete="address-line1" /></Field>
              <Field label="Postcode" required error={postcode.trim() && !isUkPostcode(postcode) ? "Enter a UK postcode" : null}><Input value={postcode} onChange={(e) => setPostcode(e.target.value.toUpperCase())} maxLength={10} autoComplete="postal-code" /></Field>
              <Field label="Street and town" className="sm:col-span-2"><Input value={address} onChange={(e) => setAddress(e.target.value)} maxLength={200} autoComplete="street-address" /></Field>
            </div>
          )}
        </div>
      )}

      <Field label="Message (optional)"><Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={2} maxLength={500} /></Field>
      <Checkbox checked={marketing} onChange={(e) => setMarketing(e.target.checked)} label="Keep me updated about this cause by email (optional)." />
      {freq !== "none" && <Checkbox checked={terms} onChange={(e) => setTerms(e.target.checked)} label={`I agree to give ${fmtMoney(breakdown.total_minor, c.currency)} every ${freq} until I cancel. I can stop at any time.`} />}

      <Field label="Test card" hint="Payments are simulated: no money moves.">
        <Select value={card} onChange={(e) => setCard(e.target.value === "decline" ? "decline" : "success")}>
          <option value="success">Test card that succeeds</option><option value="decline">Test card that is declined</option>
        </Select>
      </Field>
      <div className="rounded-md bg-secondary/40 p-3 text-sm">
        <div className="flex justify-between"><span>Your gift</span><span className="tabular-nums">{fmtMoney(breakdown.amount_minor, c.currency)}</span></div>
        {cover && <div className="flex justify-between text-muted-foreground"><span>Processing fees</span><span className="tabular-nums">{fmtMoney(breakdown.total_minor - breakdown.amount_minor, c.currency)}</span></div>}
        <div className="mt-1 flex justify-between font-semibold"><span>Total{freq !== "none" ? ` / ${freq}` : ""}</span><span className="tabular-nums">{fmtMoney(breakdown.total_minor, c.currency)}</span></div>
      </div>
      <Button type="submit" className="w-full" touch disabled={!canSubmit}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Heart className="h-4 w-4" aria-hidden />}
        Give {fmtMoney(breakdown.total_minor, c.currency)}{freq !== "none" ? ` / ${freq}` : ""}
      </Button>
    </form>
  );
}
