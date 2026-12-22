"use client";

import { useCallback, useEffect, useState } from "react";
import { Flame, Minus, Plus, Receipt, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CloseButton, Dialog, DialogFooter, Drawer } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Pill, type Tone } from "@/components/ui/pill";
import { PosApiError } from "@/components/pos/api";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { FloorView } from "@/lib/restaurant/floor";
import type { MenuItemDTO } from "@/lib/restaurant/menu";
import { FULFIL_STATUSES, MAX_COURSE } from "@/lib/restaurant/pure.shared";
import type { ModifierGroup } from "@/lib/restaurant/pure";
import type { BillDTO, TabDTO, TabItemDTO } from "@/lib/restaurant/tabs";
import { PayDialog } from "./pay-dialog";
import { errText, label, rfetch, type MenuPayload, type Notify, type SettingsPayload } from "./shared";

const ITEM_TONE: Record<string, Tone> = { held: "neutral", fired: "warning", ready: "success", served: "info", void: "danger" };
const ITEM_LABEL: Record<string, string> = { held: "Waiting", fired: "In kitchen", ready: "Ready", served: "Served", void: "Taken off" };

interface Props {
  tabId: string;
  floor: FloorView | null;
  menu: MenuPayload | null;
  settings: SettingsPayload;
  canFloor: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onOpen: (tabId: string) => void;
  notify: Notify;
}

