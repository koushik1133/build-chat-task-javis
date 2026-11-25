"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Coffee, Loader2, MapPin, PencilLine } from "lucide-react";
import { useFormat, useT, useTn } from "@/components/i18n/provider";
import type { MessageKey } from "@/lib/i18n";
import { resolveFix, type ClockPolicy, type ClockState, type LocationFix } from "@/lib/timeclock/pure";
import { cn } from "@/lib/utils";

/**
 * One person's clock: clock in or out, breaks, the location notice and missed
 * punch requests. The shared screen, the crew page and the signed-in page all
 * use it; the caller owns the request.
 */

export type PanelAction = "clock_in" | "clock_out" | "break_start" | "break_end";
export interface PanelFix {
  attendance_id: string | null;
  clock_in: string | null;
  clock_out: string | null;
  break_minutes: number | null;
  reason: string;
}
export interface PanelResult {
  ok: boolean;
  /** Stable error code of a refused request. */
  code?: string;
}

const ERRORS: Record<string, MessageKey> = {
  wrong_pin: "public.clock.wrongPin",
  already_in: "public.clock.alreadyIn",
  not_in: "public.clock.notIn",
  already_on_break: "public.clock.alreadyBreak",
  not_on_break: "public.clock.notBreak",
  location_required: "public.clock.locRequired",
  outside_site: "public.clock.locOutside",
  consent_required: "public.clock.locConsent",
  rate_limited: "public.common.tooManyRequests",
  bad_request: "public.clock.fixProblem",
};
/** English crew messages carry no code for plain state conflicts. */
export const CREW_CODES: Record<string, string> = { "Already clocked in.": "already_in", "Not clocked in.": "not_in", "Already on a break.": "already_on_break", "Not on a break.": "not_on_break", rate_limited: "rate_limited" };

const DONE: Record<PanelAction, MessageKey> = { clock_in: "public.clock.doneIn", clock_out: "public.clock.doneOut", break_start: "public.clock.doneBreak", break_end: "public.clock.doneBreakEnd" };

function readLocation(): Promise<LocationFix | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }
    );
  });
}

const local = (v: string) => (v ? new Date(v).toISOString() : null);

export function ClockPanel({
  state,
  policy,
  timezone,
  act,
  sendFix,
  withdraw,
}: {
  state: ClockState;
  policy: ClockPolicy | null;
  timezone?: string;
  act: (action: PanelAction, extra: { location?: LocationFix | null; location_consent?: boolean }) => Promise<PanelResult>;
  sendFix: (fix: PanelFix) => Promise<PanelResult>;
  withdraw?: () => Promise<PanelResult>;
}) {
  const t = useT();
  const tn = useTn();
  const fmt = useFormat();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [asking, setAsking] = useState<PanelAction | null>(null);
  const [fixing, setFixing] = useState(false);

  const time = (iso: string) => fmt.time(iso, timezone ? { timeZone: timezone } : undefined);
  const hours = (m: number) => fmt.number(Math.round((m / 60) * 10) / 10, { style: "unit", unit: "hour", unitDisplay: "short" });
  const usesLocation = policy !== null && policy.location_mode !== "off";
  const onBreak = Boolean(state.on_break_since);
  const inNow = Boolean(state.clocked_in_at);

  async function run(action: PanelAction, extra: { location?: LocationFix | null; location_consent?: boolean } = {}) {
    setBusy(action);
    setNotice(null);
    const r = await act(action, extra);
    setBusy(null);
    setAsking(null);
    setNotice(r.ok ? { ok: true, text: t(DONE[action]) } : { ok: false, text: t(ERRORS[r.code ?? ""] ?? "public.clock.failed") });
  }

  async function withLocation(action: PanelAction, consent: boolean) {
    setBusy(action);
    setNotice({ ok: true, text: t("public.clock.locSharing") });
    const location = await readLocation();
    if (!location && policy?.location_mode === "require" && action === "clock_in") {
      setBusy(null);
      setAsking(null);
      setNotice({ ok: false, text: t("public.clock.locUnavailable") });
      return;
    }
    await run(action, { location, location_consent: consent });
  }

  function press(action: PanelAction) {
    if (!usesLocation || action === "break_start" || action === "break_end") return void run(action);
    if (policy?.location_consented) return void withLocation(action, true);
    setAsking(action);
  }

  const button = (action: PanelAction, label: MessageKey, Icon: typeof Clock, primary: boolean) => (
    <button
      type="button"
      disabled={busy !== null}
      onClick={() => press(action)}
      className={cn(
        "flex min-h-14 w-full items-center justify-center gap-2 rounded-xl px-4 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
        primary ? "bg-primary text-primary-foreground" : "border border-border bg-background"
      )}
    >
      {busy === action ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Icon className="h-5 w-5" aria-hidden />}
      {t(label)}
    </button>
  );

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm text-muted-foreground">
          {onBreak ? t("public.clock.onBreakSince", { time: time(state.on_break_since as string) }) : inNow ? t("public.clock.onClockSince", { time: time(state.clocked_in_at as string) }) : t("public.clock.offClock")}
        </p>
        <p className="text-sm font-medium tabular-nums">{t("public.clock.todayTotal", { hours: hours(state.today_minutes) })}</p>
      </div>

      {notice && (
        <p role={notice.ok ? "status" : "alert"} aria-live="polite" className={cn("flex items-start gap-2 rounded-xl px-4 py-3 text-sm", notice.ok ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300")}>
          {notice.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
          <span>{notice.text}</span>
        </p>
      )}

      {asking ? (
        <section aria-labelledby="clock-location" className="space-y-3 rounded-xl border border-border bg-secondary/40 p-4">
          <h3 id="clock-location" className="flex items-center gap-2 text-sm font-semibold">
            <MapPin className="h-4 w-4 text-primary" aria-hidden /> {t("public.clock.locHeading")}
          </h3>
          <p dir="auto" className="whitespace-pre-wrap text-sm text-muted-foreground">{policy?.location_notice}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <button type="button" disabled={busy !== null} onClick={() => void withLocation(asking, true)} className="min-h-12 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
              {t("public.clock.locAgree")}
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void run(asking)} className="min-h-12 rounded-xl border border-border bg-background px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
              {t("public.clock.locDecline")}
            </button>
          </div>
        </section>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {!inNow && button("clock_in", "public.clock.clockIn", Clock, true)}
          {inNow && !onBreak && button("break_start", "public.clock.startBreak", Coffee, false)}
          {inNow && onBreak && button("break_end", "public.clock.endBreak", Coffee, true)}
          {inNow && button("clock_out", "public.clock.clockOut", Clock, !onBreak)}
        </div>
      )}

      {usesLocation && policy?.location_consented && withdraw && (
        <p className="text-xs text-muted-foreground">
          {t("public.clock.locOn")}{" "}
          <button
            type="button"
            className="font-medium text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={async () => {
              const r = await withdraw();
              setNotice(r.ok ? { ok: true, text: t("public.clock.locWithdrawn") } : { ok: false, text: t("public.clock.failed") });
            }}
          >
            {t("public.clock.locWithdraw")}
          </button>
        </p>
      )}

      {state.pending_fixes > 0 && <p className="text-sm text-muted-foreground">{tn("public.clock.fixPending", state.pending_fixes)}</p>}
      <button type="button" aria-expanded={fixing} onClick={() => setFixing((v) => !v)} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <PencilLine className="h-4 w-4" aria-hidden /> {t("public.clock.fixHeading")}
      </button>
      {fixing && (
        <FixForm
          state={state}
          timezone={timezone}
          onSend={async (fix) => {
            const r = await sendFix(fix);
            setNotice(r.ok ? { ok: true, text: t("public.clock.fixSent") } : { ok: false, text: t(ERRORS[r.code ?? ""] ?? "public.clock.failed") });
            if (r.ok) setFixing(false);
          }}
        />
      )}
    </div>
  );
}

