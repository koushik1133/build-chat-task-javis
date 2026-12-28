"use client";

import { useCallback, useEffect, useState } from "react";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { foodCost, itemSales, serviceReport, voids } from "@/lib/restaurant/reports";
import { errText, label, rfetch } from "./shared";

type Service = Awaited<ReturnType<typeof serviceReport>>;
type Items = Awaited<ReturnType<typeof itemSales>>;
type Voids = Awaited<ReturnType<typeof voids>>;
type Food = Awaited<ReturnType<typeof foodCost>>;

const TD = "px-3 py-2";

export function ReportsTab() {
  const [days, setDays] = useState("7");
  const [data, setData] = useState<{ service: Service; items: Items; voids: Voids; food: Food } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setData(null);
    setError(null);
    const to = new Date();
    const q = `from=${new Date(to.getTime() - Number(days) * 86_400_000).toISOString()}&to=${to.toISOString()}`;
    const get = async <T,>(kind: string): Promise<T> => (await rfetch<{ report: T }>(`/api/restaurant/reports/${kind}?${q}`)).report;
    try {
      const [service, items, v, food] = await Promise.all([get<Service>("service"), get<Items>("items"), get<Voids>("voids"), get<Food>("food-cost")]);
      setData({ service, items, voids: v, food });
    } catch (e) {
      setError(errText(e));
    }
  }, [days]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <Field label="Period" className="w-44"><Select value={days} onChange={(e) => setDays(e.target.value)}><option value="1">Last 24 hours</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last year</option></Select></Field>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !data ? <Loading label="Loading reports…" /> : <Reports {...data} />}
    </div>
  );
}

function Reports({ service: s, items, voids: v, food }: { service: Service; items: Items; voids: Voids; food: Food }) {
  const m = (x: number) => fmtMinorMoney(x, s.currency);
  const pct = (x: number | null) => (x === null ? "—" : `${x}%`);
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Guests" value={String(s.covers)} hint={`${s.tabs} tabs`} />
        <Stat label="Sales" value={m(s.sales_minor)} hint={`Tips ${m(s.tips_minor)}`} />
        <Stat label="Average per guest" value={s.average_per_cover_minor === null ? "—" : m(s.average_per_cover_minor)} />
        <Stat label="Average table time" value={s.average_turn_min === null ? "—" : `${s.average_turn_min} min`} />
        <Stat label="Reservations" value={String(s.reservations.booked)} hint={`${s.reservations.seated} came, ${s.reservations.cancelled} cancelled`} />
        <Stat label="No shows" value={String(s.reservations.no_show)} hint={pct(s.reservations.no_show_pct)} />
        <Stat label="Food cost" value={pct(food.actual_pct)} hint={`Recipe ${pct(food.recipe_pct)}`} />
        <Stat label="Taken off after sending" value={m(v.sent_value_minor)} hint={`${v.count} lines in all`} />
      </dl>
      {s.tabs === 0 && items.rows.length === 0 ? <Empty title="Nothing sold in this period" /> : (
        <>
          {s.by_day.length > 0 && <Table title="By day" head={["Day", "Tabs", "Guests", "Sales"]} rows={s.by_day.map((d) => [d.day, String(d.tabs), String(d.covers), m(d.sales_minor)])} />}
          {s.by_kind.length > 1 && <Table title="By kind" head={["Kind", "Tabs", "Guests", "Sales"]} rows={s.by_kind.map((k) => [label(k.kind), String(k.tabs), String(k.covers), m(k.sales_minor)])} />}
          {s.by_party.length > 0 && <Table title="Table time by party" head={["Guests", "Tabs", "Average minutes"]} rows={s.by_party.map((p) => [p.party, String(p.tabs), p.average_turn_min === null ? "—" : String(p.average_turn_min)])} />}
          {items.rows.length > 0 && <Table title="Items" text="Sales at menu price, before bill discounts and tax." head={["Item", "Sold", "Sales", "Recipe cost", "Food cost"]} rows={items.rows.map((r) => [r.name + (r.has_recipe ? "" : " (no recipe)"), String(r.qty), m(r.sales_minor), m(r.recipe_cost_minor), pct(r.food_cost_pct)])} />}
          {food.rows.length > 0 && <Table title="Ingredients against recipe" text="What the dishes sold call for, next to what left stock (till sales, waste and count corrections)." head={["Ingredient", "Recipe", "Used", "Difference", "Value"]} rows={food.rows.map((r) => [r.name, `${r.recipe_qty} ${r.unit ?? ""}`, String(r.used_qty), String(r.variance_qty), m(r.variance_minor)])} />}
          {v.rows.length > 0 && <Table title="Taken off" head={["Tab", "Item", "Value", "Reason", "Kitchen"]} rows={v.rows.map((r) => [r.tab_number, `${r.qty}× ${r.name}`, m(r.value_minor), r.reason ?? "—", r.sent ? "Already sent" : "Not sent"])} />}
        </>
      )}
    </>
  );
}

function Stat({ label: text, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <dt className="text-xs text-muted-foreground">{text}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

function Table({ title, text, head, rows }: { title: string; text?: string; head: string[]; rows: string[][] }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-1 font-semibold">{title}</h2>
      {text && <p className="mb-2 text-sm text-muted-foreground">{text}</p>}
      <TableScroller label={title}>
        <table className="w-full min-w-[32rem] text-sm">
          <thead className={THEAD}><tr>{head.map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-border">{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j === 0 ? `${TD} font-medium` : `${TD} tabular-nums`} dir="auto">{c}</td>)}</tr>)}</tbody>
        </table>
      </TableScroller>
    </section>
  );
}
