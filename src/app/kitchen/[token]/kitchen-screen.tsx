"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChefHat, Clock, Undo2, WifiOff } from "lucide-react";
import { useFormat, useT } from "@/components/i18n/provider";
import type { MessageKey } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Banner, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { KitchenTicket, KitchenView } from "@/lib/restaurant/kitchen";
import { ticketAge } from "@/lib/restaurant/pure.shared";
import type { TicketAge } from "@/lib/restaurant/pure";
import { cn } from "@/lib/utils";

const POLL_MS = 4_000;
/** Colour is always paired with a word. */
const AGE: Record<TicketAge, { key: MessageKey; cls: string }> = {
  fresh: { key: "public.kitchen.age.fresh", cls: "border-emerald-500 bg-emerald-500/10" },
  warn: { key: "public.kitchen.age.warn", cls: "border-amber-500 bg-amber-500/15" },
  late: { key: "public.kitchen.age.late", cls: "border-red-600 bg-red-500/15" },
};

export function KitchenScreen({ token, name, needsPin }: { token: string; name: string; needsPin: boolean }) {
  const t = useT();
  const f = useFormat();
  const url = `/api/kitchen/${encodeURIComponent(token)}`;
  const passKey = `kh_kitchen_${token.slice(0, 12)}`;
  const [view, setView] = useState<KitchenView | null>(null);
  const [locked, setLocked] = useState(needsPin);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [offlineSince, setOfflineSince] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const pass = useRef("");
  const lastGood = useRef<string>(new Date().toISOString());
  const skew = useRef(0);

  const took = useCallback((v: KitchenView) => {
    setView(v);
    setLocked(false);
    setOfflineSince(null);
    lastGood.current = new Date().toISOString();
    skew.current = new Date(v.now).getTime() - Date.now();
  }, []);

  const poll = useCallback(async () => {
    try {
      const res = await fetch(url, { cache: "no-store", headers: { "x-kitchen-pass": pass.current } });
      if (res.status === 401) {
        setLocked(true);
        setView(null);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      took((await res.json()) as KitchenView);
    } catch {
      // Keep what is on the screen, and say how old it is.
      setOfflineSince(lastGood.current);
    }
  }, [url, took]);

  useEffect(() => {
    try {
      pass.current = window.sessionStorage.getItem(passKey) ?? "";
    } catch {
      /* no storage: the PIN is asked again after a reload */
    }
    void poll();
    const a = setInterval(() => void poll(), POLL_MS);
    const b = setInterval(() => setNow(Date.now()), 10_000);
    const off = () => setOfflineSince(lastGood.current);
    const on = () => void poll();
    window.addEventListener("offline", off);
    window.addEventListener("online", on);
    return () => {
      clearInterval(a);
      clearInterval(b);
      window.removeEventListener("offline", off);
      window.removeEventListener("online", on);
    };
  }, [poll, passKey]);

  async function unlock(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unlock", pin }) });
      const body = (await res.json().catch(() => null)) as { pass?: string; error?: string } | null;
      setPin("");
      if (!res.ok || body?.pass === undefined) {
        setError(t(res.status === 429 ? "public.kitchen.locked" : res.status === 403 || res.status === 400 ? "public.kitchen.wrongPin" : "public.kitchen.failed"));
        return;
      }
      pass.current = body.pass;
      try {
        window.sessionStorage.setItem(passKey, body.pass);
      } catch {
        /* ignore */
      }
      await poll();
    } catch {
      setError(t("public.kitchen.failed"));
    }
  }

  async function act(action: "bump" | "recall" | "fire_next", id: string) {
    setBusy(`${action}:${id}`);
    setError(null);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-kitchen-pass": pass.current }, body: JSON.stringify({ action, ticket_id: id }) });
      if (res.status === 401) {
        setLocked(true);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      took((await res.json()) as KitchenView);
    } catch {
      setError(t("public.kitchen.failed"));
    } finally {
      setBusy(null);
    }
  }

  if (locked) {
    return (
      <form onSubmit={(e) => void unlock(e)} className="mx-auto flex max-w-xs flex-col gap-4 px-4 py-20 text-center">
        <ChefHat className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden />
        <h1 className="text-xl font-semibold">{t("public.kitchen.pinTitle")}</h1>
        {error && <Banner tone="error">{error}</Banner>}
        <Field label={t("public.kitchen.pin")}><Input type="password" inputMode="numeric" autoComplete="off" dir="ltr" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} className="h-14 text-center text-2xl tracking-widest" /></Field>
        <Button type="submit" touch disabled={pin.length < 4}>{t("public.kitchen.unlock")}</Button>
      </form>
    );
  }
  const clock = new Date(now + skew.current);
  return (
    <div className="p-3 sm:p-4">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h1 className="flex items-center gap-2 text-xl font-semibold"><ChefHat className="h-5 w-5" aria-hidden /> <bdi>{name}</bdi></h1>
        <p className="text-sm text-muted-foreground" aria-live="polite">{t("public.kitchen.waiting")}: <strong className="tabular-nums text-foreground">{f.number(view?.open.length ?? 0)}</strong></p>
      </header>
      {offlineSince && (
        <div role="alert" className="mb-3 flex items-center gap-2 rounded-lg border-2 border-red-600 bg-red-600 px-4 py-3 text-base font-semibold text-white">
          <WifiOff className="h-5 w-5 shrink-0" aria-hidden /> {t("public.kitchen.offline", { time: f.time(offlineSince) })}
        </div>
      )}
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {!view ? (
        <Loading label={t("public.dine.loading")} />
      ) : view.open.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-10 text-center text-muted-foreground">{t("public.kitchen.empty")}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {view.open.map((k) => <Ticket key={k.id} k={k} now={clock} warn={view.warn_min} late={view.late_min} busy={busy} onAct={act} />)}
        </ul>
      )}
      {view && view.done.length > 0 && (
        <section className="mt-6" aria-labelledby="kitchen-done">
          <h2 id="kitchen-done" className="mb-2 text-sm font-medium text-muted-foreground">{t("public.kitchen.recent")}</h2>
          <ul className="flex flex-wrap gap-2">
            {view.done.map((k) => (
              <li key={k.id}>
                <Button variant="outline" className="h-11" disabled={busy !== null} onClick={() => void act("recall", k.id)}>
                  <Undo2 className="h-4 w-4 rtl:-scale-x-100" aria-hidden /> <bdi>{k.where}</bdi> · {t("public.kitchen.course", { n: k.course })} <span className="sr-only">{t("public.kitchen.recall")}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Ticket({ k, now, warn, late, busy, onAct }: { k: KitchenTicket; now: Date; warn: number; late: number; busy: string | null; onAct: (a: "bump" | "recall" | "fire_next", id: string) => Promise<void> }) {
  const t = useT();
  const f = useFormat();
  const { minutes, age } = ticketAge(k.fired_at, now, warn, late);
  const next = k.waiting_courses[0];
  return (
    <li className={cn("flex flex-col rounded-xl border-2 bg-card", AGE[age].cls)}>
      <div className="flex items-start justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-lg font-bold"><bdi>{k.where}</bdi></p>
          <p className="text-xs text-muted-foreground">{k.kind === "takeaway" ? `${t("public.kitchen.takeaway")} · ` : k.kind === "delivery" ? `${t("public.kitchen.delivery")} · ` : ""}{t("public.kitchen.course", { n: k.course })}{k.station ? ` · ${k.station}` : ""}{k.recalled ? ` · ${t("public.kitchen.recalled")}` : ""}</p>
        </div>
        <p className="shrink-0 text-end text-sm font-semibold tabular-nums"><Clock className="me-1 inline h-4 w-4" aria-hidden />{t("public.kitchen.minutes", { minutes: f.number(minutes) })}<span className="block text-xs">{t(AGE[age].key)}</span></p>
      </div>
      <ul className="flex-1 space-y-2 px-3 py-2">
        {k.items.map((i) => (
          <li key={i.id} className={cn(i.void && "opacity-70")}>
            <p className="text-base font-semibold"><span className="tabular-nums">{f.number(i.qty)}×</span> <bdi className={cn(i.void && "line-through")}>{i.name}</bdi>{i.void && <span className="ms-2 rounded bg-red-600 px-1.5 text-xs font-bold text-white">{t("public.kitchen.void")}</span>}</p>
            {i.modifiers.length > 0 && <p className="text-sm" dir="auto">{i.modifiers.join(", ")}</p>}
            {i.note && <p className="text-sm font-medium text-red-700 dark:text-red-300" dir="auto">{i.note}</p>}
            {i.seat !== null && <p className="text-xs text-muted-foreground">{t("public.kitchen.seat", { n: i.seat })}</p>}
          </li>
        ))}
        {k.note && <li className="rounded bg-secondary px-2 py-1 text-sm" dir="auto">{k.note}</li>}
      </ul>
      <div className="flex gap-2 p-2">
        {next !== undefined && <Button variant="outline" className="h-14 flex-1 whitespace-normal" disabled={busy !== null} onClick={() => void onAct("fire_next", k.id)}>{t("public.kitchen.fireNext", { n: next })}</Button>}
        <Button className="h-14 flex-1 text-base" disabled={busy !== null} onClick={() => void onAct("bump", k.id)}>{t("public.kitchen.bump")}</Button>
      </div>
    </li>
  );
}
