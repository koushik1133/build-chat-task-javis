"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Minus, Plus, Ticket, Timer } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import type { Locale, TVars } from "@/lib/i18n/core";
import type { MessageKey } from "@/lib/i18n";
import { majorToMinor, minorDigitsFor, minorToMajor } from "@/lib/i18n/format";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { priceWithTax, totalWithTax, type PublicTax } from "@/lib/money/public-tax.shared";
import type { PublicEvent, PublicTicketType } from "@/lib/ticketing/public";
import type { Question } from "@/lib/ticketing/pure";

type HoldResp = { hold_token: string; expires_at: string; seats: number; currency: string; subtotal_minor: number; lines: Array<{ ticket_type_id: string; name: string; qty: number; unit_minor: number }> };
type Seat = { name: string; email: string; answers: Record<string, string | boolean> };

const ERRORS: Partial<Record<string, MessageKey>> = {
  not_found: "public.events.notFoundTitle",
  sold_out: "public.events.err.soldOut",
  too_many_holds: "public.events.err.tooManyHolds",
  free_ticket_limit: "public.events.err.freeLimit",
  not_on_sale: "public.events.err.notOnSale",
  event_over: "public.events.ended",
  selection_invalid: "public.events.err.selection",
  hold_not_found: "public.events.holdExpired",
  hold_expired: "public.events.holdExpired",
  already_ordered: "public.events.err.alreadyOrdered",
  answers_required: "public.events.err.answersRequired",
  discount_invalid: "public.events.err.discount",
};

interface Tr {
  t: (key: MessageKey, vars?: TVars) => string;
  locale: Locale;
}

async function call<T>({ t, locale }: Tr, fallback: MessageKey, url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = (await res.json().catch(() => null)) as (T & { detail?: unknown; error?: string }) | null;
  if (!res.ok) throw new LocalizedError(publicErrorText(t, locale, res.status, data, ERRORS, fallback));
  return data as T;
}

const STATE_LABEL: Record<Exclude<PublicTicketType["state"], "on_sale">, MessageKey> = {
  not_started: "public.events.state.notStarted",
  ended: "public.events.state.ended",
  sold_out: "public.events.soldOut",
  upcoming_tier: "public.events.state.upcomingTier",
  inactive: "public.events.state.inactive",
};

/** Suggested amount as input text: "12.50", or "1200" for currencies without minor units. */
const amountInput = (minor: number, currency: string) => minorToMajor(minor, currency).toFixed(minorDigitsFor(currency));