const INPUT = "h-12 w-full rounded-lg border border-border bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function FixForm({ state, timezone, onSend }: { state: ClockState; timezone?: string; onSend: (fix: PanelFix) => Promise<void> }) {
  const t = useT();
  const fmt = useFormat();
  const open = state.recent.find((r) => !r.clock_out);
  const [entry, setEntry] = useState(open?.id ?? "");
  const [inAt, setIn] = useState("");
  const [outAt, setOut] = useState("");
  const [brk, setBreak] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  const zone = timezone ? { timeZone: timezone } : undefined;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const punch = state.recent.find((r) => r.id === entry) ?? null;
    const asked = { clock_in: local(inAt), clock_out: local(outAt) };
    if (!resolveFix(punch, asked).ok) return setProblem(true);
    setProblem(false);
    setBusy(true);
    await onSend({ attendance_id: punch?.id ?? null, ...asked, break_minutes: brk === "" ? null : Math.max(0, Math.min(600, Math.round(Number(brk)) || 0)), reason: reason.trim() });
    setBusy(false);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 rounded-xl border border-border p-4">
      <p className="text-sm text-muted-foreground">{t("public.clock.fixHelp")}</p>
      {problem && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t("public.clock.fixProblem")}</p>}
      <label className="block text-sm">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.clock.fixWhich")}</span>
        <select value={entry} onChange={(e) => setEntry(e.target.value)} className={INPUT}>
          <option value="">{t("public.clock.fixNew")}</option>
          {state.recent.map((r) => (
            <option key={r.id} value={r.id}>
              {fmt.date(r.clock_in, zone)} {fmt.time(r.clock_in, zone)} – {r.clock_out ? fmt.time(r.clock_out, zone) : t("public.clock.stillOpen")}
            </option>
          ))}
        </select>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.clock.fixIn")}</span>
          <input type="datetime-local" value={inAt} onChange={(e) => setIn(e.target.value)} required={!entry} className={INPUT} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.clock.fixOut")}</span>
          <input type="datetime-local" value={outAt} onChange={(e) => setOut(e.target.value)} required={!entry || entry === open?.id} className={INPUT} />
        </label>
      </div>
      <label className="block text-sm">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.clock.fixBreak")}</span>
        <input type="number" inputMode="numeric" min={0} max={600} value={brk} onChange={(e) => setBreak(e.target.value)} className={INPUT} />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("public.clock.fixReason")}</span>
        <input dir="auto" aria-label={t("public.clock.fixReason")} required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} />
      </label>
      <button type="submit" disabled={busy || reason.trim().length < 3} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-border bg-background text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
        {busy && <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.clock.fixSend")}
      </button>
    </form>
  );
}
