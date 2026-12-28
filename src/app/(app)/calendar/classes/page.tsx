"use client";

import { Suspense, useCallback, useEffect, useId, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarRange, Check, Loader2, Plus, RefreshCw, UserX, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, Drawer } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill, type Tone } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";
import { fmtMinorMoney, inputMinor, minorStep, minorToText } from "@/lib/money/minor";
import type { SeatRow, SessionRow, SessionView, WaitlistRow } from "@/lib/scheduling/classes";
import type { ResourceDTO } from "@/lib/scheduling/resources";
import type { TypeConfig } from "@/lib/scheduling/availability";
import { RESOURCE_KINDS, STAFF_MODES_LABEL } from "./labels";
import { PacksTab } from "./packs-tab";
import { TermsTab } from "./terms-tab";
import { AccessPanel } from "./access-panel";
import { OnlinePayPanel } from "./online-pay-panel";
import { CancelSeatDialog } from "./cancel-seat-dialog";

type Tab = "classes" | "resources" | "staffing" | "packs" | "terms";
type Notice = { tone: "success" | "error" | "warn"; text: string };
interface BookingType {
  id: string;
  name: string;
  slug: string;
  duration_minutes: number;
  currency?: string | null;
  price_minor?: number | string | null;
}
interface Staff {
  id: string;
  display_name: string;
}

const SEAT_TONE: Record<string, Tone> = { booked: "info", attended: "success", no_show: "danger", cancelled: "neutral" };
const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function ClassesPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Classes & resources"><Loading label="Loading…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = raw === "resources" || raw === "staffing" || raw === "packs" || raw === "terms" ? raw : "classes";
  const [types, setTypes] = useState<BookingType[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [resources, setResources] = useState<ResourceDTO[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);

  const loadShared = useCallback(async () => {
    const [t, s, r] = await Promise.all([
      api<{ types: BookingType[] }>("/api/calendar/booking-types").catch(() => ({ types: [] as BookingType[] })),
      api<{ staff: Staff[] }>("/api/workforce/staff").catch(() => ({ staff: [] as Staff[] })),
      api<{ resources: ResourceDTO[] }>("/api/scheduling/resources").catch(() => ({ resources: [] as ResourceDTO[] })),
    ]);
    setTypes(t.types);
    setStaff(s.staff);
    setResources(r.resources);
  }, []);
  useEffect(() => {
    void loadShared();
  }, [loadShared]);

  return (
    <PageContainer
      wide
      title="Classes & resources"
      description="Group sessions with seats and waitlists, rooms and equipment, staff assignment and session packs."
      icon={<CalendarRange className="h-5 w-5" aria-hidden />}
      actions={
        <Button asChild variant="outline" size="sm" touch>
          <a href="/calendar">Back to calendar</a>
        </Button>
      }
    >
      <Tabs
        id="sched"
        label="Scheduling sections"
        value={tab}
        onChange={(t) => router.replace(t === "classes" ? "/calendar/classes" : `/calendar/classes?tab=${t}`)}
        tabs={[
          { id: "classes", label: "Classes" },
          { id: "resources", label: "Resources", count: resources.length },
          { id: "staffing", label: "Staff & capacity" },
          { id: "packs", label: "Session packs" },
          { id: "terms", label: "Terms & courses" },
        ]}
      />
      {notice && (
        <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mt-4">
          {notice.text}
        </Banner>
      )}
      <TabPanel id="sched" value={tab} className="mt-4">
        {tab === "classes" && <ClassesTab types={types} staff={staff} resources={resources} onNotice={setNotice} />}
        {tab === "resources" && <ResourcesTab resources={resources} onChanged={loadShared} onNotice={setNotice} />}
        {tab === "staffing" && <StaffingTab types={types} staff={staff} resources={resources} onNotice={setNotice} />}
        {tab === "packs" && <PacksTab types={types} onNotice={setNotice} />}
        {tab === "terms" && <TermsTab onNotice={setNotice} />}
      </TabPanel>
    </PageContainer>
  );
}

/* ---------- classes ---------- */