/** Seconds left until `until`, or null until it has been worked out for that time (0 means expired). */
function useCountdown(until: string | null): number | null {
  const [state, setState] = useState<{ until: string; left: number } | null>(null);
  useEffect(() => {
    if (!until) return;
    const tick = () => setState({ until, left: Math.max(0, Math.floor((new Date(until).getTime() - Date.now()) / 1000)) });
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [until]);
  return until && state?.until === until ? state.left : null;
}

export function TicketSelector({ org, slug, initial }: { org: string; slug: string; initial: PublicEvent }) {
  const t = useT();
  const locale = useLocale();
  const { money, date } = useFormat();
  const when = (iso: string) => date(iso, { dateStyle: "medium", timeStyle: "short", timeZone: event.timezone });
  const base = `/api/ticketing/public/${encodeURIComponent(org)}/${encodeURIComponent(slug)}`;
  const [event, setEvent] = useState(initial);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [amount, setAmount] = useState<Record<string, string>>({});
  const [code, setCode] = useState("");
  const [codeOpen, setCodeOpen] = useState(false);
  const [hold, setHold] = useState<HoldResp | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const left = useCountdown(hold?.expires_at ?? null);

  const refresh = useCallback(async (withCode?: string) => {
    const q = withCode ? `?code=${encodeURIComponent(withCode)}` : "";
    const r = await call<{ event: PublicEvent; code_accepted: boolean | null }>({ t, locale }, "public.events.codeCheckFailed", `${base}${q}`);
    setEvent(r.event);
    return r.code_accepted;
  }, [base, t, locale]);

  // Live availability while choosing (paused once seats are held).
  useEffect(() => {
    if (hold) return;
    const id = window.setInterval(() => void refresh(code.trim() || undefined).catch(() => undefined), 20_000);
    return () => window.clearInterval(id);
  }, [hold, refresh, code]);

  useEffect(() => {
    if (hold && left === 0) {
      setHold(null);
      setError(t("public.events.holdExpired"));
      void refresh(code.trim() || undefined).catch(() => undefined);
    }
  }, [hold, left, refresh, code, t]);

  const chosen = useMemo(() => event.ticket_types.filter((tt) => (qty[tt.id] ?? 0) > 0), [event.ticket_types, qty]);
  const unit = (tt: PublicTicketType) => (tt.pricing === "pwyw" ? majorToMinor(Number(amount[tt.id] ?? amountInput(tt.price_minor, tt.currency)) || 0, tt.currency) : tt.price_minor);
  const lines = chosen.map((tt) => ({ qty: qty[tt.id] ?? 0, unit_minor: unit(tt), tax: tt.tax }));
  const listed = lines.reduce((s, l) => s + l.unit_minor * l.qty, 0);
  const total = totalWithTax(lines);
  const taxes = Object.fromEntries(event.ticket_types.map((tt) => [tt.id, tt.tax]));

  function step(t: PublicTicketType, delta: number) {
    setQty((q) => {
      const cur = q[t.id] ?? 0;
      let next = cur + delta;
      if (delta > 0 && cur === 0) next = Math.max(next, t.min_per_order);
      if (delta < 0 && next < t.min_per_order) next = 0;
      const cap = Math.min(t.max_per_order, t.remaining_hint ?? t.max_per_order);
      return { ...q, [t.id]: Math.max(0, Math.min(cap, next)) };
    });
  }

  async function applyCode(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const ok = await refresh(code.trim());
      setNotice(ok ? t("public.events.codeApplied") : null);
      if (!ok) setError(t("public.events.codeInvalid"));
    } catch (err) {
      setError(localizedMessage(err, t("public.events.codeCheckFailed")));
    }
  }

  async function reserve() {
    setBusy(true);
    setError(null);
    try {
      const r = await call<HoldResp>({ t, locale }, "public.events.reserveFailed", `${base}/hold`, {
        method: "POST",
        body: JSON.stringify({ lines: chosen.map((tt) => ({ ticket_type_id: tt.id, qty: qty[tt.id], ...(tt.pricing === "pwyw" ? { amount_minor: unit(tt) } : {}) })), ...(code.trim() ? { access_code: code.trim() } : {}) }),
      });
      setHold(r);
    } catch (err) {
      setError(localizedMessage(err, t("public.events.reserveFailed")));
      void refresh(code.trim() || undefined).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function release() {
    if (!hold) return;
    const token = hold.hold_token;
    setHold(null);
    await call({ t, locale }, "public.common.somethingWrong", `${base}/hold`, { method: "DELETE", body: JSON.stringify({ hold_token: token }) }).catch(() => undefined);
    void refresh(code.trim() || undefined).catch(() => undefined);
  }

  if (hold) return <CheckoutForm base={base} hold={hold} taxes={taxes} left={left} questions={event.questions} refundPolicy={event.refund_policy} onCancel={() => void release()} onError={setError} error={error} />;

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <h2 className="flex items-center gap-2 font-semibold"><Ticket className="h-4 w-4" aria-hidden /> {t("public.events.tickets")}</h2>
      {error && <Banner tone="error" className="mt-3" onDismiss={() => setError(null)}>{error}</Banner>}
      {notice && <Banner tone="success" className="mt-3" onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {event.sold_out && <p role="status" className="mt-3 rounded-md bg-secondary px-3 py-2 text-sm font-medium">{t("public.events.soldOut")}</p>}
      <ul className="mt-3 divide-y divide-border">
        {event.ticket_types.map((tt) => {
          const n = qty[tt.id] ?? 0;
          return (
            <li key={tt.id} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">{tt.name}</p>
                  <p className="text-sm tabular-nums">{tt.pricing === "pwyw" ? (tt.min_price_minor ? t("public.events.payWhatYouWantMin", { amount: money(tt.min_price_minor, tt.currency) }) : t("public.events.payWhatYouWant")) : tt.price_minor === 0 ? t("public.events.free") : money(tt.price_minor, tt.currency)}{tt.pricing !== "pwyw" && priceWithTax(tt.price_minor, tt.tax) ? ` (${t("public.common.withTax", { total: money(priceWithTax(tt.price_minor, tt.tax)!, tt.currency) })})` : ""}</p>
                  {tt.pricing === "pwyw" && tt.tax && <p className="text-xs text-muted-foreground">{t("public.common.taxExtra")}</p>}
                  {tt.description && <p className="mt-0.5 text-xs text-muted-foreground">{tt.description}</p>}
                  {tt.state !== "on_sale" && <p className="mt-0.5 text-xs font-medium text-muted-foreground">{tt.state === "not_started" && tt.sales_start ? t("public.events.state.notStartedAt", { when: when(tt.sales_start) }) : t(STATE_LABEL[tt.state])}</p>}
                  {tt.purchasable && tt.remaining_hint !== null && <p className="mt-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">{t("public.events.onlyLeft", { count: tt.remaining_hint })}</p>}
                  {tt.purchasable && tt.sales_end && <p className="mt-0.5 text-xs text-muted-foreground">{t("public.events.salesEnd", { when: when(tt.sales_end) })}</p>}
                </div>
                {tt.purchasable && (
                  <div className="flex shrink-0 items-center gap-1" role="group" aria-label={t("public.events.quantityFor", { name: tt.name })}>
                    <Button type="button" variant="outline" size="icon" touch aria-label={t("public.events.oneFewer", { name: tt.name })} disabled={n === 0} onClick={() => step(tt, -1)}><Minus className="h-4 w-4" aria-hidden /></Button>
                    <span className="w-6 text-center tabular-nums" aria-live="polite">{n}</span>
                    <Button type="button" variant="outline" size="icon" touch aria-label={t("public.events.oneMore", { name: tt.name })} disabled={n >= Math.min(tt.max_per_order, tt.remaining_hint ?? tt.max_per_order)} onClick={() => step(tt, 1)}><Plus className="h-4 w-4" aria-hidden /></Button>
                  </div>
                )}
              </div>
              {tt.pricing === "pwyw" && n > 0 && (
                <Field label={t("public.events.amountPerTicket", { currency: tt.currency })} className="mt-2 max-w-[12rem]">
                  <Input inputMode="decimal" value={amount[tt.id] ?? amountInput(tt.price_minor, tt.currency)} onChange={(e) => setAmount((a) => ({ ...a, [tt.id]: e.target.value }))} />
                </Field>
              )}
            </li>
          );
        })}
      </ul>
      {event.has_hidden_types && (
        <div className="mt-2">
          {codeOpen ? (
            <form onSubmit={applyCode} className="flex items-end gap-2">
              <Field label={t("public.events.accessCode")} className="flex-1"><Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={60} autoComplete="off" /></Field>
              <Button type="submit" variant="outline" touch>{t("public.events.apply")}</Button>
            </form>
          ) : (
            <button type="button" className="text-sm underline underline-offset-2" onClick={() => setCodeOpen(true)}>{t("public.events.haveAccessCode")}</button>
          )}
        </div>
      )}
      <div className="mt-4 flex items-center justify-between border-t border-border pt-3">
        <p className="text-sm">{t("public.common.total")} <span className="font-semibold tabular-nums">{total > listed ? t("public.common.withTax", { total: money(total, event.currency) }) : money(total, event.currency)}</span></p>
        <Button touch disabled={busy || chosen.length === 0} onClick={() => void reserve()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.common.continue")}
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t("public.events.heldNote")}</p>
    </div>
  );
}

function CheckoutForm({ base, hold, taxes, left, questions, refundPolicy, onCancel, onError, error }: { base: string; hold: HoldResp; taxes: Record<string, PublicTax | null>; left: number | null; questions: Question[]; refundPolicy: string | null; onCancel: () => void; onError: (e: string | null) => void; error: string | null }) {
  const t = useT();
  const locale = useLocale();
  const { money } = useFormat();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [promo, setPromo] = useState("");
  const [marketing, setMarketing] = useState(false);
  const [others, setOthers] = useState(false);
  const [seats, setSeats] = useState<Record<string, Seat[]>>(() => Object.fromEntries(hold.lines.map((l) => [l.ticket_type_id, Array.from({ length: l.qty }, () => ({ name: "", email: "", answers: {} }))])));
  const [busy, setBusy] = useState(false);
  const mm = String(Math.floor((left ?? 0) / 60));
  const ss = String((left ?? 0) % 60).padStart(2, "0");
  const total = totalWithTax(hold.lines.map((l) => ({ qty: l.qty, unit_minor: l.unit_minor, tax: taxes[l.ticket_type_id] })));
  const tax = total - hold.subtotal_minor;

  const setSeat = (typeId: string, i: number, patch: Partial<Seat>) => setSeats((s) => ({ ...s, [typeId]: s[typeId].map((x, j) => (j === i ? { ...x, ...patch, answers: { ...x.answers, ...(patch.answers ?? {}) } } : x)) }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    onError(null);
    try {
      // Seats left blank (or "all mine") are issued to the buyer, still carrying their answers.
      const attendees = Object.fromEntries(
        Object.entries(seats).map(([typeId, list]) => [typeId, list.map((s) => ({ name: others && s.name.trim() ? s.name.trim() : name.trim(), email: others && s.email.trim() ? s.email.trim() : email.trim(), ...(questions.length ? { answers: s.answers } : {}) }))])
      );
      const r = await call<{ pay_url: string | null; tickets_url: string }>({ t, locale }, "public.events.checkoutFailed", `${base}/checkout`, {
        method: "POST",
        body: JSON.stringify({ hold_token: hold.hold_token, name: name.trim(), email: email.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}), attendees, ...(promo.trim() ? { voucher_codes: [promo.trim()] } : {}), consent: { marketing } }),
      });
      window.location.assign(r.pay_url ?? r.tickets_url);
    } catch (err) {
      onError(localizedMessage(err, t("public.events.checkoutFailed")));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{t("public.events.checkout")}</h2>
        <p className={left === null ? "invisible" : "inline-flex items-center gap-1 text-sm tabular-nums"} role="timer"><Timer className="h-4 w-4" aria-hidden /> <span className="sr-only">{t("public.events.seatsHeldFor")}</span>{mm}:{ss}</p>
      </div>
      {error && <Banner tone="error">{error}</Banner>}
      <ul className="text-sm">
        {hold.lines.map((l) => <li key={l.ticket_type_id} className="flex justify-between gap-2"><span>{t("public.events.lineItem", { count: l.qty, name: l.name })}</span><span className="tabular-nums">{money(l.qty * l.unit_minor, hold.currency)}</span></li>)}
        {tax > 0 && <li className="flex justify-between gap-2"><span>{t("public.common.tax")}</span><span className="tabular-nums">{money(tax, hold.currency)}</span></li>}
      </ul>
      <Field label={t("public.events.yourName")} required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoComplete="name" /></Field>
      <Field label={t("public.events.email")} required hint={t("public.events.emailHint")}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} autoComplete="email" /></Field>
      <Field label={t("public.events.phone")}><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="tel" /></Field>
      {(hold.seats > 1 || questions.length > 0) && (
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">{t("public.events.ticketHolders")}</legend>
          {hold.seats > 1 && <Checkbox checked={others} onChange={(e) => setOthers(e.target.checked)} label={t("public.events.forOthers")} />}
          {hold.lines.map((l) =>
            seats[l.ticket_type_id].map((s, i) => (
              <div key={`${l.ticket_type_id}-${i}`} className="space-y-2 rounded-md border border-border p-2">
                <p className="text-xs font-medium">{t("public.events.seatTitle", { name: l.name, number: i + 1 })}</p>
                {others && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Field label={t("public.events.holderName")}><Input value={s.name} onChange={(e) => setSeat(l.ticket_type_id, i, { name: e.target.value })} maxLength={200} placeholder={name || t("public.events.sameAsBuyer")} /></Field>
                    <Field label={t("public.events.email")}><Input type="email" value={s.email} onChange={(e) => setSeat(l.ticket_type_id, i, { email: e.target.value })} maxLength={320} placeholder={email || t("public.events.sameAsBuyer")} /></Field>
                  </div>
                )}
                {questions.map((q) => (
                  <QuestionInput key={q.id} q={q} value={s.answers[q.id]} onChange={(v) => setSeat(l.ticket_type_id, i, { answers: { [q.id]: v } })} />
                ))}
              </div>
            ))
          )}
        </fieldset>
      )}
      <Field label={t("public.events.promoCode")}><Input value={promo} onChange={(e) => setPromo(e.target.value)} maxLength={40} autoComplete="off" /></Field>
      <Checkbox checked={marketing} onChange={(e) => setMarketing(e.target.checked)} label={t("public.events.marketing")} />
      {refundPolicy && <p className="text-xs text-muted-foreground">{t("public.events.refunds", { policy: refundPolicy })}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Button type="button" variant="ghost" touch onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" touch disabled={busy || left === 0}>
          {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {hold.subtotal_minor > 0 ? t("public.events.pay", { amount: money(total, hold.currency) }) : t("public.events.getTickets")}
        </Button>
      </div>
      {hold.subtotal_minor > 0 && <p className="text-xs text-muted-foreground">{t("public.events.finalTotalNote")}</p>}
    </form>
  );
}

function QuestionInput({ q, value, onChange }: { q: Question; value: string | boolean | undefined; onChange: (v: string | boolean) => void }) {
  const t = useT();
  if (q.type === "checkbox") return <div><Checkbox checked={value === true} onChange={(e) => onChange(e.target.checked)} required={q.required} label={q.label} /></div>;
  if (q.type === "select")
    return (
      <Field label={q.label} required={q.required}>
        <Select value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} required={q.required}>
          <option value="">{t("public.events.choose")}</option>
          {(q.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </Select>
      </Field>
    );
  return <Field label={q.label} required={q.required}><Input value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} required={q.required} maxLength={1000} /></Field>;
}
