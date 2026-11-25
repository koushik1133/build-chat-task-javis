"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Minus, Plus, Ticket, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { fmtMoney } from "@/lib/money/format";
import type { PublicEvent, PublicTicketType } from "@/lib/ticketing/public";
import type { Question } from "@/lib/ticketing/pure";

type HoldResp = { hold_token: string; expires_at: string; seats: number; currency: string; subtotal_minor: number; lines: Array<{ ticket_type_id: string; name: string; qty: number; unit_minor: number }> };
type Seat = { name: string; email: string; answers: Record<string, string | boolean> };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = (await res.json().catch(() => null)) as (T & { detail?: unknown; error?: string }) | null;
  if (!res.ok) {
    const d = data?.detail;
    throw new Error(typeof d === "string" ? d : data?.error === "rate_limited" ? "Too many attempts — wait a minute and try again." : `Something went wrong (${res.status})`);
  }
  return data as T;
}

const STATE_LABEL: Record<PublicTicketType["state"], string> = { on_sale: "", not_started: "Sales open soon", ended: "Sales ended", sold_out: "Sold out", upcoming_tier: "Next release", inactive: "Unavailable" };

function useCountdown(until: string | null): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!until) return;
    const tick = () => setLeft(Math.max(0, Math.floor((new Date(until).getTime() - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [until]);
  return left;
}

export function TicketSelector({ org, slug, initial }: { org: string; slug: string; initial: PublicEvent }) {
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
    const r = await call<{ event: PublicEvent; code_accepted: boolean | null }>(`${base}${q}`);
    setEvent(r.event);
    return r.code_accepted;
  }, [base]);

  // Live availability while choosing (paused once seats are held).
  useEffect(() => {
    if (hold) return;
    const id = window.setInterval(() => void refresh(code.trim() || undefined).catch(() => undefined), 20_000);
    return () => window.clearInterval(id);
  }, [hold, refresh, code]);

  useEffect(() => {
    if (hold && left === 0) {
      setHold(null);
      setError("Your reservation expired and the seats were released. Choose again to continue.");
      void refresh(code.trim() || undefined).catch(() => undefined);
    }
  }, [hold, left, refresh, code]);

  const chosen = useMemo(() => event.ticket_types.filter((t) => (qty[t.id] ?? 0) > 0), [event.ticket_types, qty]);
  const unit = (t: PublicTicketType) => (t.pricing === "pwyw" ? Math.round((Number(amount[t.id] ?? (t.price_minor / 100).toFixed(2)) || 0) * 100) : t.price_minor);
  const total = chosen.reduce((s, t) => s + unit(t) * (qty[t.id] ?? 0), 0);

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
      setNotice(ok ? "Access code applied." : null);
      if (!ok) setError("That access code is not valid.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not check the code");
    }
  }

  async function reserve() {
    setBusy(true);
    setError(null);
    try {
      const r = await call<HoldResp>(`${base}/hold`, {
        method: "POST",
        body: JSON.stringify({ lines: chosen.map((t) => ({ ticket_type_id: t.id, qty: qty[t.id], ...(t.pricing === "pwyw" ? { amount_minor: unit(t) } : {}) })), ...(code.trim() ? { access_code: code.trim() } : {}) }),
      });
      setHold(r);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reserve tickets");
      void refresh(code.trim() || undefined).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function release() {
    if (!hold) return;
    const token = hold.hold_token;
    setHold(null);
    await call(`${base}/hold`, { method: "DELETE", body: JSON.stringify({ hold_token: token }) }).catch(() => undefined);
    void refresh(code.trim() || undefined).catch(() => undefined);
  }

  if (hold) return <CheckoutForm base={base} hold={hold} left={left} questions={event.questions} refundPolicy={event.refund_policy} onCancel={() => void release()} onError={setError} error={error} />;

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <h2 className="flex items-center gap-2 font-semibold"><Ticket className="h-4 w-4" aria-hidden /> Tickets</h2>
      {error && <Banner tone="error" className="mt-3" onDismiss={() => setError(null)}>{error}</Banner>}
      {notice && <Banner tone="success" className="mt-3" onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {event.sold_out && <p role="status" className="mt-3 rounded-md bg-secondary px-3 py-2 text-sm font-medium">Sold out</p>}
      <ul className="mt-3 divide-y divide-border">
        {event.ticket_types.map((t) => {
          const n = qty[t.id] ?? 0;
          return (
            <li key={t.id} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">{t.name}</p>
                  <p className="text-sm tabular-nums">{t.pricing === "pwyw" ? `Pay what you want${t.min_price_minor ? ` (min ${fmtMoney(t.min_price_minor, t.currency)})` : ""}` : t.price_minor === 0 ? "Free" : fmtMoney(t.price_minor, t.currency)}</p>
                  {t.description && <p className="mt-0.5 text-xs text-muted-foreground">{t.description}</p>}
                  {t.state !== "on_sale" && <p className="mt-0.5 text-xs font-medium text-muted-foreground">{STATE_LABEL[t.state]}{t.state === "not_started" && t.sales_start ? ` · ${new Date(t.sales_start).toLocaleString()}` : ""}</p>}
                  {t.purchasable && t.remaining_hint !== null && <p className="mt-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">Only {t.remaining_hint} left</p>}
                  {t.purchasable && t.sales_end && <p className="mt-0.5 text-xs text-muted-foreground">Sales end {new Date(t.sales_end).toLocaleString()}</p>}
                </div>
                {t.purchasable && (
                  <div className="flex shrink-0 items-center gap-1" role="group" aria-label={`Quantity for ${t.name}`}>
                    <Button type="button" variant="outline" size="icon" touch aria-label={`One fewer ${t.name}`} disabled={n === 0} onClick={() => step(t, -1)}><Minus className="h-4 w-4" aria-hidden /></Button>
                    <span className="w-6 text-center tabular-nums" aria-live="polite">{n}</span>
                    <Button type="button" variant="outline" size="icon" touch aria-label={`One more ${t.name}`} disabled={n >= Math.min(t.max_per_order, t.remaining_hint ?? t.max_per_order)} onClick={() => step(t, 1)}><Plus className="h-4 w-4" aria-hidden /></Button>
                  </div>
                )}
              </div>
              {t.pricing === "pwyw" && n > 0 && (
                <Field label={`Amount per ticket (${t.currency})`} className="mt-2 max-w-[12rem]">
                  <Input inputMode="decimal" value={amount[t.id] ?? (t.price_minor / 100).toFixed(2)} onChange={(e) => setAmount((a) => ({ ...a, [t.id]: e.target.value }))} />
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
              <Field label="Access code" className="flex-1"><Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={60} autoComplete="off" /></Field>
              <Button type="submit" variant="outline" touch>Apply</Button>
            </form>
          ) : (
            <button type="button" className="text-sm underline underline-offset-2" onClick={() => setCodeOpen(true)}>Have an access code?</button>
          )}
        </div>
      )}
      <div className="mt-4 flex items-center justify-between border-t border-border pt-3">
        <p className="text-sm">Total <span className="font-semibold tabular-nums">{fmtMoney(total, event.currency)}</span></p>
        <Button touch disabled={busy || chosen.length === 0} onClick={() => void reserve()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Continue
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Seats are held for a few minutes while you check out.</p>
    </div>
  );
}

function CheckoutForm({ base, hold, left, questions, refundPolicy, onCancel, onError, error }: { base: string; hold: HoldResp; left: number; questions: Question[]; refundPolicy: string | null; onCancel: () => void; onError: (e: string | null) => void; error: string | null }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [promo, setPromo] = useState("");
  const [marketing, setMarketing] = useState(false);
  const [others, setOthers] = useState(false);
  const [seats, setSeats] = useState<Record<string, Seat[]>>(() => Object.fromEntries(hold.lines.map((l) => [l.ticket_type_id, Array.from({ length: l.qty }, () => ({ name: "", email: "", answers: {} }))])));
  const [busy, setBusy] = useState(false);
  const mm = String(Math.floor(left / 60));
  const ss = String(left % 60).padStart(2, "0");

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
      const r = await call<{ pay_url: string | null; tickets_url: string }>(`${base}/checkout`, {
        method: "POST",
        body: JSON.stringify({ hold_token: hold.hold_token, name: name.trim(), email: email.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}), attendees, ...(promo.trim() ? { voucher_codes: [promo.trim()] } : {}), consent: { marketing } }),
      });
      window.location.assign(r.pay_url ?? r.tickets_url);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Checkout failed");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Checkout</h2>
        <p className="inline-flex items-center gap-1 text-sm tabular-nums" aria-live="polite"><Timer className="h-4 w-4" aria-hidden /> <span className="sr-only">Seats held for</span>{mm}:{ss}</p>
      </div>
      {error && <Banner tone="error">{error}</Banner>}
      <ul className="text-sm">
        {hold.lines.map((l) => <li key={l.ticket_type_id} className="flex justify-between gap-2"><span>{l.qty} × {l.name}</span><span className="tabular-nums">{fmtMoney(l.qty * l.unit_minor, hold.currency)}</span></li>)}
      </ul>
      <Field label="Your name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoComplete="name" /></Field>
      <Field label="Email" required hint="Tickets are sent here."><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} autoComplete="email" /></Field>
      <Field label="Phone"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="tel" /></Field>
      {(hold.seats > 1 || questions.length > 0) && (
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">Ticket holders</legend>
          {hold.seats > 1 && <Checkbox checked={others} onChange={(e) => setOthers(e.target.checked)} label="Some tickets are for other people" />}
          {hold.lines.map((l) =>
            seats[l.ticket_type_id].map((s, i) => (
              <div key={`${l.ticket_type_id}-${i}`} className="space-y-2 rounded-md border border-border p-2">
                <p className="text-xs font-medium">{l.name} #{i + 1}</p>
                {others && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Field label="Name"><Input value={s.name} onChange={(e) => setSeat(l.ticket_type_id, i, { name: e.target.value })} maxLength={200} placeholder={name || "Same as buyer"} /></Field>
                    <Field label="Email"><Input type="email" value={s.email} onChange={(e) => setSeat(l.ticket_type_id, i, { email: e.target.value })} maxLength={320} placeholder={email || "Same as buyer"} /></Field>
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
      <Field label="Promo code"><Input value={promo} onChange={(e) => setPromo(e.target.value)} maxLength={40} autoComplete="off" /></Field>
      <Checkbox checked={marketing} onChange={(e) => setMarketing(e.target.checked)} label="Email me about future events (optional)" />
      {refundPolicy && <p className="text-xs text-muted-foreground">Refunds: {refundPolicy}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Button type="button" variant="ghost" touch onClick={onCancel}>Cancel</Button>
        <Button type="submit" touch disabled={busy || left === 0}>
          {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {hold.subtotal_minor > 0 ? `Pay ${fmtMoney(hold.subtotal_minor, hold.currency)}` : "Get tickets"}
        </Button>
      </div>
      {hold.subtotal_minor > 0 && <p className="text-xs text-muted-foreground">The final total, including tax and any promo code, is shown on the payment page.</p>}
    </form>
  );
}

function QuestionInput({ q, value, onChange }: { q: Question; value: string | boolean | undefined; onChange: (v: string | boolean) => void }) {
  if (q.type === "checkbox") return <Checkbox checked={value === true} onChange={(e) => onChange(e.target.checked)} required={q.required} label={q.label} />;
  if (q.type === "select")
    return (
      <Field label={q.label} required={q.required}>
        <Select value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} required={q.required}>
          <option value="">Choose…</option>
          {(q.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </Select>
      </Field>
    );
  return <Field label={q.label} required={q.required}><Input value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} required={q.required} maxLength={1000} /></Field>;
}
