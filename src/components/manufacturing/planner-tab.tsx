"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { api } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";
import type { PlannerView } from "@/lib/manufacturing/planner";
import { errText, type Notice } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const day = (iso: string) => new Date(iso).toLocaleDateString();

export function PlannerTab({ notify }: { notify: (n: Notice) => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [plan, setPlan] = useState<PlannerView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const p = (await api<{ plan: PlannerView }>("/api/manufacturing/planner")).plan;
      setPlan(p);
      setPick(new Set([...p.production.map((x) => `m:${x.product_id}`), ...p.purchases.map((x) => `b:${x.product_id}`)]));
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not run the planner"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const toggle = (k: string) => setPick((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  async function apply() {
    if (!plan) return;
    setBusy(true);
    try {
      const body = {
        production: plan.production.filter((p) => pick.has(`m:${p.product_id}`)).map((p) => ({ product_id: p.product_id, qty: p.qty, due_at: p.due_at })),
        purchases: plan.purchases.filter((p) => pick.has(`b:${p.product_id}`)).map((p) => ({ product_id: p.product_id, qty: p.qty, supplier_id: p.supplier_id, unit_cost_minor: p.unit_cost_minor, need_by: p.need_by })),
      };
      const out = await api<{ production_orders: unknown[]; purchase_orders: unknown[]; skipped: Array<{ reason: string }> }>("/api/manufacturing/planner/apply", { method: "POST", body: JSON.stringify(body) });
      notify({ tone: out.skipped.length ? "error" : "success", text: `Created ${out.production_orders.length} production order(s) and ${out.purchase_orders.length} draft purchase order(s)${out.skipped.length ? `; ${out.skipped.length} skipped (${out.skipped[0].reason})` : ""}` });
      await load();
    } catch (e) {
      notify({ tone: "error", text: errText(e, "Could not create orders") });
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!plan) return <Loading label="Planning…" />;
  const name = (id: string) => plan.products[id]?.name ?? id;
  const nothing = plan.production.length === 0 && plan.purchases.length === 0;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 text-sm text-muted-foreground">What to make and buy, based on {plan.demand.length} open order line{plan.demand.length === 1 ? "" : "s"}, reorder points and orders already under way. Updated {new Date(plan.generated_at).toLocaleTimeString()}.</p>
        <Button variant="outline" size="sm" touch className="ml-auto" onClick={() => void load()}><RefreshCw className="h-4 w-4" aria-hidden /> Refresh plan</Button>
        <Button data-creates size="sm" touch disabled={busy || pick.size === 0 || nothing} onClick={() => void apply()}>{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Create orders{pick.size > 0 && !nothing ? ` (${pick.size})` : ""}</Button>
      </div>
      {plan.warnings.length > 0 && <p className="text-xs text-amber-600">{plan.warnings.join(" ")}</p>}
      {nothing ? (
        <Empty title="Nothing to plan" text="Stock, open orders and reorder points are all covered." />
      ) : (
        <>
          <section aria-label="Suggested production">
            <h3 className="mb-2 text-sm font-semibold">Make</h3>
            {plan.production.length === 0 ? <p className="text-sm text-muted-foreground">No production needed.</p> : (
              <TableScroller label="Suggested production">
                <table className="w-full min-w-[560px] text-sm">
                  <thead className={THEAD}><tr><th className={TH}><span className="sr-only">Select</span></th><th className={TH}>Product</th><th className={TH}>Qty</th><th className={TH}>Start</th><th className={TH}>Due</th><th className={TH}>Why</th></tr></thead>
                  <tbody>
                    {plan.production.map((p) => (
                      <tr key={`${p.product_id}-${p.start_at}`} className="border-t border-border">
                        <td className="px-3 py-2"><input type="checkbox" aria-label={`Make ${name(p.product_id)}`} checked={pick.has(`m:${p.product_id}`)} onChange={() => toggle(`m:${p.product_id}`)} /></td>
                        <td className="px-3 py-2">{name(p.product_id)}</td>
                        <td className="px-3 py-2 tabular-nums">{p.qty}</td>
                        <td className="px-3 py-2">{day(p.start_at)}</td>
                        <td className="px-3 py-2">{day(p.due_at)}</td>
                        <td className="px-3 py-2 text-muted-foreground">{p.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroller>
            )}
          </section>
          <section aria-label="Suggested purchases">
            <h3 className="mb-2 text-sm font-semibold">Buy</h3>
            {plan.purchases.length === 0 ? <p className="text-sm text-muted-foreground">No purchases needed.</p> : (
              <TableScroller label="Suggested purchases">
                <table className="w-full min-w-[600px] text-sm">
                  <thead className={THEAD}><tr><th className={TH}><span className="sr-only">Select</span></th><th className={TH}>Product</th><th className={TH}>Qty</th><th className={TH}>Order by</th><th className={TH}>Need by</th><th className={TH}>Supplier</th><th className={TH}>Est. cost</th></tr></thead>
                  <tbody>
                    {plan.purchases.map((p) => (
                      <tr key={p.product_id} className="border-t border-border">
                        <td className="px-3 py-2"><input type="checkbox" aria-label={`Buy ${name(p.product_id)}`} checked={pick.has(`b:${p.product_id}`)} onChange={() => toggle(`b:${p.product_id}`)} /></td>
                        <td className="px-3 py-2">{name(p.product_id)}</td>
                        <td className="px-3 py-2 tabular-nums">{p.qty}</td>
                        <td className="px-3 py-2">{day(p.order_by)}</td>
                        <td className="px-3 py-2">{day(p.need_by)}</td>
                        <td className="px-3 py-2">{plan.products[p.product_id]?.supplier_name ?? <span className="text-amber-600">No supplier</span>}</td>
                        <td className="px-3 py-2 tabular-nums">{fmtMoney(p.qty * p.unit_cost_minor, workspaceCurrency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroller>
            )}
          </section>
        </>
      )}
    </div>
  );
}
