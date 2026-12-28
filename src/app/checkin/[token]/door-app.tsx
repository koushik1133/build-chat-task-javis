"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, CheckCircle2, CloudOff, Loader2, Search, XCircle, AlertTriangle } from "lucide-react";
import { useLocale, useT, useTn } from "@/components/i18n/provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";
import type { DoorCounts, DoorTicket, ScanOutcome } from "@/lib/ticketing/checkin";

/**
 * Door console: camera QR scanning (BarcodeDetector, progressive), manual code
 * entry and name search, live counts, and an offline queue (localStorage) that
 * replays with idempotent client scan ids once the connection is back.
 */

type Queued = { code: string; client_scan_id: string; scanned_at: string };
type Shown = { result: ScanOutcome["result"] | "queued"; message: string; ticket: DoorTicket | null; at: number };

interface DetectedCode { rawValue: string }
interface BarcodeDetectorLike { detect(source: HTMLVideoElement): Promise<DetectedCode[]> }
type BarcodeDetectorCtor = new (opts?: { formats?: string[] }) => BarcodeDetectorLike;

const TONE: Record<Shown["result"], string> = {
  ok: "border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200",
  duplicate: "border-amber-500 bg-amber-500/15 text-amber-900 dark:text-amber-200",
  queued: "border-sky-500 bg-sky-500/10 text-sky-900 dark:text-sky-200",
  invalid: "border-red-500 bg-red-500/15 text-red-800 dark:text-red-200",
  refunded: "border-red-500 bg-red-500/15 text-red-800 dark:text-red-200",
  void: "border-red-500 bg-red-500/15 text-red-800 dark:text-red-200",
  wrong_event: "border-red-500 bg-red-500/15 text-red-800 dark:text-red-200",
  undone: "border-border bg-secondary text-foreground",
};

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

