"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Factory, Play, RefreshCw, Square } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { api } from "@/components/finance/shared";
import { errText, ProgressBar, type Notice } from "@/components/manufacturing/shared";
import type { OperationLogView, ProductionOrderView } from "@/lib/manufacturing/visibility";

/**
 * Tablet shop-floor view: today's released / in-progress orders (mine, or
 * everyone's), each operation with a large start / stop control and good /
 * scrap counters. Stopping posts the labour time to the order.
 */
export default function FloorPage() {
  const [orders, setOrders] = useState<ProductionOrderView[] | null>(null);
  const [staffId, setStaffId] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await api<{ staff_id: string | null; orders: ProductionOrderView[] }>(`/api/manufacturing/floor${all ? "?all=1" : ""}`);
      setOrders(r.orders);
      setStaffId(r.staff_id);
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load the floor queue"));
    }
  }, [all]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <PageContainer title="Shop floor" description="Your work today. Tap Start, then Stop and enter how many came out good or scrapped." icon={<Factory className="h-5 w-5" aria-hidden />}
      eyebrow={<Link href="/manufacturing" className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden />Back to Manufacturing</Link>}
      actions={
        <div className="flex gap-2">
          {staffId && <Button variant="outline" touch aria-pressed={all} onClick={() => setAll((v) => !v)}>{all ? "Mine only" : "Everyone"}</Button>}
          <Button variant="ghost" touch aria-label="Refresh" onClick={() => void load()}><RefreshCw className="h-4 w-4" aria-hidden /></Button>
        </div>
      }>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !orders ? <Loading label="Loading shop floor…" /> : orders.length === 0 ? (
        <Empty title="Nothing on the floor" text="Released production orders assigned to you appear here." />
      ) : (
        <ul className="space-y-4">
          {orders.map((o) => <OrderCard key={o.id} order={o} staffId={staffId} onChanged={() => void load()} notify={setNotice} />)}
        </ul>
      )}
    </PageContainer>
  );
}

function OrderCard({ order, staffId, onChanged, notify }: { order: ProductionOrderView; staffId: string | null; onChanged: () => void; notify: (n: Notice) => void }) {
  const ops = order.bom.operations.length > 0 ? order.bom.operations : [{ seq: 10, name: "Work", setup_min: 0, run_min_per_unit: 0, labour_rate_minor: 0 }];
  return (
    <li className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{order.number} · {order.product_name}</h2>
        <span className="text-base tabular-nums">{order.qty_completed} / {order.qty_planned}</span>
      </div>
      <ProgressBar value={order.progress_pct} label={`${order.number} progress`} />
      <ul className="mt-4 space-y-3">
        {ops.map((op) => {
          const running = (order.operation_logs ?? []).find((l) => l.seq === op.seq && l.running && (!staffId || l.staff_id === staffId || l.staff_id === null));
          return <OperationRow key={op.seq} orderId={order.id} seq={op.seq} name={op.name} running={running ?? null} staffId={staffId} onChanged={onChanged} notify={notify} />;
        })}
      </ul>
    </li>
  );
}

function OperationRow({ orderId, seq, name, running, staffId, onChanged, notify }: { orderId: string; seq: number; name: string; running: OperationLogView | null; staffId: string | null; onChanged: () => void; notify: (n: Notice) => void }) {
  const [good, setGood] = useState(0);
  const [scrap, setScrap] = useState(0);
  const [busy, setBusy] = useState(false);
  const post = async (action: "start" | "stop", body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try {
      await api(`/api/manufacturing/orders/${orderId}/${action}`, { method: "POST", body: JSON.stringify(body) });
      notify({ tone: "success", text: ok });
      setGood(0);
      setScrap(0);
      onChanged();
    } catch (e) {
      notify({ tone: "error", text: errText(e, "Could not save") });
    } finally {
      setBusy(false);
    }
  };
  const counter = (label: string, value: number, set: (n: number) => void) => (
    <div className="flex items-center gap-2" role="group" aria-label={label}>
      <Button variant="outline" className="h-14 w-14 text-2xl" aria-label={`Decrease ${label.toLowerCase()}`} disabled={value <= 0} onClick={() => set(Math.max(0, value - 1))}>−</Button>
      <Input aria-label={label} className="h-14 w-20 text-center text-xl tabular-nums" type="number" min={0} inputMode="numeric" value={value} onChange={(e) => set(Math.max(0, Math.trunc(Number(e.target.value) || 0)))} />
      <Button variant="outline" className="h-14 w-14 text-2xl" aria-label={`Increase ${label.toLowerCase()}`} onClick={() => set(value + 1)}>+</Button>
    </div>
  );
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-border p-3 md:flex-row md:items-center">
      <div className="min-w-0 flex-1">
        <p className="text-base font-medium">{seq} · {name}</p>
        {running && <p className="text-sm text-muted-foreground">Running since {new Date(running.started_at).toLocaleTimeString()}</p>}
      </div>
      {running ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm">Good</span>{counter("Good units", good, setGood)}
          <span className="text-sm">Scrap</span>{counter("Scrapped units", scrap, setScrap)}
          <Button variant="destructive" className="h-14 min-w-32 text-lg" disabled={busy} onClick={() => void post("stop", { log_id: running.id, qty_good: good, qty_scrap: scrap }, `${name} stopped`)}>
            <Square className="h-5 w-5" aria-hidden /> Stop
          </Button>
        </div>
      ) : (
        <Button className="h-14 min-w-32 text-lg" disabled={busy} onClick={() => void post("start", { seq, staff_id: staffId }, `${name} started`)}>
          <Play className="h-5 w-5" aria-hidden /> Start
        </Button>
      )}
    </li>
  );
}
