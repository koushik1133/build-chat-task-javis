"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Loader2, Plus, RefreshCw, UserMinus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter, Drawer } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { CustomerPicker, type PickedCustomer } from "@/components/billing/customer-picker";
import { api } from "@/components/finance/shared";
import { sessionStart } from "./session-start";
import { TuitionDialog } from "./tuition-dialog";
import type { EnrolmentDTO, SeriesView, Skipped } from "@/lib/scheduling/enrolments";

type Notice = { tone: "success" | "error" | "warn"; text: string };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

function pattern(s: SeriesView): string {
  const every = s.freq === "weekly" ? "Every week" : s.freq === "fortnightly" ? "Every two weeks" : "Every month";
  return s.freq === "monthly" ? `${every} at ${clock(s.start_minute)}` : `${every} on ${s.weekdays.map((d) => DAYS[d]).join(", ") || "the start day"} at ${clock(s.start_minute)}`;
}

/** Skipped sessions, said in plain words: the class was full. */
export function skippedText(skipped: Skipped[]): string {
  if (skipped.length === 0) return "";
  const full = skipped.filter((s) => s.reason === "full").length;
  const parts: string[] = [];
  if (full > 0) parts.push(`${full} session${full === 1 ? " was" : "s were"} full`);
  const other = skipped.length - full;
  if (other > 0) parts.push(`${other} could not be booked`);
  return ` ${parts.join(" and ")}: ${skipped.slice(0, 4).map((s) => when(s.starts_at)).join(", ")}${skipped.length > 4 ? "…" : ""}. They are tried again automatically.`;
}

/** Repeating classes: enrol a customer once for the whole term, see who is enrolled, add sessions that seat them too. */
export function TermsTab({ onNotice }: { onNotice: (n: Notice) => void }) {
  const [series, setSeries] = useState<SeriesView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<SeriesView | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setSeries((await api<{ series: SeriesView[] }>("/api/scheduling/class-series")).series);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the timetables");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Enrol a customer once and they are seated in every session of the timetable. Make a timetable with Repeat ticked when you schedule a class.</p>
        <Button variant="ghost" size="icon-sm" touch aria-label="Refresh" onClick={() => void load()}><RefreshCw className="h-4 w-4" aria-hidden /></Button>
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !series ? (
        <Loading label="Loading timetables…" />
      ) : series.length === 0 ? (
        <Empty icon={<Users className="h-6 w-6" aria-hidden />} title="No repeating classes" text="Schedule a class with Repeat ticked to make a term or course people can be enrolled in." />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {series.map((s) => (
            <li key={s.id} className="rounded-lg border border-border p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate font-semibold">{s.type_name ?? "Class"}</h3>
                  <p className="text-xs text-muted-foreground">{pattern(s)}</p>
                </div>
                <Pill tone={s.enrolled > 0 ? "info" : "neutral"}>{s.enrolled} enrolled</Pill>
              </div>
              <p className="mt-2 text-sm">
                {s.upcoming} session{s.upcoming === 1 ? "" : "s"} to go{s.next_at ? `, next ${when(s.next_at)}` : ""}{s.last_at ? `, last ${day(s.last_at)}` : ""}
              </p>
              <Button className="mt-3" size="sm" variant="outline" touch onClick={() => setOpen(s)}>Enrolments and sessions</Button>
            </li>
          ))}
        </ul>
      )}
      {open && <SeriesDrawer series={open} onClose={() => { setOpen(null); void load(); }} onNotice={onNotice} />}
    </div>
  );
}