export function DoorApp({ token, title, gate, label, cancelled, initialCounts }: { token: string; title: string; gate: string | null; label: string; cancelled: boolean; initialCounts: DoorCounts }) {
  const t = useT();
  const tn = useTn();
  const locale = useLocale();
  const api = `/api/ticketing/checkin/${encodeURIComponent(token)}`;
  const qKey = `kh_door_queue_${token.slice(0, 12)}`;
  const [counts, setCounts] = useState(initialCounts);
  const [shown, setShown] = useState<Shown | null>(null);
  const [code, setCode] = useState("");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<DoorTicket[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [online, setOnline] = useState(true);
  const seenLocal = useRef(new Map<string, number>());

  const saveQueue = useCallback((next: Queued[]) => {
    setQueue(next);
    try {
      localStorage.setItem(qKey, JSON.stringify(next));
    } catch {
      /* storage unavailable: queue lives in memory only */
    }
  }, [qKey]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(qKey);
      if (raw) setQueue(JSON.parse(raw) as Queued[]);
    } catch {
      /* ignore */
    }
    setOnline(navigator.onLine);
  }, [qKey]);

  const show = useCallback((s: Omit<Shown, "at">) => {
    setShown({ ...s, at: Date.now() });
    try {
      if (s.result === "ok") navigator.vibrate?.(80);
      else if (s.result !== "queued") navigator.vibrate?.([60, 60, 60]);
    } catch {
      /* no vibration */
    }
  }, []);

  const flush = useCallback(async () => {
    if (queue.length === 0) return;
    try {
      const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scans: queue.slice(0, 200).map((s) => ({ ...s, ...(gate ? { gate } : {}) })) }) });
      if (!res.ok) return;
      const data = (await res.json()) as { results: Array<ScanOutcome & { client_scan_id: string | null }>; counts: DoorCounts };
      const done = new Set(data.results.map((r) => r.client_scan_id));
      saveQueue(queue.filter((s) => !done.has(s.client_scan_id)));
      setCounts(data.counts);
      const bad = data.results.filter((r) => r.result !== "ok").length;
      show({ result: bad ? "duplicate" : "ok", message: bad ? t("public.checkin.syncedWithProblems", { synced: tn("public.checkin.synced", data.results.length), count: bad }) : tn("public.checkin.synced", data.results.length), ticket: null });
    } catch {
      /* still offline */
    }
  }, [api, gate, queue, saveQueue, show, t, tn]);

  useEffect(() => {
    const on = () => {
      setOnline(true);
      void flush();
    };
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const id = window.setInterval(() => {
      void flush();
      fetch(api).then((r) => (r.ok ? r.json() : null)).then((d: { counts?: DoorCounts } | null) => d?.counts && setCounts(d.counts)).catch(() => undefined);
    }, 10_000);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      window.clearInterval(id);
    };
  }, [api, flush]);

  const scan = useCallback(async (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    const now = Date.now();
    const last = seenLocal.current.get(value);
    seenLocal.current.set(value, now);
    const item: Queued = { code: value, client_scan_id: newId(), scanned_at: new Date().toISOString() };
    setBusy(true);
    try {
      const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...item, ...(gate ? { gate } : {}) }) });
      if (!res.ok && res.status >= 500) throw new Error("server");
      const data = (await res.json()) as ScanOutcome & { counts?: DoorCounts };
      if (!res.ok) {
        show({ result: "invalid", message: t("public.checkin.scanFailed"), ticket: null });
      } else {
        show({ result: data.result, message: locale === "en" ? data.message : t(`public.checkin.result.${data.result}`), ticket: data.ticket });
        if (data.counts) setCounts(data.counts);
      }
      setOnline(true);
    } catch {
      // Offline (or the server is unreachable): queue it; warn when this device already saw the code.
      saveQueue([...queue, item]);
      setOnline(false);
      show({ result: last ? "duplicate" : "queued", message: t(last ? "public.checkin.seenOnDevice" : "public.checkin.savedOffline"), ticket: null });
    } finally {
      setBusy(false);
    }
  }, [api, gate, queue, saveQueue, show, t, locale]);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (q.trim().length < 2) return;
    try {
      const res = await fetch(`${api}?q=${encodeURIComponent(q.trim())}`);
      const data = (await res.json()) as { results: DoorTicket[] | null };
      setResults(data.results ?? []);
    } catch {
      setResults([]);
    }
  }

  const pct = counts.total > 0 ? Math.round((counts.checked_in / counts.total) * 100) : 0;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold">{title}</h1>
          <p className="text-sm text-muted-foreground">{label}{gate ? ` · ${gate}` : ""}</p>
        </div>
        <div className="text-end" aria-live="polite">
          <p className="text-2xl font-semibold tabular-nums">{counts.checked_in}<span className="text-base text-muted-foreground"> / {counts.total}</span></p>
          <p className="text-xs text-muted-foreground">{t("public.checkin.checkedInPct", { percent: pct })}</p>
        </div>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label={t("public.checkin.checkedIn")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div className="h-full bg-emerald-500 transition-[width] motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      </div>
      {cancelled && <Banner tone="error" className="mt-4">{t("public.checkin.eventCancelled")}</Banner>}
      {(!online || queue.length > 0) && (
        <p className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-sky-500/10 px-2 py-1 text-xs font-medium text-sky-900 dark:text-sky-200" role="status">
          <CloudOff className="h-3.5 w-3.5" aria-hidden /> {tn(online ? "public.checkin.waitingOnline" : "public.checkin.waitingOffline", queue.length)}
          {online && queue.length > 0 && <button type="button" className="ms-2 underline" onClick={() => void flush()}>{t("public.checkin.syncNow")}</button>}
        </p>
      )}

      {shown && (
        <div role="alert" className={cn("mt-4 flex items-start gap-3 rounded-lg border-2 p-4", TONE[shown.result])}>
          {shown.result === "ok" ? <CheckCircle2 className="h-8 w-8 shrink-0" aria-hidden /> : shown.result === "duplicate" || shown.result === "queued" ? <AlertTriangle className="h-8 w-8 shrink-0" aria-hidden /> : <XCircle className="h-8 w-8 shrink-0" aria-hidden />}
          <div className="min-w-0">
            <p className="text-lg font-semibold">{shown.message}</p>
            {shown.ticket && <p className="text-sm">{shown.ticket.holder_name} · {shown.ticket.ticket_type ?? t("public.tickets.ticket")} · <span className="font-mono" dir="ltr">{shown.ticket.code}</span></p>}
          </div>
        </div>
      )}

      <Scanner onCode={(c) => void scan(c)} paused={busy} />

      <form onSubmit={(e) => { e.preventDefault(); void scan(code); setCode(""); }} className="mt-4 flex items-end gap-2">
        <Field label={t("public.checkin.ticketCode")} className="flex-1"><Input dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCDE-12345" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={200} /></Field>
        <Button type="submit" touch disabled={busy || !code.trim()}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.checkin.checkIn")}</Button>
      </form>

      <form onSubmit={search} className="mt-4 flex items-end gap-2" role="search">
        <Field label={t("public.checkin.find")} className="flex-1"><Input value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} /></Field>
        <Button type="submit" variant="outline" touch aria-label={t("public.checkin.searchAttendees")}><Search className="h-4 w-4" aria-hidden /></Button>
      </form>
      {results && (
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
          {results.length === 0 && <li className="p-3 text-sm text-muted-foreground">{t("public.checkin.noMatches")}</li>}
          {results.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="truncate font-medium">{r.holder_name}</p>
                <p className="text-xs text-muted-foreground">{r.ticket_type ?? t("public.tickets.ticket")} · <span className="font-mono" dir="ltr">{r.code}</span>{r.status === "checked_in" ? ` · ${t("public.checkin.checkedInTag")}` : ""}</p>
              </div>
              <Button size="sm" touch variant={r.status === "checked_in" ? "outline" : "default"} disabled={busy} onClick={() => void scan(r.code)} aria-label={t("public.checkin.checkInName", { name: r.holder_name })}>{r.status === "checked_in" ? t("public.checkin.rescan") : t("public.checkin.admit")}</Button>
            </li>
          ))}
        </ul>
      )}

      {counts.by_type.length > 1 && (
        <ul className="mt-6 grid gap-2 text-sm sm:grid-cols-2">
          {counts.by_type.map((x) => <li key={x.name} className="flex justify-between rounded-md border border-border px-3 py-2"><span className="truncate">{x.name}</span><span className="tabular-nums">{x.checked_in} / {x.total}</span></li>)}
        </ul>
      )}
    </div>
  );
}

