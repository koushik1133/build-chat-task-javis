"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Columns3, List, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Pill, StatusPill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { api } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";
import { PRODUCTION_STATUS_LABELS, type ProductionStatus } from "@/lib/manufacturing/pure";
import type { AvailabilityReport } from "@/lib/manufacturing/production";
import type { ProductionOrderView, VarianceView } from "@/lib/manufacturing/visibility";
import { errText, ProgressBar, SideDrawer, STATUS_TONE, useDrawerNotice, useProducts, type Notice } from "./shared";

const BOARD: ProductionStatus[] = ["draft", "released", "in_progress", "completed"];

export function OrdersTab({ selectedId, onSelect, notify }: { selectedId: string | null; onSelect: (id: string | null) => void; notify: (n: Notice) => void }) {
  const [orders, setOrders] = useState<ProductionOrderView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"board" | "list">("board");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const load = useCallback(async () => {
    try {
      setOrders((await api<{ production_orders: ProductionOrderView[] }>(`/api/manufacturing/orders?limit=200${q ? `&q=${encodeURIComponent(q)}` : ""}`)).production_orders);
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load production orders"));
    }
  }, [q]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!orders) return <Loading label="Loading production orders…" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchField value={q} onChange={setQ} label="Search production orders" placeholder="Number or product" className="w-full sm:w-64" />
        <div className="flex rounded-md border border-border" role="group" aria-label="View">
          <Button variant={view === "board" ? "secondary" : "ghost"} size="sm" touch aria-pressed={view === "board"} onClick={() => setView("board")}>
            <Columns3 className="h-4 w-4" aria-hidden /> Board
          </Button>
          <Button variant={view === "list" ? "secondary" : "ghost"} size="sm" touch aria-pressed={view === "list"} onClick={() => setView("list")}>
            <List className="h-4 w-4" aria-hidden /> List
          </Button>
        </div>
        <Button className="ml-auto" touch onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4" aria-hidden /> New order
        </Button>
      </div>
      {orders.length === 0 ? (
        q ? (
          <Empty title="No matching orders" text="Try another number or product name." action={<Button variant="outline" touch onClick={() => setQ("")}>Clear search</Button>} />
        ) : (
          <Empty title="No production orders yet" text="Create a bill of materials for a product, then plan a production order to build it." action={<Button data-creates touch onClick={() => setCreating(true)}>New order</Button>} />
        )
      ) : view === "board" ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {BOARD.map((s) => {
            const col = orders.filter((o) => o.status === s);
            return (
              <section key={s} aria-label={PRODUCTION_STATUS_LABELS[s]} className="min-w-0 rounded-lg border border-border bg-secondary/20 p-2">
                <h3 className="mb-2 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {PRODUCTION_STATUS_LABELS[s]} <span>{col.length}</span>
                </h3>
                <ul className="space-y-2">
                  {col.map((o) => (
                    <li key={o.id}>
                      <button type="button" onClick={() => onSelect(o.id)} className="w-full rounded-md border border-border bg-background p-3 text-left text-sm hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">{o.number}</span>
                          {(o.shortage_count ?? 0) > 0 && <Pill tone="danger"><AlertTriangle className="mr-1 inline h-3 w-3" aria-hidden />{o.shortage_count} short</Pill>}
                        </div>
                        <p className="truncate text-muted-foreground">{o.product_name ?? "Product"}</p>
                        <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                          <ProgressBar value={o.progress_pct} label={`${o.number} progress`} />
                          <span className="shrink-0 tabular-nums">{o.qty_completed}/{o.qty_planned}</span>
                        </div>
                        {o.due_at && <p className={`mt-1 text-xs ${o.overdue ? "text-destructive" : "text-muted-foreground"}`}>Due {new Date(o.due_at).toLocaleDateString()}</p>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <TableScroller label="Production orders">
          <table className="w-full min-w-[640px] text-sm">
            <thead className={THEAD}>
              <tr>
                <th className={TH}>Number</th>
                <th className={TH}>Product</th>
                <th className={TH}>Status</th>
                <th className={TH}>Progress</th>
                <th className={TH}>Due</th>
                <th className={TH}>Shortages</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className="border-t border-border">
                  <td className="px-3 py-2">
                    <button type="button" className="font-medium text-primary hover:underline" onClick={() => onSelect(o.id)}>{o.number}</button>
                  </td>
                  <td className="px-3 py-2">{o.product_name}</td>
                  <td className="px-3 py-2"><StatusPill status={o.status} map={STATUS_TONE} /></td>
                  <td className="px-3 py-2 tabular-nums">{o.qty_completed}/{o.qty_planned}{o.qty_scrapped ? ` (+${o.qty_scrapped} scrap)` : ""}</td>
                  <td className="px-3 py-2">{o.due_at ? new Date(o.due_at).toLocaleDateString() : "—"}</td>
                  <td className="px-3 py-2">{(o.shortage_count ?? 0) > 0 ? <Pill tone="danger">{o.shortage_count}</Pill> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {creating && <CreateOrderDialog onClose={() => setCreating(false)} onCreated={(o) => { setCreating(false); notify({ tone: "success", text: `${o.number} created` }); void load(); onSelect(o.id); }} />}
      {selectedId && <OrderDrawer id={selectedId} onClose={() => onSelect(null)} onChanged={() => void load()} notify={notify} />}
    </div>
  );
}

function CreateOrderDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (o: ProductionOrderView) => void }) {
  const { products } = useProducts();
  const [productId, setProductId] = useState("");
  const [qty, setQty] = useState("1");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const body = { product_id: productId, qty_planned: Math.max(1, Math.trunc(Number(qty) || 1)), due_at: due ? new Date(`${due}T17:00:00`).toISOString() : null };
      onCreated((await api<{ production_order: ProductionOrderView }>("/api/manufacturing/orders", { method: "POST", body: JSON.stringify(body) })).production_order);
    } catch (e) {
      setErr(errText(e, "Could not create the order"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="New production order" description="Uses the product's active bill of materials." onClose={onClose}>
      <div className="space-y-3">
        <Field label="Finished product" required>
          <Select value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">Choose…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.sku ? `${p.name} (${p.sku})` : p.name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Quantity" required><Input type="number" min={1} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          <Field label="Due date"><Input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        </div>
        {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button disabled={!productId || busy} onClick={() => void save()}>{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Create</Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Labour money is hidden from people who may not see other people's rates. */
function hiddenMoney(minor: number | null, currency: string): string {
  return minor === null ? "Hidden" : fmtMoney(minor, currency);
}

function OrderDrawer({ id, onClose, onChanged, notify }: { id: string; onClose: () => void; onChanged: () => void; notify: (n: Notice) => void }) {
  const [o, setO] = useState<ProductionOrderView | null>(null);
  const [avail, setAvail] = useState<AvailabilityReport | null>(null);
  const [variance, setVariance] = useState<VarianceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [good, setGood] = useState("");
  const [scrap, setScrap] = useState("0");
  const [minutes, setMinutes] = useState("");
  const [seq, setSeq] = useState("");
  const { banner, report } = useDrawerNotice(notify);
  const load = useCallback(async () => {
    try {
      const r = await api<{ production_order: ProductionOrderView }>(`/api/manufacturing/orders/${id}`);
      setO(r.production_order);
      const open = r.production_order.status !== "completed" && r.production_order.status !== "cancelled";
      setAvail(open ? (await api<{ availability: AvailabilityReport }>(`/api/manufacturing/orders/${id}/availability`)).availability : null);
      setVariance(r.production_order.status === "draft" ? null : (await api<{ variance: VarianceView }>(`/api/manufacturing/orders/${id}/variance`)).variance);
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load the order"));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (action: string, body: Record<string, unknown> = {}, ok?: string) => {
    setBusy(action);
    try {
      await api(`/api/manufacturing/orders/${id}/${action}`, { method: "POST", body: JSON.stringify(body) });
      if (ok) report({ tone: "success", text: ok });
      onChanged();
      await load();
    } catch (e) {
      report({ tone: "error", text: errText(e, "That did not work") });
    } finally {
      setBusy(null);
    }
  };
  const remaining = o ? Math.max(o.qty_planned - o.qty_completed, 0) : 0;
  const ops = useMemo(() => o?.bom.operations ?? [], [o]);

  return (
    <SideDrawer title={o ? `${o.number} · ${o.product_name ?? ""}` : "Production order"} onClose={onClose}>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !o ? <Loading /> : (
        <div className="space-y-5 text-sm">
          {banner}
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={o.status} map={STATUS_TONE} />
            <span className="tabular-nums">{o.qty_completed}/{o.qty_planned} made{o.qty_scrapped ? `, ${o.qty_scrapped} scrapped` : ""}</span>
            {o.location_name && <span className="text-muted-foreground">at {o.location_name}</span>}
          </div>
          <ProgressBar value={o.progress_pct} label="Order progress" />

          {avail && !avail.ok && (
            <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
              <p className="mb-2 font-medium text-destructive">Shortages at this location</p>
              <ul className="space-y-1">
                {avail.shortages.map((s) => (
                  <li key={s.product_id}>
                    <span className="font-medium">{s.product_name ?? s.product_id}</span>: short {s.short}
                    {s.transfers.length > 0 && <> · transfer {s.transfers.map((t) => t.qty).reduce((a, b) => a + b, 0)} from another location</>}
                    {s.purchase && <> · buy {s.purchase.qty}{s.purchase.supplier_name ? ` from ${s.purchase.supplier_name}` : " (no preferred supplier)"}</>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <section aria-label="Components">
            <h3 className="mb-2 font-semibold">Components</h3>
            <TableScroller label="Components">
              <table className="w-full min-w-[480px] text-xs">
                <thead className={THEAD}><tr><th className={TH}>Component</th><th className={TH}>Planned</th><th className={TH}>Reserved</th><th className={TH}>Issued</th><th className={TH}>Available</th><th className={TH}>Cost</th></tr></thead>
                <tbody>
                  {(o.consumptions ?? []).map((c) => {
                    const a = avail?.lines.find((l) => l.product_id === c.product_id);
                    return (
                      <tr key={c.id} className="border-t border-border">
                        <td className="px-3 py-1.5">{c.product_name}{c.optional && <span className="ml-1 text-muted-foreground">(optional)</span>}</td>
                        <td className="px-3 py-1.5 tabular-nums">{c.qty_planned}</td>
                        <td className="px-3 py-1.5 tabular-nums">{c.qty_reserved}</td>
                        <td className="px-3 py-1.5 tabular-nums">{c.qty_issued}</td>
                        <td className="px-3 py-1.5 tabular-nums">{a?.available ?? (c.tracked ? "—" : "untracked")}</td>
                        <td className="px-3 py-1.5 tabular-nums">{fmtMoney(c.cost_minor, o.currency)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroller>
          </section>

          <div className="flex flex-wrap gap-2">
            {o.status === "draft" && (
              <>
                <Button touch disabled={busy !== null} onClick={() => void act("release", {}, "Released; components reserved")}>Release to shop floor</Button>
                {avail && !avail.ok && <Button variant="outline" touch disabled={busy !== null} onClick={() => void act("release", { allow_shortage: true }, "Released with shortages")}>Release anyway</Button>}
              </>
            )}
            {(o.status === "released" || o.status === "in_progress") && <Button variant="outline" touch disabled={busy !== null} onClick={async () => { if (await confirmDialog({ title: "Issue all materials?", body: "The components for this order are taken out of stock now.", confirmLabel: "Issue materials" })) void act("issue", {}, "Materials issued"); }}>Issue all materials</Button>}
            {o.status !== "completed" && o.status !== "cancelled" && (
              <Button variant="ghost" touch disabled={busy !== null} onClick={async () => { if (await confirmDialog({ title: "Cancel this order?", body: "Reservations are released. Materials already issued stay consumed.", tone: "danger", confirmLabel: "Cancel order" })) void act("cancel", {}, "Order cancelled"); }}>Cancel order</Button>
            )}
          </div>

          {(o.status === "released" || o.status === "in_progress") && (
            <>
              <section aria-label="Log operation" className="rounded-md border border-border p-3">
                <h3 className="mb-2 font-semibold">Log labour</h3>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <Field label="Operation">
                    <Select value={seq} onChange={(e) => setSeq(e.target.value)}>
                      <option value="">Choose…</option>
                      {ops.map((op) => <option key={op.seq} value={op.seq}>{op.seq} · {op.name}</option>)}
                      {ops.length === 0 && <option value="10">10 · Work</option>}
                    </Select>
                  </Field>
                  <Field label="Minutes"><Input type="number" min={1} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
                  <div className="flex items-end"><Button size="sm" touch disabled={!seq || !(Number(minutes) > 0) || busy !== null} onClick={() => void act("operation", { seq: Number(seq), minutes: Math.trunc(Number(minutes)) }, "Labour logged").then(() => setMinutes(""))}>Log</Button></div>
                </div>
              </section>
              <section aria-label="Complete" className="rounded-md border border-border p-3">
                <h3 className="mb-2 font-semibold">Record output</h3>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <Field label="Good units"><Input type="number" min={0} inputMode="numeric" placeholder={String(remaining)} value={good} onChange={(e) => setGood(e.target.value)} /></Field>
                  <Field label="Scrapped"><Input type="number" min={0} inputMode="numeric" value={scrap} onChange={(e) => setScrap(e.target.value)} /></Field>
                  <div className="flex items-end gap-2">
                    <Button size="sm" touch disabled={busy !== null} onClick={() => void act("complete", { qty_good: Math.trunc(Number(good || remaining)), qty_scrap: Math.trunc(Number(scrap) || 0) }, "Output received into stock").then(() => setGood(""))}>Receive</Button>
                    <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={async () => { if (await confirmDialog({ title: "Finish this order?", body: "Any units entered here are recorded and the order is closed, even if fewer were made than planned.", confirmLabel: "Finish order" })) void act("complete", { qty_good: Math.trunc(Number(good) || 0), qty_scrap: Math.trunc(Number(scrap) || 0), close: true }, "Order closed"); }}>Finish order</Button>
                  </div>
                </div>
              </section>
            </>
          )}

          <section aria-label="Costs">
            <h3 className="mb-2 font-semibold">Costs</h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
              <dt className="text-muted-foreground">Material</dt><dd className="tabular-nums">{fmtMoney(o.material_cost_minor, o.currency)}</dd>
              <dt className="text-muted-foreground">Labour</dt><dd className="tabular-nums">{hiddenMoney(o.labour_cost_minor, o.currency)}</dd>
              <dt className="text-muted-foreground">Overhead</dt><dd className="tabular-nums">{hiddenMoney(o.overhead_cost_minor, o.currency)}</dd>
              <dt className="text-muted-foreground">To stock</dt><dd className="tabular-nums">{hiddenMoney(o.cost_absorbed_minor, o.currency)}</dd>
            </dl>
          </section>

          {variance && (
            <section aria-label="Variance">
              <h3 className="mb-2 font-semibold">Planned vs actual</h3>
              <TableScroller label="Variance">
                <table className="w-full min-w-[360px] text-xs">
                  <thead className={THEAD}><tr><th className={TH}></th><th className={TH}>Planned</th><th className={TH}>Actual</th><th className={TH}>Variance</th></tr></thead>
                  <tbody>
                    <tr className="border-t border-border"><td className="px-3 py-1.5">Material</td><td className="px-3 py-1.5">{fmtMoney(variance.material.planned, o.currency)}</td><td className="px-3 py-1.5">{fmtMoney(variance.material.actual, o.currency)}</td><td className="px-3 py-1.5">{fmtMoney(variance.material.variance, o.currency)}{variance.material.pct !== null ? ` (${variance.material.pct}%)` : ""}</td></tr>
                    <tr className="border-t border-border"><td className="px-3 py-1.5">Labour</td><td className="px-3 py-1.5">{fmtMoney(variance.labour.planned, o.currency)} · {variance.labour.planned_minutes}m</td><td className="px-3 py-1.5">{hiddenMoney(variance.labour.actual, o.currency)} · {variance.labour.actual_minutes}m</td><td className="px-3 py-1.5">{hiddenMoney(variance.labour.variance, o.currency)}</td></tr>
                    <tr className="border-t border-border"><td className="px-3 py-1.5">Yield</td><td className="px-3 py-1.5">{variance.yield.planned_pct}%</td><td className="px-3 py-1.5">{variance.yield.actual_pct ?? "—"}%</td><td className="px-3 py-1.5">{variance.yield.variance_pct ?? "—"}</td></tr>
                  </tbody>
                </table>
              </TableScroller>
            </section>
          )}
          {(o.operation_logs ?? []).length > 0 && (
            <section aria-label="Operation log">
              <h3 className="mb-2 font-semibold">Operation log</h3>
              <ul className="space-y-1 text-xs">
                {(o.operation_logs ?? []).map((l) => <li key={l.id}>{l.seq} {l.name} · {l.running ? "running" : `${l.minutes} min`}{l.staff_name ? ` · ${l.staff_name}` : ""}{l.qty_good || l.qty_scrap ? ` · ${l.qty_good} good / ${l.qty_scrap} scrap` : ""}</li>)}
              </ul>
            </section>
          )}
        </div>
      )}
    </SideDrawer>
  );
}