function ClassesTab({ types, staff, resources, onNotice }: { types: BookingType[]; staff: Staff[]; resources: ResourceDTO[]; onNotice: (n: Notice) => void }) {
  const [sessions, setSessions] = useState<SessionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setSessions((await api<{ sessions: SessionView[] }>("/api/scheduling/sessions")).sessions);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load sessions");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button size="sm" touch onClick={() => setCreating(true)} disabled={types.length === 0}>
          <Plus className="h-4 w-4" aria-hidden />
          <span className="ml-1">Schedule class</span>
        </Button>
        <Button variant="ghost" size="icon-sm" touch aria-label="Refresh" onClick={() => void load()}>
          <RefreshCw className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      {types.length === 0 && <Banner tone="info" className="mb-3">Create a booking type on the calendar first; classes use its name, length and price.</Banner>}
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !sessions ? (
        <Loading label="Loading sessions…" />
      ) : sessions.length === 0 ? (
        <Empty icon={<Users className="h-6 w-6" aria-hidden />} title="No upcoming classes" text="Schedule a single session or a weekly timetable." />
      ) : (
        <TableScroller label="Class sessions">
          <table className="w-full text-sm">
            <thead className={THEAD}>
              <tr>
                <th className={TH}>When</th>
                <th className={TH}>Class</th>
                <th className={TH}>Instructor</th>
                <th className={TH}>Room</th>
                <th className={TH}>Seats</th>
                <th className={TH}>Status</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id} className="border-t border-border">
                  <td className="px-3 py-2 whitespace-nowrap">
                    <button type="button" className="text-left font-medium hover:underline" onClick={() => setOpen(s.id)}>
                      {fmt(s.starts_at)}
                    </button>
                  </td>
                  <td className="px-3 py-2">{s.type_name}</td>
                  <td className="px-3 py-2">{s.staff_name ?? "—"}</td>
                  <td className="px-3 py-2">{s.resource_name ?? "—"}</td>
                  <td className="px-3 py-2 tabular-nums">
                    {s.booked_count}/{s.capacity}
                    {s.waitlist_count > 0 && <span className="ml-1 text-xs text-muted-foreground">+{s.waitlist_count} waiting</span>}
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill status={s.status} map={{ scheduled: "info", completed: "success", cancelled: "neutral" }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {creating && (
        <SessionDialog
          types={types}
          staff={staff}
          resources={resources}
          onClose={() => setCreating(false)}
          onDone={async (n) => {
            setCreating(false);
            onNotice(n);
            await load();
          }}
        />
      )}
      {open && <RosterDrawer sessionId={open} onClose={() => setOpen(null)} onChanged={() => void load()} />}
    </div>
  );
}

