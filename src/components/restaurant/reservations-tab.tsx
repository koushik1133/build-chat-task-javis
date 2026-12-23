"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarPlus, ExternalLink, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { fmtMinorMoney, minorToText, parseMinor } from "@/lib/money/minor";
import type { FloorTable } from "@/lib/restaurant/floor";
import type { RestaurantSettings, ServiceWindow, TurnTime } from "@/lib/restaurant/pure";
import type { ReservationDTO, SlotDTO } from "@/lib/restaurant/reservations";
import { clock } from "./setup-list";
import { errText, label, RES_TONE, rfetch, timeIn, ymdIn, type Notify, type SettingsPayload } from "./shared";

interface Props {
  settings: SettingsPayload;
  tables: FloorTable[];
  canFloor: boolean;
  canSetup: boolean;
  notify: Notify;
  onChanged: () => Promise<void>;
  onSettings: () => Promise<void>;
  /** Opened from the "choose a till" warning. */
  openRules?: boolean;
  onRulesClosed?: () => void;
}

export function ReservationsTab({ settings, tables, canFloor, canSetup, notify, onChanged, onSettings, openRules, onRulesClosed }: Props) {
  const tz = settings.timezone;
  const [date, setDate] = useState(() => ymdIn(new Date(Date.now() - 4 * 3_600_000), tz));
  const [rows, setRows] = useState<ReservationDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "new" | "rules" | ReservationDTO>(null);
  useEffect(() => {
    if (!openRules || !canSetup) return;
    setDialog("rules");
    onRulesClosed?.();
  }, [openRules, canSetup, onRulesClosed]);
  const load = useCallback(async () => {
    try {
      setRows((await rfetch<{ reservations: ReservationDTO[] }>(`/api/restaurant/reservations?date=${date}`)).reservations);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [date]);
  useEffect(() => {
    setRows(null);
    void load();
  }, [load]);
  const act = async (r: ReservationDTO, json: Record<string, unknown>, done: string) => {
    try {
      await rfetch(`/api/restaurant/reservations/${r.id}`, { method: "PATCH", json });
      notify({ tone: "success", text: done });
      await load();
      await onChanged();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  };
  async function cancel(r: ReservationDTO) {
    const paid = r.deposit_status === "paid";
    if (!(await confirmDialog({ title: `Cancel ${r.name}'s reservation?`, body: paid ? "Their deposit will be refunded." : undefined, confirmLabel: "Cancel reservation", cancelLabel: "Keep", tone: "danger" }))) return;
    await act(r, { action: "cancel" }, "Reservation cancelled");
  }
  async function noShow(r: ReservationDTO) {
    if (!(await confirmDialog({ title: `${r.name} did not come?`, body: r.deposit_status === "paid" ? "Their deposit will be kept." : undefined, confirmLabel: "Mark as no show", tone: "danger" }))) return;
    await act(r, { action: "no_show" }, "Marked as no show");
  }
  const names = (ids: string[]) => ids.map((id) => tables.find((t) => t.id === id)?.name ?? "?").join(" + ");
  const live = (r: ReservationDTO) => ["pending_deposit", "booked", "confirmed"].includes(r.status);
  const covers = rows?.filter((r) => live(r) || r.status === "seated").reduce((s, r) => s + r.party, 0) ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label="Day" className="w-44"><Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
        <div className="flex flex-wrap gap-2">
          {settings.settings.online && settings.org_slug && <Button variant="outline" touch asChild><a href={`/dine/${settings.org_slug}`} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4" aria-hidden /> Booking page</a></Button>}
          {canSetup && <Button variant="outline" touch onClick={() => setDialog("rules")}><Settings2 className="h-4 w-4" aria-hidden /> House rules</Button>}
          {canFloor && <Button touch onClick={() => setDialog("new")}><CalendarPlus className="h-4 w-4" aria-hidden /> New reservation</Button>}
        </div>
      </div>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !rows ? <Loading label="Loading reservations…" /> : rows.length === 0 ? <Empty title="No reservations on this day" text="Pick another day, or add one." action={canFloor ? <Button data-creates touch onClick={() => setDialog("new")}>New reservation</Button> : undefined} /> : (
        <>
          <p className="text-sm text-muted-foreground">{rows.filter(live).length} to come, {covers} guests expected</p>
          <ul className="space-y-2">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p><span className="font-semibold tabular-nums">{timeIn(r.starts_at, tz)}</span> <span className="font-medium" dir="auto">{r.name}</span> · {r.party} guests · {names(r.table_ids)} <Pill tone={RES_TONE[r.status]}>{label(r.status)}</Pill></p>
                  <p className="text-xs text-muted-foreground">{[r.phone, r.email, r.source === "online" ? "Booked online" : null].filter(Boolean).join(" · ")}{r.deposit_minor > 0 && r.currency ? ` · Deposit ${fmtMinorMoney(r.deposit_minor, r.currency)} ${label(r.deposit_status).toLowerCase()}` : ""}</p>
                  {(r.note || r.staff_note) && <p className="mt-1" dir="auto">{[r.note, r.staff_note].filter(Boolean).join(" · ")}</p>}
                </div>
                {canFloor && live(r) && (
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {r.status === "booked" && <Button size="sm" variant="outline" touch onClick={() => void act(r, { action: "confirm" }, "Confirmed")}>Confirm</Button>}
                    <Button size="sm" variant="outline" touch onClick={() => setDialog(r)}>Change</Button>
                    {new Date(r.starts_at).getTime() < Date.now() && r.status !== "pending_deposit" && <Button size="sm" variant="outline" touch onClick={() => void noShow(r)}>No show</Button>}
                    <Button size="sm" variant="ghost" touch onClick={() => void cancel(r)}>Cancel</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {(dialog === "new" || (dialog && typeof dialog === "object")) && (
        <BookDialog
          reservation={typeof dialog === "object" ? dialog : null}
          day={date}
          settings={settings}
          tables={tables}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void load();
            void onChanged();
          }}
        />
      )}
      {dialog === "rules" && <RulesDialog payload={settings} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void onSettings(); notify({ tone: "success", text: "House rules saved" }); }} />}
    </div>
  );
}

function BookDialog({ reservation, day, settings, tables, onClose, onSaved }: { reservation: ReservationDTO | null; day: string; settings: SettingsPayload; tables: FloorTable[]; onClose: () => void; onSaved: () => void }) {
  const tz = settings.timezone;
  const [date, setDate] = useState(reservation ? ymdIn(new Date(reservation.starts_at), tz) : day);
  const [party, setParty] = useState(String(reservation?.party ?? 2));
  const [slots, setSlots] = useState<SlotDTO[] | null>(null);
  const [time, setTime] = useState(reservation?.starts_at ?? "");
  const [tableIds, setTableIds] = useState<string[]>(reservation?.table_ids ?? []);
  const [pickTables, setPickTables] = useState(false);
  const [form, setForm] = useState({ name: reservation?.name ?? "", email: "", phone: "", note: "", staff: reservation?.staff_note ?? "" });
  const [force, setForce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uuid] = useState(() => crypto.randomUUID());
  const n = Math.max(1, Number(party) || 1);
  useEffect(() => {
    let live = true;
    void rfetch<{ slots: SlotDTO[] }>(`/api/restaurant/reservations/availability?date=${date}&party=${n}`).then((r) => live && setSlots(r.slots)).catch((e: unknown) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [date, n]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!time) return setError("Choose a time");
    setBusy(true);
    setError(null);
    const tablesPart = pickTables && tableIds.length > 0 ? { table_ids: tableIds } : {};
    try {
      if (reservation) await rfetch(`/api/restaurant/reservations/${reservation.id}`, { method: "PATCH", json: { action: "change", change: { starts_at: time, party: n, staff_note: form.staff.trim() || null, force, ...tablesPart } } });
      else await rfetch("/api/restaurant/reservations", { json: { name: form.name.trim(), party: n, starts_at: time, client_uuid: uuid, force, ...(form.email.trim() ? { email: form.email.trim() } : {}), ...(form.phone.trim() ? { phone: form.phone.trim() } : {}), ...(form.note.trim() ? { note: form.note.trim() } : {}), ...(form.staff.trim() ? { staff_note: form.staff.trim() } : {}), ...tablesPart } });
      onSaved();
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }
  const current = reservation && !slots?.some((s) => s.starts_at === reservation.starts_at) && ymdIn(new Date(reservation.starts_at), tz) === date ? [{ starts_at: reservation.starts_at, available: true }] : [];

  return (
    <Dialog title={reservation ? `Change ${reservation.name}` : "New reservation"} onClose={onClose} size="lg">
      <form onSubmit={(e) => void save(e)} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Day"><Input type="date" required value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
          <Field label="Guests"><Input type="number" min={1} max={200} value={party} onChange={(e) => setParty(e.target.value)} /></Field>
          <Field label="Time" required>
            <Select value={time} onChange={(e) => setTime(e.target.value)}>
              <option value="">{slots === null ? "Loading…" : "Choose"}</option>
              {[...current, ...(slots ?? [])].map((s) => <option key={s.starts_at} value={s.starts_at}>{timeIn(s.starts_at, tz)}{s.available ? "" : " (full)"}</option>)}
            </Select>
          </Field>
          {!reservation && (
            <>
              <Field label="Name" required><Input required maxLength={200} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Email"><Input type="email" maxLength={200} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Phone"><Input type="tel" dir="ltr" maxLength={40} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
              <Field label="Guest's wishes" className="sm:col-span-3"><Textarea rows={2} maxLength={600} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            </>
          )}
          <Field label="Note for staff" className="sm:col-span-3"><Textarea rows={2} maxLength={600} value={form.staff} onChange={(e) => setForm({ ...form, staff: e.target.value })} /></Field>
        </div>
        <Checkbox label="Choose the tables myself" checked={pickTables} onChange={(e) => setPickTables(e.target.checked)} />
        {pickTables && <div className="flex flex-wrap gap-x-4">{tables.map((t) => <Checkbox key={t.id} label={`${t.name} (${t.seats})`} checked={tableIds.includes(t.id)} onChange={(e) => setTableIds(e.target.checked ? [...tableIds, t.id] : tableIds.filter((x) => x !== t.id))} />)}</div>}
        {settings.settings.pacing_covers > 0 && <Checkbox label="Book even if too many guests arrive at that time" checked={force} onChange={(e) => setForce(e.target.checked)} />}
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const toMin = (v: string): number => {
  const [h, m] = v.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

function RulesDialog({ payload, onClose, onSaved }: { payload: SettingsPayload; onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState<RestaurantSettings>(payload.settings);
  const [deposit, setDeposit] = useState(minorToText(payload.settings.deposit_minor, payload.currency));
  const [fee, setFee] = useState(minorToText(payload.settings.delivery_fee_minor, payload.currency));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof RestaurantSettings>(k: K, v: RestaurantSettings[K]) => setS((x) => ({ ...x, [k]: v }));
  const num = (k: "pacing_covers" | "min_party" | "max_party" | "min_notice_min" | "max_days_ahead" | "deposit_min_party" | "deposit_hold_min" | "cancel_hours" | "reminder_hours" | "auto_no_show_min" | "reserved_lead_min" | "kitchen_warn_min" | "kitchen_late_min", text: string, hint?: string) => (
    <Field key={k} label={text} hint={hint}><Input type="number" min={0} value={String(s[k])} onChange={(e) => set(k, Math.max(0, Math.trunc(Number(e.target.value) || 0)))} /></Field>
  );
  const service = (i: number, p: Partial<ServiceWindow>) => set("services", s.services.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const turn = (i: number, p: Partial<TurnTime>) => set("turn_times", s.turn_times.map((x, j) => (j === i ? { ...x, ...p } : x)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const d = parseMinor(deposit || "0", payload.currency);
    const f = parseMinor(fee || "0", payload.currency);
    if (d === null || f === null) return setError("Enter valid amounts");
    setBusy(true);
    setError(null);
    try {
      await rfetch("/api/restaurant/settings", { method: "PATCH", json: { ...s, deposit_minor: d, delivery_fee_minor: f } });
      onSaved();
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title="House rules" onClose={onClose} size="lg">
      <form onSubmit={(e) => void save(e)} className="space-y-6">
        {error && <Banner tone="error">{error}</Banner>}
        <section className="grid gap-4 sm:grid-cols-2" aria-label="Basics">
          <Field label="Till for restaurant sales" hint="Bills are paid through this till"><Select value={s.register_id ?? ""} onChange={(e) => set("register_id", e.target.value || null)}><option value="">None</option>{payload.registers.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.currency})</option>)}</Select></Field>
          <div className="self-end"><Checkbox label="Take reservations online" checked={s.online} onChange={(e) => set("online", e.target.checked)} /></div>
          <Field label="Text on the booking page" className="sm:col-span-2"><Textarea rows={2} maxLength={600} value={s.intro} onChange={(e) => set("intro", e.target.value)} /></Field>
        </section>
        <section aria-label="Services">
          <h3 className="mb-2 font-medium">Sittings (when guests can book)</h3>
          {s.services.map((w, i) => (
            <div key={i} className="mb-3 rounded-lg border border-border p-3">
              <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
                <Field label="Name"><Input value={w.name} maxLength={60} onChange={(e) => service(i, { name: e.target.value })} /></Field>
                <Field label="First seating"><Input type="time" value={clock(w.start_min)} onChange={(e) => service(i, { start_min: toMin(e.target.value) })} /></Field>
                <Field label="Last seating"><Input type="time" value={clock(w.end_min)} onChange={(e) => service(i, { end_min: toMin(e.target.value) })} /></Field>
                <Button type="button" variant="ghost" touch onClick={() => set("services", s.services.filter((_, j) => j !== i))}>Remove</Button>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4">{DAY.map((d, k) => <Checkbox key={d} label={d} checked={w.days.includes(k)} onChange={(e) => service(i, { days: e.target.checked ? [...w.days, k].sort() : w.days.filter((x) => x !== k) })} />)}</div>
            </div>
          ))}
          <Button data-creates type="button" variant="outline" size="sm" touch onClick={() => set("services", [...s.services, { name: "Lunch", days: [1, 2, 3, 4, 5], start_min: 720, end_min: 840 }])}>Add sitting</Button>
        </section>
        <section aria-label="Turn times">
          <h3 className="mb-2 font-medium">How long parties stay</h3>
          {s.turn_times.map((t, i) => (
            <div key={i} className="mb-2 grid grid-cols-[1fr_1fr_auto] items-end gap-3">
              <Field label="Up to guests"><Input type="number" min={1} value={String(t.max_party)} onChange={(e) => turn(i, { max_party: Math.max(1, Number(e.target.value) || 1) })} /></Field>
              <Field label="Minutes"><Input type="number" min={15} step={15} value={String(t.minutes)} onChange={(e) => turn(i, { minutes: Math.max(15, Number(e.target.value) || 15) })} /></Field>
              <Button type="button" variant="ghost" touch disabled={s.turn_times.length === 1} onClick={() => set("turn_times", s.turn_times.filter((_, j) => j !== i))}>Remove</Button>
            </div>
          ))}
          <Button data-creates type="button" variant="outline" size="sm" touch onClick={() => set("turn_times", [...s.turn_times, { max_party: 12, minutes: 150 }])}>Add</Button>
        </section>
        <section className="grid gap-4 sm:grid-cols-3" aria-label="Reservations">
          <h3 className="font-medium sm:col-span-3">Reservations</h3>
          <Field label="Booking times every"><Select value={String(s.slot_minutes)} onChange={(e) => set("slot_minutes", Number(e.target.value) as 15 | 30 | 60)}><option value="15">15 minutes</option><option value="30">30 minutes</option><option value="60">60 minutes</option></Select></Field>
          {num("pacing_covers", "Guests arriving per time", "0 means no limit")}
          {num("min_party", "Smallest party online")}
          {num("max_party", "Biggest party online")}
          {num("min_notice_min", "Notice needed (minutes)")}
          {num("max_days_ahead", "Days ahead")}
          {num("reminder_hours", "Reminder (hours before)", "0 means none")}
          {num("auto_no_show_min", "No show after (minutes)", "0 means by hand")}
          {num("reserved_lead_min", "Show as reserved (minutes before)")}
        </section>
        <section className="grid gap-4 sm:grid-cols-3" aria-label="Deposits">
          <h3 className="font-medium sm:col-span-3">Deposits for online reservations</h3>
          <Field label="Deposit"><Select value={s.deposit_mode} onChange={(e) => set("deposit_mode", e.target.value as RestaurantSettings["deposit_mode"])}><option value="none">None</option><option value="per_guest">Per guest</option><option value="flat">Per reservation</option></Select></Field>
          {s.deposit_mode !== "none" && (
            <>
              <Field label={`Amount (${payload.currency})`}><Input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></Field>
              {num("deposit_min_party", "From party size")}
              {num("deposit_hold_min", "Hold the table (minutes)", "While the guest pays")}
              {num("cancel_hours", "Free cancelling (hours before)")}
            </>
          )}
        </section>
        <section className="grid gap-4 sm:grid-cols-3" aria-label="Orders and kitchen">
          <h3 className="font-medium sm:col-span-3">Orders and kitchen</h3>
          <div className="self-end"><Checkbox label="Order by table code" checked={s.qr_ordering} onChange={(e) => set("qr_ordering", e.target.checked)} /></div>
          <div className="self-end"><Checkbox label="Staff confirm those orders" checked={s.qr_approval} onChange={(e) => set("qr_approval", e.target.checked)} /></div>
          <Field label={`Delivery fee (${payload.currency})`}><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></Field>
          {num("kitchen_warn_min", "Kitchen warning (minutes)")}
          {num("kitchen_late_min", "Kitchen late (minutes)")}
          <Field label="Tip buttons (%)" hint="Separated by commas"><Input value={s.tip_presets.join(", ")} onChange={(e) => set("tip_presets", e.target.value.split(",").map((x) => Number(x.trim())).filter((x) => x > 0 && x <= 100).slice(0, 4))} /></Field>
        </section>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
