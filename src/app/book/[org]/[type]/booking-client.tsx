"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { CalendarDays, Check, Clock, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFormat, useT, useTn } from "@/components/i18n/provider";
import { formatDate, formatTime } from "@/lib/i18n/format";
import type { MessageKey } from "@/lib/i18n";
import { priceWithTax, type PublicTax } from "@/lib/money/public-tax.shared";
import { visit } from "@/lib/i18n/locales/public/source/visit";
import { cn } from "@/lib/utils";
import { BookingCalendar, dayKey, formatDayKey } from "./booking-calendar";

interface Payload {
  org: { name: string; slug: string };
  type: { slug: string; name: string; description: string | null; durationMinutes: number; priceMinor: number | null; tax?: PublicTax | null; currency: string | null; maxDaysAhead: number; homeVisit?: boolean; deposit?: { amountMinor: number; currency: string } | null; card?: { maxMinor: number; currency: string } | null };
  timezone: string;
  slots: string[];
  byDay: Record<string, string[]>;
}

const DAY_MS = 86_400_000;

/** Error carrying an already-translated message. */
class ShownError extends Error {}

/** Render a translated template with one placeholder replaced by a node (`{when}` → <strong>…</strong>). */
function withNode(template: string, token: string, node: React.ReactNode): React.ReactNode {
  const marker = `{${token}}`;
  const at = template.indexOf(marker);
  if (at < 0) return template;
  return (
    <>
      {template.slice(0, at)}
      {node}
      {template.slice(at + marker.length)}
    </>
  );
}