function SessionDialog({ types, staff, resources, onClose, onDone }: { types: BookingType[]; staff: Staff[]; resources: ResourceDTO[]; onClose: () => void; onDone: (n: Notice) => Promise<void> }) {
  const [typeId, setTypeId] = useState(types[0]?.id ?? "");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [time, setTime] = useState("18:00");
  const [capacity, setCapacity] = useState("10");
  const [staffId, setStaffId] = useState("");
  const [resourceId, setResourceId] = useState("");
  const [repeat, setRepeat] = useState(false);
  const [freq, setFreq] = useState("weekly");
  const [count, setCount] = useState("8");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const [hh, mm] = time.split(":").map(Number);
      const common = { booking_type_id: typeId, capacity: Math.max(1, Number(capacity) || 1), staff_id: staffId || null, resource_id: resourceId || null };
      if (repeat) {
        const r = await api<{ sessions: SessionRow[]; skipped: Array<{ starts_at: string; reason: string }> }>("/api/scheduling/sessions", {
          method: "POST",
          body: JSON.stringify({ ...common, freq, weekdays: [new Date(`${date}T12:00:00Z`).getUTCDay()], start_date: date, start_minute: hh * 60 + mm, count: Math.max(1, Number(count) || 1) }),
        });
        await onDone({ tone: r.skipped.length ? "warn" : "success", text: `${r.sessions.length} sessions scheduled.${r.skipped.length ? ` ${r.skipped.length} skipped (instructor or room busy): ${r.skipped.map((s) => fmt(s.starts_at)).join(", ")}` : ""}` });
      } else {
        // Wall-clock in the browser's zone; the calendar timezone governs recurring timetables.
        const start = new Date(`${date}T${time}:00`);
        await api("/api/scheduling/sessions", { method: "POST", body: JSON.stringify({ ...common, starts_at: start.toISOString() }) });
        await onDone({ tone: "success", text: "Session scheduled." });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not schedule");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Schedule class" onClose={onClose} size="lg">
      <form onSubmit={(e) => void submit(e)} className="grid gap-3 sm:grid-cols-2">
        <Field label="Class (booking type)" className="sm:col-span-2">
          <Select value={typeId} onChange={(e) => setTypeId(e.target.value)} required>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.duration_minutes} min)
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Date">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </Field>
        <Field label="Start time">
          <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
        </Field>
        <Field label="Seats">
          <Input type="number" min={1} max={1000} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
        </Field>
        <Field label="Instructor">
          <Select value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">None</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.display_name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Room / equipment" className="sm:col-span-2">
          <Select value={resourceId} onChange={(e) => setResourceId(e.target.value)}>
            <option value="">None</option>
            {resources.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.kind}, holds {r.capacity})
              </option>
            ))}
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <Checkbox label="Repeat (timetable)" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />
        </div>
        {repeat && (
          <>
            <Field label="Every">
              <Select value={freq} onChange={(e) => setFreq(e.target.value)}>
                <option value="weekly">Week</option>
                <option value="fortnightly">Two weeks</option>
                <option value="monthly">Month</option>
              </Select>
            </Field>
            <Field label="Occurrences">
              <Input type="number" min={1} max={104} value={count} onChange={(e) => setCount(e.target.value)} />
            </Field>
          </>
        )}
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
            <Button type="submit" disabled={busy || !typeId} touch>
              {busy ? "Scheduling…" : "Schedule"}
            </Button>
          </DialogFooter>
        </div>
      </form>
    </Dialog>
  );
}

