"use client";

import { useCallback, useEffect, useState } from "react";
import { HandCoins, Plus } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Pill, StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { amountText, parseAmount } from "@/lib/sales/types.shared";
import type { CommissionPlanDTO, StatementDTO, Tier, TierPeriod } from "@/lib/sales/types";
import { cn } from "@/lib/utils";
import { errorText, memberName, money, monthLabel, type Notice, type SalesMeta } from "./shared";

const TONES = { open: "info", approved: "warning", paid: "success" } as const;
const pct = (bp: number) => `${(bp / 100).toLocaleString()}%`;
const toBp = (v: string) => Math.round((Number(v) || 0) * 100);

/** Commission statements per person and month, and the plans behind them. */
export function CommissionsTab({ meta, notify }: { meta: SalesMeta; notify: (n: Notice) => void }) {
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [data, setData] = useState<{ open: StatementDTO[]; closed: StatementDTO[]; can_manage: boolean } | null>(null);
  const [plans, setPlans] = useState<CommissionPlanDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<StatementDTO | null>(null);
  const [editing, setEditing] = useState<CommissionPlanDTO | "new" | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [st, pl] = await Promise.all([api<{ open: StatementDTO[]; closed: StatementDTO[]; can_manage: boolean }>(`/api/sales/commissions/statements?period=${period}`), meta.can.commissions ? api<{ plans: CommissionPlanDTO[] }>("/api/sales/commissions/plans") : Promise.resolve({ plans: [] })]);
      setData(st);
      setPlans(pl.plans);
    } catch (e) {
      setError(errorText(e, "Could not load commissions"));
    }
  }, [period, meta.can.commissions]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data || !plans) return <Loading label="Loading commissions…" />;
  const rows = [...data.open, ...data.closed];
  return (
    <div className="space-y-6">
      <section aria-labelledby="com-st" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h3 id="com-st" className="font-semibold">Statements</h3>
          <Field label="Up to the end of"><Input type="month" value={period} max={new Date().toISOString().slice(0, 7)} onChange={(e) => e.target.value && setPeriod(e.target.value)} /></Field>
        </div>
        {rows.length === 0 ? (
          <Empty icon={<HandCoins className="h-5 w-5" aria-hidden />} title="Nothing earned yet" text="Commission is earned when an invoice that belongs to a deal is paid." />
        ) : (
          <TableScroller label="Commission statements">
            <table className="w-full text-sm">
              <thead className={THEAD}><tr><th className={TH}>Person</th><th className={TH}>Month</th><th className={TH}>Status</th><th className={cn(TH, "text-end")}>Sales</th><th className={cn(TH, "text-end")}>Commission</th><th className={TH}><span className="sr-only">Open</span></th></tr></thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.id ?? `${r.member_user_id}-${r.currency}`}>
                    <td className="px-3 py-2">{memberName(meta, r.member_user_id)}</td>
                    <td className="px-3 py-2">{monthLabel(r.period_key)}</td>
                    <td className="px-3 py-2"><StatusPill status={r.status} map={TONES} label={r.status === "open" ? "Not approved" : undefined} /></td>
                    <td className="px-3 py-2 text-end tabular-nums">{r.entry_count}</td>
                    <td className="px-3 py-2 text-end font-medium tabular-nums">{money(r.total_minor, r.currency)}</td>
                    <td className="px-3 py-2 text-end"><Button variant="outline" size="sm" touch onClick={() => setView(r)} aria-label={`Open statement of ${memberName(meta, r.member_user_id)} for ${monthLabel(r.period_key)}`}>Open</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
        )}
      </section>

      {meta.can.commissions && (
        <section aria-labelledby="com-plans" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 id="com-plans" className="font-semibold">Plans</h3>
            <Button touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> New plan</Button>
          </div>
          {plans.length === 0 ? (
            <Empty icon={<HandCoins className="h-5 w-5" aria-hidden />} title="No plans yet" text="Create a plan and add the people it pays." />
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {plans.map((p) => <PlanCard key={p.id} plan={p} meta={meta} notify={notify} onEdit={() => setEditing(p)} onChanged={(next) => setPlans((all) => (all ?? []).map((x) => (x.id === next.id ? next : x)))} />)}
            </ul>
          )}
        </section>
      )}
      {view && <StatementDialog meta={meta} row={view} canManage={data.can_manage} onClose={() => setView(null)} onDone={(text) => { setView(null); notify({ tone: "success", text }); void load(); }} />}
      {editing && <PlanDialog meta={meta} plan={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notify({ tone: "success", text: "Plan saved." }); void load(); }} />}
    </div>
  );
}

