"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, FileText, Loader2, MapPin, Plus, RefreshCw, Route, Truck, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill, type Tone } from "@/components/ui/pill";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { cn } from "@/lib/utils";
import type { DispatchDay, JobDTO } from "@/lib/scheduling/jobs";
import { JobDrawer } from "./job-drawer";

const STATUS_TONE: Record<string, Tone> = { unscheduled: "neutral", scheduled: "info", en_route: "accent", on_site: "warning", completed: "success", cancelled: "neutral", invoiced: "violet" };
const PRIORITY_TONE: Record<string, Tone> = { low: "neutral", normal: "info", high: "warning", urgent: "danger" };
const DAY_START_H = 6;
const DAY_END_H = 21;

type Notice = { tone: "success" | "error" | "warn"; text: string };

function ymd(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function shiftDay(date: string, n: number): string {
  const t = new Date(`${date}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
function fmtTime(iso: string | null, tz: string): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  } catch {
    return iso.slice(11, 16);
  }
}
/** Minutes from local midnight in tz. */
function localMinutes(iso: string, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

export default function DispatchPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Dispatch"><Loading label="Loading dispatch board…" /></PageContainer>}>
      <Board />
    </Suspense>
  );
}

function Board() {
  const router = useRouter();
  const search = useSearchParams();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(search.get("date") ?? "") ? (search.get("date") as string) : ymd(new Date());
  const [day, setDay] = useState<DispatchDay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [assigning, setAssigning] = useState<JobDTO | null>(null);
  const [creating, setCreating] = useState(false);
  const [openJob, setOpenJob] = useState<string | null>(() => search.get("job"));
  const [routing, setRouting] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setDay(await api<DispatchDay>(`/api/jobs/dispatch?date=${date}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the board");
    }
  }, [date]);
  useEffect(() => {
    void load();
  }, [load]);

  const go = (d: string) => router.replace(`/dispatch?date=${d}`);

  const lanes = useMemo(() => {
    if (!day) return [];
    const unassigned = day.jobs.filter((j) => j.assigned_staff_ids.length === 0);
    const rows = day.staff.map((s) => ({
      id: s.id,
      name: s.name,
      sub: s.on_leave ? "On leave" : s.shifts.length ? s.shifts.map((x) => `${fmtTime(x.starts_at, day.timezone)}–${fmtTime(x.ends_at, day.timezone)}`).join(", ") : "No shift",
      onLeave: s.on_leave,
      jobs: day.jobs.filter((j) => j.assigned_staff_ids.includes(s.id)),
      bookings: day.bookings.filter((b) => b.staff_id === s.id),
    }));
    if (unassigned.length || day.bookings.some((b) => !b.staff_id)) {
      rows.push({ id: "_none", name: "Unassigned", sub: "Scheduled, nobody assigned", onLeave: false, jobs: unassigned, bookings: day.bookings.filter((b) => !b.staff_id) });
    }
    return rows;
  }, [day]);

  async function orderRoutes() {
    if (!day) return;
    setRouting(true);
    try {
      const r = await api<{ order: string[] }>(`/api/jobs/dispatch`, { method: "POST", body: JSON.stringify({ date }) });
      setNotice({ tone: "success", text: r.order.length ? `Route order set for ${r.order.length} job${r.order.length === 1 ? "" : "s"} (nearest first where coordinates exist).` : "No scheduled jobs to order." });
      await load();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not order routes" });
    } finally {
      setRouting(false);
    }
  }

  const span = (DAY_END_H - DAY_START_H) * 60;
  const pos = (iso: string | null, endIso: string | null, tz: string) => {
    if (!iso) return { left: 0, width: 0 };
    const s = Math.max(0, localMinutes(iso, tz) - DAY_START_H * 60);
    const e = endIso ? Math.min(span, localMinutes(endIso, tz) - DAY_START_H * 60) : s + 60;
    return { left: (s / span) * 100, width: Math.max(4, ((Math.max(e, s + 15) - s) / span) * 100) };
  };

  return (
    <PageContainer
      wide
      title="Dispatch"
      description="Assign field jobs to your team, see who is free, and order each day's route."
      icon={<Truck className="h-5 w-5" aria-hidden />}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" touch onClick={() => void orderRoutes()} disabled={routing || !day?.jobs.length}>
            {routing ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Route className="h-4 w-4" aria-hidden />}
            <span className="ml-1">Order routes</span>
          </Button>
          <Button size="sm" touch onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            <span className="ml-1">New job</span>
          </Button>
        </div>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon-sm" touch onClick={() => go(shiftDay(date, -1))} aria-label="Previous day">
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </Button>
        <Input type="date" value={date} onChange={(e) => e.target.value && go(e.target.value)} aria-label="Day" className="w-auto" />
        <Button variant="outline" size="icon-sm" touch onClick={() => go(shiftDay(date, 1))} aria-label="Next day">
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Button>
        <Button variant="ghost" size="sm" touch onClick={() => go(ymd(new Date()))}>
          Today
        </Button>
        <Button variant="ghost" size="icon-sm" touch onClick={() => void load()} aria-label="Refresh">
          <RefreshCw className="h-4 w-4" aria-hidden />
        </Button>
        {day && <span className="text-xs text-muted-foreground">Times in {day.timezone}</span>}
      </div>

      {notice && (
        <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">
          {notice.text}
        </Banner>
      )}

      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !day ? (
        <Loading label="Loading dispatch board…" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
          <section aria-labelledby="lanes-h" className="min-w-0">
            <h2 id="lanes-h" className="mb-2 text-sm font-semibold">
              Team · {day.jobs.length} job{day.jobs.length === 1 ? "" : "s"}, {day.bookings.length} booking{day.bookings.length === 1 ? "" : "s"}
            </h2>
            {lanes.length === 0 ? (
              <Empty title="No staff yet" text="Add people under Workforce → Staff to dispatch jobs to them." />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border">
                <div className="min-w-[720px]">
                  <div className="flex border-b border-border bg-secondary/40 text-[11px] text-muted-foreground" aria-hidden>
                    <div className="w-40 shrink-0 px-3 py-1">Staff</div>
                    <div className="relative h-6 flex-1">
                      {Array.from({ length: DAY_END_H - DAY_START_H }, (_, i) => (
                        <span key={i} className="absolute top-1" style={{ left: `${(i / (DAY_END_H - DAY_START_H)) * 100}%` }}>
                          {DAY_START_H + i}:00
                        </span>
                      ))}
                    </div>
                  </div>
                  <ul>
                    {lanes.map((lane) => (
                      <li key={lane.id} className={cn("flex border-b border-border last:border-0", lane.onLeave && "bg-secondary/30")}>
                        <div className="w-40 shrink-0 px-3 py-2">
                          <p className="truncate text-sm font-medium">{lane.name}</p>
                          <p className="truncate text-[11px] text-muted-foreground">{lane.sub}</p>
                        </div>
                        <div className="relative min-h-14 flex-1" aria-label={`${lane.name} schedule`} role="group">
                          {lane.bookings.map((b) => {
                            const p = pos(b.starts_at, b.ends_at, day.timezone);
                            return (
                              <div
                                key={b.id}
                                className="absolute top-1 h-5 truncate rounded bg-secondary px-1 text-[11px] text-muted-foreground"
                                style={{ left: `${p.left}%`, width: `${p.width}%` }}
                                title={`${b.type_name ?? "Booking"}: ${b.name}`}
                              >
                                {b.type_name ?? "Booking"} · {b.name}
                              </div>
                            );
                          })}
                          {lane.jobs.map((j) => {
                            const p = pos(j.scheduled_start, j.scheduled_end, day.timezone);
                            return (
                              <button
                                key={j.id}
                                type="button"
                                onClick={() => setOpenJob(j.id)}
                                className={cn(
                                  "absolute top-7 h-6 truncate rounded px-1 text-left text-[11px] font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                  j.status === "completed" || j.status === "invoiced" ? "bg-emerald-600" : j.status === "on_site" ? "bg-amber-600" : j.status === "en_route" ? "bg-violet-600" : "bg-primary"
                                )}
                                style={{ left: `${p.left}%`, width: `${p.width}%` }}
                                aria-label={`${j.number} ${j.title}, ${fmtTime(j.scheduled_start, day.timezone)}, ${j.status.replace("_", " ")}`}
                              >
                                {j.route_order ? `${j.route_order}. ` : ""}
                                {j.title}
                              </button>
                            );
                          })}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            <h2 className="mb-2 mt-6 text-sm font-semibold">Jobs on {date}</h2>
            {day.jobs.length === 0 ? (
              <Empty title="Nothing scheduled" text="Assign a job from the tray to put it on the board." />
            ) : (
              <ol className="space-y-2">
                {[...day.jobs]
                  .sort((a, b) => (a.route_order ?? 999) - (b.route_order ?? 999) || (a.scheduled_start ?? "").localeCompare(b.scheduled_start ?? ""))
                  .map((j) => (
                    <li key={j.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3">
                      <span className="w-6 text-xs tabular-nums text-muted-foreground">{j.route_order ?? "–"}</span>
                      <button type="button" className="min-w-0 flex-1 text-left text-sm font-medium hover:underline" onClick={() => setOpenJob(j.id)}>
                        {j.number} · {j.title}
                        <span className="block text-xs font-normal text-muted-foreground">
                          {fmtTime(j.scheduled_start, day.timezone)}–{fmtTime(j.scheduled_end, day.timezone)}
                          {j.address_text ? ` · ${j.address_text}` : ""}
                        </span>
                      </button>
                      <StatusPill status={j.status} map={STATUS_TONE} label={j.status.replace("_", " ")} />
                      <Button variant="outline" size="sm" touch onClick={() => setAssigning(j)}>
                        Reassign
                      </Button>
                    </li>
                  ))}
              </ol>
            )}
          </section>

          <aside aria-labelledby="tray-h">
            <h2 id="tray-h" className="mb-2 text-sm font-semibold">
              Unscheduled · {day.unscheduled.length}
            </h2>
            {day.unscheduled.length === 0 ? (
              <Empty title="Tray is empty" text="New jobs without a time land here." />
            ) : (
              <ul className="space-y-2">
                {day.unscheduled.map((j) => (
                  <li key={j.id} className="rounded-lg border border-border p-3">
                    <button type="button" className="block w-full text-left text-sm font-medium hover:underline" onClick={() => setOpenJob(j.id)}>
                      {j.number} · {j.title}
                    </button>
                    {j.address_text && (
                      <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                        <MapPin className="h-3 w-3" aria-hidden />
                        {j.address_text}
                      </p>
                    )}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <Pill tone={PRIORITY_TONE[j.priority] ?? "neutral"}>{j.priority}</Pill>
                      <Button size="sm" touch onClick={() => setAssigning(j)}>
                        <UserPlus className="h-4 w-4" aria-hidden />
                        <span className="ml-1">Assign</span>
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      )}

      {assigning && day && (
        <AssignDialog
          job={assigning}
          day={day}
          date={date}
          onClose={() => setAssigning(null)}
          onDone={async (msg) => {
            setAssigning(null);
            setNotice(msg);
            await load();
          }}
        />
      )}
      {creating && (
        <CreateJobDialog
          onClose={() => setCreating(false)}
          onCreated={async (job) => {
            setCreating(false);
            setNotice({ tone: "success", text: `${job.number} created. Assign it from the tray.` });
            await load();
          }}
        />
      )}
      {openJob && <JobDrawer jobId={openJob} onClose={() => setOpenJob(null)} onChanged={() => void load()} />}
    </PageContainer>
  );
}

interface ConflictInfo {
  conflicts?: Array<{ staff_id: string; reason: string }>;
  resourceConflicts?: string[];
}

function AssignDialog({ job, day, date, onClose, onDone }: { job: JobDTO; day: DispatchDay; date: string; onClose: () => void; onDone: (n: Notice) => Promise<void> }) {
  const initialTime = job.scheduled_start ? new Intl.DateTimeFormat("en-GB", { timeZone: day.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(job.scheduled_start)) : "09:00";
  const [staffId, setStaffId] = useState(job.assigned_staff_ids[0] ?? day.staff[0]?.id ?? "");
  const [time, setTime] = useState(initialTime);
  const [duration, setDuration] = useState(job.scheduled_start && job.scheduled_end ? String(Math.round((Date.parse(job.scheduled_end) - Date.parse(job.scheduled_start)) / 60000)) : "60");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const names = new Map(day.staff.map((s) => [s.id, s.name]));

  async function submit(force: boolean) {
    setBusy(true);
    setError(null);
    try {
      // Wall-clock time in the org timezone → instant: resolve the offset via Intl.
      const guess = new Date(`${date}T${time}:00Z`);
      const shown = new Intl.DateTimeFormat("en-GB", { timeZone: day.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(guess);
      const get = (t: string) => Number(shown.find((p) => p.type === t)?.value ?? 0);
      const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
      const start = new Date(guess.getTime() - (asUtc - guess.getTime()));
      const res = await fetch(`/api/jobs/${job.id}/schedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduled_start: start.toISOString(), duration_minutes: Math.max(5, Number(duration) || 60), assigned_staff_ids: staffId ? [staffId] : [], force }),
      });
      const data = (await res.json().catch(() => ({}))) as { detail?: string; conflicts?: ConflictInfo };
      if (res.status === 409 && data.conflicts) {
        setConflict(data.conflicts);
        return;
      }
      if (!res.ok) throw new Error(data.detail ?? `Request failed (${res.status})`);
      await onDone({ tone: force ? "warn" : "success", text: `${job.number} assigned${staffId ? ` to ${names.get(staffId) ?? "staff"}` : ""}${force ? " despite a conflict" : ""}.` });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not assign");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Assign ${job.number}`} description={job.title} onClose={onClose}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Technician" className="sm:col-span-3">
          <Select value={staffId} onChange={(e) => { setStaffId(e.target.value); setConflict(null); }}>
            <option value="">Nobody yet</option>
            {day.staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.on_leave ? " (on leave)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={`Start (${date})`}>
          <Input type="time" value={time} onChange={(e) => { setTime(e.target.value); setConflict(null); }} required />
        </Field>
        <Field label="Duration (min)">
          <Input type="number" min={5} max={1440} step={5} value={duration} onChange={(e) => { setDuration(e.target.value); setConflict(null); }} />
        </Field>
      </div>
      {conflict && (
        <Banner tone="warn" className="mt-3">
          {(conflict.conflicts ?? []).map((c) => `${names.get(c.staff_id) ?? "Staff"} is ${c.reason.replace("_", " ")}`).join("; ") || "The vehicle is already booked"}. Pick another time or assign anyway.
        </Banner>
      )}
      {error && (
        <Banner tone="error" className="mt-3">
          {error}
        </Banner>
      )}
      <DialogFooter>
        <Button variant="ghost" onClick={onClose} touch>
          Cancel
        </Button>
        {conflict ? (
          <Button variant="destructive" onClick={() => void submit(true)} disabled={busy} touch>
            Assign anyway
          </Button>
        ) : (
          <Button onClick={() => void submit(false)} disabled={busy} touch>
            {busy ? "Checking…" : "Assign"}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}

function CreateJobDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (j: JobDTO) => Promise<void> }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [line1, setLine1] = useState("");
  const [city, setCity] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [priority, setPriority] = useState("normal");
  const [templateId, setTemplateId] = useState("");
  const [bookingId, setBookingId] = useState("");
  const [templates, setTemplates] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ templates: Array<{ id: string; name: string }> }>("/api/jobs/templates")
      .then((r) => setTemplates(r.templates))
      .catch(() => setTemplates([]));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (bookingId.trim()) {
        const r = await api<{ job: JobDTO }>("/api/jobs/from", { method: "POST", body: JSON.stringify({ kind: "booking", id: bookingId.trim(), ...(templateId ? { checklist_template_id: templateId } : {}) }) });
        await onCreated(r.job);
        return;
      }
      const latN = lat.trim() ? Number(lat) : null;
      const lngN = lng.trim() ? Number(lng) : null;
      const r = await api<{ job: JobDTO }>("/api/jobs", {
        method: "POST",
        body: JSON.stringify({
          title,
          description: description || null,
          priority,
          site_address: line1 || city ? { line1: line1 || null, city: city || null } : null,
          lat: Number.isFinite(latN) ? latN : null,
          lng: Number.isFinite(lngN) ? lngN : null,
          ...(templateId ? { checklist_template_id: templateId } : {}),
        }),
      });
      await onCreated(r.job);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the job");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="New job" description="Create a field job, or turn an existing booking into one." onClose={onClose} size="lg">
      <form onSubmit={(e) => void submit(e)} className="grid gap-3 sm:grid-cols-2">
        <Field label="From booking (id, optional)" hint="Keeps the booking's time and assignee." className="sm:col-span-2">
          <Input value={bookingId} onChange={(e) => setBookingId(e.target.value)} maxLength={100} />
        </Field>
        <Field label="Title" required={!bookingId} className="sm:col-span-2">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} required={!bookingId} maxLength={200} />
        </Field>
        <Field label="Description" className="sm:col-span-2">
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={5000} />
        </Field>
        <Field label="Street address">
          <Input value={line1} onChange={(e) => setLine1(e.target.value)} maxLength={200} autoComplete="street-address" />
        </Field>
        <Field label="City">
          <Input value={city} onChange={(e) => setCity(e.target.value)} maxLength={120} />
        </Field>
        <Field label="Latitude" hint="Optional; used for route ordering.">
          <Input inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} />
        </Field>
        <Field label="Longitude">
          <Input inputMode="decimal" value={lng} onChange={(e) => setLng(e.target.value)} />
        </Field>
        <Field label="Priority">
          <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
            {["low", "normal", "high", "urgent"].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Checklist template">
          <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            <option value="">None</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        {error && (
          <Banner tone="error" className="sm:col-span-2">
            {error}
          </Banner>
        )}
        <div className="sm:col-span-2">
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} touch>
              Cancel
            </Button>
            <Button type="submit" disabled={busy} touch>
              <FileText className="h-4 w-4" aria-hidden />
              <span className="ml-1">{busy ? "Creating…" : "Create job"}</span>
            </Button>
          </DialogFooter>
        </div>
      </form>
    </Dialog>
  );
}
