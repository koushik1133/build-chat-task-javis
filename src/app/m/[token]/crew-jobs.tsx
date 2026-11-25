"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Circle, Loader2, MapPin, Navigation, Phone, PenLine, WifiOff } from "lucide-react";
import { useT, useTn } from "@/components/i18n/provider";
import type { CrewDay, CrewJob, CrewProduct } from "@/lib/crew";
import { strokesToSvgPath } from "@/lib/scheduling/pure";

/**
 * Field-service jobs inside crew mode: status buttons, checklist with photos, parts used and the
 * customer's signature. Status / checklist / parts updates are queued in localStorage when the
 * device is offline and replayed in order once it reconnects (the server treats a replayed status as a no-op).
 */

type QueuedAction = { action: string; [k: string]: unknown };
const queueKey = (token: string) => `kh:crew-queue:${token.slice(0, 16)}`;

function readQueue(token: string): QueuedAction[] {
  try {
    const raw = window.localStorage.getItem(queueKey(token));
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? (v as QueuedAction[]) : [];
  } catch {
    return [];
  }
}
function writeQueue(token: string, q: QueuedAction[]): void {
  try {
    if (q.length) window.localStorage.setItem(queueKey(token), JSON.stringify(q.slice(-100)));
    else window.localStorage.removeItem(queueKey(token));
  } catch {
    // storage unavailable: updates simply are not queued
  }
}

export function CrewJobs({ token }: { token: string }) {
  const t = useT();
  const tn = useTn();
  const [jobs, setJobs] = useState<CrewJob[] | null>(null);
  const [products, setProducts] = useState<CrewProduct[]>([]);
  const [queued, setQueued] = useState(0);
  const [online, setOnline] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/m/${encodeURIComponent(token)}`, { cache: "no-store" });
      if (!res.ok) return;
      const day = (await res.json()) as CrewDay;
      setJobs(day.jobs ?? []);
      setProducts(day.products ?? []);
    } catch {
      // offline: keep what is on screen
    }
  }, [token]);

  const post = useCallback(
    async (body: QueuedAction): Promise<{ ok: boolean; network: boolean; error?: string }> => {
      try {
        const res = await fetch(`/api/m/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (res.ok) return { ok: true, network: false };
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        return { ok: false, network: false, error: data.error };
      } catch {
        return { ok: false, network: true };
      }
    },
    [token]
  );

  const flush = useCallback(async () => {
    const q = readQueue(token);
    if (!q.length) return;
    const rest: QueuedAction[] = [];
    for (let i = 0; i < q.length; i++) {
      const r = await post(q[i]);
      // Network still down: keep this and everything after it, in order.
      if (r.network) {
        rest.push(...q.slice(i));
        break;
      }
    }
    writeQueue(token, rest);
    setQueued(rest.length);
    if (rest.length < q.length) await load();
  }, [token, post, load]);

  useEffect(() => {
    setQueued(readQueue(token).length);
    setOnline(typeof navigator === "undefined" ? true : navigator.onLine);
    void load().then(() => flush());
    const on = () => {
      setOnline(true);
      void flush();
    };
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, [token, load, flush]);

  /** Send now; when the network is down, queue it and update the screen optimistically. */
  async function send(key: string, body: QueuedAction, optimistic?: (j: CrewJob) => CrewJob, queueable = true) {
    setBusy(key);
    setMessage(null);
    const r = await post(body);
    setBusy(null);
    if (r.ok) {
      await load();
      return;
    }
    if (r.network && queueable) {
      const q = [...readQueue(token), body];
      writeQueue(token, q);
      setQueued(q.length);
      if (optimistic && typeof body.jobId === "string") setJobs((prev) => prev?.map((j) => (j.id === body.jobId ? optimistic(j) : j)) ?? prev);
      return;
    }
    setMessage(r.error ?? t("public.crew.actionFailed"));
  }

  async function uploadPhoto(job: CrewJob, itemId: string, file: File) {
    setBusy(`photo:${itemId}`);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("job_id", job.id);
      fd.append("item_id", itemId);
      const res = await fetch(`/api/m/${encodeURIComponent(token)}/photos`, { method: "POST", body: fd });
      if (!res.ok) setMessage(((await res.json().catch(() => ({}))) as { error?: string }).error ?? t("public.crew.actionFailed"));
      await load();
    } catch {
      setMessage(t("public.crew.jobs.offline"));
    } finally {
      setBusy(null);
    }
  }

  if (!jobs) return null;
  return (
    <section aria-labelledby="crew-jobs-h" className="mx-auto w-full max-w-xl px-4 pb-10">
      <h2 id="crew-jobs-h" className="mb-3 mt-6 text-lg font-semibold">
        {t("public.crew.jobs.title")}
      </h2>
      {(!online || queued > 0) && (
        <p role="status" className="mb-3 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <WifiOff className="h-4 w-4" aria-hidden />
          {!online ? t("public.crew.jobs.offline") : tn("public.crew.jobs.queued", queued, { count: queued })}
        </p>
      )}
      {message && (
        <p role="alert" className="mb-3 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
          {message}
        </p>
      )}
      {jobs.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">{t("public.crew.jobs.none")}</p>
      ) : (
        <ol className="space-y-4">
          {jobs.map((job) => (
            <JobCard key={job.id} job={job} products={products} busy={busy} onSend={send} onPhoto={uploadPhoto} />
          ))}
        </ol>
      )}
    </section>
  );
}

