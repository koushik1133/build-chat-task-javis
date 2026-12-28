"use client";

import { useCallback, useEffect, useState } from "react";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { api } from "@/components/finance/shared";
import type { LotDTO, LotTrace } from "@/lib/manufacturing/lots";
import { errText, SideDrawer } from "./shared";

export function LotsTab({ selectedId, onSelect }: { selectedId: string | null; onSelect: (id: string | null) => void }) {
  const [lots, setLots] = useState<LotDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const load = useCallback(async () => {
    try {
      setLots((await api<{ lots: LotDTO[] }>(`/api/manufacturing/lots?limit=300${q ? `&q=${encodeURIComponent(q)}` : ""}`)).lots);
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load lots"));
    }
  }, [q]);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!lots) return <Loading label="Loading lots…" />;
  return (
    <div className="space-y-4">
      <SearchField value={q} onChange={setQ} label="Search lots" placeholder="Lot code or product" className="w-full sm:w-72" />
      {lots.length === 0 ? (
        <Empty title="No lots yet" text="Turn on lot or serial tracking for a product (Bills of materials → product) and receipts and production will create lots automatically." />
      ) : (
        <TableScroller label="Lots">
          <table className="w-full min-w-[640px] text-sm">
            <thead className={THEAD}><tr><th className={TH}>Lot</th><th className={TH}>Product</th><th className={TH}>On hand</th><th className={TH}>Expires</th><th className={TH}>Location</th><th className={TH}>Source</th></tr></thead>
            <tbody>
              {lots.map((l) => (
                <tr key={l.id} className="border-t border-border">
                  <td className="px-3 py-2"><button type="button" className="font-medium text-primary hover:underline" onClick={() => onSelect(l.id)}>{l.lot_code}</button></td>
                  <td className="px-3 py-2">{l.product_name}</td>
                  <td className="px-3 py-2 tabular-nums">{l.qty_on_hand}/{l.qty_initial}</td>
                  <td className="px-3 py-2">{l.expires_at ? <>{new Date(l.expires_at).toLocaleDateString()} {l.expired && <Pill tone="danger">Expired</Pill>}</> : "—"}</td>
                  <td className="px-3 py-2">{l.location_name ?? "—"}</td>
                  <td className="px-3 py-2 text-muted-foreground">{l.source_kind?.replace(/_/g, " ") ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {selectedId && <TraceDrawer id={selectedId} onClose={() => onSelect(null)} />}
    </div>
  );
}

function TraceDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [trace, setTrace] = useState<LotTrace | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ trace: LotTrace }>(`/api/manufacturing/lots/${encodeURIComponent(id)}/trace`).then((r) => setTrace(r.trace)).catch((e: unknown) => setError(errText(e, "Could not trace this lot")));
  }, [id]);
  return (
    <SideDrawer title={trace ? `Lot ${trace.lot.lot_code}` : "Lot traceability"} onClose={onClose}>
      {error ? <ErrorState message={error} /> : !trace ? <Loading /> : (
        <div className="space-y-5 text-sm">
          <p>{trace.lot.product_name} · {trace.lot.qty_on_hand} of {trace.lot.qty_initial} left</p>
          <section aria-label="Where from">
            <h3 className="mb-1 font-semibold">Where from</h3>
            <p>{trace.where_from.source_kind === "purchase_order" ? `Purchase order ${trace.where_from.source_label ?? ""}${trace.where_from.supplier_name ? ` from ${trace.where_from.supplier_name}` : ""}` : trace.where_from.source_kind === "production_order" ? `Production order ${trace.where_from.source_label ?? ""}` : "Manual / opening stock"}</p>
            {trace.where_from.inputs.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{trace.where_from.inputs.map((i, n) => <li key={`${i.lot_id}-${n}`}>{i.product_name} lot {i.lot_code} × {i.qty}</li>)}</ul>}
          </section>
          <section aria-label="Where used">
            <h3 className="mb-1 font-semibold">Where used</h3>
            {trace.where_used.production_orders.length === 0 && trace.where_used.sales.length === 0 ? <p className="text-muted-foreground">Not used yet.</p> : null}
            <ul className="list-disc space-y-1 pl-5 text-xs">
              {trace.where_used.production_orders.map((p) => <li key={p.production_order_id}>{p.number} ({p.product_name}) used {p.qty}{p.lots.length ? ` → lots ${p.lots.map((l) => l.lot_code).join(", ")}` : ""}</li>)}
              {trace.where_used.sales.map((s, n) => <li key={`${s.invoice_id}-${n}`}>Sold on {s.order_number ?? s.invoice_number ?? s.invoice_id} to {s.customer_name ?? s.customer_email ?? "customer"} × {s.qty} (lot {s.via_lot_code})</li>)}
            </ul>
          </section>
          <section aria-label="Recall list">
            <h3 className="mb-1 font-semibold">Recall list</h3>
            {trace.recall.length === 0 ? <p className="text-muted-foreground">No customer has received this lot.</p> : (
              <ul className="space-y-1 text-xs">{trace.recall.map((r, n) => <li key={n}><span className="font-medium">{r.customer_name ?? "Customer"}</span> {r.customer_email && `<${r.customer_email}>`} · {r.qty} unit(s) · {r.documents.join(", ")}</li>)}</ul>
            )}
            {trace.truncated && <p className="mt-1 text-xs text-amber-600">Trace stopped after 5 levels / 200 lots.</p>}
          </section>
        </div>
      )}
    </SideDrawer>
  );
}
