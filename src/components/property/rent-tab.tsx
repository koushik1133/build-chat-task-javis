"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useFormat } from "@/components/i18n/provider";
import { SideDrawer } from "@/components/manufacturing/shared";
import type { OwnerPreview, OwnerStatementDTO } from "@/lib/property/owners";
import type { ArrearsRow, ChargeDTO, RentRollRow, StatementLine } from "@/lib/property/rent";
import type { Ageing } from "@/lib/property/pure";
import type { PropertyDTO } from "@/lib/property/store";
import { PropertySelect } from "./portfolio-tab";
import { FormDialog, moneyText, opts, post, STATUS, useAction, useDay, useLoad, type Notify } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const lastMonth = (): string => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
};

export function RentTab({ notify }: { notify: Notify }) {
  const roll = useLoad<{ rows: RentRollRow[]; arrears: { rows: ArrearsRow[]; totals: Array<{ currency: string; ageing: Ageing; total_minor: number }> } }>("/api/property/rent-roll");
  const open = useLoad<{ charges: ChargeDTO[] }>("/api/property/charges?open=1");
  const properties = useLoad<{ properties: PropertyDTO[] }>("/api/property/properties");
  const [paying, setPaying] = useState<ChargeDTO | null>(null);
  const [charging, setCharging] = useState<RentRollRow | null>(null);
  const [statement, setStatement] = useState<{ id: string; title: string; currency: string } | null>(null);
  const { money } = useFormat();
  const { run } = useAction(notify);
  const day = useDay();
  const reload = () => Promise.all([roll.reload(), open.reload()]);
  const error = roll.error ?? open.error ?? properties.error;
  if (error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!roll.data || !open.data || !properties.data) return <SkeletonList count={4} label="Loading rent…" />;
  const { rows, arrears } = roll.data;
  return (
    <div className="space-y-8">
      <section aria-labelledby="age-h">
        <h2 id="age-h" className="mb-2 font-semibold">Arrears by age</h2>
        {arrears.totals.every((t) => t.total_minor === 0) ? <p className="text-sm text-muted-foreground">Nobody is behind.</p> : (
          <TableScroller label="Arrears by age">
            <table className="w-full min-w-[640px] text-sm">
              <thead className={THEAD}><tr><th className={TH}>Tenant</th><th className={TH}>1 to 30 days</th><th className={TH}>31 to 60</th><th className={TH}>61 to 90</th><th className={TH}>Over 90</th><th className={TH}>Total</th></tr></thead>
              <tbody>{arrears.rows.map((a) => <tr key={a.lease_id} className="border-t border-border"><td className="px-3 py-2"><button type="button" className="min-h-11 text-start font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setStatement({ id: a.lease_id, title: a.tenant_name ?? a.lease_number, currency: a.currency })}><bdi>{a.tenant_name ?? a.lease_number}</bdi></button><div className="text-xs text-muted-foreground">{a.property_name}, {a.unit_name}</div></td>{(["d1_30", "d31_60", "d61_90", "d90_plus"] as const).map((b) => <td key={b} className="px-3 py-2 tabular-nums">{a.ageing[b] ? money(a.ageing[b], a.currency) : "—"}</td>)}<td className="px-3 py-2 font-medium tabular-nums">{money(a.total_minor, a.currency)}</td></tr>)}</tbody>
            </table>
          </TableScroller>
        )}
      </section>
      <section aria-labelledby="open-h">
        <h2 id="open-h" className="mb-2 font-semibold">Open charges</h2>
        {open.data.charges.length === 0 ? <p className="text-sm text-muted-foreground">Nothing is owed.</p> : (
          <TableScroller label="Open charges">
            <table className="w-full min-w-[680px] text-sm">
              <thead className={THEAD}><tr><th className={TH}>Charge</th><th className={TH}>Tenant</th><th className={TH}>Due</th><th className={TH}>Owed</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{open.data.charges.map((c) => <tr key={c.id} className="border-t border-border"><td className="px-3 py-2">{c.description}<div className="text-xs text-muted-foreground">{c.invoice_number}</div></td><td className="px-3 py-2"><bdi>{c.tenant_name ?? "—"}</bdi></td><td className="px-3 py-2">{day(c.due_date)}</td><td className="px-3 py-2 tabular-nums">{money(c.outstanding_minor, c.currency)}</td><td className="px-3 py-2"><StatusPill status={c.invoice_status ?? c.status} map={STATUS} /></td><td className="space-x-1 px-3 py-2 text-end"><Button data-creates size="sm" variant="outline" touch onClick={() => setPaying(c)}>Record payment</Button>{c.paid_minor === 0 && <Button size="sm" variant="ghost" touch onClick={async () => { if (await confirmDialog({ title: "Waive this charge?", body: "Its invoice is voided.", confirmLabel: "Waive" })) await run(() => post(`/api/property/charges/${c.id}`, undefined, "DELETE"), "Charge waived", reload); }}>Waive</Button>}</td></tr>)}</tbody>
            </table>
          </TableScroller>
        )}
      </section>
      <section aria-labelledby="roll-h">
        <h2 id="roll-h" className="mb-2 font-semibold">Rent roll</h2>
        {rows.length === 0 ? <Empty title="No units yet" text="Add units under Portfolio." /> : (
          <TableScroller label="Rent roll">
            <table className="w-full min-w-[820px] text-sm">
              <thead className={THEAD}><tr><th className={TH}>Unit</th><th className={TH}>Tenant</th><th className={TH}>Rent</th><th className={TH}>Ends</th><th className={TH}>Deposit held</th><th className={TH}>Arrears</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{rows.map((r) => <tr key={r.unit_id} className="border-t border-border"><td className="px-3 py-2">{r.unit_name}<div className="text-xs text-muted-foreground">{r.property_name}</div></td><td className="px-3 py-2">{r.tenant_name ? <bdi>{r.tenant_name}</bdi> : <span className="text-muted-foreground">Vacant</span>}</td><td className="px-3 py-2 tabular-nums">{r.lease_id ? money(r.rent_minor, r.currency) : <span className="text-muted-foreground">{money(r.market_rent_minor, r.currency)}</span>}</td><td className="px-3 py-2">{r.lease_id ? (r.end_date ? day(r.end_date) : "Open") : "—"}</td><td className="px-3 py-2 tabular-nums">{r.deposit_held_minor ? money(r.deposit_held_minor, r.currency) : "—"}</td><td className="px-3 py-2 tabular-nums">{r.arrears_minor ? money(r.arrears_minor, r.currency) : "—"}</td><td className="space-x-1 px-3 py-2 text-end">{r.lease_id && <><Button size="sm" variant="ghost" touch onClick={() => setStatement({ id: r.lease_id ?? "", title: r.tenant_name ?? "", currency: r.currency })}>Statement</Button><Button data-creates size="sm" variant="ghost" touch onClick={() => setCharging(r)}>Add charge</Button></>}</td></tr>)}</tbody>
            </table>
          </TableScroller>
        )}
      </section>
      {properties.data.properties.length > 0 && <OwnerStatements properties={properties.data.properties} notify={notify} />}
      {paying && <FormDialog title="Record payment" currency={paying.currency} intro={`${paying.description ?? "Charge"}: ${money(paying.outstanding_minor, paying.currency)} owed. Part payments are fine.`} fields={[{ key: "amount_minor", label: "Amount", type: "money", required: true, initial: moneyText(paying.outstanding_minor, paying.currency) }, { key: "method", label: "Paid by", type: "select", options: opts(["bank", "cash", "manual"]) }, { key: "reference", label: "Reference", required: true, hint: "Bank reference or receipt number. The same reference is never counted twice.", full: true }]} onClose={() => setPaying(null)} onSave={async (b) => { await post("/api/property/payments", { ...b, charge_id: paying.id }); setPaying(null); notify({ tone: "success", text: "Payment recorded" }); await reload(); }} />}
      {charging && <ChargeDialog row={charging} onClose={() => setCharging(null)} onSaved={async () => { setCharging(null); notify({ tone: "success", text: "Charged" }); await reload(); }} />}
      {statement && <StatementDrawer {...statement} onClose={() => setStatement(null)} />}
    </div>
  );
}

function ChargeDialog({ row, onClose, onSaved }: { row: RentRollRow; onClose: () => void; onSaved: () => Promise<void> }) {
  // One id per dialog: a double click or a retry is still one charge.
  const [requestId] = useState(() => crypto.randomUUID());
  return <FormDialog title={`Charge ${row.tenant_name ?? "tenant"}`} currency={row.currency} fields={[{ key: "kind", label: "Kind", type: "select", options: opts(["utility", "damage", "other"]) }, { key: "amount_minor", label: "Amount", type: "money", required: true }, { key: "description", label: "Description", required: true, full: true }, { key: "due_date", label: "Due", type: "date", required: true, initial: new Date().toISOString().slice(0, 10) }]} onClose={onClose} onSave={async (b) => { await post("/api/property/charges", { ...b, lease_id: row.lease_id, request_id: requestId }); await onSaved(); }} />;
}

function StatementDrawer({ id, title, currency, onClose }: { id: string; title: string; currency: string; onClose: () => void }) {
  const st = useLoad<{ statement: { lines: StatementLine[]; balance_minor: number } }>(`/api/property/leases/${id}/statement`);
  const { money } = useFormat();
  const day = useDay();
  return (
    <SideDrawer title={<>Statement: <bdi>{title}</bdi></>} onClose={onClose}>
      <div className="p-4">
        {st.error ? <ErrorState message={st.error} onRetry={() => void st.reload()} /> : !st.data ? <SkeletonList count={5} label="Loading statement…" /> : (
          <TableScroller label="Statement">
            <table className="w-full min-w-[420px] text-sm">
              <thead className={THEAD}><tr><th className={TH}>Date</th><th className={TH}>Item</th><th className={TH}>Amount</th><th className={TH}>Balance</th></tr></thead>
              <tbody>{st.data.statement.lines.map((l, i) => <tr key={i} className="border-t border-border"><td className="px-3 py-2">{day(l.date)}</td><td className="px-3 py-2">{l.description}</td><td className="px-3 py-2 tabular-nums">{l.debit_minor ? money(l.debit_minor, currency) : money(-l.credit_minor, currency)}</td><td className="px-3 py-2 tabular-nums">{money(l.balance_minor, currency)}</td></tr>)}</tbody>
            </table>
          </TableScroller>
        )}
      </div>
    </SideDrawer>
  );
}

function OwnerStatements({ properties, notify }: { properties: PropertyDTO[]; notify: Notify }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [propertyId, setPropertyId] = useState(properties[0].id);
  const [period, setPeriod] = useState(lastMonth());
  const load = useLoad<{ statements: OwnerStatementDTO[]; preview: OwnerPreview | null }>(`/api/property/owner-statements?property_id=${encodeURIComponent(propertyId)}&period=${period}`);
  const [paying, setPaying] = useState<OwnerStatementDTO | null>(null);
  const { money } = useFormat();
  const { busy, run } = useAction(notify);
  const closed = load.data?.statements.some((s) => s.period_key >= period) ?? false;
  return (
    <section aria-labelledby="own-h">
      <h2 id="own-h" className="mb-2 font-semibold">Owner statements</h2>
      <div className="mb-3 flex flex-wrap gap-2">
        <PropertySelect value={propertyId} onChange={setPropertyId} properties={properties} />
        <Input type="month" aria-label="Month" className="w-full sm:w-44" value={period} max={lastMonth()} onChange={(e) => e.target.value && setPeriod(e.target.value)} />
      </div>
      {load.error ? <ErrorState message={load.error} onRetry={() => void load.reload()} /> : !load.data ? <SkeletonList count={2} label="Loading statements…" /> : (
        <>
          {load.data.preview && !closed && (
            load.data.preview.owners.length === 0 ? <p className="text-sm text-muted-foreground">This property has no owners recorded, so its income is yours.</p> : (
              <div className="mb-4 rounded-lg border border-border p-3 text-sm">
                <p>Collected {money(load.data.preview.collected_minor, load.data.preview.currency)}, fee {money(load.data.preview.fee_minor, load.data.preview.currency)}, repairs {money(load.data.preview.costs_minor, load.data.preview.currency)}</p>
                <ul className="mt-2 space-y-1 text-muted-foreground">{load.data.preview.owners.map((o) => <li key={o.owner_id}>{o.name} ({o.share_bp / 100}%): {money(o.net_minor, load.data?.preview?.currency ?? workspaceCurrency)}</li>)}</ul>
                <Button className="mt-3" size="sm" touch disabled={busy} onClick={async () => { if (await confirmDialog({ title: `Close ${period}?`, body: "Statements cannot change after the month is closed.", confirmLabel: "Close month" })) await run(() => post("/api/property/owner-statements", { property_id: propertyId, period_key: period }), "Month closed", load.reload); }}>Close month</Button>
              </div>
            )
          )}
          {load.data.statements.length > 0 && (
            <TableScroller label="Owner statements">
              <table className="w-full min-w-[720px] text-sm">
                <thead className={THEAD}><tr><th className={TH}>Month</th><th className={TH}>Owner</th><th className={TH}>Net</th><th className={TH}>Brought forward</th><th className={TH}>Payable</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>{load.data.statements.map((s) => <tr key={s.id} className="border-t border-border"><td className="px-3 py-2">{s.period_key}</td><td className="px-3 py-2">{s.owner_name}</td><td className="px-3 py-2 tabular-nums">{money(s.net_minor, s.currency)}</td><td className="px-3 py-2 tabular-nums">{money(s.opening_minor, s.currency)}</td><td className="px-3 py-2 font-medium tabular-nums">{money(s.payable_minor, s.currency)}</td><td className="px-3 py-2"><StatusPill status={s.status} map={STATUS} /></td><td className="space-x-1 px-3 py-2 text-end"><Button asChild size="sm" variant="ghost" touch><a href={`/api/property/owner-statements/${s.id}?format=csv`} download><Download className="h-4 w-4" aria-hidden /> CSV</a></Button><Button asChild size="sm" variant="ghost" touch><a href={`/api/property/owner-statements/${s.id}?format=pdf`} download><Download className="h-4 w-4" aria-hidden /> PDF</a></Button>{s.status === "final" && s.payable_minor > 0 && <Button data-creates size="sm" variant="outline" touch onClick={() => setPaying(s)}>Record payout</Button>}</td></tr>)}</tbody>
              </table>
            </TableScroller>
          )}
        </>
      )}
      {paying && <FormDialog title={`Payout to ${paying.owner_name}`} intro={money(paying.payable_minor, paying.currency)} saveLabel="Record payout" fields={[{ key: "method", label: "Paid by", type: "select", options: opts(["bank", "cash"]) }, { key: "paid_on", label: "Paid on", type: "date", required: true, initial: new Date().toISOString().slice(0, 10) }, { key: "reference", label: "Reference", full: true }]} onClose={() => setPaying(null)} onSave={async (b) => { await post(`/api/property/owner-statements/${paying.id}/payout`, b); setPaying(null); notify({ tone: "success", text: "Payout recorded" }); await load.reload(); }} />}
    </section>
  );
}