/** Camera QR scanning with BarcodeDetector when the browser has it; otherwise the manual field is the fallback. */
function Scanner({ onCode, paused }: { onCode: (code: string) => void; paused: boolean }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastHit = useRef<{ v: string; t: number }>({ v: "", t: 0 });
  const pausedRef = useRef(paused);
  const onCodeRef = useRef(onCode);
  const tRef = useRef(t);
  useEffect(() => {
    pausedRef.current = paused;
    onCodeRef.current = onCode;
    tRef.current = t;
  }, [paused, onCode, t]);

  useEffect(() => {
    setSupported(typeof window !== "undefined" && "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia));
  }, []);

  useEffect(() => {
    if (!on) return;
    const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
    if (!Ctor) return;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const detector = new Ctor({ formats: ["qr_code"] });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stopped || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const tick = async () => {
          if (stopped || !video.current) return;
          if (!pausedRef.current && video.current.readyState >= 2) {
            try {
              const found = await detector.detect(video.current);
              const v = found[0]?.rawValue;
              // Same code held in front of the camera: ignore for 3 s (the server still reports real duplicates).
              if (v && (v !== lastHit.current.v || Date.now() - lastHit.current.t > 3000)) {
                lastHit.current = { v, t: Date.now() };
                onCodeRef.current(v);
              }
            } catch {
              /* frame not decodable */
            }
          }
          timer = window.setTimeout(() => void tick(), 250);
        };
        void tick();
      } catch {
        setError(tRef.current("public.checkin.cameraUnavailable"));
        setOn(false);
      }
    })();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [on]);

  if (supported === false) return <p className="mt-4 text-sm text-muted-foreground">{t("public.checkin.cameraUnsupported")}</p>;
  return (
    <div className="mt-4">
      {error && <Banner tone="warn">{error}</Banner>}
      {on && (
        <div className="relative overflow-hidden rounded-lg bg-black">
          <video ref={video} className="aspect-video w-full object-cover" muted playsInline aria-label={t("public.checkin.cameraPreview")} />
          <div aria-hidden className="pointer-events-none absolute inset-8 rounded-lg border-2 border-white/70" />
        </div>
      )}
      <Button type="button" variant={on ? "outline" : "default"} touch className="mt-2 w-full sm:w-auto" disabled={supported === null} onClick={() => { setError(null); setOn((v) => !v); }}>
        {on ? <CameraOff className="h-4 w-4" aria-hidden /> : <Camera className="h-4 w-4" aria-hidden />} {on ? t("public.checkin.stopCamera") : t("public.checkin.startCamera")}
      </Button>
    </div>
  );
}
