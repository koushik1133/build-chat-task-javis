"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, Check, Globe, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, SkeletonList } from "@/components/ui/feedback";
import { useT, useTn } from "@/components/i18n/provider";
import type { PortalBooking, PortalData } from "@/lib/portal";
import { EmptyNote, Section, useApiErrorText, usePortalFormat, useStatusLabel } from "./portal-ui";

interface SlotsResponse {
  timezone: string;
  durationMinutes: number;
  slots: string[];
}

class PortalApiError extends Error {}

/** Bookings: list, reschedule with slot picker, cancel with confirmation. */
export function BookingsTab({ data, token, onChanged }: { data: PortalData; token: string; onChanged: () => Promise<void> }) {
  const t = useT();
  const tn = useTn();
  const f = usePortalFormat();
  const statusLabel = useStatusLabel();
  const [resched, setResched] = useState<PortalBooking | null>(null);
  const [cancelTarget, setCancelTarget] = useState<PortalBooking | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const past = data.bookings.filter((b) => !data.upcomingBookings.some((u) => u.id === b.id));

  return (
    <div className="space-y-4">
      {notice && <div role="status"><Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner></div>}
      <Section
        icon={CalendarDays}
        title={t("public.portal.bookings.upcomingTitle")}
        id="bk-upcoming"
        aside={data.bookPath ? <Button asChild size="sm" variant="outline" touch><a href={data.bookPath}>{t("public.portal.bookATime")}</a></Button> : undefined}
      >
        {data.upcomingBookings.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            <EmptyNote text={t("public.portal.bookings.noUpcoming")} />
            {data.bookPath && <Button asChild size="sm" touch><a href={data.bookPath}>{t("public.portal.bookATime")}</a></Button>}
          </div>
        ) : (
          <ul className="divide-y divide-border/60">
            {data.upcomingBookings.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
                <div>
                  <div className="font-medium">{b.typeName ?? t("public.portal.appointment")}</div>
                  <div className="text-xs text-muted-foreground">{f.whenIn(b.startsAt, data.timezone)} ({data.timezone})</div>
                  {!b.canChange && <div className="mt-0.5 text-xs text-muted-foreground">{tn("public.portal.bookings.changesClosed", data.changeWindowHours)}</div>}
                </div>
                {b.canChange && (
                  <div className="flex gap-2">
                    {b.hasType && <Button size="sm" variant="outline" touch onClick={() => setResched(b)}>{t("public.portal.bookings.reschedule")}</Button>}
                    <Button size="sm" variant="outline" touch onClick={() => setCancelTarget(b)}>{t("public.portal.bookings.cancel")}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {past.length > 0 && (
        <Section icon={CalendarDays} title={t("public.portal.bookings.recentTitle")} id="bk-past">
          <ul className="divide-y divide-border/60">
            {past.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>{b.typeName ?? t("public.portal.appointment")} · {f.whenIn(b.startsAt, data.timezone)}</span>
                <span className="text-xs text-muted-foreground">{statusLabel(b.status)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {resched && (
        <RescheduleDialog
          booking={resched}
          token={token}
          windowHours={data.changeWindowHours}
          onClose={() => setResched(null)}
          onDone={async () => {
            setResched(null);
            setNotice({ tone: "success", text: t("public.portal.bookings.rescheduled") });
            await onChanged();
          }}
        />
      )}
      {cancelTarget && (
        <CancelDialog
          booking={cancelTarget}
          token={token}
          tz={data.timezone}
          windowHours={data.changeWindowHours}
          onClose={() => setCancelTarget(null)}
          onDone={async () => {
            setCancelTarget(null);
            setNotice({ tone: "success", text: t("public.portal.bookings.cancelled") });
            await onChanged();
          }}
        />
      )}
    </div>
  );
}

/** Localized message for a failed booking change. */
function useBookingError(windowHours: number) {
  const tn = useTn();
  const apiError = useApiErrorText();
  return useCallback(
    async (r: Response, fallback: string) => {
      const body = (await r.json().catch(() => ({}))) as { error?: string; message?: string };
      if (body.error === "outside_change_window") return tn("public.portal.bookings.outsideWindow", windowHours);
      return apiError(r.status, body, fallback);
    },
    [tn, apiError, windowHours]
  );
}

function RescheduleDialog({ booking, token, windowHours, onClose, onDone }: { booking: PortalBooking; token: string; windowHours: number; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useT();
  const f = usePortalFormat();
  const bookingError = useBookingError(windowHours);
  const [slots, setSlots] = useState<SlotsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setSlots(null);
    try {
      const from = new Date();
      const to = new Date(Date.now() + 14 * 86_400_000);
      const r = await fetch(`/api/p/portal/${token}/bookings?bookingId=${encodeURIComponent(booking.id)}&from=${from.toISOString()}&to=${to.toISOString()}`);
      if (!r.ok) throw new Error("load_failed");
      setSlots((await r.json()) as SlotsResponse);
    } catch {
      setError(t("public.portal.bookings.reschedule.loadFailed"));
    }
  }, [token, booking.id, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const days = useMemo(() => {
    const out = new Map<string, { label: string; short: string; morning: string[]; afternoon: string[] }>();
    if (!slots) return [] as Array<{ key: string; label: string; short: string; morning: string[]; afternoon: string[] }>;
    const tz = slots.timezone;
    // Grouping keys only (never shown): fixed locales give stable YYYY-MM-DD and 0–23 hours.
    const keyFmt = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: tz });
    const hourFmt = new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: tz });
    const long = new Intl.DateTimeFormat(f.tag, { weekday: "long", month: "long", day: "numeric", timeZone: tz });
    const short = new Intl.DateTimeFormat(f.tag, { weekday: "short", day: "numeric", month: "short", timeZone: tz });
    for (const s of slots.slots) {
      const d = new Date(s);
      const k = keyFmt.format(d);
      const cur = out.get(k) ?? { label: long.format(d), short: short.format(d), morning: [], afternoon: [] };
      (Number(hourFmt.format(d)) < 12 ? cur.morning : cur.afternoon).push(s);
      out.set(k, cur);
    }
    return [...out.entries()].map(([key, v]) => ({ key, ...v }));
  }, [slots, f.tag]);
  const [dayKey, setDayKey] = useState<string | null>(null);
  const activeDay = days.find((d) => d.key === dayKey) ?? days[0] ?? null;

  async function confirm() {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/p/portal/${token}/bookings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bookingId: booking.id, startsAt: picked }) });
      if (r.status === 409) {
        setPicked(null);
        setError(t("public.portal.bookings.reschedule.taken"));
        await load();
        return;
      }
      if (!r.ok) throw new PortalApiError(await bookingError(r, t("public.portal.bookings.reschedule.failed")));
      await onDone();
    } catch (e) {
      setError(e instanceof PortalApiError ? e.message : t("public.portal.bookings.reschedule.failed"));
    } finally {
      setBusy(false);
    }
  }

  const timeOf = (iso: string) => (slots ? f.time(iso, { timeZone: slots.timezone }) : "");

  return (
    <Dialog
      title={t("public.portal.bookings.reschedule.title")}
      description={booking.typeName ? t("public.portal.bookings.reschedule.description", { name: booking.typeName }) : t("public.portal.bookings.reschedule.descriptionGeneric")}
      onClose={onClose}
    >
      {error && <Banner tone="error">{error}</Banner>}
      {!slots ? (
        <SkeletonList count={3} itemClassName="h-10" label={t("public.portal.bookings.reschedule.loading")} />
      ) : days.length === 0 ? (
        <EmptyNote text={t("public.portal.bookings.reschedule.noTimes")} />
      ) : (
        <div className="space-y-4">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Globe className="h-3.5 w-3.5" aria-hidden /> {t("public.portal.timesShownIn", { timezone: slots.timezone })}</p>
          <div role="group" aria-label={t("public.portal.bookings.reschedule.chooseDay")} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-2">
            {days.map((d) => {
              const on = activeDay?.key === d.key;
              const has = picked !== null && [...d.morning, ...d.afternoon].includes(picked);
              return (
                <button
                  key={d.key}
                  type="button"
                  aria-pressed={on}
                  aria-label={d.label}
                  onClick={() => setDayKey(d.key)}
                  className={`relative min-h-11 shrink-0 touch-manipulation rounded-lg border px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${on ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary/60"}`}
                >
                  {d.short}
                  {has && <span className="absolute -end-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white" aria-hidden><Check className="h-3 w-3" /></span>}
                </button>
              );
            })}
          </div>
          {activeDay && (
            <div className="max-h-64 space-y-3 overflow-y-auto" role="group" aria-label={t("public.portal.bookings.reschedule.timesOn", { day: activeDay.label })}>
              {([["morning", t("public.portal.bookings.reschedule.morning"), activeDay.morning], ["afternoon", t("public.portal.bookings.reschedule.afternoon"), activeDay.afternoon]] as const).map(([id, title, list]) =>
                list.length === 0 ? null : (
                  <div key={id}>
                    <div className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</div>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                      {list.map((s) => {
                        const on = picked === s;
                        return (
                          <button
                            key={s}
                            type="button"
                            aria-pressed={on}
                            onClick={() => setPicked(s)}
                            className={`inline-flex min-h-11 touch-manipulation items-center justify-center gap-1 rounded-md border px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9 ${on ? "border-primary bg-primary font-semibold text-primary-foreground ring-2 ring-primary/40" : "border-border hover:bg-secondary/60"}`}
                          >
                            {on && <Check className="h-3.5 w-3.5" aria-hidden />}
                            {timeOf(s)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )
              )}
            </div>
          )}
          <p className="sr-only" role="status">{picked ? t("public.portal.bookings.reschedule.selected", { time: timeOf(picked) }) : ""}</p>
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>{t("public.portal.bookings.reschedule.keep")}</Button>
        <Button touch disabled={!picked || busy} onClick={() => void confirm()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {t("public.portal.bookings.reschedule.confirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function CancelDialog({ booking, token, tz, windowHours, onClose, onDone }: { booking: PortalBooking; token: string; tz: string; windowHours: number; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useT();
  const f = usePortalFormat();
  const bookingError = useBookingError(windowHours);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/p/portal/${token}/bookings/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bookingId: booking.id }) });
      if (!r.ok) throw new PortalApiError(await bookingError(r, t("public.portal.bookings.cancel.failed")));
      await onDone();
    } catch (e) {
      setError(e instanceof PortalApiError ? e.message : t("public.portal.bookings.cancel.failed"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("public.portal.bookings.cancel.title")} description={`${booking.typeName ?? t("public.portal.appointment")} · ${f.whenIn(booking.startsAt, tz)}`} onClose={onClose}>
      {error && <Banner tone="error">{error}</Banner>}
      <p className="text-sm text-muted-foreground">{t("public.portal.bookings.cancel.body")}</p>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>{t("public.portal.bookings.cancel.keep")}</Button>
        <Button variant="destructive" touch disabled={busy} onClick={() => void run()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {t("public.portal.bookings.cancel.confirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