export function BookingClient() {
  const params = useParams<{ org: string; type: string }>();
  const t = useT();
  const tn = useTn();
  const fmt = useFormat();
  const { tag } = fmt;
  // Visit-address labels: the translation when the catalog has it, else the English source.
  const tv = (key: keyof typeof visit): string => {
    const v = t(key as unknown as MessageKey);
    return v === key ? visit[key] : v;
  };

  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return { y: now.getFullYear(), m: now.getMonth() };
  });
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", email: "", phone: "", notes: "" });
  const [address, setAddress] = useState({ line1: "", line2: "", city: "", state: "", postal_code: "", country: "" });
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ startsAt: string; cancelPath: string; depositUrl?: string | null; cardUrl?: string | null } | null>(null);

  const monthPrefix = dayKey(month.y, month.m, 1).slice(0, 8);
  // First load only: when the current month has no openings left, move on to the next one.
  const firstLoad = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // The month in view, padded a day each side so slots near midnight in the calendar's timezone are included.
      const from = new Date(Math.max(Date.now(), Date.UTC(month.y, month.m, 1) - DAY_MS)).toISOString();
      const to = new Date(Date.UTC(month.y, month.m + 1, 1) + DAY_MS).toISOString();
      const res = await fetch(`/api/book/${params.org}/${params.type}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      if (res.status === 404) throw new ShownError(t("public.booking.notAvailable"));
      if (res.status === 429) throw new ShownError(t("public.common.tooManyRequests"));
      if (!res.ok) throw new ShownError(t("public.booking.loadFailed"));
      const json: Payload = await res.json();
      setData(json);
      const first = Object.keys(json.byDay).sort().find((k) => k.startsWith(monthPrefix) && json.byDay[k].length > 0) ?? null;
      setDay((d) => (d && d.startsWith(monthPrefix) && json.byDay[d]?.length ? d : first));
      if (firstLoad.current) {
        firstLoad.current = false;
        if (!first && Date.UTC(month.y, month.m + 1, 1) <= Date.now() + json.type.maxDaysAhead * DAY_MS) {
          const next = new Date(Date.UTC(month.y, month.m + 1, 1));
          setMonth({ y: next.getUTCFullYear(), m: next.getUTCMonth() });
        }
      }
    } catch (err) {
      setError(err instanceof ShownError ? err.message : t("public.booking.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [params.org, params.type, month.y, month.m, monthPrefix, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const openings = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [k, list] of Object.entries(data?.byDay ?? {})) if (k.startsWith(monthPrefix)) out[k] = list.length;
    return out;
  }, [data, monthPrefix]);
  const hasOpenings = Object.values(openings).some((n) => n > 0);

  const now = new Date();
  const canPrev = month.y > now.getFullYear() || (month.y === now.getFullYear() && month.m > now.getMonth());
  const horizon = Date.now() + (data?.type.maxDaysAhead ?? 365) * DAY_MS;
  const canNext = Date.UTC(month.y, month.m + 1, 1) <= horizon;

  function shiftMonth(delta: number) {
    setSlot(null);
    setDay(null);
    setMonth(({ y, m }) => {
      const d = new Date(Date.UTC(y, m + delta, 1));
      return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!slot) return;
    setSubmitting(true);
    setError(null);
    try {
      const language = typeof navigator !== "undefined" ? navigator.language : "";
      let res: Response;
      try {
        res = await fetch(`/api/book/${params.org}/${params.type}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...form, startsAt: slot, ...(data?.type.homeVisit ? { address } : {}), ...(language ? { language: language.slice(0, 35) } : {}) }),
        });
      } catch {
        throw new ShownError(t("public.common.networkError"));
      }
      const json = await res.json().catch(() => ({}));
      if (res.status === 409) {
        setSlot(null);
        await load();
        throw new ShownError(t("public.booking.slotTaken"));
      }
      if (res.status === 429) throw new ShownError(t("public.common.tooManyRequests"));
      if (res.status === 400 && (json?.error === "address_required" || json?.error === "address_invalid")) throw new ShownError(tv("public.booking.visit.invalid"));
      if (!res.ok || !json?.booking) throw new ShownError(t("public.booking.bookFailed"));
      setDone({ startsAt: json.booking.startsAt, cancelPath: json.cancelPath, depositUrl: json.depositUrl, cardUrl: json.cardUrl });
    } catch (err) {
      setError(err instanceof ShownError ? err.message : t("public.booking.bookFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  // Slots are shown in the booking calendar's timezone (from the API), in the visitor's locale.
  const tz = data?.timezone ?? "UTC";
  const time = (iso: string) => formatTime(iso, tag, { timeZone: tz });
  const dayLabel = (key: string) => formatDayKey(key, tag, { weekday: "long", month: "long", day: "numeric" });

  if (done) {
    return (
      <main className="mx-auto max-w-lg px-4 py-16">
        <div className="rounded-2xl border border-border bg-card p-8 text-center" role="status">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
            <Check className="h-6 w-6" aria-hidden />
          </div>
          <h1 className="text-xl font-semibold">{t("public.booking.bookedTitle")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {withNode(
              t("public.booking.bookedSummary", { type: data?.type.name ?? "", org: data?.org.name ?? "", timezone: tz }),
              "when",
              <span className="font-medium text-foreground">{formatDate(done.startsAt, tag, { dateStyle: "full", timeStyle: "short", timeZone: tz })}</span>
            )}
          </p>
          <p className="mt-4 break-words text-xs text-muted-foreground">{t("public.booking.confirmationSent", { email: form.email })}</p>
          {(done.depositUrl || done.cardUrl) && (
            <div className="mt-6 flex flex-col items-center gap-3">
              {done.depositUrl && <Button asChild touch><a href={done.depositUrl}>{t("public.booking.payDeposit")}</a></Button>}
              {done.cardUrl && <Button asChild touch variant={done.depositUrl ? "outline" : "default"}><a href={done.cardUrl}>{t("public.booking.addCard")}</a></Button>}
            </div>
          )}
          <a href={done.cancelPath} className="mt-6 inline-block text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
            {t("public.booking.cancelLink")}
          </a>
        </div>
      </main>
    );
  }

  const inputClass = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/30";

  const priced = priceWithTax(data?.type.priceMinor, data?.type.tax);
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:py-14">
      <header className="mb-8">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{data?.org.name ?? ""}</p>
        <h1 className="mt-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <CalendarDays className="h-6 w-6 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0">{data?.type.name ?? t("public.booking.defaultTitle")}</span>
        </h1>
        {data?.type.description && <p className="mt-2 text-sm text-muted-foreground">{data.type.description}</p>}
        {data && (
          <p className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" aria-hidden /> {tn("public.common.minutes", data.type.durationMinutes)}
            </span>
            {data.type.priceMinor != null && <span>{data.type.priceMinor === 0 ? t("public.events.free") : fmt.money(data.type.priceMinor, data.type.currency)}{priced ? ` (${t("public.common.withTax", { total: fmt.money(priced, data.type.currency) })})` : ""}</span>}
            <span>{t("public.booking.timesShownIn", { timezone: tz })}</span>
          </p>
        )}
      </header>

      {error && (
        <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-[1fr_1.2fr]">
        <section className="rounded-xl border border-border bg-card p-4" aria-labelledby="pick-day">
          <h2 id="pick-day" className="mb-3 text-sm font-medium">
            {t("public.booking.pickDay")}
          </h2>
          <BookingCalendar
            tag={tag}
            year={month.y}
            month={month.m}
            openings={openings}
            selected={day}
            loading={loading}
            canPrev={canPrev && !loading}
            canNext={canNext && !loading}
            onPrev={() => shiftMonth(-1)}
            onNext={() => shiftMonth(1)}
            onSelect={(k) => {
              setDay(k);
              setSlot(null);
            }}
          />
          {!loading && !hasOpenings && !error && <p className="mt-3 text-sm text-muted-foreground">{t("public.booking.noOpeningsMonth")}</p>}
        </section>

        <section className="rounded-xl border border-border bg-card p-4" aria-labelledby="pick-time">
          <h2 id="pick-time" className="text-sm font-medium">
            {day ? dayLabel(day) : t("public.booking.pickTime")}
          </h2>
          {loading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("common.loading")}
            </div>
          ) : !day ? (
            <p className="py-6 text-sm text-muted-foreground">{t("public.booking.pickDayFirst")}</p>
          ) : (
            <div role="group" aria-label={t("public.booking.timesLabel")} className="mt-3 grid max-h-64 grid-cols-3 gap-2 overflow-y-auto pe-1">
              {(data?.byDay[day] ?? []).map((iso) => (
                <button
                  type="button"
                  key={iso}
                  onClick={() => setSlot(iso)}
                  aria-pressed={slot === iso}
                  className={cn(
                    "rounded-md border px-2 py-1.5 text-sm tabular-nums transition-colors",
                    slot === iso ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary/60"
                  )}
                >
                  {time(iso)}
                </button>
              ))}
            </div>
          )}

          {slot && day && (
            <form onSubmit={submit} className="mt-5 space-y-3 border-t border-border pt-4">
              {data?.type.deposit && <p className="text-sm">{t("public.booking.depositNotice", { amount: fmt.money(data.type.deposit.amountMinor, data.type.deposit.currency) })}</p>}
              {data?.type.card && <p className="text-sm">{t("public.booking.cardNotice", { max: fmt.money(data.type.card.maxMinor, data.type.card.currency) })}</p>}
              <p className="text-xs text-muted-foreground">{t("public.booking.bookingAt", { day: dayLabel(day), time: time(slot) })}</p>
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder={t("public.booking.yourName")}
                aria-label={t("public.booking.yourName")}
                autoComplete="name"
                className={inputClass}
              />
              <input
                required
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder={t("common.email")}
                aria-label={t("common.email")}
                autoComplete="email"
                dir="ltr"
                className={cn(inputClass, "text-start")}
              />
              <input
                type="tel"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder={t("public.booking.phoneOptional")}
                aria-label={t("public.booking.phoneOptional")}
                autoComplete="tel"
                dir="ltr"
                className={cn(inputClass, "text-start")}
              />
              <textarea
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder={t("public.booking.notesOptional")}
                aria-label={t("public.booking.notesOptional")}
                rows={2}
                className={inputClass}
              />
              {data?.type.homeVisit && (
                <fieldset className="space-y-3 border-t border-border pt-3">
                  <legend className="mb-1 text-sm font-medium">{tv("public.booking.visit.heading")}</legend>
                  <input
                    required
                    value={address.line1}
                    onChange={(e) => setAddress({ ...address, line1: e.target.value })}
                    placeholder={tv("public.booking.visit.line1")}
                    aria-label={tv("public.booking.visit.line1")}
                    autoComplete="address-line1"
                    maxLength={200}
                    className={inputClass}
                  />
                  <input
                    value={address.line2}
                    onChange={(e) => setAddress({ ...address, line2: e.target.value })}
                    placeholder={tv("public.booking.visit.line2")}
                    aria-label={tv("public.booking.visit.line2")}
                    autoComplete="address-line2"
                    maxLength={200}
                    className={inputClass}
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      required
                      value={address.city}
                      onChange={(e) => setAddress({ ...address, city: e.target.value })}
                      placeholder={tv("public.booking.visit.city")}
                      aria-label={tv("public.booking.visit.city")}
                      autoComplete="address-level2"
                      maxLength={120}
                      className={inputClass}
                    />
                    <input
                      value={address.state}
                      onChange={(e) => setAddress({ ...address, state: e.target.value })}
                      placeholder={tv("public.booking.visit.state")}
                      aria-label={tv("public.booking.visit.state")}
                      autoComplete="address-level1"
                      maxLength={120}
                      className={inputClass}
                    />
                    <input
                      value={address.postal_code}
                      onChange={(e) => setAddress({ ...address, postal_code: e.target.value })}
                      placeholder={tv("public.booking.visit.postalCode")}
                      aria-label={tv("public.booking.visit.postalCode")}
                      autoComplete="postal-code"
                      maxLength={20}
                      dir="ltr"
                      className={cn(inputClass, "text-start")}
                    />
                    <input
                      value={address.country}
                      onChange={(e) => setAddress({ ...address, country: e.target.value })}
                      placeholder={tv("public.booking.visit.country")}
                      aria-label={tv("public.booking.visit.country")}
                      autoComplete="country-name"
                      maxLength={60}
                      className={inputClass}
                    />
                  </div>
                </fieldset>
              )}
              <Button type="submit" disabled={submitting} className="w-full">
                {submitting ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                {t("public.booking.confirmBooking")}
              </Button>
            </form>
          )}
        </section>
      </div>
    </main>
  );
}