function SeriesDrawer({ series, onClose, onNotice }: { series: SeriesView; onClose: () => void; onNotice: (n: Notice) => void }) {
  const headingId = useId();
  const [people, setPeople] = useState<EnrolmentDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [billing, setBilling] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setPeople((await api<{ enrolments: EnrolmentDTO[] }>(`/api/scheduling/enrolments?recurrence_id=${encodeURIComponent(series.id)}`)).enrolments);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load who is enrolled");
    }
  }, [series.id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function remove(p: EnrolmentDTO) {
    const ok = await confirmDialog({ title: `Remove ${p.name} from the timetable?`, body: `Their ${p.upcoming_seats} seat${p.upcoming_seats === 1 ? "" : "s"} in sessions still to come are released. Sessions that already started keep their attendance. Automatic billing stops, and unpaid invoices for later weeks or months are cancelled.`, confirmLabel: "Remove", tone: "danger" });
    if (!ok) return;
    setBusy(p.id);
    try {
      const r = await api<{ removed: number; kept: number }>(`/api/scheduling/enrolments/${p.id}`, { method: "DELETE" });
      onNotice({ tone: "success", text: `${p.name} is no longer enrolled. ${r.removed} seat${r.removed === 1 ? "" : "s"} released${r.kept > 0 ? `, ${r.kept} past session${r.kept === 1 ? "" : "s"} kept` : ""}.` });
      await load();
    } catch (e) {
      onNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not remove them" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Drawer
      labelledBy={headingId}
      onClose={onClose}
      header={
        <div>
          <h2 id={headingId} className="text-base font-semibold">{series.type_name ?? "Class"}</h2>
          <p className="text-xs text-muted-foreground">{pattern(series)} · {series.upcoming} to go</p>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" touch onClick={() => setEnrolling(true)}><Plus className="h-4 w-4" aria-hidden /> Enrol a customer</Button>
          <Button data-creates size="sm" variant="outline" touch onClick={() => setAdding(true)}>Add a session</Button>
        </div>
        {error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : !people ? (
          <Loading label="Loading…" />
        ) : people.length === 0 ? (
          <p className="text-muted-foreground">Nobody is enrolled yet.</p>
        ) : (
          <ul className="space-y-2" aria-label="Enrolled">
            {people.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="break-words font-medium">{p.name}</p>
                  {p.email && <p className="truncate text-xs text-muted-foreground">{p.email}</p>}
                  <p className="text-xs text-muted-foreground">
                    {p.upcoming_seats} seat{p.upcoming_seats === 1 ? "" : "s"} to come
                    {p.from_at ? ` · from ${day(p.from_at)}` : ""}{p.to_at ? ` · until ${day(new Date(new Date(p.to_at).getTime() - 1).toISOString())}` : ""}
                  </p>
                </div>
                <Button size="sm" variant="outline" touch onClick={() => setBilling(p.id)} aria-label={`Automatic billing for ${p.name}`}>Billing</Button>
                <Button size="sm" variant="ghost" touch disabled={busy === p.id} onClick={() => void remove(p)} aria-label={`Remove ${p.name} from the timetable`}>
                  {busy === p.id ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <UserMinus className="h-4 w-4" aria-hidden />}
                  <span className="ms-1">Remove</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {billing && <TuitionDialog enrolmentId={billing} onClose={() => setBilling(null)} onSaved={(text) => { setBilling(null); onNotice({ tone: "success", text }); }} />}
      {enrolling && (
        <EnrolDialog
          series={series}
          onClose={() => setEnrolling(false)}
          onDone={async (n) => {
            setEnrolling(false);
            onNotice(n);
            await load();
          }}
        />
      )}
      {adding && (
        <AddSessionDialog
          series={series}
          onClose={() => setAdding(false)}
          onDone={async (n) => {
            setAdding(false);
            onNotice(n);
            await load();
          }}
        />
      )}
    </Drawer>
  );
}

function EnrolDialog({ series, onClose, onDone }: { series: SeriesView; onClose: () => void; onDone: (n: Notice) => Promise<void> }) {
  const group = useId();
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [contact, setContact] = useState<PickedCustomer | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = mode === "existing" ? Boolean(contact) : name.trim().length > 0 && /.+@.+\..+/.test(email.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ enrolment: EnrolmentDTO; seated: number; skipped: Skipped[] }>("/api/scheduling/enrolments", {
        method: "POST",
        body: JSON.stringify({ recurrence_id: series.id, ...(mode === "existing" ? { contact_id: contact?.id } : { contact: { name: name.trim(), email: email.trim() } }), from_date: from || null, to_date: to || null }),
      });
      await onDone({ tone: r.skipped.length > 0 ? "warn" : "success", text: `${r.enrolment.name} is enrolled and seated in ${r.seated} session${r.seated === 1 ? "" : "s"}.${skippedText(r.skipped)}` });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not enrol them");
      setBusy(false);
    }
  }

  const choice = "flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 sm:min-h-0 sm:py-1.5";
  return (
    <Dialog title="Enrol a customer" description={`${series.type_name ?? "Class"}: seated in every session still to come, including ones you add later.`} onClose={onClose} size="md">
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <fieldset className="space-y-2">
          <legend className="mb-1 text-xs font-medium">Customer</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Customer">
            <label className={choice}><input type="radio" name={`${group}-who`} checked={mode === "existing"} onChange={() => setMode("existing")} /> Existing</label>
            <label className={choice}><input type="radio" name={`${group}-who`} checked={mode === "new"} onChange={() => setMode("new")} /> New customer</label>
          </div>
          {mode === "existing" ? (
            <Field label="Find customer"><CustomerPicker value={contact} onChange={setContact} emptyText="No customer matches. Check the spelling, or choose New customer." /></Field>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoComplete="off" /></Field>
              <Field label="Email" required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} autoComplete="off" /></Field>
            </div>
          )}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From" hint="Leave empty to start with the next session."><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Until" hint="Leave empty for the whole series."><Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !ok}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Enrol</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function AddSessionDialog({ series, onClose, onDone }: { series: SeriesView; onClose: () => void; onDone: (n: Notice) => Promise<void> }) {
  const [date, setDate] = useState("");
  const [time, setTime] = useState(clock(series.start_minute));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!series.booking_type_id) return;
    setBusy(true);
    setError(null);
    try {
      // The time is prefilled from the timetable, so it is read on the timetable's clock, not this device's.
      const start = sessionStart(date, time, series.timezone);
      await api("/api/scheduling/sessions", { method: "POST", body: JSON.stringify({ booking_type_id: series.booking_type_id, starts_at: start.toISOString(), recurrence_id: series.id }) });
      await onDone({ tone: "success", text: `Session added on ${when(start.toISOString())}. Everyone enrolled is seated in it.` });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the session");
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add a session" description="One more session in this timetable. Everyone enrolled is seated in it." onClose={onClose} size="sm">
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date" required><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
          <Field label="Start time" required hint={series.timezone.replace(/_/g, " ")}><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} required /></Field>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !date || !series.booking_type_id}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Add session</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