function StatementDialog({ meta, row, canManage, onClose, onDone }: { meta: SalesMeta; row: StatementDTO; canManage: boolean; onClose: () => void; onDone: (text: string) => void }) {
  const [st, setSt] = useState<StatementDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const url = row.id ? `/api/sales/commissions/statements/${row.id}` : `/api/sales/commissions/statements/open?${new URLSearchParams({ member: row.member_user_id, period: row.period_key, currency: row.currency }).toString()}`;
    api<{ statement: StatementDTO }>(url).then((r) => setSt(r.statement)).catch((e: unknown) => setError(errorText(e, "Could not load the statement")));
  }, [row]);
  async function act(fn: () => Promise<unknown>, text: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone(text);
    } catch (e) {
      setError(errorText(e, "That did not work"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={`${memberName(meta, row.member_user_id)}, ${monthLabel(row.period_key)}`} onClose={onClose} size="xl">
      {error && <Banner tone="error">{error}</Banner>}
      {!st ? (
        !error && <Loading label="Loading statement…" />
      ) : (
        <div className="space-y-3">
          <TableScroller label="Commission lines">
            <table className="w-full text-sm">
              <thead className={THEAD}><tr><th className={TH}>Date</th><th className={TH}>Invoice</th><th className={TH}>Deal</th><th className={TH}>Plan</th><th className={cn(TH, "text-end")}>Sale</th><th className={cn(TH, "text-end")}>Commission</th></tr></thead>
              <tbody className="divide-y divide-border">
                {(st.lines ?? []).map((l) => (
                  <tr key={l.entry_id}>
                    <td className="px-3 py-2">{new Date(l.earned_at).toLocaleDateString()}</td>
                    <td className="px-3 py-2">{l.invoice_number ?? ""} {l.kind === "clawback" && <Pill tone="warning">Refund</Pill>}</td>
                    <td className="px-3 py-2">{l.deal_title ?? ""}</td>
                    <td className="px-3 py-2">{l.plan_name ?? ""}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{money(l.base_minor, st.currency)}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{money(l.amount_minor, st.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
          <p className="text-end font-semibold">Total {money(st.total_minor, st.currency)}</p>
          {st.status === "paid" && st.paid_at && <p className="text-sm text-muted-foreground">Paid {new Date(st.paid_at).toLocaleDateString()}{st.payment_ref ? `, reference ${st.payment_ref}` : ""}</p>}
          {canManage && st.status === "open" && st.total_minor <= 0 && <Banner tone="info">Refunds cancel this commission. The balance carries into the next month.</Banner>}
          {canManage && st.status === "approved" && <Field label="Payment reference"><Input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={120} /></Field>}
          <DialogFooter>
            <Button type="button" variant="outline" touch onClick={onClose}>Close</Button>
            {canManage && st.status === "open" && <Button touch disabled={busy || st.total_minor <= 0} onClick={() => void act(() => api("/api/sales/commissions/statements", { method: "POST", body: JSON.stringify({ member_user_id: st.member_user_id, period_key: st.period_key, currency: st.currency, expected_total_minor: st.total_minor }) }), "Statement approved.")}>Approve {money(st.total_minor, st.currency)}</Button>}
            {canManage && st.status === "approved" && st.id && <Button touch disabled={busy} onClick={() => void act(() => api(`/api/sales/commissions/statements/${st.id}`, { method: "POST", body: JSON.stringify({ payment_ref: ref.trim() || null }) }), "Marked as paid.")}>Mark as paid</Button>}
          </DialogFooter>
        </div>
      )}
    </Dialog>
  );
}

function PlanCard({ plan, meta, notify, onEdit, onChanged }: { plan: CommissionPlanDTO; meta: SalesMeta; notify: (n: Notice) => void; onEdit: () => void; onChanged: (p: CommissionPlanDTO) => void }) {
  const [member, setMember] = useState("");
  const [from, setFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<{ plan: CommissionPlanDTO }>) {
    setBusy(true);
    try {
      onChanged((await fn()).plan);
      setMember("");
    } catch (e) {
      notify({ tone: "error", text: errorText(e, "Could not save") });
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className={cn("space-y-3 rounded-lg border border-border bg-card p-4", !plan.active && "opacity-70")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="truncate font-semibold">{plan.name}</h4>
          <p className="text-sm text-muted-foreground">
            {plan.kind === "percent" ? pct(plan.rate_bp) : plan.tiers.map((t) => `${pct(t.rate_bp)} from ${money(t.from_minor, plan.currency ?? meta.currency)}`).join(", ")} of paid invoices {plan.basis === "net" ? "before tax" : "with tax"}{plan.kind === "tiered" ? `, per ${plan.tier_period}` : ""}{plan.currency ? `, ${plan.currency} only` : ""}
          </p>
        </div>
        {!plan.active && <Pill tone="neutral">Stopped</Pill>}
      </div>
      <ul className="space-y-1 text-sm">
        {plan.members.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-2">
            <span>{memberName(meta, m.member_user_id)} <span className="text-muted-foreground">from {m.starts_on}{m.ends_on ? ` to ${m.ends_on}` : ""}</span></span>
            <Button variant="ghost" size="sm" touch disabled={busy} aria-label={`Remove ${memberName(meta, m.member_user_id)}`} onClick={() => void run(() => api(`/api/sales/commissions/plans/${plan.id}/members`, { method: "DELETE", body: JSON.stringify({ assignment_id: m.id }) }))}>Remove</Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Add person" className="min-w-[9rem] flex-1"><Select value={member} onChange={(e) => setMember(e.target.value)}><option value="">Choose…</option>{meta.members.filter((m) => !plan.members.some((x) => x.member_user_id === m.user_id)).map((m) => <option key={m.user_id} value={m.user_id}>{m.label}</option>)}</Select></Field>
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Button data-creates variant="outline" touch disabled={busy || !member || !from} onClick={() => void run(() => api(`/api/sales/commissions/plans/${plan.id}/members`, { method: "POST", body: JSON.stringify({ member_user_id: member, starts_on: from }) }))}>Add</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" touch onClick={onEdit}>Edit</Button>
        <Button variant="outline" size="sm" touch disabled={busy} onClick={() => void run(() => api(`/api/sales/commissions/plans/${plan.id}`, { method: "PATCH", body: JSON.stringify({ active: !plan.active }) }))}>{plan.active ? "Stop" : "Restart"}</Button>
      </div>
    </li>
  );
}

function PlanDialog({ meta, plan, onClose, onSaved }: { meta: SalesMeta; plan: CommissionPlanDTO | null; onClose: () => void; onSaved: () => void }) {
  const cur0 = plan?.currency ?? meta.currency;
  const [name, setName] = useState(plan?.name ?? "");
  const [kind, setKind] = useState(plan?.kind ?? "percent");
  const [basis, setBasis] = useState(plan?.basis ?? "net");
  const [rate, setRate] = useState(plan ? String(plan.rate_bp / 100) : "5");
  const [currency, setCurrency] = useState(plan?.currency ?? "");
  const [period, setPeriod] = useState<TierPeriod>(plan?.tier_period ?? "month");
  const [tiers, setTiers] = useState<Array<{ from: string; rate: string }>>(plan?.tiers.length ? plan.tiers.map((t) => ({ from: amountText(t.from_minor, cur0), rate: String(t.rate_bp / 100) })) : [{ from: "0", rate: "3" }, { from: "10000", rate: "5" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const cur = (currency.trim() || (kind === "tiered" ? meta.currency : "")).toUpperCase();
    const list: Tier[] = [];
    if (kind === "tiered") {
      for (const t of tiers) {
        const from = parseAmount(t.from || "0", cur);
        if (from === null) {
          setError("Enter valid tier amounts");
          return;
        }
        list.push({ from_minor: from, rate_bp: toBp(t.rate) });
      }
    }
    const terms = { name: name.trim(), kind, basis, rate_bp: kind === "percent" ? toBp(rate) : 0, tiers: list, tier_period: period, currency: cur || null };
    setBusy(true);
    try {
      if (!plan) await api("/api/sales/commissions/plans", { method: "POST", body: JSON.stringify(terms) });
      else {
        const same = JSON.stringify({ ...terms, name: "" }) === JSON.stringify({ name: "", kind: plan.kind, basis: plan.basis, rate_bp: plan.rate_bp, tiers: plan.tiers, tier_period: plan.tier_period, currency: plan.currency });
        await api(`/api/sales/commissions/plans/${plan.id}`, { method: "PATCH", body: JSON.stringify(same ? { name: terms.name } : { terms }) });
      }
      onSaved();
    } catch (err) {
      setError(errorText(err, "Could not save the plan"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={plan ? "Edit plan" : "New commission plan"} description="Commission is earned when an invoice that belongs to a deal is paid in full. Refunds take the same share back." onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value as "percent" | "tiered")}><option value="percent">One rate</option><option value="tiered">Tiers</option></Select></Field>
          <Field label="Worked out on"><Select value={basis} onChange={(e) => setBasis(e.target.value as "net" | "gross")}><option value="net">Invoice before tax</option><option value="gross">Invoice with tax</option></Select></Field>
          <Field label="Currency" hint={kind === "tiered" ? undefined : "Blank applies to all."}><Input value={currency} placeholder={kind === "tiered" ? meta.currency : ""} onChange={(e) => setCurrency(e.target.value.toUpperCase())} maxLength={3} /></Field>
        </div>
        {kind === "percent" ? (
          <Field label="Rate (%)" required className="max-w-[10rem]"><Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} required /></Field>
        ) : (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Tiers</legend>
            <Field label="Sales add up per" className="max-w-[12rem]"><Select value={period} onChange={(e) => setPeriod(e.target.value as TierPeriod)}><option value="month">Month</option><option value="quarter">Quarter</option><option value="year">Year</option></Select></Field>
            {tiers.map((t, i) => (
              <div key={i} className="flex flex-wrap items-end gap-2">
                <Field label="Sales from"><Input inputMode="decimal" value={t.from} disabled={i === 0} onChange={(e) => setTiers(tiers.map((x, n) => (n === i ? { ...x, from: e.target.value } : x)))} /></Field>
                <Field label="Rate (%)"><Input inputMode="decimal" value={t.rate} onChange={(e) => setTiers(tiers.map((x, n) => (n === i ? { ...x, rate: e.target.value } : x)))} /></Field>
                {i > 0 && <Button type="button" variant="outline" touch onClick={() => setTiers(tiers.filter((_, n) => n !== i))}>Remove</Button>}
              </div>
            ))}
            <Button type="button" variant="outline" touch disabled={tiers.length >= 10} onClick={() => setTiers([...tiers, { from: "", rate: "" }])}>Add tier</Button>
          </fieldset>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
