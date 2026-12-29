"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarCheck, Loader2 } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import type { MessageKey } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Banner, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import type { PublicInfo } from "@/lib/restaurant/public";
import { cn } from "@/lib/utils";

const ERRORS: Partial<Record<string, MessageKey>> = {
  slot_taken: "public.dine.slotTaken",
  slot_full: "public.dine.slotFull",
  invalid_time: "public.dine.slotTaken",
  no_table: "public.dine.slotTaken",
  party_size: "public.dine.partySize",
  too_many_reservations: "public.dine.tooMany",
};

interface Done {
  status: string;
  starts_at: string;
  party: number;
  pay_url: string | null;
  manage_url: string | null;
}

/** Party, day, time, details. The server decides the table, the deposit and whether the time is still free. */
export function BookingForm({ org, info, today, lastDay }: { org: string; info: PublicInfo; today: string; lastDay: string }) {
  const t = useT();
  const f = useFormat();
  const locale = useLocale();
  const [party, setParty] = useState(Math.min(Math.max(2, info.min_party), info.max_party));
  const [date, setDate] = useState(today);
  const [slots, setSlots] = useState<string[] | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", email: "", phone: "", note: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const uuid = useRef<string | null>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const deposit = info.deposits[String(party)] ?? 0;

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setSlots(null);
      setTime(null);
      try {
        const res = await fetch(`/api/dine/${encodeURIComponent(org)}/slots?date=${date}&party=${party}`, { cache: "no-store", signal });
        if (!res.ok) throw new Error(String(res.status));
        setSlots(((await res.json()) as { slots: string[] }).slots);
        setError(null);
      } catch {
        if (signal?.aborted) return;
        setSlots([]);
        setError(t("public.dine.loadFailed"));
      }
    },
    [org, date, party, t]
  );
  useEffect(() => {
    const c = new AbortController();
    void load(c.signal);
    return () => c.abort();
  }, [load]);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!time || busy) return;
    setBusy(true);
    setError(null);
    uuid.current ??= crypto.randomUUID();
    try {
      const res = await fetch(`/api/dine/${encodeURIComponent(org)}/reservations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.name.trim(), email: form.email.trim(), party, starts_at: time, client_uuid: uuid.current, ...(form.phone.trim() ? { phone: form.phone.trim() } : {}), ...(form.note.trim() ? { note: form.note.trim() } : {}) }),
      });
      const body = (await res.json().catch(() => null)) as (Done & { error?: string }) | null;
      if (!res.ok || !body) {
        // A refused request wrote nothing: the next try is a new one.
        if (res.status < 500) uuid.current = null;
        if (body?.error && ["slot_taken", "slot_full", "invalid_time", "no_table"].includes(body.error)) void load();
        throw new LocalizedError(publicErrorText(t, locale, res.status, body, ERRORS, "public.dine.failed"));
      }
      setDone(body);
    } catch (err) {
      setError(localizedMessage(err, t("public.dine.failed")));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    const held = done.status === "pending_deposit";
    return (
      <section className="mt-6 rounded-lg border border-border bg-card p-6 text-center">
        <CalendarCheck className="mx-auto h-8 w-8 text-emerald-600" aria-hidden />
        <h2 ref={doneRef} tabIndex={-1} className="mt-3 text-lg font-semibold outline-none">{t(held ? "public.dine.holdTitle" : "public.dine.bookedTitle")}</h2>
        <p className="mt-2 text-sm text-muted-foreground">{held ? t("public.dine.holdText", { minutes: info.hold_min }) : t("public.dine.bookedText", { when: f.date(done.starts_at, { timeZone: info.timezone, dateStyle: "full", timeStyle: "short" }), party: done.party })}</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {held && done.pay_url && (
            <Button asChild touch><a href={done.pay_url}>{t("public.dine.payDeposit")}</a></Button>
          )}
          {done.manage_url && (
            <Button asChild variant="outline" touch><a href={done.manage_url}>{t("public.dine.manage")}</a></Button>
          )}
        </div>
      </section>
    );
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="mt-6 space-y-6">
      {error && <Banner tone="error">{error}</Banner>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("public.dine.guests")}>
          <Select value={String(party)} onChange={(e) => setParty(Number(e.target.value))} className="h-11">
            {Array.from({ length: info.max_party - info.min_party + 1 }, (_, i) => info.min_party + i).map((n) => <option key={n} value={n}>{f.number(n)}</option>)}
          </Select>
        </Field>
        <Field label={t("public.dine.date")}>
          <Input type="date" value={date} min={today} max={lastDay} required onChange={(e) => e.target.value && setDate(e.target.value)} className="h-11" />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-2 text-xs font-medium">{t("public.dine.time")}</legend>
        {slots === null ? (
          <Loading label={t("public.dine.loading")} />
        ) : slots.length === 0 ? (
          <p role="status" className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">{t("public.dine.noTimes")}</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {slots.map((s) => (
              <label key={s} className={cn("flex min-h-11 cursor-pointer items-center justify-center rounded-lg border text-sm tabular-nums focus-within:ring-2 focus-within:ring-ring", time === s ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary")}>
                <input type="radio" name="time" value={s} checked={time === s} onChange={() => setTime(s)} className="sr-only" />
                {f.time(s, { timeZone: info.timezone })}
              </label>
            ))}
          </div>
        )}
      </fieldset>
      {time && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("public.dine.name")} required><Input required maxLength={120} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="h-11" /></Field>
            <Field label={t("public.dine.email")} required><Input required type="email" maxLength={200} autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="h-11" /></Field>
            <Field label={t("public.dine.phone")}><Input type="tel" maxLength={40} autoComplete="tel" dir="ltr" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="h-11" /></Field>
          </div>
          <Field label={t("public.dine.note")} hint={t("public.dine.noteHint")}><Textarea rows={2} maxLength={400} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
          {deposit > 0 && <p className="rounded-lg bg-secondary/60 p-3 text-sm">{t("public.dine.depositNotice", { amount: f.money(deposit, info.currency), hours: info.cancel_hours })}</p>}
          <Button type="submit" touch disabled={busy} className="w-full sm:w-auto">
            {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.dine.reserve")}
          </Button>
        </div>
      )}
    </form>
  );
}
