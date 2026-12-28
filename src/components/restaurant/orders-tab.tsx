"use client";

import { useCallback, useEffect, useState } from "react";
import { Bike, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { LoadMore, usePagedList } from "@/components/ui/load-more";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { FloorView } from "@/lib/restaurant/floor";
import type { KitchenLinkDTO } from "@/lib/restaurant/setup";
import type { TabDTO } from "@/lib/restaurant/tabs";
import { SetupList, type Rec } from "./setup-list";
import { dateTimeIn, errText, label, rfetch, timeIn, type MenuPayload, type Notify, type SettingsPayload } from "./shared";
import { TabDrawer } from "./tab-drawer";

interface Props {
  floor: FloorView | null;
  reload: () => Promise<void>;
  settings: SettingsPayload;
  menu: MenuPayload | null;
  canFloor: boolean;
  canSetup: boolean;
  notify: Notify;
}

export function OrdersTab({ floor, reload, settings, menu, canFloor, canSetup, notify }: Props) {
  const [kind, setKind] = useState<null | "takeaway" | "delivery">(null);
  const [tabId, setTabId] = useState<string | null>(null);
  const fetchPage = useCallback(async (cursor: string | null) => {
    const r = await rfetch<{ tabs: TabDTO[]; next_cursor: string | null }>(`/api/restaurant/tabs?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    return { rows: r.tabs, next_cursor: r.next_cursor };
  }, []);
  const list = usePagedList<TabDTO>(fetchPage);
  const { reload: reloadList } = list;
  useEffect(() => {
    void reloadList();
  }, [reloadList]);
  const away = floor?.tabs.filter((t) => t.kind !== "dine_in") ?? [];
  const where = (t: TabDTO) => (t.kind === "dine_in" ? t.table_ids.map((id) => floor?.tables.find((x) => x.id === id)?.name ?? "?").join(" + ") || "Table" : (t.customer_name ?? label(t.kind)));
  const changed = async () => {
    await reload();
    await reloadList();
  };

  return (
    <div className="space-y-6">
      <section aria-label="Takeaway and delivery">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Takeaway and delivery</h2>
          {canFloor && (
            <div className="flex gap-2">
              <Button variant="outline" touch onClick={() => setKind("takeaway")}><ShoppingBag className="h-4 w-4" aria-hidden /> Takeaway</Button>
              <Button variant="outline" touch onClick={() => setKind("delivery")}><Bike className="h-4 w-4" aria-hidden /> Delivery</Button>
            </div>
          )}
        </div>
        {away.length === 0 ? <Empty className="py-8" title="No open takeaway or delivery orders" /> : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {away.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => setTabId(t.id)} className="w-full rounded-lg border border-border bg-card p-3 text-start text-sm hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="flex items-center justify-between gap-2"><span className="truncate font-medium" dir="auto">{where(t)}</span><Pill tone={t.fulfil_status === "ready" ? "success" : "info"}>{label(t.fulfil_status ?? "new")}</Pill></span>
                  <span className="mt-1 block text-muted-foreground">{label(t.kind)}{t.promised_at ? ` for ${timeIn(t.promised_at, settings.timezone)}` : ""} · <span className="tabular-nums">{fmtMinorMoney(t.unpaid_minor, t.currency)}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {canSetup && <KitchenSetup settings={settings} notify={notify} />}

      <section aria-label="All orders">
        <h2 className="mb-3 font-semibold">All orders</h2>
        {list.loading ? <Loading label="Loading orders…" /> : list.error ? <Banner tone="error">{list.error}</Banner> : list.rows.length === 0 ? <Empty className="py-8" title="No orders yet" /> : (
          <>
            <ul className="divide-y divide-border rounded-lg border border-border bg-card text-sm">
              {list.rows.map((t) => (
                <li key={t.id}>
                  <button type="button" onClick={() => setTabId(t.id)} className="flex min-h-12 w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-start hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="min-w-0"><span className="font-medium">{t.number}</span> <span dir="auto">{where(t)}</span> <span className="text-muted-foreground">{dateTimeIn(t.opened_at, settings.timezone)}</span></span>
                    <span className="flex items-center gap-2"><Pill tone={t.status === "open" ? "info" : t.status === "closed" ? "success" : "neutral"}>{label(t.status)}</Pill><span className="tabular-nums">{fmtMinorMoney(t.bills.filter((b) => b.status === "paid").reduce((s, b) => s + b.total_minor, 0) || t.items_minor, t.currency)}</span></span>
                  </button>
                </li>
              ))}
            </ul>
            <LoadMore hasMore={list.cursor !== null} loading={list.loadingMore} count={list.rows.length} noun="orders" onMore={list.more} />
          </>
        )}
      </section>

      {kind && <AwayDialog kind={kind} settings={settings} onClose={() => setKind(null)} onOpened={(id) => { setKind(null); setTabId(id); void changed(); }} />}
      {tabId && <TabDrawer tabId={tabId} floor={floor} menu={menu} settings={settings} canFloor={canFloor} onClose={() => setTabId(null)} onChanged={changed} onOpen={setTabId} notify={notify} />}
    </div>
  );
}

function AwayDialog({ kind, settings, onClose, onOpened }: { kind: "takeaway" | "delivery"; settings: SettingsPayload; onClose: () => void; onOpened: (id: string) => void }) {
  const [form, setForm] = useState({ name: "", phone: "", address: "", minutes: "30", note: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uuid] = useState(() => crypto.randomUUID());
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const promised = new Date(Date.now() + (Number(form.minutes) || 0) * 60_000).toISOString();
      const r = await rfetch<{ tab: TabDTO }>("/api/restaurant/tabs", { json: { kind, customer_name: form.name.trim(), promised_at: promised, client_uuid: uuid, ...(form.phone.trim() ? { customer_phone: form.phone.trim() } : {}), ...(kind === "delivery" ? { customer_address: form.address.trim() } : {}), ...(form.note.trim() ? { note: form.note.trim() } : {}) } });
      onOpened(r.tab.id);
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }
  return (
    <Dialog title={kind === "delivery" ? "New delivery order" : "New takeaway order"} onClose={onClose}>
      <form onSubmit={(e) => void save(e)} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Name" required><Input required maxLength={200} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Phone"><Input type="tel" dir="ltr" maxLength={40} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
        {kind === "delivery" && <Field label="Address" required hint={settings.settings.delivery_fee_minor > 0 ? `A delivery fee of ${fmtMinorMoney(settings.settings.delivery_fee_minor, settings.currency)} is added` : undefined}><Textarea required rows={2} maxLength={500} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>}
        <Field label="Ready in (minutes)"><Input type="number" min={0} max={600} value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} /></Field>
        <Field label="Note"><Textarea rows={2} maxLength={600} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy ? "Opening…" : "Add items next"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function KitchenSetup({ settings, notify }: { settings: SettingsPayload; notify: Notify }) {
  const [links, setLinks] = useState<KitchenLinkDTO[]>([]);
  const [stations, setStations] = useState<Rec[]>([]);
  const [add, setAdd] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const [l, s] = await Promise.all([rfetch<{ links: KitchenLinkDTO[] }>("/api/restaurant/kitchen-links"), rfetch<{ records: Rec[] }>("/api/restaurant/setup/stations")]);
      setLinks(l.links);
      setStations(s.records);
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }, [notify]);
  useEffect(() => {
    void load();
  }, [load]);
  async function revoke(l: KitchenLinkDTO) {
    if (!(await confirmDialog({ title: `Remove the ${l.name} screen?`, body: "Its link stops working and screens using it stop showing tickets.", confirmLabel: "Remove screen", tone: "danger" }))) return;
    try {
      await rfetch(`/api/restaurant/kitchen-links/${l.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  return (
    <section aria-label="Kitchen" className="grid gap-4 lg:grid-cols-2">
      <SetupList entity="stations" title="Kitchen stations" noun="station" currency={settings.currency} canEdit notify={notify} onChanged={() => void load()} describe={() => ""} fields={[{ name: "name", label: "Name", type: "text", required: true }, { name: "sort", label: "Position in list", type: "number", initial: 0, min: 0 }, { name: "active", label: "In use", type: "bool", initial: true }]} />
      <div className="rounded-lg border border-border bg-card p-4">
        <div className="mb-2 flex items-center justify-between gap-2"><h3 className="font-medium">Kitchen screens</h3><Button data-creates size="sm" variant="outline" touch onClick={() => setAdd(true)}>Add screen</Button></div>
        {fresh && <Banner tone="success" onDismiss={() => setFresh(null)}>Open this link on the screen. It is shown once: <a className="break-all underline" dir="ltr" href={fresh} target="_blank" rel="noopener noreferrer">{fresh}</a></Banner>}
        {links.length === 0 ? <p className="text-sm text-muted-foreground">No screens yet. A screen shows the tickets of its stations.</p> : (
          <ul className="divide-y divide-border text-sm">
            {links.map((l) => (
              <li key={l.id} className="flex min-h-11 items-center justify-between gap-2 py-1">
                <span><span className="font-medium" dir="auto">{l.name}</span> <span className="text-muted-foreground">{l.station_ids.length > 0 ? l.station_ids.map((id) => String(stations.find((s) => s.id === id)?.name ?? "?")).join(", ") : "All stations"}</span> {l.has_pin && <Pill>PIN</Pill>}</span>
                <Button size="sm" variant="ghost" touch aria-label={`Remove screen ${l.name}`} onClick={() => void revoke(l)}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {add && <LinkDialog stations={stations} onClose={() => setAdd(false)} onMade={(url) => { setAdd(false); setFresh(url); void load(); }} />}
    </section>
  );
}

function LinkDialog({ stations, onClose, onMade }: { stations: Rec[]; onClose: () => void; onMade: (url: string) => void }) {
  const [name, setName] = useState("Kitchen");
  const [ids, setIds] = useState<string[]>([]);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      onMade((await rfetch<{ url: string }>("/api/restaurant/kitchen-links", { json: { name: name.trim(), station_ids: ids, ...(pin ? { pin } : {}) } })).url);
    } catch (err) {
      setError(errText(err));
    }
  }
  return (
    <Dialog title="Add kitchen screen" onClose={onClose}>
      <form onSubmit={(e) => void save(e)} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Name" required><Input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <fieldset><legend className="mb-1 text-xs font-medium">Stations (none means all)</legend><div className="flex flex-wrap gap-x-4">{stations.map((s) => <Checkbox key={s.id} label={String(s.name)} checked={ids.includes(s.id)} onChange={(e) => setIds(e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id))} />)}</div></fieldset>
        <Field label="PIN (optional)" hint="4 to 6 digits, asked once on the screen"><Input inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={pin.length > 0 && pin.length < 4}>Make link</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