function RosterDrawer({ sessionId, onClose, onChanged }: { sessionId: string; onClose: () => void; onChanged: () => void }) {
  const headingId = useId();
  const [data, setData] = useState<{ session: SessionRow; seats: SeatRow[]; waitlist: WaitlistRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState<Notice | null>(null);
  const [notes, setNotes] = useState<Record<string, { membership: string | null; discount_percent: number | null; enrolled: boolean }>>({});
  const [cancelling, setCancelling] = useState<SeatRow | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api(`/api/scheduling/sessions/${sessionId}`));
      // What covered each seat (membership, enrolment, member rate); a missing answer just shows no notes.
      api<{ notes: typeof notes }>(`/api/scheduling/seat-notes?session_id=${encodeURIComponent(sessionId)}`).then((r) => setNotes(r.notes)).catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the roster");
    }
  }, [sessionId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setMsg(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setMsg({ tone: "error", text: e instanceof Error ? e.message : "That didn't work" });
    } finally {
      setBusy(null);
    }
  }

  const s = data?.session;
  return (
    <Drawer
      labelledBy={headingId}
      onClose={onClose}
      header={
        <div>
          <h2 id={headingId} className="text-base font-semibold">
            Roster
          </h2>
          {s && (
            <p className="text-xs text-muted-foreground">
              {fmt(s.starts_at)} · {s.booked_count}/{s.capacity} booked
            </p>
          )}
        </div>
      }
      footer={
        s && s.status === "scheduled" ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void act("complete", () => api(`/api/scheduling/sessions/${s.id}`, { method: "PATCH", body: JSON.stringify({ action: "complete" }) }))}>
              Mark completed
            </Button>
            <Button size="sm" variant="destructive" touch disabled={busy !== null} onClick={async () => {
              if (await confirmDialog({ title: "Cancel this class?", body: "Everyone booked into this session loses their seat. This cannot be undone.", confirmLabel: "Cancel class", cancelLabel: "Keep class", tone: "danger" }))
                await act("cancel", () => api(`/api/scheduling/sessions/${s.id}`, { method: "PATCH", body: JSON.stringify({ action: "cancel" }) }));
            }}>
              Cancel session
            </Button>
          </div>
        ) : null
      }
    >
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !data ? (
        <Loading label="Loading roster…" />
      ) : (
        <div className="space-y-5 text-sm">
          {msg && <Banner tone={msg.tone}>{msg.text}</Banner>}
          <section aria-label="Attendees">
            {data.seats.length === 0 ? (
              <p className="text-muted-foreground">No one booked yet.</p>
            ) : (
              <ul className="space-y-2">
                {data.seats.map((seat) => (
                  <li key={seat.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="break-words font-medium">{seat.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{seat.email ?? seat.phone ?? ""}</p>
                      {(() => {
                        // On its own wrapping line: a long address must not push "waiting for payment" out of sight.
                        const about = [
                          seat.pack_id && "pack credit",
                          seat.payment?.status === "awaiting" && "waiting for payment",
                          seat.payment && seat.payment.paid_minor > 0 && `paid ${fmtMinorMoney(seat.payment.paid_minor, seat.payment.currency)} online`,
                          notes[seat.id]?.membership && `member (${notes[seat.id].membership})`,
                          notes[seat.id]?.discount_percent && `member rate, ${notes[seat.id].discount_percent}% off`,
                          notes[seat.id]?.enrolled && "enrolled for the term",
                          seat.fee_invoice_id && "no-show fee invoiced",
                        ].filter(Boolean).join(" · ");
                        return about ? <p className="text-xs text-muted-foreground first-letter:uppercase">{about}</p> : null;
                      })()}
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusPill status={seat.status} map={SEAT_TONE} label={seat.status.replace("_", " ")} />
                      <Button size="icon-sm" variant="outline" touch aria-label={`Check in ${seat.name}`} disabled={busy !== null || seat.status === "attended"} onClick={() => void act(seat.id, () => api(`/api/scheduling/seats/${seat.id}`, { method: "PATCH", body: JSON.stringify({ action: "attended" }) }))}>
                        <Check className="h-4 w-4" aria-hidden />
                      </Button>
                      <Button size="icon-sm" variant="outline" touch aria-label={`Mark ${seat.name} as no-show`} disabled={busy !== null || seat.status === "no_show"} onClick={() => void act(seat.id, () => api(`/api/scheduling/seats/${seat.id}`, { method: "PATCH", body: JSON.stringify({ action: "no_show" }) }))}>
                        <UserX className="h-4 w-4" aria-hidden />
                      </Button>
                      <Button size="icon-sm" variant="ghost" touch aria-label={`Cancel ${seat.name}'s seat`} disabled={busy !== null || seat.status !== "booked"} onClick={() => setCancelling(seat)}>
                        <X className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {s?.status === "scheduled" && (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void act("add", () => api(`/api/scheduling/sessions/${sessionId}/seats`, { method: "POST", body: JSON.stringify({ name, email: email || null, waitlist_if_full: true, waive_payment: true }) }).then(() => {
                  setName("");
                  setEmail("");
                }));
              }}
            >
              <Field label="Name" className="min-w-32 flex-1">
                <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
              </Field>
              <Field label="Email" className="min-w-40 flex-1">
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} />
              </Field>
              <Button type="submit" size="sm" touch disabled={busy !== null || !name}>
                {busy === "add" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : "Add attendee"}
              </Button>
            </form>
          )}
          <section aria-labelledby={`${headingId}-wl`}>
            <h3 id={`${headingId}-wl`} className="mb-2 font-semibold">
              Waitlist
            </h3>
            {data.waitlist.length === 0 ? (
              <p className="text-muted-foreground">Nobody waiting.</p>
            ) : (
              <ol className="space-y-1">
                {data.waitlist.map((w) => (
                  <li key={w.id} className="flex items-center justify-between gap-2">
                    <span>
                      {w.position}. {w.name}
                    </span>
                    <span className="flex items-center gap-2">
                      {w.status === "offered" && <Pill tone="accent">offered until {w.offer_expires_at ? new Date(w.offer_expires_at).toLocaleTimeString() : "—"}</Pill>}
                      <Button size="icon-sm" variant="ghost" touch aria-label={`Remove ${w.name} from the waitlist`} disabled={busy !== null} onClick={() => void act(w.id, () => api(`/api/scheduling/waitlist/${w.id}`, { method: "DELETE" }))}>
                        <X className="h-4 w-4" aria-hidden />
                      </Button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
      {cancelling && s && (
        <CancelSeatDialog
          name={cancelling.name}
          started={new Date(s.starts_at).getTime() <= Date.now()}
          hasCredit={Boolean(cancelling.pack_id)}
          paid={cancelling.payment && cancelling.payment.paid_minor > 0 ? fmtMinorMoney(cancelling.payment.paid_minor, cancelling.payment.currency) : null}
          onClose={() => setCancelling(null)}
          onConfirm={async (reason) => {
            await api(`/api/scheduling/seats/${cancelling.id}`, { method: "PATCH", body: JSON.stringify({ action: "cancel", reason }) });
            setCancelling(null);
            await load();
            onChanged();
          }}
        />
      )}
    </Drawer>
  );
}

/* ---------- resources ---------- */

function ResourcesTab({ resources, onChanged, onNotice }: { resources: ResourceDTO[]; onChanged: () => Promise<void>; onNotice: (n: Notice) => void }) {
  const [kind, setKind] = useState("room");
  const [name, setName] = useState("");
  const [capacity, setCapacity] = useState("1");
  const [busy, setBusy] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/scheduling/resources", { method: "POST", body: JSON.stringify({ kind, name, capacity: Math.max(1, Number(capacity) || 1) }) });
      setName("");
      await onChanged();
      onNotice({ tone: "success", text: "Resource added." });
    } catch (err) {
      onNotice({ tone: "error", text: err instanceof Error ? err.message : "Could not add" });
    } finally {
      setBusy(false);
    }
  }

  async function deactivate(r: ResourceDTO) {
    if (!(await confirmDialog({ title: `Stop using ${r.name}?`, body: "It will no longer be offered for new classes or bookings.", confirmLabel: "Deactivate", tone: "danger" }))) return;
    try {
      await api(`/api/scheduling/resources/${r.id}`, { method: "PATCH", body: JSON.stringify({ active: false }) });
      await onChanged();
    } catch (err) {
      onNotice({ tone: "error", text: err instanceof Error ? err.message : "Could not update" });
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={(e) => void add(e)} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-4">
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            {RESOURCE_KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Name" className="sm:col-span-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
        </Field>
        <Field label="Holds (people / units)">
          <Input type="number" min={1} max={10000} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
        </Field>
        <div className="sm:col-span-4">
          <Button data-creates type="submit" size="sm" touch disabled={busy || !name}>
            Add resource
          </Button>
        </div>
      </form>
      {resources.length === 0 ? (
        <Empty title="No resources" text="Add rooms, equipment or vehicles that bookings and jobs must reserve." />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {resources.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div>
                <p className="font-medium">{r.name}</p>
                <p className="text-xs text-muted-foreground">
                  {RESOURCE_KINDS.find((k) => k.id === r.kind)?.label ?? r.kind} · holds {r.capacity}
                  {r.location_id ? " · has stock location" : ""}
                </p>
              </div>
              <Button size="sm" variant="ghost" touch onClick={() => void deactivate(r)}>
                Deactivate
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- staffing ---------- */

function StaffingTab({ types, staff, resources, onNotice }: { types: BookingType[]; staff: Staff[]; resources: ResourceDTO[]; onNotice: (n: Notice) => void }) {
  const [typeId, setTypeId] = useState(types[0]?.id ?? "");
  const [cfg, setCfg] = useState<TypeConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const workspaceCurrency = useWorkspaceCurrency();
  const feeCurrency = types.find((t) => t.id === typeId)?.currency || workspaceCurrency;
  // What is typed in the fee box; null shows the saved amount.
  const [feeText, setFeeText] = useState<string | null>(null);

  useEffect(() => {
    if (!typeId && types[0]) setTypeId(types[0].id);
  }, [types, typeId]);
  useEffect(() => {
    if (!typeId) return;
    setCfg(null);
    setFeeText(null);
    api<{ config: TypeConfig }>(`/api/scheduling/booking-types/${typeId}/config`)
      .then((r) => setCfg(r.config))
      .catch(() => setCfg(null));
  }, [typeId]);

  async function save() {
    if (!cfg) return;
    setBusy(true);
    try {
      const r = await api<{ config: TypeConfig }>(`/api/scheduling/booking-types/${typeId}/config`, {
        method: "PUT",
        body: JSON.stringify({
          staff_mode: cfg.staffMode,
          staff_ids: cfg.staffIds,
          capacity: cfg.capacity,
          requires_payment: cfg.requiresPayment,
          no_show_fee_minor: cfg.noShowFeeMinor,
          resources: cfg.resources.map((x) => ({ resource_id: x.resource_id, required: x.required })),
        }),
      });
      setCfg(r.config);
      onNotice({ tone: "success", text: "Scheduling rules saved." });
    } catch (err) {
      onNotice({ tone: "error", text: err instanceof Error ? err.message : "Could not save" });
    } finally {
      setBusy(false);
    }
  }

  if (types.length === 0) return <Empty title="No booking types" text="Create one on the calendar first." />;
  return (
    <div className="max-w-2xl space-y-4">
      <Field label="Booking type">
        <Select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      {!cfg ? (
        <Loading label="Loading rules…" />
      ) : (
        <>
          <Field label="Who takes these bookings" hint="Taking turns gives each booking to whoever has had the fewest in the last 30 days. Everyone together only offers times when all of them are free.">
            <Select value={cfg.staffMode} onChange={(e) => setCfg({ ...cfg, staffMode: e.target.value as TypeConfig["staffMode"] })}>
              {STAFF_MODES_LABEL.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
          <fieldset>
            <legend className="mb-1 text-xs font-medium">Who can take it</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-1">
            {staff.length === 0 && <p className="text-xs text-muted-foreground">No staff profiles yet.</p>}
            {staff.map((s) => (
              <Checkbox
                key={s.id}
                label={s.display_name}
                checked={cfg.staffIds.includes(s.id)}
                onChange={(e) => setCfg({ ...cfg, staffIds: e.target.checked ? [...cfg.staffIds, s.id] : cfg.staffIds.filter((x) => x !== s.id) })}
              />
            ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-1 text-xs font-medium">Rooms and equipment it needs</legend>
            {resources.length === 0 && <p className="text-xs text-muted-foreground">No resources yet.</p>}
            <div className="flex flex-wrap gap-x-5 gap-y-1">
            {resources.map((r) => (
              <Checkbox
                key={r.id}
                label={`${r.name} (${(RESOURCE_KINDS.find((k) => k.id === r.kind)?.label ?? r.kind).toLowerCase()})`}
                checked={cfg.resources.some((x) => x.resource_id === r.id)}
                onChange={(e) => setCfg({ ...cfg, resources: e.target.checked ? [...cfg.resources, { resource_id: r.id, required: true }] : cfg.resources.filter((x) => x.resource_id !== r.id) })}
              />
            ))}
            </div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Seats per slot" hint="1 = private appointment; more = group.">
              <Input type="number" min={1} max={1000} value={cfg.capacity} onChange={(e) => setCfg({ ...cfg, capacity: Math.max(1, Number(e.target.value) || 1) })} />
            </Field>
            <Field label={`No-show fee (${feeCurrency})`} hint="Invoiced when someone books a class and does not turn up. Leave empty for no fee.">
              <Input
                type="number"
                min={0}
                step={minorStep(feeCurrency)}
                value={feeText ?? (cfg.noShowFeeMinor == null ? "" : minorToText(cfg.noShowFeeMinor, feeCurrency))}
                onChange={(e) => {
                  setFeeText(e.target.value);
                  setCfg({ ...cfg, noShowFeeMinor: e.target.value === "" ? null : Math.max(0, inputMinor(e.target.value, feeCurrency)) });
                }}
              />
            </Field>
          </div>
          <div>
            <Checkbox label="Classes need a session pack credit to book" checked={cfg.requiresPayment} onChange={(e) => setCfg({ ...cfg, requiresPayment: e.target.checked })} />
          </div>
          <Button size="sm" touch onClick={() => void save()} disabled={busy}>
            {busy ? "Saving…" : "Save rules"}
          </Button>
          <AccessPanel typeId={typeId} onNotice={onNotice} />
          <OnlinePayPanel
            typeId={typeId}
            typeName={types.find((t) => t.id === typeId)?.name ?? "Class"}
            priceMinor={Number(types.find((t) => t.id === typeId)?.price_minor ?? 0) || null}
            currency={types.find((t) => t.id === typeId)?.currency}
            onNotice={onNotice}
          />
        </>
      )}
    </div>
  );
}
