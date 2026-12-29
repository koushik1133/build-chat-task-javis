"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarPlus, Mail } from "lucide-react";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/components/finance/shared";
import { DUE_BACK_SEND_MAX, DUE_BACK_SKIP_TEXT, type DueBackPerson, type DueBackSkip } from "@/lib/calendar/due-back-pure";

interface SendReply {
  sent: Array<{ booking_id: string; name: string }>;
  skipped: Array<{ booking_id: string; name: string | null; reason: DueBackSkip }>;
}

const day = (iso: string, timezone: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: timezone }).format(new Date(iso));

/** "3 days overdue", or "due today". */
export const overdueText = (days: number): string => (days <= 0 ? "due today" : `${days} ${days === 1 ? "day" : "days"} overdue`);

/** One line per person who was left out, with the reason. */
export function sendSummary(r: SendReply): { tone: "success" | "warn" | "error"; text: string; left: string[] } {
  const n = r.sent.length;
  const left = r.skipped.map((s) => `${s.name ?? "One customer"}: ${DUE_BACK_SKIP_TEXT[s.reason] ?? "was not sent"}.`);
  return { tone: n === 0 ? "error" : left.length > 0 ? "warn" : "success", text: n === 0 ? "No messages were sent." : `${n} ${n === 1 ? "message" : "messages"} sent.`, left };
}

export function DueBackList({ people, timezone, canEdit, busy, onSend, onBook }: { people: DueBackPerson[]; timezone: string; canEdit: boolean; busy: boolean; onSend: (ids: string[]) => void; onBook: (p: DueBackPerson) => void }) {
  return (
    <ul className="divide-y divide-border/60">
      {people.map((p) => (
        <li key={p.booking_id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
          <div className="min-w-0">
            <bdi className="block truncate text-sm font-medium">{p.name}</bdi>
            <p className="text-xs text-muted-foreground">
              {p.service} · last visit {day(p.last_visit, timezone)} · {overdueText(p.days_overdue)}
              {p.asked_at ? ` · asked ${day(p.asked_at, timezone)}` : !p.email ? " · no email address" : ""}
            </p>
          </div>
          {canEdit && (
            <div className="flex shrink-0 gap-2">
              {!p.asked_at && p.email && p.bookable && (
                <Button type="button" size="sm" touch variant="outline" disabled={busy} onClick={() => onSend([p.booking_id])} aria-label={`Send ${p.name} a message with the booking link`}>
                  <Mail className="h-4 w-4" aria-hidden />
                  Send
                </Button>
              )}
              <Button type="button" size="sm" touch variant="outline" disabled={busy} onClick={() => onBook(p)} aria-label={`Book ${p.name}`}>
                <CalendarPlus className="h-4 w-4" aria-hidden />
                Book
              </Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Who the button for several people writes to: only names that are on the screen, never somebody further down the list. */
export const sendableShown = (people: readonly DueBackPerson[], shown: number): DueBackPerson[] => people.slice(0, shown).filter((p) => !p.asked_at && p.email && p.bookable).slice(0, DUE_BACK_SEND_MAX);

const PAGE = 10;

/**
 * Regulars who usually would have booked again by now. Shown once a booking type says how long customers usually wait.
 * Nothing is sent until somebody presses Send.
 */
export function DueBackPanel({ canEdit, timezone, refreshKey, onBook }: { canEdit: boolean; timezone: string; refreshKey: number; onBook: (p: DueBackPerson) => void }) {
  const ref = useRef<HTMLElement>(null);
  const scrolled = useRef(false);
  const [data, setData] = useState<{ enabled: boolean; people: DueBackPerson[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [notice, setNotice] = useState<ReturnType<typeof sendSummary> | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<{ enabled: boolean; people: DueBackPerson[] }>("/api/bookings/due-back"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load who is due back");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  // Home links here with #due-back, but the list arrives after the page has already settled.
  useEffect(() => {
    if (!data?.enabled || scrolled.current || window.location.hash !== "#due-back") return;
    scrolled.current = true;
    ref.current?.scrollIntoView({ block: "start" });
  }, [data]);

  async function send(ids: string[]) {
    setBusy(true);
    setNotice(null);
    try {
      setNotice(sendSummary(await api<SendReply>("/api/bookings/due-back", { method: "POST", body: JSON.stringify({ booking_ids: ids }) })));
      await load();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "The messages could not be sent", left: [] });
    } finally {
      setBusy(false);
    }
  }

  if (data && !data.enabled) return null;
  const people = data?.people ?? [];
  const sendable = sendableShown(people, shown);

  return (
    <section ref={ref} id="due-back" aria-labelledby="due-back-title" className="rounded-xl border border-border bg-card p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="due-back-title" className="text-sm font-semibold">Due back</h2>
          <p className="text-xs text-muted-foreground">Customers who usually would have booked again by now. Messages only go to people who agreed to marketing emails. Classes are not included.</p>
        </div>
        {canEdit && sendable.length > 1 && (
          <Button type="button" size="sm" touch disabled={busy} onClick={() => void send(sendable.map((p) => p.booking_id))}>
            <Mail className="h-4 w-4" aria-hidden />
            {busy ? "Sending…" : `Send to ${sendable.length}`}
          </Button>
        )}
      </div>
      <div aria-live="polite">
        {notice && (
          <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-2">
            <p>{notice.text}</p>
            {notice.left.length > 0 && <ul className="mt-1 list-disc ps-5">{notice.left.map((l, i) => <li key={i}>{l}</li>)}</ul>}
          </Banner>
        )}
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !data ? (
        <Loading label="Loading who is due back…" />
      ) : people.length === 0 ? (
        <Empty title="Nobody is due back" text="Customers appear here when their usual time between visits has passed and they have not booked again." />
      ) : (
        <>
          <DueBackList people={people.slice(0, shown)} timezone={timezone} canEdit={canEdit} busy={busy} onSend={(ids) => void send(ids)} onBook={onBook} />
          {people.length > shown && (
            <Button type="button" variant="ghost" size="sm" touch className="mt-2" onClick={() => setShown((n) => n + PAGE)}>
              Show more ({people.length - shown})
            </Button>
          )}
        </>
      )}
    </section>
  );
}

/** Days typed by staff: empty means off (null); undefined when it is not a whole number from 1 to 730. */
export function parseRebookDays(v: string): number | null | undefined {
  if (!v.trim()) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 730 ? n : undefined;
}
export const REBOOK_DAYS_ERROR = "Enter a whole number of days from 1 to 730, or leave it empty.";

/** Set how long after a visit customers of one booking type usually come back. */
export function RebookGapDialog({ type, days, onClose, onSaved }: { type: { id: string; name: string }; days: number | null; onClose: () => void; onSaved: (days: number | null) => void }) {
  const [value, setValue] = useState(days ? String(days) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = parseRebookDays(value);
    if (n === undefined) {
      setError(REBOOK_DAYS_ERROR);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/bookings/types/${type.id}`, { method: "PATCH", body: JSON.stringify({ rebook_after_days: n }) });
      onSaved(n);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
      setBusy(false);
    }
  }

  return (
    <Dialog title="When customers come back" description={type.name} onClose={onClose} size="sm">
      <form onSubmit={(e) => void save(e)} className="space-y-3">
        <Field label="Customers usually come back after (days)" hint="For example 42 for six weeks. Leave empty to turn this off. Nothing is sent by itself: people who are due appear in the Due back list." error={error}>
          <Input type="number" inputMode="numeric" min={1} max={730} value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