export function TabDrawer({ tabId, floor, menu, settings, canFloor, onClose, onChanged, onOpen, notify }: Props) {
  const [tab, setTab] = useState<TabDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<null | "order" | "split" | "move">(null);
  const [voiding, setVoiding] = useState<TabItemDTO | null>(null);
  const [paying, setPaying] = useState<BillDTO | null>(null);

  const load = useCallback(async () => {
    try {
      setTab((await rfetch<{ tab: TabDTO }>(`/api/restaurant/tabs/${tabId}`)).tab);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [tabId]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (json: Record<string, unknown>): Promise<TabDTO | null> => {
      setBusy(true);
      setProblem(null);
      try {
        const r = await rfetch<{ tab: TabDTO }>(`/api/restaurant/tabs/${tabId}`, { json });
        setTab(r.tab);
        void onChanged();
        return r.tab;
      } catch (e) {
        setProblem(errText(e));
        // Someone else may have changed the tab: show what is true now.
        void load();
        return null;
      } finally {
        setBusy(false);
      }
    },
    [tabId, onChanged, load]
  );

  async function move(tableIds: string[], join: boolean, force = false): Promise<void> {
    setBusy(true);
    setProblem(null);
    try {
      const r = await rfetch<{ tab: TabDTO }>(`/api/restaurant/tabs/${tabId}`, { json: { action: "move", table_ids: tableIds, join, force } });
      setTab(r.tab);
      setDialog(null);
      void onChanged();
    } catch (e) {
      if (!force && e instanceof PosApiError && e.code === "reserved_soon" && (await confirmDialog({ title: "That table is reserved soon", body: "Use it anyway?", confirmLabel: "Use it anyway" }))) return move(tableIds, join, true);
      setProblem(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function payWhole() {
    const open = tab?.bills.filter((b) => b.status === "open") ?? [];
    if (open.length > 0) return setPaying(open[0]);
    const t = await act({ action: "split", split: { mode: "whole" } });
    const b = t?.bills.find((x) => x.status === "open");
    if (b) setPaying(b);
  }

  const money = (v: number) => fmtMinorMoney(v, tab?.currency ?? settings.currency);
  const tableNames = tab?.table_ids.map((id) => floor?.tables.find((t) => t.id === id)?.name ?? "?").join(" + ");
  const title = tab ? (tab.kind === "dine_in" ? tableNames || tab.number : `${label(tab.kind)}: ${tab.customer_name ?? ""}`) : "Tab";
  const open = tab?.status === "open";
  const live = tab?.items.filter((i) => i.status !== "void") ?? [];
  const courses = [...new Set((tab?.items ?? []).map((i) => i.course))].sort((a, b) => a - b);
  const held = live.some((i) => i.status === "held");
  const openBills = tab?.bills.filter((b) => b.status !== "paid") ?? [];

  return (
    <>
      <Drawer
        labelledBy="rest-tab-title"
        onClose={onClose}
        header={
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 id="rest-tab-title" className="truncate text-lg font-semibold" dir="auto">{title}</h2>
              {tab && <p className="text-xs text-muted-foreground">{tab.number} · {label(tab.status)}{tab.kind === "dine_in" ? ` · ${tab.covers} guests` : ""}</p>}
            </div>
            <CloseButton onClick={onClose} />
          </div>
        }
        footer={
          tab && open && canFloor ? (
            <div className="flex flex-wrap gap-2">
              <Button touch disabled={busy || !menu} onClick={() => setDialog("order")}><Plus className="h-4 w-4" aria-hidden /> Add items</Button>
              {held && <Button variant="outline" touch disabled={busy} onClick={() => void act({ action: "fire" })}><Flame className="h-4 w-4" aria-hidden /> Fire next course</Button>}
              {live.length > 0 && <Button variant="outline" touch disabled={busy} onClick={() => void payWhole()}><Receipt className="h-4 w-4" aria-hidden /> Pay</Button>}
            </div>
          ) : undefined
        }
      >
        {error ? <ErrorState message={error} onRetry={() => void load()} /> : !tab ? <Loading label="Loading tab…" /> : (
          <div className="space-y-4">
            {problem && <Banner tone="error" onDismiss={() => setProblem(null)}>{problem}</Banner>}
            {tab.note && <p className="rounded-md bg-secondary px-3 py-2 text-sm" dir="auto">{tab.note}</p>}
            {tab.kind !== "dine_in" && (
              <div className="space-y-2 text-sm">
                {tab.customer_phone && <p dir="ltr" className="text-start">{tab.customer_phone}</p>}
                {tab.customer_address && <p dir="auto">{tab.customer_address}</p>}
                {canFloor && (tab.status === "open" || tab.status === "closed") && <Field label="Progress"><Select value={tab.fulfil_status ?? "new"} disabled={busy} onChange={(e) => void act({ action: "update", update: { fulfil_status: e.target.value } })}>{FULFIL_STATUSES.map((s) => <option key={s} value={s}>{s === "out" ? "Out for delivery" : s === "done" ? "Handed over" : label(s)}</option>)}</Select></Field>}
              </div>
            )}
            {open && canFloor && (
              <div className="flex flex-wrap gap-2">
                {tab.kind === "dine_in" && <Button size="sm" variant="outline" touch disabled={busy} onClick={() => setDialog("move")}>Move or merge</Button>}
                {live.length > 0 && <Button size="sm" variant="outline" touch disabled={busy} onClick={() => setDialog("split")}>Split bill</Button>}
                {tab.kind === "dine_in" && live.length > 0 && !tab.bill_at && <Button size="sm" variant="outline" touch disabled={busy} onClick={() => void act({ action: "bill" })}>Bill asked for</Button>}
                {live.filter((i) => i.source !== "fee").length === 0 && <Button size="sm" variant="ghost" touch disabled={busy} onClick={() => void act({ action: "cancel" }).then((t) => t && onClose())}>Cancel tab</Button>}
              </div>
            )}
            {tab.items.length === 0 ? <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">Nothing ordered yet</p> : courses.map((c) => (
              <section key={c} aria-label={`Course ${c}`}>
                <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Course {c}</h3>
                <ul className="divide-y divide-border rounded-lg border border-border text-sm">
                  {tab.items.filter((i) => i.course === c).map((i) => (
                    <li key={i.id} className="flex items-start justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className={i.status === "void" ? "line-through opacity-60" : ""}><span className="tabular-nums">{i.qty}×</span> <bdi>{i.name}</bdi>{i.seat ? <span className="text-muted-foreground"> · seat {i.seat}</span> : null}</p>
                        {(i.modifiers.length > 0 || i.note) && <p className="text-xs text-muted-foreground" dir="auto">{[...i.modifiers.map((m) => m.name), ...(i.note ? [i.note] : [])].join(", ")}</p>}
                        {i.void_reason && <p className="text-xs text-muted-foreground" dir="auto">{i.void_reason}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Pill tone={ITEM_TONE[i.status]}>{ITEM_LABEL[i.status]}</Pill>
                        <span className="tabular-nums">{money(i.total_minor)}</span>
                        {open && canFloor && i.status !== "void" && <Button variant="ghost" size="sm" touch aria-label={`Take off ${i.name}`} onClick={() => setVoiding(i)}><Trash2 className="h-4 w-4" aria-hidden /></Button>}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <dl className="flex items-center justify-between border-t border-border pt-3 font-semibold"><dt>{open ? "To pay (before tax)" : "Items"}</dt><dd className="tabular-nums">{money(open ? tab.unpaid_minor : tab.items_minor)}</dd></dl>
            {tab.bills.length > 0 && (
              <section aria-label="Bills">
                <div className="mb-1 flex items-center justify-between"><h3 className="text-sm font-medium">Bills</h3>{open && canFloor && openBills.length > 1 && <Button size="sm" variant="ghost" touch disabled={busy} onClick={() => void act({ action: "unsplit" })}>Put back together</Button>}</div>
                <ul className="divide-y divide-border rounded-lg border border-border text-sm">
                  {tab.bills.map((b) => (
                    <li key={b.id} className="flex min-h-11 items-center justify-between gap-2 px-3 py-1">
                      <span dir="auto">{b.label}{b.parts > 1 ? ` (${b.parts} equal parts)` : ""} <Pill tone={b.status === "paid" ? "success" : b.status === "paying" ? "warning" : "neutral"}>{label(b.status)}</Pill></span>
                      <span className="flex items-center gap-2 tabular-nums">{money(b.status === "paid" ? b.total_minor : b.items_minor)}{open && canFloor && b.status !== "paid" && <Button size="sm" touch onClick={() => setPaying(b)}>Pay</Button>}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </Drawer>
      {tab && dialog === "order" && menu && <OrderDialog tab={tab} menu={menu} onClose={() => setDialog(null)} onSend={async (order) => { const t = await act({ action: "add", order }); if (t) setDialog(null); return t !== null; }} />}
      {tab && dialog === "split" && <SplitDialog tab={tab} busy={busy} onClose={() => setDialog(null)} onSplit={async (split) => { if (await act({ action: "split", split })) setDialog(null); }} />}
      {tab && dialog === "move" && floor && <MoveDialog tab={tab} floor={floor} busy={busy} onClose={() => setDialog(null)} onMove={move} onMerge={async (into) => { const t = await act({ action: "merge", into }); if (t) { setDialog(null); onOpen(into); } }} />}
      {tab && voiding && <VoidDialog item={voiding} onClose={() => setVoiding(null)} onVoid={async (v) => { const t = await act({ action: "void", void: { item_id: voiding.id, ...v } }); if (t) setVoiding(null); return t !== null; }} problem={problem} />}
      {tab && paying && (
        <PayDialog
          tab={tab}
          bill={paying}
          settings={settings}
          onClose={() => setPaying(null)}
          onPaid={(t) => {
            setTab(t);
            setPaying(null);
            void onChanged();
            notify({ tone: "success", text: t.status === "closed" ? `${t.number} is paid and closed` : "Bill paid" });
            if (t.status === "closed") onClose();
          }}
        />
      )}
    </>
  );
}

/* ── ordering ─────────────────────────────────────────────────────────────── */

interface Line { key: string; item: MenuItemDTO; option_ids: string[]; qty: number; seat: number | null; course: number; note: string }

function OrderDialog({ tab, menu, onClose, onSend }: { tab: TabDTO; menu: MenuPayload; onClose: () => void; onSend: (order: { client_uuid: string; fire: "first" | "all" | "none"; lines: Array<Record<string, unknown>> }) => Promise<boolean> }) {
  const [q, setQ] = useState("");
  const [menuId, setMenuId] = useState(() => menu.menus.find((m) => m.open_now)?.id ?? menu.menus[0]?.id ?? "");
  const [lines, setLines] = useState<Line[]>([]);
  const [pick, setPick] = useState<MenuItemDTO | null>(null);
  const [fire, setFire] = useState<"first" | "all" | "none">("first");
  const [busy, setBusy] = useState(false);
  const [uuid] = useState(() => crypto.randomUUID());
  const shown = menu.menus.filter((m) => (q ? true : m.id === menuId)).flatMap((m) => m.sections).map((s) => ({ ...s, items: s.items.filter((i) => i.active && (!q || i.name.toLowerCase().includes(q.toLowerCase()))) })).filter((s) => s.items.length > 0);
  const add = (l: Omit<Line, "key">) => setLines((c) => [...c, { ...l, key: crypto.randomUUID() }]);
  const upd = (key: string, p: Partial<Line>) => setLines((c) => c.map((l) => (l.key === key ? { ...l, ...p } : l)));

  async function send() {
    setBusy(true);
    const ok = await onSend({ client_uuid: uuid, fire, lines: lines.map((l) => ({ item_id: l.item.id, qty: l.qty, option_ids: l.option_ids, seat: l.seat, course: l.course, ...(l.note.trim() ? { note: l.note.trim() } : {}) })) });
    if (!ok) setBusy(false);
  }

  return (
    <Dialog title="Add items" onClose={onClose} size="lg">
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-3 flex gap-2">
            <Field label="Menu" className="flex-1"><Select value={menuId} onChange={(e) => setMenuId(e.target.value)}>{menu.menus.map((m) => <option key={m.id} value={m.id}>{m.name}{m.open_now ? "" : " (not now)"}</option>)}</Select></Field>
            <Field label="Search" className="flex-1"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Item name" /></Field>
          </div>
          {shown.length === 0 ? <p className="p-4 text-center text-sm text-muted-foreground"><Search className="mx-auto mb-1 h-4 w-4" aria-hidden />No items found</p> : shown.map((s) => (
            <section key={s.id} className="mb-3" aria-label={s.name}>
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground" dir="auto">{s.name}</h3>
              <div className="grid grid-cols-2 gap-2">
                {s.items.map((i) => (
                  <button key={i.id} type="button" disabled={i.sold_out || Boolean(i.blocked)} title={i.blocked ?? undefined} onClick={() => (i.group_ids.length > 0 ? setPick(i) : add({ item: i, option_ids: [], qty: 1, seat: null, course: i.course, note: "" }))} className="min-h-14 rounded-lg border border-border bg-card p-2 text-start text-sm hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
                    <span className="block font-medium" dir="auto">{i.name}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">{i.sold_out ? "Sold out" : i.blocked ? "Not available" : fmtMinorMoney(i.price_minor, i.currency)}{i.happy && !i.sold_out ? ` · ${i.happy}` : ""}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">This order</h3>
          {lines.length === 0 ? <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">Press an item to add it</p> : (
            <ul className="space-y-2">
              {lines.map((l) => (
                <li key={l.key} className="rounded-lg border border-border p-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 font-medium" dir="auto">{l.item.name}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      <Button variant="outline" size="sm" touch aria-label={`One less ${l.item.name}`} onClick={() => (l.qty === 1 ? setLines((c) => c.filter((x) => x.key !== l.key)) : upd(l.key, { qty: l.qty - 1 }))}><Minus className="h-4 w-4" aria-hidden /></Button>
                      <span className="w-6 text-center tabular-nums">{l.qty}</span>
                      <Button variant="outline" size="sm" touch aria-label={`One more ${l.item.name}`} onClick={() => upd(l.key, { qty: l.qty + 1 })}><Plus className="h-4 w-4" aria-hidden /></Button>
                    </span>
                  </div>
                  {l.option_ids.length > 0 && <p className="text-xs text-muted-foreground" dir="auto">{menu.groups.flatMap((g) => g.options).filter((o) => l.option_ids.includes(o.id)).map((o) => o.name).join(", ")}</p>}
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    {tab.kind === "dine_in" && <Field label="Seat"><Select value={l.seat === null ? "" : String(l.seat)} onChange={(e) => upd(l.key, { seat: e.target.value ? Number(e.target.value) : null })}><option value="">Shared</option>{Array.from({ length: Math.max(tab.covers, 1) }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</Select></Field>}
                    <Field label="Course"><Select value={String(l.course)} onChange={(e) => upd(l.key, { course: Number(e.target.value) })}>{Array.from({ length: MAX_COURSE }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</Select></Field>
                    <Field label="Note"><Input maxLength={200} value={l.note} onChange={(e) => upd(l.key, { note: e.target.value })} /></Field>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <DialogFooter start={<Field label="Send to the kitchen"><Select value={fire} onChange={(e) => setFire(e.target.value as typeof fire)}><option value="first">First course now</option><option value="all">Everything now</option><option value="none">Nothing yet</option></Select></Field>}>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch disabled={busy || lines.length === 0} onClick={() => void send()}>{busy ? "Adding…" : "Add to tab"}</Button>
      </DialogFooter>
      {pick && <PickOptions item={pick} groups={menu.groups} onClose={() => setPick(null)} onPick={(ids) => { add({ item: pick, option_ids: ids, qty: 1, seat: null, course: pick.course, note: "" }); setPick(null); }} />}
    </Dialog>
  );
}

function PickOptions({ item, groups, onClose, onPick }: { item: MenuItemDTO; groups: ModifierGroup[]; onClose: () => void; onPick: (ids: string[]) => void }) {
  const own = item.group_ids.flatMap((id) => groups.find((g) => g.id === id) ?? []);
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const missing = own.find((g) => {
    const n = (chosen[g.id] ?? []).length;
    const min = g.required ? Math.max(1, g.min_choices) : n > 0 ? g.min_choices : 0;
    return n < min || (g.max_choices > 0 && n > g.max_choices);
  });
  return (
    <Dialog title={item.name} onClose={onClose}>
      <div className="space-y-4">
        {own.map((g) => {
          const picked = chosen[g.id] ?? [];
          const single = g.max_choices === 1;
          return (
            <fieldset key={g.id}>
              <legend className="mb-1 text-sm font-medium">{g.name} <span className="text-xs font-normal text-muted-foreground">{g.required ? "required" : "optional"}{!single && g.max_choices > 0 ? `, up to ${g.max_choices}` : ""}</span></legend>
              <div className="grid grid-cols-2 gap-2">
                {g.options.map((o) => {
                  const on = picked.includes(o.id);
                  return (
                    <label key={o.id} className={`flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3 text-sm ${on ? "border-primary bg-primary/10" : "border-border"} ${o.sold_out ? "opacity-50" : "cursor-pointer"}`}>
                      <span className="flex items-center gap-2"><input type={single ? "radio" : "checkbox"} name={g.id} disabled={o.sold_out} checked={on} onChange={() => setChosen({ ...chosen, [g.id]: single ? [o.id] : on ? picked.filter((x) => x !== o.id) : [...picked, o.id] })} className="h-4 w-4 accent-primary" /> {o.name}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">{o.sold_out ? "Sold out" : o.price_minor ? fmtMinorMoney(o.price_minor, item.currency) : ""}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
        {(item.allergens.length > 0) && <p className="text-xs text-muted-foreground">Contains: {item.allergens.join(", ")}</p>}
      </div>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch disabled={Boolean(missing)} onClick={() => onPick(Object.values(chosen).flat())}>{missing ? `Choose ${missing.name.toLowerCase()}` : "Add"}</Button>
      </DialogFooter>
    </Dialog>
  );
}

/* ── changes ──────────────────────────────────────────────────────────────── */

interface StaffOption { id: string; name: string; manager: boolean; has_pin: boolean }

/** Manager PIN fields, shown when the server asks for approval. */
export function ApprovalFields({ staffId, pin, onChange }: { staffId: string; pin: string; onChange: (v: { staff_id: string; pin: string }) => void }) {
  const [staff, setStaff] = useState<StaffOption[]>([]);
  useEffect(() => {
    void rfetch<{ staff: StaffOption[] }>("/api/pos/staff-pin").then((r) => setStaff(r.staff.filter((s) => s.manager && s.has_pin))).catch(() => undefined);
  }, []);
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Manager"><Select value={staffId} onChange={(e) => onChange({ staff_id: e.target.value, pin })}><option value="">Choose</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      <Field label="Manager PIN"><Input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => onChange({ staff_id: staffId, pin: e.target.value.replace(/\D/g, "") })} /></Field>
    </div>
  );
}

function VoidDialog({ item, problem, onClose, onVoid }: { item: TabItemDTO; problem: string | null; onClose: () => void; onVoid: (v: { qty: number; reason?: string; approval?: { staff_id: string; pin: string } }) => Promise<boolean> }) {
  const sent = item.status !== "held";
  const [qty, setQty] = useState(String(item.qty));
  const [reason, setReason] = useState("");
  const [approval, setApproval] = useState({ staff_id: "", pin: "" });
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={`Take off ${item.name}`} onClose={onClose}>
      <div className="space-y-4">
        {problem && <Banner tone="error">{problem}</Banner>}
        {item.qty > 1 && <Field label="How many"><Input type="number" min={1} max={item.qty} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>}
        {sent && (
          <>
            <p className="text-sm text-muted-foreground">The kitchen already has this. Say why; a manager approves it.</p>
            <Field label="Reason" required><Textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <ApprovalFields staffId={approval.staff_id} pin={approval.pin} onChange={setApproval} />
          </>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Keep</Button>
        <Button variant="destructive" touch disabled={busy || (sent && !reason.trim())} onClick={() => { setBusy(true); void onVoid({ qty: Math.min(Math.max(Number(qty) || 1, 1), item.qty), ...(reason.trim() ? { reason: reason.trim() } : {}), ...(approval.staff_id && approval.pin.length >= 4 ? { approval } : {}) }).finally(() => setBusy(false)); }}>Take off</Button>
      </DialogFooter>
    </Dialog>
  );
}

function SplitDialog({ tab, busy, onClose, onSplit }: { tab: TabDTO; busy: boolean; onClose: () => void; onSplit: (split: Record<string, unknown>) => Promise<void> }) {
  const paid = new Set(tab.bills.filter((b) => b.status === "paid").map((b) => b.id));
  const items = tab.items.filter((i) => i.status !== "void" && !(i.bill_id && paid.has(i.bill_id)));
  const [mode, setMode] = useState<"items" | "seat" | "equal">("seat");
  const [parts, setParts] = useState("2");
  const [bills, setBills] = useState(2);
  const [share, setShare] = useState<Record<string, number[]>>({});
  const of = (id: string): number[] => Array.from({ length: bills }, (_, b) => share[id]?.[b] ?? 0);
  const over = items.find((i) => of(i.id).reduce((s, n) => s + n, 0) > i.qty);
  const payload = (): Record<string, unknown> =>
    mode === "seat" ? { mode } : mode === "equal" ? { mode, parts: Math.min(20, Math.max(2, Number(parts) || 2)) } : { mode, bills: Array.from({ length: bills }, (_, b) => ({ label: `Bill ${b + 1}`, items: items.map((i) => ({ id: i.id, qty: of(i.id)[b] })).filter((x) => x.qty > 0) })).filter((x) => x.items.length > 0) };
  const empty = mode === "items" && items.every((i) => of(i.id).every((n) => n === 0));
  return (
    <Dialog title="Split bill" onClose={onClose} size="lg">
      <div role="radiogroup" aria-label="How to split" className="mb-4 grid grid-cols-3 gap-2">
        {([["seat", "By seat"], ["items", "By item"], ["equal", "Equal parts"]] as const).map(([id, text]) => (
          <button key={id} type="button" role="radio" aria-checked={mode === id} onClick={() => setMode(id)} className={`min-h-11 rounded-lg border text-sm font-medium ${mode === id ? "border-primary bg-primary/10" : "border-border"}`}>{text}</button>
        ))}
      </div>
      {mode === "seat" && <p className="text-sm text-muted-foreground">One bill per seat. Items without a seat go on a shared bill.</p>}
      {mode === "equal" && <><Field label="Parts" className="w-32"><Input type="number" min={2} max={20} value={parts} onChange={(e) => setParts(e.target.value)} /></Field><p className="mt-2 text-sm text-muted-foreground">One bill, paid in {parts} equal payments taken together.</p></>}
      {mode === "items" && (
        <div className="space-y-3">
          <Field label="Number of bills" className="w-32"><Input type="number" min={2} max={8} value={String(bills)} onChange={(e) => setBills(Math.min(8, Math.max(2, Number(e.target.value) || 2)))} /></Field>
          <p className="text-xs text-muted-foreground">Anything you leave out goes on a last bill.</p>
          <ul className="space-y-2">
            {items.map((i) => (
              <li key={i.id} className="rounded-lg border border-border p-2 text-sm">
                <p className="font-medium" dir="auto">{i.qty}× {i.name}</p>
                <div className="mt-1 grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {of(i.id).map((n, b) => <Field key={b} label={`Bill ${b + 1}`}><Input type="number" min={0} max={i.qty} value={String(n)} onChange={(e) => { const next = of(i.id); next[b] = Math.max(0, Number(e.target.value) || 0); setShare({ ...share, [i.id]: next }); }} /></Field>)}
                </div>
              </li>
            ))}
          </ul>
          {over && <Banner tone="error">{over.name}: only {over.qty} ordered</Banner>}
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch disabled={busy || Boolean(over) || empty} onClick={() => void onSplit(payload())}>Make the bills</Button>
      </DialogFooter>
    </Dialog>
  );
}

function MoveDialog({ tab, floor, busy, onClose, onMove, onMerge }: { tab: TabDTO; floor: FloorView; busy: boolean; onClose: () => void; onMove: (ids: string[], join: boolean) => Promise<void>; onMerge: (into: string) => Promise<void> }) {
  const free = floor.tables.filter((t) => t.status === "free" || t.status === "reserved");
  const others = floor.tabs.filter((t) => t.id !== tab.id && t.kind === "dine_in");
  const [picked, setPicked] = useState<string[]>([]);
  const [into, setInto] = useState("");
  const name = (t: FloorView["tabs"][number]) => t.table_ids.map((id) => floor.tables.find((x) => x.id === id)?.name ?? "?").join(" + ") || t.number;
  return (
    <Dialog title="Move or merge" onClose={onClose}>
      <fieldset className="mb-4">
        <legend className="mb-1 text-sm font-medium">Free tables</legend>
        {free.length === 0 ? <p className="text-sm text-muted-foreground">No table is free</p> : <div className="flex flex-wrap gap-x-4">{free.map((t) => <Checkbox key={t.id} label={`${t.name} (${t.seats})`} checked={picked.includes(t.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, t.id] : picked.filter((x) => x !== t.id))} />)}</div>}
        <div className="mt-2 flex flex-wrap gap-2">
          <Button touch disabled={busy || picked.length === 0} onClick={() => void onMove(picked, false)}>Move here</Button>
          <Button variant="outline" touch disabled={busy || picked.length === 0} onClick={() => void onMove(picked, true)}>Join to this table</Button>
        </div>
      </fieldset>
      <div className="border-t border-border pt-4">
        <Field label="Merge into another tab"><Select value={into} onChange={(e) => setInto(e.target.value)}><option value="">Choose a tab</option>{others.map((t) => <option key={t.id} value={t.id}>{name(t)} ({t.number})</option>)}</Select></Field>
        <Button className="mt-2" variant="outline" touch disabled={busy || !into} onClick={() => void onMerge(into)}>Merge</Button>
      </div>
    </Dialog>
  );
}
