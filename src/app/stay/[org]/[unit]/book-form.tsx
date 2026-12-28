"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import { publicErrorText } from "@/components/i18n/public-error";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import type { MessageKey } from "@/lib/i18n";
import { addDays, addMonths, isYmd, nightsOf } from "@/lib/property/pure.shared";
import { cn } from "@/lib/utils";

interface Quote { nights: number; nights_minor: number; discount_minor: number; cleaning_minor: number; tax_minor: number; levy_minor: number; total_minor: number; currency: string }

const ERRORS: Partial<Record<string, MessageKey>> = {
  not_found: "public.stay.notFoundText", unavailable: "public.stay.err.unavailable", dates_invalid: "public.stay.err.dates", min_nights: "public.stay.err.minNights", max_nights: "public.stay.err.maxNights", too_many_guests: "public.stay.err.tooMany", price_changed: "public.stay.err.price",
};

const monthName = (day: string, tag: string): string => new Intl.DateTimeFormat(tag, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

/** Month of nights: taken ones are struck through and cannot be picked. Text inputs stay the keyboard path. */
function MonthGrid({ month, taken, today, checkIn, checkOut, onPick }: { month: string; taken: ReadonlySet<string>; today: string; checkIn: string; checkOut: string; onPick: (d: string) => void }) {
  const t = useT();
  const { date, tag } = useFormat();
  const weekday = new Intl.DateTimeFormat(tag, { weekday: "narrow", timeZone: "UTC" });
  const days = nightsOf(month, addMonths(month, 1));
  const lead = (new Date(`${month}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = "2026-01-05";
  return (
    <div className="grid grid-cols-7 gap-1 text-center text-sm" role="group" aria-label={monthName(month, tag)}>
      {Array.from({ length: 7 }, (_, i) => <span key={i} aria-hidden className="text-xs text-muted-foreground">{weekday.format(new Date(`${addDays(monday, i)}T00:00:00Z`))}</span>)}
      {Array.from({ length: lead }, (_, i) => <span key={`e${i}`} aria-hidden />)}
      {days.map((d) => {
        const off = d < today || taken.has(d);
        const inside = checkIn !== "" && checkOut !== "" && checkIn <= d && d < checkOut;
        return (
          <button
            key={d}
            type="button"
            // A taken night can still be a departure day.
            disabled={d < today || (taken.has(d) && !(checkIn !== "" && checkOut === "" && d > checkIn))}
            aria-pressed={d === checkIn || inside}
            aria-label={`${date(`${d}T00:00:00Z`, { dateStyle: "full", timeZone: "UTC" })}, ${t(off ? "public.stay.taken" : "public.stay.free")}`}
            onClick={() => onPick(d)}
            className={cn("min-h-10 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", off ? "text-muted-foreground line-through opacity-60" : "hover:bg-secondary", (inside || d === checkIn) && "bg-primary text-primary-foreground hover:bg-primary")}
          >
            {Number(d.slice(8))}
          </button>
        );
      })}
    </div>
  );
}

export function BookForm({ org, unit, today, maxGuests, minNights, policy, initial }: { org: string; unit: string; today: string; maxGuests: number; minNights: number; policy: string; initial: { from: string; to: string; taken: string[] } }) {
  const t = useT();
  const locale = useLocale();
  const { money, tag } = useFormat();
  const api = `/api/property/public/${encodeURIComponent(org)}/${encodeURIComponent(unit)}`;
  const firstMonth = `${today.slice(0, 8)}01`;
  const [month, setMonth] = useState(firstMonth);
  const [taken, setTaken] = useState<ReadonlySet<string>>(() => new Set(initial.taken));
  const [until, setUntil] = useState(initial.to);
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [guests, setGuests] = useState("2");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [available, setAvailable] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load more of the calendar as the guest pages forward.
  useEffect(() => {
    const end = addMonths(month, 1);
    if (end <= until) return;
    const ctrl = new AbortController();
    fetch(`${api}/availability?from=${until}&to=${addDays(end, 31)}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<{ to: string; taken: string[] }>) : null))
      .then((d) => {
        if (!d) return;
        setTaken((prev) => new Set([...prev, ...d.taken]));
        setUntil(d.to);
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [api, month, until]);

  const price = useCallback(async (signal?: AbortSignal) => {
    if (!isYmd(checkIn) || !isYmd(checkOut)) {
      setQuote(null);
      return;
    }
    try {
      const res = await fetch(`${api}/availability?check_in=${checkIn}&check_out=${checkOut}&guests=${encodeURIComponent(guests)}`, { signal });
      const body = (await res.json().catch(() => null)) as { quote?: Quote; available?: boolean; error?: string } | null;
      if (!res.ok || !body?.quote) {
        setQuote(null);
        setError(publicErrorText(t, locale, res.status, body, ERRORS, "public.stay.err.failed"));
        return;
      }
      setQuote(body.quote);
      setAvailable(body.available !== false);
      setError(body.available === false ? t("public.stay.err.unavailable") : null);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError(t("public.stay.err.failed"));
    }
  }, [api, checkIn, checkOut, guests, t, locale]);
  useEffect(() => {
    const ctrl = new AbortController();
    void price(ctrl.signal);
    return () => ctrl.abort();
  }, [price]);

  function pick(d: string) {
    if (!checkIn || checkOut || d <= checkIn) {
      setCheckIn(d);
      setCheckOut("");
    } else setCheckOut(d);
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!quote) return;
    setBusy(true);
    setError(null);
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    try {
      const res = await fetch(`${api}/book`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ check_in: checkIn, check_out: checkOut, guests: Math.trunc(Number(guests)), name: text("name") ?? "", email: text("email") ?? "", phone: text("phone"), notes: text("notes"), expected_total_minor: quote.total_minor, accept_terms: true }) });
      const body = (await res.json().catch(() => null)) as { pay_url?: string | null; booking_path?: string; error?: string } | null;
      if (!res.ok || !body?.booking_path) {
        if (body?.error === "price_changed" || body?.error === "unavailable") await price();
        setError(publicErrorText(t, locale, res.status, body, ERRORS, "public.stay.err.failed"));
        return;
      }
      window.location.href = body.pay_url ?? body.booking_path;
    } catch {
      setError(t("public.stay.err.failed"));
    } finally {
      setBusy(false);
    }
  }

  const rows: Array<[string, number]> = quote ? ([[t("public.stay.line.nights", { n: quote.nights }), quote.nights_minor], [t("public.stay.line.discount"), -quote.discount_minor], [t("public.stay.line.cleaning"), quote.cleaning_minor], [t("public.stay.line.tax"), quote.tax_minor], [t("public.stay.line.levy"), quote.levy_minor]] as Array<[string, number]>).filter(([, v]) => v !== 0) : [];
  return (
    <section aria-labelledby="book-h" className="h-fit space-y-4 rounded-xl border border-border bg-card p-5">
      <h2 id="book-h" className="font-semibold">{t("public.stay.bookTitle")}</h2>
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="icon" touch aria-label={t("public.stay.earlier")} disabled={month <= firstMonth} onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden /></Button>
          <span className="text-sm font-medium" aria-live="polite">{monthName(month, tag)}</span>
          <Button type="button" variant="ghost" size="icon" touch aria-label={t("public.stay.later")} onClick={() => setMonth(addMonths(month, 1))}><ChevronRight className="h-4 w-4 rtl:-scale-x-100" aria-hidden /></Button>
        </div>
        <MonthGrid month={month} taken={taken} today={today} checkIn={checkIn} checkOut={checkOut} onPick={pick} />
      </div>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("public.stay.arrival")} required><Input type="date" required min={today} value={checkIn} onChange={(e) => setCheckIn(e.target.value)} /></Field>
          <Field label={t("public.stay.departure")} required><Input type="date" required min={checkIn ? addDays(checkIn, minNights) : today} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></Field>
        </div>
        <Field label={t("public.stay.guests")} required><Input type="number" required min={1} max={maxGuests} inputMode="numeric" value={guests} onChange={(e) => setGuests(e.target.value)} /></Field>
        {quote && (
          <dl className="space-y-1 rounded-md bg-secondary/40 p-3 text-sm" aria-live="polite">
            {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-2"><dt>{k}</dt><dd className="tabular-nums">{money(v, quote.currency)}</dd></div>)}
            <div className="flex justify-between gap-2 border-t border-border pt-1 font-semibold"><dt>{t("public.stay.line.total")}</dt><dd className="tabular-nums">{money(quote.total_minor, quote.currency)}</dd></div>
          </dl>
        )}
        <Field label={t("public.home.name")} required><Input name="name" required maxLength={200} autoComplete="name" dir="auto" /></Field>
        <Field label={t("public.home.email")} required><Input name="email" type="email" required maxLength={320} autoComplete="email" dir="ltr" /></Field>
        <Field label={t("public.home.phone")}><Input name="phone" type="tel" maxLength={40} autoComplete="tel" dir="ltr" /></Field>
        <Field label={t("public.stay.notes")}><Textarea name="notes" rows={2} maxLength={2000} dir="auto" /></Field>
        <p className="text-xs text-muted-foreground">{policy}</p>
        <Checkbox required label={t("public.stay.terms")} />
        {error && <Banner tone="error" onDismiss={() => setError(null)} className="mb-0">{error}</Banner>}
        <Button type="submit" touch className="w-full" disabled={busy || !quote || !available}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}{t("public.stay.reserve")}</Button>
        <p className="text-xs text-muted-foreground">{t("public.stay.holdNote")}</p>
      </form>
    </section>
  );
}
