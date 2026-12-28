"use client";

import { useEffect, useMemo, useState } from "react";
import { BellRing, Plus, QrCode, Settings2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { PosApiError } from "@/components/pos/api";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { FloorTable, FloorView } from "@/lib/restaurant/floor";
import { TABLE_STATUSES } from "@/lib/restaurant/pure.shared";
import { cn } from "@/lib/utils";
import { SetupList } from "./setup-list";
import { errText, minutesSince, rfetch, TABLE_LABEL, TABLE_TONE, timeIn, type MenuPayload, type Notify, type SettingsPayload } from "./shared";
import { TabDrawer } from "./tab-drawer";

interface Props {
  floor: FloorView | null;
  error: string | null;
  reload: () => Promise<void>;
  settings: SettingsPayload;
  menu: MenuPayload | null;
  canFloor: boolean;
  canSetup: boolean;
  notify: Notify;
}

export function FloorTab({ floor, error, reload, settings, menu, canFloor, canSetup, notify }: Props) {
  const [now, setNow] = useState(() => Date.now());
  const [tabId, setTabId] = useState<string | null>(null);
  const [seat, setSeat] = useState<{ table: FloorTable; waitlistId?: string } | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [waitOpen, setWaitOpen] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const areas = useMemo(() => {
    if (!floor) return [];
    const list = floor.areas.map((a) => ({ ...a, tables: floor.tables.filter((t) => t.area_id === a.id) }));
    const rest = floor.tables.filter((t) => !floor.areas.some((a) => a.id === t.area_id));
    return rest.length > 0 ? [...list, { id: "", name: list.length > 0 ? "Other tables" : "Tables", tables: rest }] : list;
  }, [floor]);

  if (error && !floor) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!floor) return <Loading label="Loading the floor…" />;
  const tabOf = (t: FloorTable) => floor.tabs.find((x) => x.id === t.tab_id);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await reload();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  };
  const press = (t: FloorTable) => {
    if (t.tab_id) setTabId(t.tab_id);
    else if (!canFloor) return;
    else if (t.status === "cleaning") void run(() => rfetch(`/api/restaurant/tables/${t.id}`, { json: { action: "clean" } }));
    else setSeat({ table: t });
  };

  return (
    <div className="space-y-5">
      {error && <Banner tone="warn">Showing the last known floor: {error}</Banner>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ul className="flex flex-wrap gap-2" aria-label="Table counts">
          {TABLE_STATUSES.map((s) => <li key={s}><Pill tone={TABLE_TONE[s]}>{TABLE_LABEL[s]} {floor.tables.filter((t) => t.status === s).length}</Pill></li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          {canFloor && <Button variant="outline" touch onClick={() => setWaitOpen(true)}><Users className="h-4 w-4" aria-hidden /> Waitlist{floor.waitlist.length > 0 ? ` (${floor.waitlist.length})` : ""}</Button>}
          {canSetup && <Button variant="outline" touch onClick={() => setSetupOpen(true)}><Settings2 className="h-4 w-4" aria-hidden /> Set up floor</Button>}
        </div>
      </div>

      {floor.guest_orders.length > 0 && (
        <section aria-label="Guest orders" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
          <h2 className="flex items-center gap-2 font-medium"><BellRing className="h-4 w-4" aria-hidden /> Orders from tables waiting for you</h2>
          <ul className="mt-3 grid gap-3 md:grid-cols-2">
            {floor.guest_orders.map((o) => (
              <li key={o.id} className="rounded-lg border border-border bg-card p-3 text-sm">
                <p className="font-medium">{o.table_name ?? "Table"}{o.guest_name ? <> · <bdi>{o.guest_name}</bdi></> : null} <span className="text-muted-foreground">{timeIn(o.created_at, floor.timezone)}</span></p>
                <ul className="mt-1">{o.lines.map((l, i) => <li key={i}>{l.qty}× {l.name}{l.options.length > 0 ? ` (${l.options.join(", ")})` : ""}{l.note ? `, ${l.note}` : ""}</li>)}</ul>
                {o.note && <p className="mt-1 text-muted-foreground" dir="auto">{o.note}</p>}
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="tabular-nums">{fmtMinorMoney(o.total_minor, o.currency)}</span>
                  {canFloor && (
                    <span className="flex gap-2">
                      <Button size="sm" variant="outline" touch onClick={async () => { if (await confirmDialog({ title: "Decline this order?", body: "It will not be sent to the kitchen.", confirmLabel: "Decline order", tone: "danger" })) void run(() => rfetch(`/api/restaurant/guest-orders/${o.id}`, { json: { action: "reject" } })); }}>Decline</Button>
                      <Button size="sm" touch onClick={() => void run(() => rfetch(`/api/restaurant/guest-orders/${o.id}`, { json: { action: "accept" } }))}>Accept</Button>
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {floor.tables.length === 0 ? (
        <Empty title="No tables yet" text="Add your areas and tables to see the floor here." action={canSetup ? <Button touch onClick={() => setSetupOpen(true)}><Plus className="h-4 w-4" aria-hidden /> Set up floor</Button> : undefined} />
      ) : (
        areas.filter((a) => a.tables.length > 0).map((a) => (
          <section key={a.id} aria-label={a.name}>
            <h2 className="mb-2 text-sm font-medium text-muted-foreground" dir="auto">{a.name}</h2>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {a.tables.map((t) => {
                const tab = tabOf(t);
                return (
                  <li key={t.id}>
                    <button type="button" onClick={() => press(t)} disabled={!t.tab_id && !canFloor} className={cn("flex min-h-28 w-full flex-col items-start justify-between rounded-xl border-2 bg-card p-3 text-start transition-colors hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", t.status === "bill" ? "border-amber-500" : t.status === "free" ? "border-emerald-500/60" : t.status === "cleaning" ? "border-dashed border-border" : "border-border")}>
                      <span className="flex w-full items-center justify-between gap-1"><span className="truncate font-semibold" dir="auto">{t.name}</span><span className="shrink-0 text-xs text-muted-foreground">{t.seats} seats</span></span>
                      <Pill tone={TABLE_TONE[t.status]}>{TABLE_LABEL[t.status]}</Pill>
                      <span className="text-xs text-muted-foreground">
                        {tab ? <>{tab.covers} guests · {minutesSince(tab.opened_at, now)} min<span className="block tabular-nums text-foreground">{fmtMinorMoney(tab.unpaid_minor, tab.currency)}</span></> : t.status === "cleaning" ? "Tap when cleaned" : t.next ? <>{timeIn(t.next.starts_at, floor.timezone)} <bdi>{t.next.name}</bdi> ({t.next.party})</> : "No reservation"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}

      {seat && <SeatDialog floor={floor} table={seat.table} waitlistId={seat.waitlistId} canSetup={canSetup} settings={settings} notify={notify} onClose={() => setSeat(null)} onSeated={(id) => { setSeat(null); void reload(); setTabId(id); }} />}
      {waitOpen && <WaitlistDialog floor={floor} reload={reload} notify={notify} onClose={() => setWaitOpen(false)} onSeat={(w) => { setWaitOpen(false); const free = floor.tables.find((t) => t.status === "free" && t.seats >= w.party) ?? floor.tables.find((t) => t.status === "free"); if (free) setSeat({ table: free, waitlistId: w.id }); else notify({ tone: "warn", text: "No table is free yet" }); }} />}
      {tabId && <TabDrawer tabId={tabId} floor={floor} menu={menu} settings={settings} canFloor={canFloor} onClose={() => setTabId(null)} onChanged={reload} onOpen={setTabId} notify={notify} />}
      {setupOpen && <FloorSetup floor={floor} settings={settings} notify={notify} onChanged={reload} onClose={() => setSetupOpen(false)} />}
    </div>
  );
}

function SeatDialog({ floor, table, waitlistId, canSetup, settings, notify, onClose, onSeated }: { floor: FloorView; table: FloorTable; waitlistId?: string; canSetup: boolean; settings: SettingsPayload; notify: Notify; onClose: () => void; onSeated: (tabId: string) => void }) {
  const wait = floor.waitlist.find((w) => w.id === waitlistId);
  const arriving = floor.reservations.filter((r) => r.status === "booked" || r.status === "confirmed");
  const [reservation, setReservation] = useState(waitlistId ? "" : (table.status === "reserved" ? (table.next?.reservation_id ?? "") : ""));
  const chosen = arriving.find((r) => r.id === reservation);
  const [covers, setCovers] = useState(String(wait?.party ?? Math.min(2, table.seats)));
  const [join, setJoin] = useState<string[]>([]);
  const [tableId, setTableId] = useState(table.id);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const free = floor.tables.filter((t) => t.status === "free" || t.status === "reserved");
  const [uuid] = useState(() => crypto.randomUUID());

  async function seat(force = false) {
    setBusy(true);
    setError(null);
    try {
      const r = await rfetch<{ tab: { id: string } }>("/api/restaurant/tabs", { json: { kind: "dine_in", table_ids: [...new Set([tableId, ...join])], covers: chosen ? chosen.party : Number(covers) || 1, client_uuid: uuid, ...(chosen ? { reservation_id: chosen.id } : {}), ...(waitlistId ? { waitlist_id: waitlistId } : {}), ...(note.trim() ? { note: note.trim() } : {}), ...(force ? { force: true } : {}) } });
      onSeated(r.tab.id);
    } catch (e) {
      if (e instanceof PosApiError && e.code === "reserved_soon" && (await confirmDialog({ title: "This table is reserved soon", body: "A reservation needs it before this party would usually leave. Seat them anyway?", confirmLabel: "Seat anyway" }))) return seat(true);
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={wait ? `Seat ${wait.name}` : `Seat ${table.name}`} onClose={onClose}>
      <div className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        {wait && <Field label="Table"><Select value={tableId} onChange={(e) => setTableId(e.target.value)}>{free.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.seats} seats{t.status === "reserved" ? ", reserved" : ""})</option>)}</Select></Field>}
        {!wait && (
          <Field label="Who is sitting down">
            <Select value={reservation} onChange={(e) => setReservation(e.target.value)}>
              <option value="">Walk-in</option>
              {arriving.map((r) => <option key={r.id} value={r.id}>{timeIn(r.starts_at, floor.timezone)} {r.name} ({r.party})</option>)}
            </Select>
          </Field>
        )}
        {!chosen && <Field label="Guests"><Input type="number" min={1} max={200} inputMode="numeric" value={covers} onChange={(e) => setCovers(e.target.value)} /></Field>}
        {chosen?.note && <p className="rounded-md bg-secondary px-3 py-2 text-sm" dir="auto">{chosen.note}</p>}
        <fieldset>
          <legend className="mb-1 text-xs font-medium">Join more tables</legend>
          <div className="flex flex-wrap gap-x-4">{free.filter((t) => t.id !== tableId).map((t) => <Checkbox key={t.id} label={t.name} checked={join.includes(t.id)} onChange={(e) => setJoin(e.target.checked ? [...join, t.id] : join.filter((x) => x !== t.id))} />)}</div>
        </fieldset>
        <Field label="Note"><Textarea rows={2} maxLength={600} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Allergies, celebration" /></Field>
        {canSetup && <TableCode table={table} settings={settings} notify={notify} />}
      </div>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch disabled={busy} onClick={() => void seat()}>{busy ? "Seating…" : "Seat"}</Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Ordering code for one table. Only its hash is stored, so a new code replaces the old one. */
function TableCode({ table, settings, notify }: { table: FloorTable; settings: SettingsPayload; notify: Notify }) {
  const [code, setCode] = useState<{ url: string; svg: string } | null>(null);
  if (!settings.settings.qr_ordering) return null;
  async function make() {
    if (!(await confirmDialog({ title: `New code for ${table.name}?`, body: "The code on the table now will stop working.", confirmLabel: "Make a new code" }))) return;
    try {
      setCode(await rfetch<{ url: string; svg: string }>(`/api/restaurant/tables/${table.id}`, { json: { action: "qr" } }));
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  return code ? (
    <div className="rounded-lg border border-border p-3 text-center">
      {/* The SVG comes from our own encoder: shapes and a fixed title, no user text. */}
      <div className="mx-auto w-48 [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: code.svg }} />
      <p className="mt-2 break-all text-xs" dir="ltr">{code.url}</p>
      <Button className="mt-2" size="sm" variant="outline" touch asChild><a href={`data:image/svg+xml;utf8,${encodeURIComponent(code.svg)}`} download={`table-${table.name.replace(/[^\w-]+/g, "-")}.svg`}>Download to print</a></Button>
    </div>
  ) : (
    <Button variant="outline" touch onClick={() => void make()}><QrCode className="h-4 w-4" aria-hidden /> New ordering code</Button>
  );
}

function WaitlistDialog({ floor, reload, notify, onClose, onSeat }: { floor: FloorView; reload: () => Promise<void>; notify: Notify; onClose: () => void; onSeat: (w: FloorView["waitlist"][number]) => void }) {
  const [form, setForm] = useState({ name: "", phone: "", party: "2", quoted: "" });
  const [quote, setQuote] = useState<number | null>(null);
  const party = Number(form.party) || 1;
  useEffect(() => {
    let live = true;
    void rfetch<{ quote_min: number | null }>(`/api/restaurant/waitlist?party=${party}`).then((r) => live && setQuote(r.quote_min)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [party, floor.tabs.length]);
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      await reload();
      if (done) notify({ tone: "success", text: done });
      return true;
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
      return false;
    }
  };
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const ok = await run(() => rfetch("/api/restaurant/waitlist", { json: { name: form.name.trim(), party, ...(form.phone.trim() ? { phone: form.phone.trim() } : {}), ...(form.quoted.trim() ? { quoted_min: Number(form.quoted) || 0 } : {}) } }));
    if (ok) setForm({ name: "", phone: "", party: "2", quoted: "" });
  }
  return (
    <Dialog title="Waitlist" onClose={onClose} size="lg">
      <form onSubmit={(e) => void add(e)} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-5">
        <Field label="Name" required><Input required maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Guests"><Input type="number" min={1} max={100} value={form.party} onChange={(e) => setForm({ ...form, party: e.target.value })} /></Field>
        <Field label="Phone"><Input type="tel" dir="ltr" maxLength={40} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
        <Field label="Wait quoted (min)"><Input type="number" min={0} max={600} value={form.quoted} placeholder={quote === null ? "" : String(quote)} onChange={(e) => setForm({ ...form, quoted: e.target.value })} /></Field>
        <Button type="submit" touch><Plus className="h-4 w-4" aria-hidden /> Add</Button>
      </form>
      <p className="mt-2 text-xs text-muted-foreground">{quote === null ? "" : quote === 0 ? "A table should be free now." : `Suggested wait: about ${quote} minutes.`}</p>
      {floor.waitlist.length === 0 ? <Empty className="mt-4 py-8" title="Nobody is waiting" /> : (
        <ul className="mt-4 divide-y divide-border text-sm">
          {floor.waitlist.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span><span className="font-medium" dir="auto">{w.name}</span> · {w.party} guests · quoted {w.quoted_min} min · since {timeIn(w.created_at, floor.timezone)} {w.status === "ready" && <Pill tone="success">Called</Pill>}</span>
              <span className="flex flex-wrap gap-2">
                {w.status === "waiting" && <Button size="sm" variant="outline" touch onClick={() => void run(() => rfetch(`/api/restaurant/waitlist/${w.id}`, { method: "PATCH", json: { action: "ready" } }), w.phone ? "Text sent" : "Marked as ready (no phone number, so no text)")}>{w.phone ? "Text: table ready" : "Table ready"}</Button>}
                <Button size="sm" touch onClick={() => onSeat(w)}>Seat</Button>
                <Button size="sm" variant="ghost" touch onClick={() => void run(() => rfetch(`/api/restaurant/waitlist/${w.id}`, { method: "PATCH", json: { action: "left" } }))}>Left</Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function FloorSetup({ floor, settings, notify, onChanged, onClose }: { floor: FloorView; settings: SettingsPayload; notify: Notify; onChanged: () => Promise<void>; onClose: () => void }) {
  const areas = floor.areas.map((a) => ({ id: a.id, label: a.name }));
  const tables = floor.tables.map((t) => ({ id: t.id, label: t.name }));
  const common = { currency: settings.currency, canEdit: true, notify, onChanged: () => void onChanged() };
  return (
    <Dialog title="Set up floor" onClose={onClose} size="lg">
      <div className="space-y-4">
        <SetupList {...common} entity="areas" title="Areas" noun="area" describe={(r) => (r.active === false ? "hidden" : "")} fields={[{ name: "name", label: "Name", type: "text", required: true }, { name: "sort", label: "Position in list", type: "number", initial: 0, min: 0 }, { name: "active", label: "In use", type: "bool", initial: true }]} />
        <SetupList {...common} entity="tables" title="Tables" noun="table" describe={(r) => `${String(r.seats)} seats${r.online === false ? ", not online" : ""}${r.active === false ? ", hidden" : ""}`} fields={[{ name: "name", label: "Name", type: "text", required: true }, { name: "area_id", label: "Area", type: "select", options: areas }, { name: "seats", label: "Seats", type: "number", initial: 2, min: 1 }, { name: "min_party", label: "Smallest party", type: "number", initial: 1, min: 1 }, { name: "sort", label: "Position in list", type: "number", initial: 0, min: 0 }, { name: "online", label: "Bookable online", type: "bool", initial: true }, { name: "active", label: "In use", type: "bool", initial: true }]} />
        <SetupList {...common} entity="combos" title="Joined tables" noun="set" text="Tables you push together for bigger parties. Reservations can use them as one." describe={(r) => `${String(r.seats)} seats: ${(r.table_ids as string[]).map((id) => tables.find((t) => t.id === id)?.label ?? "?").join(" + ")}`} fields={[{ name: "name", label: "Name", type: "text", required: true }, { name: "seats", label: "Seats together", type: "number", initial: 4, min: 1 }, { name: "min_party", label: "Smallest party", type: "number", initial: 3, min: 1 }, { name: "table_ids", label: "Tables", type: "multi", options: tables }, { name: "online", label: "Bookable online", type: "bool", initial: true }, { name: "active", label: "In use", type: "bool", initial: true }]} />
      </div>
    </Dialog>
  );
}
