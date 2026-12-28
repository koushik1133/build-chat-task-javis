"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Select } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useFormat } from "@/components/i18n/provider";
import { SideDrawer } from "@/components/manufacturing/shared";
import type { FeedDTO } from "@/lib/property/ics";
import { addDays, HOUSEKEEPING_STATUSES, nightsOf } from "@/lib/property/pure.shared";
import type { BlockDTO, HousekeepingDTO, RateRuleDTO, StayDTO, StayGuest } from "@/lib/property/stays";
import type { UnitDTO } from "@/lib/property/store";
import { cn } from "@/lib/utils";
import { Facts, FormDialog, label, moneyText, opts, post, STATUS, useAction, useDay, useLoad, type Notify } from "./shared";

interface CalendarData {
  from: string;
  to: string;
  units: Array<{ id: string; name: string; property_name: string; stays_enabled: boolean }>;
  stays: StayDTO[];
  blocks: BlockDTO[];
  leases: Array<{ id: string; unit_id: string; number: string; tenant_name: string | null; start_date: string; end_date: string | null }>;
}
const today = () => new Date().toISOString().slice(0, 10);
const SPAN = 21;

export function StaysTab({ notify }: { notify: Notify }) {
  const [from, setFrom] = useState(today());
  const cal = useLoad<CalendarData>(`/api/property/calendar?from=${from}&to=${addDays(from, SPAN)}`);
  const stays = useLoad<{ stays: StayDTO[] }>(`/api/property/stays?upcoming=1&from=${today()}`);
  const units = useLoad<{ units: UnitDTO[] }>("/api/property/units");
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"book" | "block" | null>(null);
  const { money } = useFormat();
  const day = useDay();
  const reload = () => Promise.all([cal.reload(), stays.reload()]);
  const error = cal.error ?? stays.error ?? units.error;
  if (error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!stays.data || !units.data) return <SkeletonList count={4} label="Loading stays…" />;
  const bookable = units.data.units.filter((u) => u.stays_enabled);
  const unitOptions = (list: UnitDTO[]) => list.map((u) => ({ value: u.id, label: `${u.property_name}, ${u.name}` }));
  return (
    <div className="space-y-8">
      <section aria-labelledby="cal-h">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 id="cal-h" className="font-semibold">Availability</h2>
          <Button variant="outline" size="icon-sm" touch aria-label="Earlier" onClick={() => setFrom(addDays(from, -7))}><ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden /></Button>
          <Button variant="outline" size="sm" touch onClick={() => setFrom(today())}>Today</Button>
          <Button variant="outline" size="icon-sm" touch aria-label="Later" onClick={() => setFrom(addDays(from, 7))}><ChevronRight className="h-4 w-4 rtl:-scale-x-100" aria-hidden /></Button>
          <span className="text-sm text-muted-foreground" aria-live="polite">{day(from)} to {day(addDays(from, SPAN - 1))}</span>
          <div className="ms-auto flex gap-2"><Button variant="outline" size="sm" touch disabled={units.data.units.length === 0} onClick={() => setDialog("block")}>Block dates</Button><Button size="sm" touch disabled={bookable.length === 0} onClick={() => setDialog("book")}><Plus className="h-4 w-4" aria-hidden /> Book</Button></div>
        </div>
        {!cal.data ? <SkeletonList count={3} label="Loading calendar…" /> : cal.data.units.length === 0 ? <Empty title="No units yet" text="Add units under Portfolio and turn on nightly bookings." /> : <Calendar data={cal.data} onOpen={setOpen} />}
      </section>
      <section aria-labelledby="stay-h">
        <h2 id="stay-h" className="mb-2 font-semibold">Upcoming stays</h2>
        {stays.data.stays.filter((s) => !["cancelled", "expired"].includes(s.status)).length === 0 ? <p className="text-sm text-muted-foreground">No stays booked.</p> : (
          <TableScroller label="Upcoming stays">
            <table className="w-full min-w-[680px] text-sm">
              <thead className={THEAD}><tr><th className={TH}>Guest</th><th className={TH}>Unit</th><th className={TH}>Arrival</th><th className={TH}>Departure</th><th className={TH}>Total</th><th className={TH}>Status</th></tr></thead>
              <tbody>{stays.data.stays.filter((s) => !["cancelled", "expired"].includes(s.status)).map((s) => <tr key={s.id} className="border-t border-border"><td className="px-3 py-2"><button type="button" className="min-h-11 text-start font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setOpen(s.id)}><bdi>{s.guest_name}</bdi></button><div className="text-xs text-muted-foreground">{s.code}</div></td><td className="px-3 py-2">{s.unit_name}</td><td className="px-3 py-2">{day(s.check_in)}</td><td className="px-3 py-2">{day(s.check_out)}</td><td className="px-3 py-2 tabular-nums">{money(s.total_minor, s.currency)}</td><td className="px-3 py-2"><StatusPill status={s.status} map={STATUS} /></td></tr>)}</tbody>
            </table>
          </TableScroller>
        )}
      </section>
      <Housekeeping notify={notify} />
      {bookable.length > 0 && <RatesAndFeeds units={bookable} notify={notify} />}
      {dialog === "book" && <FormDialog title="Book a stay" currency={bookable[0]?.currency} saveLabel="Hold and send payment link" fields={[{ key: "unit_id", label: "Unit", type: "select", full: true, options: unitOptions(bookable) }, { key: "check_in", label: "Arrival", type: "date", required: true }, { key: "check_out", label: "Departure", type: "date", required: true }, { key: "guests", label: "Guests", type: "number", required: true, initial: "2" }, { key: "total_minor", label: "Agreed total", type: "money", hint: "Empty = the calculated price" }, { key: "name", label: "Guest name", required: true }, { key: "email", label: "Email", type: "email", required: true }, { key: "phone", label: "Phone" }, { key: "notes", label: "Notes", type: "textarea" }]} onClose={() => setDialog(null)} onSave={async (b) => { const r = await post<{ stay: StayDTO }>("/api/property/stays", b); setDialog(null); notify({ tone: "success", text: `${r.stay.code} held for 24 hours. The guest was sent a payment link.` }); await reload(); }} />}
      {dialog === "block" && <FormDialog title="Block dates" fields={[{ key: "unit_id", label: "Unit", type: "select", full: true, options: unitOptions(units.data.units) }, { key: "starts_on", label: "First night", type: "date", required: true }, { key: "ends_on", label: "Free again on", type: "date", required: true }, { key: "reason", label: "Reason", type: "select", options: opts(["maintenance", "owner", "other"]) }, { key: "summary", label: "Note" }]} onClose={() => setDialog(null)} onSave={async (b) => { await post("/api/property/blocks", b); setDialog(null); notify({ tone: "success", text: "Dates blocked" }); await reload(); }} />}
      {open && <StayDrawer id={open} notify={notify} onClose={() => setOpen(null)} reload={reload} />}
    </div>
  );
}

function Calendar({ data, onOpen }: { data: CalendarData; onOpen: (id: string) => void }) {
  const days = nightsOf(data.from, data.to);
  const { tag } = useFormat();
  const weekday = new Intl.DateTimeFormat(tag, { weekday: "narrow", timeZone: "UTC" });
  const cell = (unitId: string, d: string): { tone: string; text: string; stay?: StayDTO } | null => {
    const s = data.stays.find((x) => x.unit_id === unitId && x.check_in <= d && d < x.check_out);
    if (s) return { tone: s.status === "held" ? "bg-amber-500/30" : "bg-emerald-500/30", text: `${s.guest_name}, ${label(s.status)}`, stay: s };
    const l = data.leases.find((x) => x.unit_id === unitId && x.start_date <= d && (!x.end_date || d <= x.end_date));
    if (l) return { tone: "bg-violet-500/25", text: `Let to ${l.tenant_name ?? l.number}` };
    const b = data.blocks.find((x) => x.unit_id === unitId && x.starts_on <= d && d < x.ends_on);
    return b ? { tone: "bg-secondary", text: b.feed_id ? "Booked elsewhere" : `Blocked: ${b.reason}` } : null;
  };
  return (
    <>
      <TableScroller label="Availability calendar">
        <table className="w-full min-w-[960px] table-fixed border-collapse text-xs">
          <thead className={THEAD}><tr><th className="sticky start-0 z-10 w-40 bg-card px-3 py-2 text-start font-medium">Unit</th>{days.map((d) => <th key={d} scope="col" className="px-0.5 py-2 text-center font-normal normal-case"><span className="block">{weekday.format(new Date(`${d}T00:00:00Z`))}</span><span className="block">{Number(d.slice(8))}</span></th>)}</tr></thead>
          <tbody>
            {data.units.map((u) => (
              <tr key={u.id} className="border-t border-border">
                <th scope="row" className="sticky start-0 z-10 truncate bg-card px-3 py-2 text-start font-medium">{u.name}<span className="block truncate text-[11px] font-normal text-muted-foreground">{u.property_name}</span></th>
                {days.map((d) => {
                  const c = cell(u.id, d);
                  const stay = c?.stay;
                  return <td key={d} className={cn("h-11 border-s border-border p-0", c?.tone)} title={c?.text}>{stay ? <button type="button" aria-label={`${c.text}, ${d}`} className="h-full min-h-11 w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => onOpen(stay.id)} /> : <span className="sr-only">{c?.text ?? "Free"}</span>}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroller>
      <ul className="mt-2 flex flex-wrap gap-3 text-xs text-muted-foreground" aria-label="Key">{[["bg-emerald-500/30", "Booked"], ["bg-amber-500/30", "Waiting for payment"], ["bg-violet-500/25", "Let"], ["bg-secondary", "Blocked or booked elsewhere"]].map(([c, t]) => <li key={t} className="inline-flex items-center gap-1.5"><span aria-hidden className={cn("h-3 w-3 rounded border border-border", c)} />{t}</li>)}</ul>
    </>
  );
}

function StayDrawer({ id, notify, onClose, reload }: { id: string; notify: Notify; onClose: () => void; reload: () => Promise<unknown> }) {
  const d = useLoad<{ stay: StayDTO; guests: StayGuest[] }>(`/api/property/stays/${id}`);
  const [cancelling, setCancelling] = useState(false);
  const { busy, run } = useAction(notify);
  const { money } = useFormat();
  const day = useDay();
  const refresh = () => Promise.all([d.reload(), reload()]);
  if (!d.data) return <SideDrawer title="Stay" onClose={onClose}>{d.error ? <ErrorState message={d.error} onRetry={() => void d.reload()} /> : <SkeletonList count={4} className="p-4" label="Loading stay…" />}</SideDrawer>;
  const { stay: s, guests } = d.data;
  const act = (action: string, done: string) => run(() => post(`/api/property/stays/${id}`, { action }), done, refresh);
  return (
    <SideDrawer title={<>{s.code}: <bdi>{s.guest_name}</bdi></>} onClose={onClose}>
      <div className="space-y-5 p-4">
        <Facts items={[["Status", <StatusPill key="s" status={s.status} map={STATUS} />], ["Unit", `${s.property_name}, ${s.unit_name}`], ["Arrival", day(s.check_in)], ["Departure", day(s.check_out)], ["Nights", s.nights], ["Guests", s.guests], ["Total", money(s.total_minor, s.currency)], ["Policy", label(s.policy)], ["Email", s.guest_email], ["Phone", s.guest_phone ?? "—"], ["Refunded", s.refund_minor ? money(s.refund_minor, s.currency) : "—"], ["Booked", label(s.source)]]} />
        {s.notes && <p dir="auto" className="whitespace-pre-wrap rounded-md border border-border p-3 text-sm">{s.notes}</p>}
        <div className="flex flex-wrap gap-2">
          {s.status === "confirmed" && <Button size="sm" touch disabled={busy} onClick={() => void act("check_in", "Checked in")}>Check in</Button>}
          {s.status === "checked_in" && <Button size="sm" touch disabled={busy} onClick={() => void act("check_out", "Checked out")}>Check out</Button>}
          {["confirmed", "checked_in"].includes(s.status) && <Button size="sm" variant="outline" touch disabled={busy} onClick={() => void act("resend_link", "New link sent. Older links no longer work.")}>Send link again</Button>}
          {s.status === "confirmed" && <Button size="sm" variant="ghost" touch disabled={busy} onClick={async () => { if (await confirmDialog({ title: "Mark as no-show?", body: "The dates open again and nothing is refunded.", confirmLabel: "No-show", tone: "danger" })) await act("no_show", "Marked as no-show"); }}>No-show</Button>}
          {["held", "confirmed"].includes(s.status) && <Button size="sm" variant="ghost" touch onClick={() => setCancelling(true)}>Cancel…</Button>}
        </div>
        <section aria-labelledby="gr-h"><h3 id="gr-h" className="mb-2 text-sm font-semibold">Guest register</h3>{guests.length === 0 ? <p className="text-sm text-muted-foreground">Guests fill this in from their booking link.</p> : <ul className="divide-y divide-border text-sm">{guests.map((g) => <li key={g.id} className="py-2"><bdi>{g.full_name}</bdi>{g.is_lead ? " (lead)" : ""}<span className="block text-xs text-muted-foreground">{[g.nationality, g.document_type ? `${label(g.document_type)} ending ${g.document_last4 ?? ""}` : null].filter(Boolean).join(", ")}</span></li>)}</ul>}</section>
      </div>
      {cancelling && <FormDialog title={`Cancel ${s.code}`} currency={s.currency} saveLabel="Cancel stay" intro="Leave the refund empty to follow the cancellation policy." fields={[{ key: "refund_minor", label: "Refund", type: "money" }, { key: "reason", label: "Reason", full: true }]} onClose={() => setCancelling(false)} onSave={async (b) => { await post(`/api/property/stays/${id}`, { action: "cancel", ...b }); setCancelling(false); notify({ tone: "success", text: "Stay cancelled" }); await refresh(); }} />}
    </SideDrawer>
  );
}

function Housekeeping({ notify }: { notify: Notify }) {
  const load = useLoad<{ tasks: HousekeepingDTO[] }>(`/api/property/housekeeping?from=${today()}&to=${addDays(today(), 7)}`);
  const staff = useLoad<{ staff: Array<{ id: string; display_name: string }> }>("/api/workforce/staff");
  const { run } = useAction(notify);
  const day = useDay();
  if (load.error) return <ErrorState message={load.error} onRetry={() => void load.reload()} />;
  if (!load.data) return <SkeletonList count={2} label="Loading housekeeping…" />;
  const patch = (id: string, json: Record<string, unknown>) => run(() => post(`/api/property/housekeeping/${id}`, json, "PATCH"), "Updated", load.reload);
  return (
    <section aria-labelledby="hk-h">
      <h2 id="hk-h" className="mb-2 font-semibold">Housekeeping, next 7 days</h2>
      {load.data.tasks.length === 0 ? <p className="text-sm text-muted-foreground">Nothing to clean. Tasks appear when a stay is confirmed.</p> : (
        <div className="grid gap-3 md:grid-cols-4">
          {HOUSEKEEPING_STATUSES.map((st) => (
            <section key={st} aria-label={label(st)} className="rounded-lg border border-border bg-secondary/20 p-2">
              <h3 className="mb-2 px-1 text-xs font-semibold">{label(st)} ({load.data?.tasks.filter((t) => t.status === st).length})</h3>
              <ul className="space-y-2">
                {load.data?.tasks.filter((t) => t.status === st).map((t) => (
                  <li key={t.id} className="space-y-2 rounded-md border border-border bg-card p-2 text-sm">
                    <div className="font-medium">{t.unit_name}<span className="block text-xs font-normal text-muted-foreground">Due {day(t.due_on)}{t.next_check_in === t.due_on ? ", next guest the same day" : ""}</span></div>
                    <Select aria-label={`Status of ${t.unit_name}`} value={t.status} onChange={(e) => void patch(t.id, { status: e.target.value })}>{HOUSEKEEPING_STATUSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</Select>
                    <Select aria-label={`Cleaner for ${t.unit_name}`} value={t.staff_id ?? ""} onChange={(e) => void patch(t.id, { staff_id: e.target.value || null })}><option value="">Unassigned</option>{staff.data?.staff.map((x) => <option key={x.id} value={x.id}>{x.display_name}</option>)}</Select>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

function RatesAndFeeds({ units, notify }: { units: UnitDTO[]; notify: Notify }) {
  const [unitId, setUnitId] = useState(units[0].id);
  const rates = useLoad<{ rates: RateRuleDTO[] }>(`/api/property/rates?unit_id=${encodeURIComponent(unitId)}`);
  const feeds = useLoad<{ feeds: FeedDTO[] }>(`/api/property/feeds?unit_id=${encodeURIComponent(unitId)}`);
  const [dialog, setDialog] = useState<"rate" | "feed" | null>(null);
  const unit = units.find((u) => u.id === unitId) ?? units[0];
  const { run, busy } = useAction(notify);
  const { money, date } = useFormat();
  const day = useDay();
  return (
    <section aria-labelledby="rf-h" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2"><h2 id="rf-h" className="font-semibold">Seasons and calendars</h2><Select aria-label="Unit" className="w-full sm:w-64" value={unitId} onChange={(e) => setUnitId(e.target.value)}>{units.map((u) => <option key={u.id} value={u.id}>{u.property_name}, {u.name}</option>)}</Select></div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-border p-3">
          <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">Seasons</h3><Button data-creates size="sm" variant="outline" touch onClick={() => setDialog("rate")}>Add season</Button></div>
          {rates.data?.rates.length ? <ul className="divide-y divide-border text-sm">{rates.data.rates.map((r) => <li key={r.id} className="flex items-center justify-between gap-2 py-2"><span>{r.name}<span className="block text-xs text-muted-foreground">{day(r.starts_on)} to {day(r.ends_on)}: {money(r.nightly_minor, unit.currency)}{r.weekend_minor ? `, weekend ${money(r.weekend_minor, unit.currency)}` : ""}{r.min_nights ? `, at least ${r.min_nights} nights` : ""}</span></span><Button size="icon-sm" variant="ghost" touch aria-label={`Remove ${r.name}`} onClick={() => void run(() => post(`/api/property/rates/${r.id}`, undefined, "DELETE"), "Season removed", rates.reload)}><Trash2 className="h-4 w-4" aria-hidden /></Button></li>)}</ul> : <p className="text-sm text-muted-foreground">{rates.error ?? "The unit's own prices apply all year."}</p>}
        </div>
        <div className="rounded-lg border border-border p-3">
          <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">Imported calendars</h3><Button data-creates size="sm" variant="outline" touch onClick={() => setDialog("feed")}>Add calendar</Button></div>
          {feeds.data?.feeds.length ? <ul className="divide-y divide-border text-sm">{feeds.data.feeds.map((f) => <li key={f.id} className="flex items-center justify-between gap-2 py-2"><span className="min-w-0">{f.name}<span className="block truncate text-xs text-muted-foreground">{f.host}{f.last_synced_at ? `, read ${date(f.last_synced_at, { dateStyle: "medium", timeStyle: "short" })}` : ""}</span>{f.last_error && <span className="block text-xs text-destructive">{f.last_error}</span>}</span><span className="flex shrink-0"><Button size="icon-sm" variant="ghost" touch disabled={busy} aria-label={`Read ${f.name} now`} onClick={() => void run(() => post(`/api/property/feeds/${f.id}`), "Calendar read", feeds.reload)}><RefreshCw className="h-4 w-4" aria-hidden /></Button><Button size="icon-sm" variant="ghost" touch aria-label={`Remove ${f.name}`} onClick={() => void run(() => post(`/api/property/feeds/${f.id}`, undefined, "DELETE"), "Calendar removed", feeds.reload)}><Trash2 className="h-4 w-4" aria-hidden /></Button></span></li>)}</ul> : <p className="text-sm text-muted-foreground">{feeds.error ?? "Add the calendar address of another booking site so its bookings block these dates. The unit's own link is under Portfolio."}</p>}
        </div>
      </div>
      {dialog === "rate" && <FormDialog title="Add season" currency={unit.currency} fields={[{ key: "name", label: "Name", required: true, full: true }, { key: "starts_on", label: "First night", type: "date", required: true }, { key: "ends_on", label: "Last night", type: "date", required: true }, { key: "nightly_minor", label: "Nightly price", type: "money", required: true, initial: moneyText(unit.nightly_minor, unit.currency) }, { key: "weekend_minor", label: "Friday and Saturday price", type: "money" }, { key: "min_nights", label: "Nights, at least", type: "number" }]} onClose={() => setDialog(null)} onSave={async (b) => { await post("/api/property/rates", { ...b, unit_id: unitId }); setDialog(null); notify({ tone: "success", text: "Season added" }); await rates.reload(); }} />}
      {dialog === "feed" && <FormDialog title="Add calendar" fields={[{ key: "name", label: "Name", required: true }, { key: "url", label: "Calendar address", required: true, full: true, placeholder: "https://", hint: "A public https address ending in .ics" }]} onClose={() => setDialog(null)} onSave={async (b) => { const r = await post<{ feed: FeedDTO }>("/api/property/feeds", { ...b, unit_id: unitId }); setDialog(null); await run(() => post(`/api/property/feeds/${r.feed.id}`), "Calendar added and read", feeds.reload); await feeds.reload(); }} />}
    </section>
  );
}
