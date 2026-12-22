"use client";

import { useCallback, useEffect, useState } from "react";
import { TrendingUp } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import type { ForecastReport } from "@/lib/sales/forecast";
import { LOST_REASON_LABELS } from "@/lib/sales/types.shared";
import type { LostReason } from "@/lib/sales/types";
import { cn } from "@/lib/utils";
import { errorText, memberName, money, monthLabel, totalsText, type SalesMeta } from "./shared";

/** Weighted forecast by month and owner, win rate, cycle time. */
export function ForecastTab({ meta }: { meta: SalesMeta }) {
  const [pipeline, setPipeline] = useState("");
  const [days, setDays] = useState("90");
  const [data, setData] = useState<ForecastReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams({ window_days: days });
      if (pipeline) p.set("pipeline_id", pipeline);
      setData(await api<ForecastReport>(`/api/sales/forecast?${p.toString()}`));
    } catch (e) {
      setError(errorText(e, "Could not load the forecast"));
    }
  }, [pipeline, days]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <Loading label="Loading forecast…" />;
  const months = [...new Set(data.cells.map((c) => c.month))];
  const maxWeighted = (currency: string) => Math.max(1, ...data.cells.filter((c) => c.currency === currency).map((c) => c.weighted_minor));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        <Field label="Pipeline" className="min-w-[10rem]">
          <Select value={pipeline} onChange={(e) => setPipeline(e.target.value)}><option value="">All pipelines</option>{meta.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        </Field>
        <Field label="Results over" className="min-w-[10rem]">
          <Select value={days} onChange={(e) => setDays(e.target.value)}><option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">1 year</option></Select>
        </Field>
      </div>
      {data.truncated && <Banner tone="warn">Only the newest 10,000 deals are included.</Banner>}
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Win rate" value={data.stats.win_rate_pct === null ? "Not yet" : `${data.stats.win_rate_pct}%`} note={`${data.stats.won} won, ${data.stats.lost} lost`} />
        <Stat label="Average days to win" value={data.stats.avg_cycle_days === null ? "Not yet" : String(data.stats.avg_cycle_days)} note={`Last ${data.window_days} days`} />
        <Stat label="Won value" value={totalsText(data.stats.won_value)} note={`Last ${data.window_days} days`} />
        <Stat label="Open deals" value={String(data.cells.reduce((n, c) => n + c.deals, 0))} note="All close dates" />
      </dl>
      {data.cells.length === 0 ? (
        <Empty icon={<TrendingUp className="h-5 w-5" aria-hidden />} title="No open deals" text="Deals with a value and a close date show up here." />
      ) : (
        <TableScroller label="Weighted forecast">
          <table className="w-full text-sm">
            <thead className={THEAD}><tr><th className={TH}>Close month</th><th className={TH}>Owner</th><th className={cn(TH, "text-end")}>Deals</th><th className={cn(TH, "text-end")}>Total</th><th className={cn(TH, "text-end")}>Weighted</th><th className={TH} aria-hidden /></tr></thead>
            <tbody className="divide-y divide-border">
              {months.flatMap((m) =>
                data.cells.filter((c) => c.month === m).map((c, i) => (
                  <tr key={`${m}-${c.currency}-${c.owner_user_id ?? ""}`} className={m === "overdue" ? "bg-destructive/5" : ""}>
                    <th scope="row" className="px-3 py-2 text-start font-medium">{i === 0 ? monthLabel(m) : <span className="sr-only">{monthLabel(m)}</span>}</th>
                    <td className="px-3 py-2">{memberName(meta, c.owner_user_id)}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{c.deals}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{money(c.total_minor, c.currency)}</td>
                    <td className="px-3 py-2 text-end font-medium tabular-nums">{money(c.weighted_minor, c.currency)}</td>
                    <td className="w-32 px-3 py-2" aria-hidden><div className="h-2 rounded bg-secondary"><div className="h-2 rounded bg-primary" style={{ width: `${Math.round((c.weighted_minor / maxWeighted(c.currency)) * 100)}%` }} /></div></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableScroller>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="By owner">
          {data.by_owner.map((o) => <li key={o.owner_user_id ?? "none"} className="flex justify-between gap-3"><span className="min-w-0 truncate">{memberName(meta, o.owner_user_id)}</span><span className="shrink-0 text-muted-foreground">{o.win_rate_pct ?? 0}% of {o.won + o.lost}</span></li>)}
        </Panel>
        <Panel title="Average days in stage">
          {data.stage_days.map((s) => <li key={`${s.pipeline_id}-${s.stage_id}`} className="flex justify-between gap-3"><span className="min-w-0 truncate">{s.stage_name}</span><span className="shrink-0 text-muted-foreground">{s.avg_days}</span></li>)}
        </Panel>
        <Panel title="Why deals were lost">
          {Object.entries(data.stats.lost_reasons).map(([r, n]) => <li key={r} className="flex justify-between gap-3"><span>{LOST_REASON_LABELS[r as LostReason] ?? r}</span><span className="text-muted-foreground">{n}</span></li>)}
        </Panel>
      </div>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words text-lg font-semibold tabular-nums">{value}</dd>
      <dd className="text-xs text-muted-foreground">{note}</dd>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode[] }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {children.length ? <ul className="space-y-1 text-sm">{children}</ul> : <p className="text-sm text-muted-foreground">Nothing closed yet.</p>}
    </section>
  );
}
