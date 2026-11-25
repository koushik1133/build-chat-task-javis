"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, CalendarDays, CalendarOff, Check, CheckCircle2, Circle, Clock, LifeBuoy, ListTodo, Loader2, MessageSquarePlus, Phone, RefreshCw } from "lucide-react";
import type { CrewDay } from "@/lib/crew";
import type { MessageKey } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { useFormat, useT, useTn } from "@/components/i18n/provider";
import { CREW_CODES, ClockPanel, type PanelResult } from "@/components/timeclock/clock-panel";
import { cn } from "@/lib/utils";

type Notice = { tone: "ok" | "error"; text: string };
type T = ReturnType<typeof useT>;

/** Machine value for a date field's `min` attribute, not shown to the user. */
const todayYmd = () => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/** English CrewActionError messages from /api/m → catalog keys. */
const SERVER_ERRORS: Record<string, MessageKey> = {
  "Task not found.": "public.crew.errTaskNotFound",
  "Booking not found.": "public.crew.errBookingNotFound",
  "Note is empty.": "public.crew.errNoteEmpty",
  "This link is not tied to a staff profile.": "public.crew.errNotStaffLink",
  "Leave dates must be real calendar dates (YYYY-MM-DD).": "public.crew.errLeaveDates",
  "Leave must end on or after it starts.": "public.crew.errLeaveOrder",
  "Leave cannot start more than two years ahead.": "public.crew.errLeaveTooFar",
  "Leave cannot end more than a year in the past.": "public.crew.errLeaveTooOld",
  "Unknown leave kind.": "public.crew.errLeaveKind",
  "Too many leave requests from this link today.": "public.crew.errLeaveTooMany",
  "Time tracking is not enabled for this workspace.": "public.crew.errTimeTrackingOff",
  "Time tracking is not available right now.": "public.crew.errTimeTrackingUnavailable",
  "Already clocked in.": "public.crew.errAlreadyClockedIn",
  "Not clocked in.": "public.crew.errNotClockedIn",
  not_found: "public.crew.linkInvalid",
  rate_limited: "public.common.tooManyRequests",
  internal_error: "public.crew.actionFailed",
};

function serverError(t: T, error: string | undefined, status: number): string {
  if (error) {
    const key = SERVER_ERRORS[error];
    if (key) return t(key);
    const tooLong = /^Leave requests are limited to (\d+) days\.$/.exec(error);
    if (tooLong) return t("public.crew.errLeaveTooLong", { count: Number(tooLong[1]) });
  }
  if (status === 429) return t("public.common.tooManyRequests");
  // Unmapped 4xx text (e.g. a workforce validation message) is still more useful than a generic line.
  if (error && status >= 400 && status < 500 && /\s/.test(error)) return error;
  return t("public.crew.actionFailed");
}

const BOOKING_STATUS: Record<string, MessageKey> = {
  completed: "public.crew.bookingStatusCompleted",
  cancelled: "public.crew.bookingStatusCancelled",
  no_show: "public.crew.bookingStatusNoShow",
  pending: "public.crew.bookingStatusPending",
};

function Skeleton() {
  const t = useT();
  return (
    <div className="space-y-3" role="status" aria-live="polite" aria-label={t("public.crew.loadingDay")}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-16 animate-pulse rounded-xl bg-secondary motion-reduce:animate-none" />
      ))}
      <span className="sr-only">{t("public.crew.loading")}</span>
    </div>
  );
}