function fmtTime(iso: string | null): string {
  return iso ? new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(iso)) : "";
}

const btn = "inline-flex min-h-11 items-center justify-center gap-1 rounded-md px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

function JobCard({
  job,
  products,
  busy,
  onSend,
  onPhoto,
}: {
  job: CrewJob;
  products: CrewProduct[];
  busy: string | null;
  onSend: (key: string, body: QueuedAction, optimistic?: (j: CrewJob) => CrewJob, queueable?: boolean) => Promise<void>;
  onPhoto: (job: CrewJob, itemId: string, file: File) => Promise<void>;
}) {
  const t = useT();
  const tn = useTn();
  const [partId, setPartId] = useState("");
  const [qty, setQty] = useState("1");
  const done = job.status === "completed";
  const openRequired = job.checklist.some((i) => i.required && !i.done);
  const status = (to: "en_route" | "on_site" | "completed") => onSend(`status:${job.id}`, { action: "job_status", jobId: job.id, status: to }, (j) => ({ ...j, status: to }));

  return (
    <li className="rounded-lg border border-border p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">
            {job.route_order ? `#${job.route_order} · ` : ""}
            {fmtTime(job.scheduled_start)}–{fmtTime(job.scheduled_end)} · {job.number}
          </p>
          <h3 className="font-semibold">{job.title}</h3>
          {job.address && (
            <p className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
              <MapPin className="h-4 w-4 shrink-0" aria-hidden />
              {job.address}
            </p>
          )}
        </div>
        <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs">{job.status.replace("_", " ")}</span>
      </div>
      {job.description && <p className="mt-2 whitespace-pre-wrap text-sm">{job.description}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {job.customer?.phone && (
          <a href={`tel:${job.customer.phone}`} className={`${btn} border border-border`}>
            <Phone className="h-4 w-4" aria-hidden />
            {t("public.crew.jobs.call", { name: job.customer.name ?? job.customer.phone })}
          </a>
        )}
        {(job.lat != null && job.lng != null) || job.address ? (
          <a
            href={job.lat != null && job.lng != null ? `geo:${job.lat},${job.lng}?q=${job.lat},${job.lng}` : `geo:0,0?q=${encodeURIComponent(job.address)}`}
            className={`${btn} border border-border`}
          >
            <Navigation className="h-4 w-4" aria-hidden />
            {t("public.crew.jobs.directions")}
          </a>
        ) : null}
      </div>

      {!done && (
        <div className="mt-3 flex flex-wrap gap-2">
          {job.status === "scheduled" && (
            <button type="button" className={`${btn} bg-primary text-primary-foreground`} disabled={busy !== null} onClick={() => void status("en_route")}>
              {t("public.crew.jobs.enRoute")}
            </button>
          )}
          {(job.status === "scheduled" || job.status === "en_route") && (
            <button type="button" className={`${btn} bg-primary text-primary-foreground`} disabled={busy !== null} onClick={() => void status("on_site")}>
              {t("public.crew.jobs.arrived")}
            </button>
          )}
          {job.status === "on_site" && (
            <button type="button" className={`${btn} bg-emerald-600 text-white`} disabled={busy !== null || openRequired} onClick={() => void status("completed")} aria-describedby={openRequired ? `req-${job.id}` : undefined}>
              {busy === `status:${job.id}` && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
              {t("public.crew.jobs.complete")}
            </button>
          )}
          {job.status === "on_site" && openRequired && (
            <p id={`req-${job.id}`} className="w-full text-xs text-muted-foreground">
              {t("public.crew.jobs.requiredOpen")}
            </p>
          )}
        </div>
      )}

      {job.checklist.length > 0 && (
        <div className="mt-4">
          <h4 className="mb-1 text-sm font-medium">{t("public.crew.jobs.checklist")}</h4>
          <ul className="space-y-1">
            {job.checklist.map((item) => (
              <li key={item.id} className="flex items-center gap-2">
                <button
                  type="button"
                  aria-pressed={item.done}
                  disabled={done || busy !== null}
                  className="flex min-h-11 flex-1 items-center gap-2 text-start text-sm"
                  onClick={() =>
                    void onSend(`cl:${item.id}`, { action: "job_checklist", jobId: job.id, itemId: item.id, done: !item.done }, (j) => ({ ...j, checklist: j.checklist.map((c) => (c.id === item.id ? { ...c, done: !item.done } : c)) }))
                  }
                >
                  {item.done ? <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden /> : <Circle className="h-5 w-5 text-muted-foreground" aria-hidden />}
                  <span>
                    {item.label}
                    {item.required ? " *" : ""}
                    {item.photo_ids.length > 0 ? ` · ${tn("public.crew.jobs.photos", item.photo_ids.length)}` : ""}
                  </span>
                </button>
                {!done && (
                  <label className={`${btn} cursor-pointer border border-border`}>
                    {busy === `photo:${item.id}` ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Camera className="h-4 w-4" aria-hidden />}
                    <span className="sr-only">{t("public.crew.jobs.addPhoto", { item: item.label })}</span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="sr-only"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void onPhoto(job, item.id, f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4">
        <h4 className="mb-1 text-sm font-medium">{t("public.crew.jobs.parts")}</h4>
        {job.parts.length > 0 && (
          <ul className="mb-2 text-sm">
            {job.parts.map((p) => (
              <li key={p.product_id}>
                {products.find((x) => x.id === p.product_id)?.name ?? p.product_id} × {p.qty}
              </li>
            ))}
          </ul>
        )}
        {!done && products.length > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor={`part-${job.id}`} className="text-xs">
                {t("public.crew.jobs.product")}
              </label>
              <select id={`part-${job.id}`} value={partId} onChange={(e) => setPartId(e.target.value)} className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-2 text-sm">
                <option value="">—</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.sku ? ` (${p.sku})` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="w-20">
              <label htmlFor={`qty-${job.id}`} className="text-xs">
                {t("public.crew.jobs.qty")}
              </label>
              <input id={`qty-${job.id}`} type="number" min={1} max={10000} value={qty} onChange={(e) => setQty(e.target.value)} className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-2 text-sm" />
            </div>
            <button
              type="button"
              className={`${btn} border border-border`}
              disabled={!partId || busy !== null}
              onClick={() => {
                const n = Math.max(1, Math.floor(Number(qty) || 1));
                const parts = [...job.parts.filter((p) => p.product_id !== partId), { product_id: partId, qty: n }];
                void onSend(`parts:${job.id}`, { action: "job_parts", jobId: job.id, parts }, (j) => ({ ...j, parts }));
                setPartId("");
                setQty("1");
              }}
            >
              {t("public.crew.jobs.addPart")}
            </button>
          </div>
        )}
      </div>

      <SignatureBlock job={job} busy={busy} onSend={onSend} />
    </li>
  );
}

function SignatureBlock({ job, busy, onSend }: { job: CrewJob; busy: string | null; onSend: (key: string, body: QueuedAction, optimistic?: (j: CrewJob) => CrewJob, queueable?: boolean) => Promise<void> }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Array<Array<[number, number]>>>([]);
  const drawing = useRef(false);
  const [hasInk, setHasInk] = useState(false);
  const [name, setName] = useState(job.customer?.name ?? "");
  const [typed, setTyped] = useState(false);

  if (job.signed) {
    return (
      <p className="mt-4 flex items-center gap-1 text-sm text-emerald-700 dark:text-emerald-300">
        <PenLine className="h-4 w-4" aria-hidden />
        {t("public.crew.jobs.signed")}
      </p>
    );
  }
  if (job.status !== "on_site" && job.status !== "completed") return null;

  const point = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 400, ((e.clientY - r.top) / r.height) * 150];
  };
  const redraw = () => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !canvas.current) return;
    ctx.clearRect(0, 0, 400, 150);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#111";
    for (const s of strokes.current) {
      ctx.beginPath();
      s.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.stroke();
    }
  };

  const save = () => {
    const svg = hasInk ? strokesToSvgPath(strokes.current) : null;
    // Signatures are not queued offline: they carry the signer's evidence and must reach the server now.
    void onSend(`sig:${job.id}`, { action: "job_signature", jobId: job.id, name: name.trim(), svg_path: svg, typed_confirm: !svg && typed }, undefined, false);
  };

  return (
    <div className="mt-4">
      <h4 className="mb-1 text-sm font-medium">{t("public.crew.jobs.signature")}</h4>
      <canvas
        ref={canvas}
        width={400}
        height={150}
        role="img"
        aria-label={t("public.crew.jobs.signHere")}
        className="h-36 w-full touch-none rounded-md border border-border bg-white"
        onPointerDown={(e) => {
          drawing.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          strokes.current.push([point(e)]);
          setHasInk(true);
          redraw();
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          strokes.current[strokes.current.length - 1]?.push(point(e));
          redraw();
        }}
        onPointerUp={() => {
          drawing.current = false;
        }}
      />
      <div className="mt-2 grid gap-2">
        <div>
          <label htmlFor={`signer-${job.id}`} className="text-xs">
            {t("public.crew.jobs.signerName")}
          </label>
          <input id={`signer-${job.id}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-2 text-sm" autoComplete="off" />
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={typed} onChange={(e) => setTyped(e.target.checked)} className="mt-1 h-4 w-4" />
          {t("public.crew.jobs.typedConfirm")}
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            className={`${btn} border border-border`}
            onClick={() => {
              strokes.current = [];
              setHasInk(false);
              redraw();
            }}
          >
            {t("public.crew.jobs.clear")}
          </button>
          <button type="button" className={`${btn} bg-primary text-primary-foreground`} disabled={!name.trim() || (!hasInk && !typed) || busy !== null} onClick={save}>
            {t("public.crew.jobs.saveSignature")}
          </button>
        </div>
      </div>
    </div>
  );
}
