"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Clock, RefreshCw } from "lucide-react";
import { useT } from "@/components/i18n/provider";
import { ClockPanel, type PanelResult } from "@/components/timeclock/clock-panel";
import { PinPad } from "@/components/timeclock/pin-pad";
import type { ClockState } from "@/lib/timeclock/pure";

interface KioskInfo {
  workspace: string;
  kiosk: { name: string; site_label: string | null };
  people: Array<{ id: string; name: string }>;
}

/** Back to the name list after this long without a touch, so nobody is left signed in on a shared screen. */
const IDLE_MS = 30_000;

export function KioskApp({ token }: { token: string }) {
  const t = useT();
  const [info, setInfo] = useState<KioskInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [pin, setPin] = useState("");
  const [state, setState] = useState<ClockState | null>(null);
  const [busy, setBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const url = `/api/time-clock/kiosk/${encodeURIComponent(token)}`;

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(url, { cache: "no-store" }).catch(() => null);
    if (!res || !res.ok) return setError(res?.status === 404 ? t("public.clock.kioskInvalid") : res?.status === 429 ? t("public.common.tooManyRequests") : t("public.clock.failed"));
    setInfo((await res.json()) as KioskInfo);
  }, [url, t]);
  useEffect(() => {
    void load();
  }, [load]);

  const reset = useCallback(() => {
    setPerson(null);
    setPin("");
    setState(null);
    setPinError(null);
    setSearch("");
  }, []);

  useEffect(() => {
    if (!person) return;
    let timer = window.setTimeout(reset, IDLE_MS);
    const touch = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reset, IDLE_MS);
    };
    const events = ["pointerdown", "keydown"] as const;
    events.forEach((e) => window.addEventListener(e, touch));
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, touch));
    };
  }, [person, reset]);

  async function send(body: Record<string, unknown>): Promise<PanelResult> {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ staff_id: person?.id, pin, ...body }) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { error?: string; state?: ClockState } | null;
    if (!res?.ok) return { ok: false, code: data?.error };
    if (data?.state) setState(data.state);
    return { ok: true };
  }

  async function signIn() {
    setBusy(true);
    setPinError(null);
    const r = await send({ action: "status" });
    setBusy(false);
    if (!r.ok) {
      setPin("");
      setPinError(r.code === "rate_limited" ? t("public.common.tooManyRequests") : r.code === "wrong_pin" ? t("public.clock.wrongPin") : t("public.clock.failed"));
    }
  }

  if (error) {
    return (
      <div className="mx-auto flex min-h-[60dvh] max-w-md flex-col items-center justify-center px-4 text-center">
        <AlertTriangle className="mb-3 h-8 w-8 text-muted-foreground" aria-hidden />
        <p role="alert" className="text-sm text-muted-foreground">{error}</p>
        <button type="button" onClick={() => void load()} className="mt-6 inline-flex h-12 items-center gap-2 rounded-xl border border-border px-5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <RefreshCw className="h-4 w-4" aria-hidden /> {t("public.common.tryAgain")}
        </button>
      </div>
    );
  }

  const people = (info?.people ?? []).filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="mx-auto w-full max-w-xl px-4 pb-16 pt-4">
      <header className="mb-5">
        <p className="truncate text-xs font-medium uppercase tracking-wide text-muted-foreground"><bdi>{info?.workspace}</bdi></p>
        <h1 className="mt-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <Clock className="h-6 w-6 text-primary" aria-hidden /> {t("public.clock.kioskTitle")}
        </h1>
        {info && <p className="mt-1 text-sm text-muted-foreground"><bdi>{info.kiosk.name}</bdi>{info.kiosk.site_label ? <> · <bdi>{info.kiosk.site_label}</bdi></> : null}</p>}
      </header>

      {!info ? (
        <div className="space-y-3" role="status" aria-label={t("public.clock.title")}>
          {[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-secondary motion-reduce:animate-none" />)}
        </div>
      ) : !person ? (
        <section aria-labelledby="who" className="space-y-3">
          <h2 id="who" className="text-lg font-semibold">{t("public.clock.choosePerson")}</h2>
          {info.people.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">{t("public.clock.noPeople")}</p>
          ) : (
            <>
              {info.people.length > 8 && <input type="search" dir="auto" aria-label={t("public.clock.searchPeople")} placeholder={t("public.clock.searchPeople")} value={search} onChange={(e) => setSearch(e.target.value)} className="h-12 w-full rounded-xl border border-border bg-background px-4 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />}
              <ul className="grid gap-2 sm:grid-cols-2">
                {people.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => setPerson(p)} className="min-h-16 w-full rounded-xl border border-border bg-card px-4 text-start text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <bdi>{p.name}</bdi>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      ) : (
        <section aria-live="polite" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="min-w-0 truncate text-lg font-semibold">{t("public.clock.hello", { name: person.name })}</h2>
            <button type="button" onClick={reset} className="min-h-11 shrink-0 rounded-lg px-3 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {state ? t("public.clock.back") : t("public.clock.notYou")}
            </button>
          </div>
          {!state ? (
            <>
              {pinError && <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300">{pinError}</p>}
              <PinPad pin={pin} setPin={setPin} busy={busy} onSubmit={() => void signIn()} />
            </>
          ) : (
            <div className="rounded-2xl border border-border bg-card p-4">
              <ClockPanel state={state} policy={null} act={(action) => send({ action })} sendFix={(fix) => send({ action: "request_fix", fix })} />
            </div>
          )}
          <p className="text-center text-xs text-muted-foreground">{t("public.clock.inactivity")}</p>
        </section>
      )}
    </div>
  );
}
