"use client";

import { useState } from "react";
import { ArrowRightLeft, Ban, Repeat } from "lucide-react";
import { Banner } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { api } from "@/components/finance/shared";
import { MAX_REPEAT_VISITS, REPEAT_FREQS, buildRepeatRequest, canChangeLater, canRepeat, skipReason, type BookingSeriesDetail, type RepeatForm, type RepeatFreq, type RepeatSource } from "@/lib/calendar/repeat-request";

export interface RepeatResult {
  bookings: Array<{ id: string; starts_at: string }>;
  skipped: Array<{ starts_at: string; reason: string }>;
}

const when = (iso: string, timezone: string) => new Intl.DateTimeFormat(undefined, { timeZone: timezone, dateStyle: "full", timeStyle: "short" }).format(new Date(iso));

/** The dates that were left out, each with its reason. */
export function SkippedDates({ title, skipped, timezone }: { title: string; skipped: ReadonlyArray<{ starts_at: string; reason: string }>; timezone: string }) {
  if (skipped.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3 className="mb-1 text-sm font-semibold">{title}</h3>
      <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
        {skipped.map((s) => (
          <li key={s.starts_at}>
            {when(s.starts_at, timezone)}
            <span className="block text-xs text-muted-foreground">{skipReason(s.reason)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What a repeat did: every date booked, and every date left out with the reason. */
export function RepeatOutcome({ result, timezone, hasEmail }: { result: RepeatResult; timezone: string; hasEmail: boolean }) {
  const n = result.bookings.length;
  return (
    <div className="space-y-4">
      <Banner tone={n === 0 ? "error" : result.skipped.length > 0 ? "warn" : "success"} className="mb-0">
        {n === 0
          ? "No visits were booked: every date was already taken."
          : `${n} ${n === 1 ? "visit" : "visits"} booked.${hasEmail ? " The customer gets one email with all the dates." : " This customer has no email, so you will need to tell them."}`}
      </Banner>
      {n > 0 && (
        <section aria-label="Dates booked">
          <h3 className="mb-1 text-sm font-semibold">Dates booked</h3>
          <ul className="max-h-60 space-y-1 overflow-y-auto text-sm">
            {result.bookings.map((b) => (
              <li key={b.id}>{when(b.starts_at, timezone)}</li>
            ))}
          </ul>
        </section>
      )}
      <SkippedDates title="Dates not booked" skipped={result.skipped} timezone={timezone} />
    </div>
  );
}

export function RepeatBookingDialog({ booking, series, service, displayTimezone, onClose, onBooked }: { booking: RepeatSource; series: BookingSeriesDetail; service: string; displayTimezone: string; onClose: () => void; onBooked: (count: number) => void }) {
  const [form, setForm] = useState<RepeatForm>({ freq: "weekly", ends: "count", count: "6", until: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RepeatResult | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const req = buildRepeatRequest(booking, form, series.timezone);
    if (!req.ok) {
      setError(req.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<RepeatResult>("/api/scheduling/series", { method: "POST", body: JSON.stringify(req.body) });
      setResult(r);
      if (r.bookings.length > 0) onBooked(r.bookings.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The visits could not be booked.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Repeat this booking" description={`${service} · ${booking.name}`} onClose={onClose}>
      {result ? (
        <>
          <RepeatOutcome result={result} timezone={displayTimezone} hasEmail={Boolean(booking.email)} />
          <DialogFooter>
            <Button type="button" touch onClick={onClose}>Close</Button>
          </DialogFooter>
        </>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          {error && <Banner tone="error" className="mb-0">{error}</Banner>}
          <p className="text-sm text-muted-foreground">
            Books more visits after this one, at the same time of day{series.staff_name ? <> with <bdi>{series.staff_name}</bdi></> : null}. Dates that are already taken are left out and listed for you.
          </p>
          <Field label="How often">
            <Select value={form.freq} onChange={(e) => setForm({ ...form, freq: e.target.value as RepeatFreq })}>
              {REPEAT_FREQS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </Select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Ends">
              <Select value={form.ends} onChange={(e) => setForm({ ...form, ends: e.target.value as RepeatForm["ends"] })}>
                <option value="count">After a number of visits</option>
                <option value="date">On a date</option>
              </Select>
            </Field>
            {form.ends === "count" ? (
              <Field label="More visits" hint="Not counting this one.">
                <Input type="number" inputMode="numeric" min={1} max={MAX_REPEAT_VISITS} value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })} required />
              </Field>
            ) : (
              <Field label="Last date">
                <Input type="date" value={form.until} onChange={(e) => setForm({ ...form, until: e.target.value })} required />
              </Field>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" touch onClick={onClose}>Never mind</Button>
            <Button type="submit" touch disabled={busy}>{busy ? "Booking…" : "Book the visits"}</Button>
          </DialogFooter>
        </form>
      )}
    </Dialog>
  );
}

const FREQ_TEXT: Record<string, string> = { weekly: "every week", fortnightly: "every two weeks", monthly: "every month" };

/** The "Repeats" part of the booking panel. People who can only look see the facts without the buttons. */
export function SeriesSection({ booking, series, canEdit, busy, onRepeat, onMoveLater, onCancelLater }: { booking: { status: string; booking_type_id: string | null }; series: BookingSeriesDetail; canEdit: boolean; busy: boolean; onRepeat: () => void; onMoveLater: () => void; onCancelLater: () => void }) {
  const repeat = canRepeat(booking, series, canEdit);
  const change = canChangeLater(booking, series, canEdit);
  if (!series.id && !repeat) return null;
  return (
    <section aria-label="Repeats">
      <h3 className="mb-2 font-semibold">Repeats</h3>
      {series.id && (
        <p className="mb-2">
          Part of a series{series.freq && FREQ_TEXT[series.freq] ? `, ${FREQ_TEXT[series.freq]}` : ""}.
          <span className="text-muted-foreground"> {series.later === 0 ? "No visits after this one." : `${series.later} later ${series.later === 1 ? "visit" : "visits"} booked.`}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {repeat && (
          <Button type="button" variant="outline" size="sm" touch disabled={busy} onClick={onRepeat}>
            <Repeat className="h-4 w-4" aria-hidden />
            Repeat
          </Button>
        )}
        {change && (
          <>
            <Button type="button" variant="outline" size="sm" touch disabled={busy} onClick={onMoveLater}>
              <ArrowRightLeft className="h-4 w-4" aria-hidden />
              Move this and later visits
            </Button>
            <Button type="button" variant="outline" size="sm" touch disabled={busy} onClick={onCancelLater}>
              <Ban className="h-4 w-4" aria-hidden />
              Cancel this and later visits
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