export function CrewApp({ token }: { token: string }) {
  const t = useT();
  const tn = useTn();
  const fmt = useFormat();
  const [day, setDay] = useState<CrewDay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [clockPin, setClockPin] = useState("");
  const [note, setNote] = useState("");
  const [noteBooking, setNoteBooking] = useState<string>("");
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [leave, setLeave] = useState({ kind: "vacation", starts_on: "", ends_on: "", note: "" });
  const tz = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";

  // Times stay in the crew day's own timezone (the device's, else the workspace calendar's).
  const time = (iso: string, zone: string) => fmt.time(iso, { timeZone: zone });
  const range = (start: string, end: string, zone: string) => t("public.crew.timeRange", { start: time(start, zone), end: time(end, zone) });
  const shortDay = (iso: string, zone: string) => {
    try {
      return new Intl.DateTimeFormat(fmt.tag, { weekday: "short", month: "short", day: "numeric", timeZone: zone }).format(new Date(iso));
    } catch {
      return fmt.date(iso, { timeZone: zone });
    }
  };
  const longDate = (ymd: string) => {
    try {
      return new Intl.DateTimeFormat(fmt.tag, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${ymd}T00:00:00Z`));
    } catch {
      return fmt.date(`${ymd}T00:00:00Z`, { dateStyle: "full", timeZone: "UTC" });
    }
  };
  const list = (items: string[]) => {
    try {
      return new Intl.ListFormat(fmt.tag, { style: "long", type: "unit" }).format(items);
    } catch {
      return items.join(", ");
    }
  };

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/m/${encodeURIComponent(token)}?tz=${encodeURIComponent(tz)}`, { cache: "no-store" });
      if (res.status === 404) throw new Error(t("public.crew.linkInvalid"));
      if (res.status === 429) throw new Error(t("public.common.tooManyRequests"));
      if (!res.ok) throw new Error(t("public.crew.loadFailed"));
      setDay((await res.json()) as CrewDay);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t("public.crew.loadFailed"));
    }
  }, [token, tz, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(key: string, body: Record<string, unknown>, okText: string) {
    setBusy(key);
    setNotice(null);
    try {
      const res = await fetch(`/api/m/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(serverError(t, data?.error, res.status));
      setNotice({ tone: "ok", text: okText });
      await load();
      return true;
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error && err.message ? err.message : t("public.crew.actionFailed") });
      return false;
    } finally {
      setBusy(null);
    }
  }

  /** Clock requests answer with a code so the panel shows its own translated message. */
  async function clock(body: Record<string, unknown>): Promise<PanelResult> {
    const res = await fetch(`/api/m/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, ...(clockPin && body.action !== "withdraw_location_consent" ? { pin: clockPin } : {}) }) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { error?: string; code?: string } | null;
    if (!res?.ok) return { ok: false, code: data?.code ?? (data?.error ? CREW_CODES[data.error] ?? (res?.status === 400 ? "bad_request" : undefined) : undefined) };
    setClockPin("");
    await load();
    return { ok: true };
  }

  async function submitNote(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim()) {
      noteRef.current?.focus();
      return;
    }
    const ok = await act("note", { action: "add_note", note: note.trim(), bookingId: noteBooking || null }, t("public.crew.noteSent"));
    if (ok) {
      setNote("");
      setNoteBooking("");
    }
  }

  async function submitLeave(e: React.FormEvent) {
    e.preventDefault();
    if (!leave.starts_on || !leave.ends_on) return;
    const ok = await act("leave", { action: "request_leave", kind: leave.kind, starts_on: leave.starts_on, ends_on: leave.ends_on, note: leave.note.trim() || null }, t("public.crew.leaveRequested"));
    if (ok) setLeave({ kind: "vacation", starts_on: "", ends_on: "", note: "" });
  }

  if (error) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-4 py-16 text-center">
        <AlertTriangle className="mb-3 h-8 w-8 text-muted-foreground" aria-hidden />
        <h1 className="text-lg font-semibold">{t("public.crew.linkUnavailable")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{error}</p>
        <button type="button" onClick={() => void load()} className="mt-6 inline-flex h-12 items-center gap-2 rounded-xl border border-border px-5 text-sm font-medium hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <RefreshCw className="h-4 w-4" aria-hidden /> {t("public.common.tryAgain")}
        </button>
        <LanguageSwitcher className="mt-8" />
      </div>
    );
  }

  const openTasks = day?.tasks.filter((x) => !x.done) ?? [];
  const doneTasks = day?.tasks.filter((x) => x.done) ?? [];
  const clockedIn = Boolean(day?.clockedInAt);

  return (
    <div className="mx-auto w-full max-w-md px-4 pb-24 pt-5 sm:max-w-lg">
      <header className="mb-5">
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">{day?.workspace ?? t("public.crew.modeLabel")}</p>
          <LanguageSwitcher className="shrink-0" />
        </div>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{day ? longDate(day.date) : t("public.crew.today")}</h1>
        {day && (
          <p className="mt-1 text-sm text-muted-foreground">
            {t("public.crew.summary", {
              name: day.label,
              items: list([
                tn("public.crew.openTasks", openTasks.length),
                tn("public.crew.bookingCount", day.bookings.length),
                ...(day.openTickets !== null ? [tn("public.crew.openTickets", day.openTickets)] : []),
              ]),
            })}
          </p>
        )}
      </header>

      {notice && (
        <div role={notice.tone === "error" ? "alert" : "status"} aria-live="polite" className={cn("mb-4 flex items-start gap-2 rounded-xl px-4 py-3 text-sm", notice.tone === "ok" ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300")}>
          {notice.tone === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
          <span>{notice.text}</span>
        </div>
      )}

      {!day ? (
        <Skeleton />
      ) : (
        <div className="space-y-6">
          {day.timeTracking && (
            <section aria-labelledby="clock-heading" className="rounded-2xl border border-border bg-card p-4">
              <h2 id="clock-heading" className="flex items-center gap-2 text-sm font-semibold">
                <Clock className="h-4 w-4 text-primary" aria-hidden /> {t("public.crew.clockHeading")}
              </h2>
              {day.clock ? (
                <div className="mt-2 space-y-3">
                  {day.clock.policy.pin_required && (
                    <label className="block text-sm">
                      <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.clock.enterPin")}</span>
                      <input type="password" dir="ltr" inputMode="numeric" autoComplete="off" value={clockPin} onChange={(e) => setClockPin(e.target.value.replace(/\D/g, "").slice(0, 6))} className="h-12 w-full rounded-lg border border-border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                    </label>
                  )}
                  <ClockPanel
                    state={day.clock.state}
                    policy={day.clock.policy}
                    timezone={day.timezone}
                    act={(action, extra) => clock({ action, ...(action === "clock_in" || action === "clock_out" ? extra : {}) })}
                    sendFix={(fix) => clock({ action: "request_fix", fix })}
                    withdraw={() => clock({ action: "withdraw_location_consent" })}
                  />
                </div>
              ) : (
              <>
              <p className="mt-1 text-sm text-muted-foreground">
                {clockedIn ? t("public.crew.clockedInSince", { time: time(day.clockedInAt as string, day.timezone) }) : t("public.crew.notClockedIn")}
              </p>
              <button
                type="button"
                disabled={busy === "clock"}
                onClick={() => void act("clock", { action: clockedIn ? "clock_out" : "clock_in" }, clockedIn ? t("public.crew.clockedOutNotice") : t("public.crew.clockedInNotice"))}
                className={cn(
                  "mt-3 flex h-14 w-full items-center justify-center gap-2 rounded-xl text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                  clockedIn ? "border border-border bg-background" : "bg-primary text-primary-foreground"
                )}
              >
                {busy === "clock" ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Clock className="h-5 w-5" aria-hidden />}
                {clockedIn ? t("public.crew.clockOut") : t("public.crew.clockIn")}
              </button>
              </>
              )}
            </section>
          )}

          {day.staff && (
            <section aria-labelledby="shifts-heading">
              <h2 id="shifts-heading" className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <CalendarClock className="h-4 w-4 text-primary" aria-hidden /> {tn("public.crew.shiftsHeading", 14)}
              </h2>
              {day.upcomingShifts.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{t("public.crew.noShifts")}</p>
              ) : (
                <ul className="space-y-2">
                  {day.upcomingShifts.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold"><time dateTime={s.starts_at}>{shortDay(s.starts_at, day.timezone)}</time></p>
                        <p className="text-sm text-muted-foreground">
                          {range(s.starts_at, s.ends_at, day.timezone)}
                          {s.role_title ? <> · <bdi>{s.role_title}</bdi></> : null}
                          {s.location ? <> · <bdi>{s.location}</bdi></> : null}
                        </p>
                      </div>
                      {s.status === "swapped" && <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium">{t("public.crew.shiftSwapped")}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <section aria-labelledby="bookings-heading">
            <h2 id="bookings-heading" className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <CalendarDays className="h-4 w-4 text-primary" aria-hidden /> {t("public.crew.bookingsHeading")}
            </h2>
            {day.bookings.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{t("public.crew.noBookings")}</p>
            ) : (
              <ul className="space-y-2">
                {day.bookings.map((b) => (
                  <li key={b.id} className="rounded-xl border border-border bg-card p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-base font-semibold leading-tight"><bdi>{b.name}</bdi></p>
                        <p className="mt-0.5 text-sm text-muted-foreground">
                          {range(b.starts_at, b.ends_at, day.timezone)}
                          {b.status !== "confirmed" ? ` · ${BOOKING_STATUS[b.status] ? t(BOOKING_STATUS[b.status]) : b.status.replace("_", " ")}` : ""}
                        </p>
                      </div>
                      {b.phone && (
                        <a href={`tel:${b.phone.replace(/[^\d+]/g, "")}`} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={t("public.crew.callName", { name: b.name })}>
                          <Phone className="h-5 w-5" aria-hidden />
                        </a>
                      )}
                    </div>
                    {b.notes && <p dir="auto" className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{b.notes}</p>}
                    <button
                      type="button"
                      onClick={() => {
                        setNoteBooking(b.id);
                        noteRef.current?.focus();
                        noteRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
                      }}
                      className="mt-3 inline-flex h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <MessageSquarePlus className="h-4 w-4" aria-hidden /> {t("public.crew.addNote")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="tasks-heading">
            <h2 id="tasks-heading" className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <ListTodo className="h-4 w-4 text-primary" aria-hidden /> {t("public.crew.tasksHeading")}
            </h2>
            {day.tasks.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{t("public.crew.noTasks")}</p>
            ) : (
              <ul className="space-y-2">
                {[...openTasks, ...doneTasks].map((task) => (
                  <li key={task.id}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={task.done}
                      disabled={busy === task.id}
                      onClick={() => void act(task.id, { action: "complete_task", taskId: task.id, done: !task.done }, task.done ? t("public.crew.taskReopened") : t("public.crew.taskCompleted"))}
                      className={cn(
                        "flex min-h-14 w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                        task.done && "bg-secondary/60"
                      )}
                    >
                      <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2", task.done ? "border-emerald-600 bg-emerald-600 text-white" : "border-border")} aria-hidden>
                        {busy === task.id ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : task.done ? <Check className="h-4 w-4" /> : <Circle className="h-0 w-0" />}
                      </span>
                      <span dir="auto" className={cn("min-w-0 flex-1 break-words text-start text-base", task.done && "text-muted-foreground line-through")}>{task.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="note-heading" className="rounded-2xl border border-border bg-card p-4">
            <h2 id="note-heading" className="flex items-center gap-2 text-sm font-semibold">
              <MessageSquarePlus className="h-4 w-4 text-primary" aria-hidden /> {t("public.crew.noteHeading")}
            </h2>
            <form onSubmit={(e) => void submitNote(e)} className="mt-3 space-y-3">
              {day.bookings.length > 0 && (
                <label className="block text-sm">
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.crew.noteAbout")}</span>
                  <select value={noteBooking} onChange={(e) => setNoteBooking(e.target.value)} className="h-12 w-full rounded-lg border border-border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <option value="">{t("public.crew.noteGeneral")}</option>
                    {day.bookings.map((b) => (
                      <option key={b.id} value={b.id}>
                        {time(b.starts_at, day.timezone)} · {b.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block text-sm">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.crew.noteLabel")}</span>
                <textarea
                  ref={noteRef}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  dir="auto"
                  placeholder={t("public.crew.notePlaceholder")}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-base placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
              <button type="submit" disabled={busy === "note"} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
                {busy === "note" ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden /> : <MessageSquarePlus className="h-5 w-5" aria-hidden />} {t("public.crew.sendNote")}
              </button>
            </form>
          </section>

          {day.staff && (
            <section aria-labelledby="leave-heading" className="rounded-2xl border border-border bg-card p-4">
              <h2 id="leave-heading" className="flex items-center gap-2 text-sm font-semibold">
                <CalendarOff className="h-4 w-4 text-primary" aria-hidden /> {t("public.crew.leaveHeading")}
              </h2>
              {day.pendingLeave > 0 && <p className="mt-1 text-sm text-muted-foreground">{tn("public.crew.leavePending", day.pendingLeave)}</p>}
              <form onSubmit={(e) => void submitLeave(e)} className="mt-3 space-y-3">
                <label className="block text-sm">
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.crew.leaveKindLabel")}</span>
                  <select value={leave.kind} onChange={(e) => setLeave((l) => ({ ...l, kind: e.target.value }))} className="h-12 w-full rounded-lg border border-border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <option value="vacation">{t("public.crew.leaveVacation")}</option>
                    <option value="sick">{t("public.crew.leaveSick")}</option>
                    <option value="unpaid">{t("public.crew.leaveUnpaid")}</option>
                    <option value="other">{t("public.crew.leaveOther")}</option>
                  </select>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-sm">
                    <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.crew.leaveFrom")}</span>
                    <input type="date" required min={todayYmd()} value={leave.starts_on} onChange={(e) => setLeave((l) => ({ ...l, starts_on: e.target.value, ends_on: l.ends_on && l.ends_on < e.target.value ? e.target.value : l.ends_on }))} className="h-12 w-full rounded-lg border border-border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                  </label>
                  <label className="block text-sm">
                    <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.crew.leaveTo")}</span>
                    <input type="date" required min={leave.starts_on || todayYmd()} value={leave.ends_on} onChange={(e) => setLeave((l) => ({ ...l, ends_on: e.target.value }))} className="h-12 w-full rounded-lg border border-border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                  </label>
                </div>
                <label className="block text-sm">
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.crew.leaveNote")}</span>
                  <input dir="auto" value={leave.note} onChange={(e) => setLeave((l) => ({ ...l, note: e.target.value }))} maxLength={2000} className="h-12 w-full rounded-lg border border-border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                </label>
                <button type="submit" disabled={busy === "leave"} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-border bg-background text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
                  {busy === "leave" ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden /> : <CalendarOff className="h-5 w-5" aria-hidden />} {t("public.crew.sendRequest")}
                </button>
              </form>
            </section>
          )}

          {day.openTickets !== null && day.openTickets > 0 && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <LifeBuoy className="h-4 w-4" aria-hidden /> {tn("public.crew.supportTickets", day.openTickets)}
            </p>
          )}

          <button type="button" onClick={() => void load()} className="mx-auto flex h-11 items-center gap-2 rounded-lg px-4 text-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <RefreshCw className="h-4 w-4" aria-hidden /> {t("public.crew.refresh")}
          </button>
        </div>
      )}
    </div>
  );
}
