"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, BarChart3, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isAbortError, useAbortable } from "@/components/ui/hooks";
import { Input, Select } from "@/components/ui/input";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { api, Banner, Empty, ErrorState, Field, Loading } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";
import { daysLeftText, type CurrencyTotals, type NotMovingRow, type ProductSalesReport, type ProductSalesRow } from "@/lib/inventory/product-sales-pure";
import { cn } from "@/lib/utils";

const PRESETS = [
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 90 days" },
  { days: 365, label: "Last 365 days" },
] as const;
const PAGE = 100;

export type SortKey = "name" | "units" | "net_minor" | "profit_minor" | "units_per_day" | "days_left";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** Rows that match the search, in order. Rows without a figure always come last. */
export function sortRows(rows: readonly ProductSalesRow[], key: SortKey, desc: boolean, q: string): ProductSalesRow[] {
  const needle = q.trim().toLowerCase();
  const out = needle ? rows.filter((r) => r.name.toLowerCase().includes(needle) || (r.sku ?? "").toLowerCase().includes(needle)) : [...rows];
  const dir = desc ? -1 : 1;
  return out.sort((a, b) => {
    if (key === "name") return dir * a.name.localeCompare(b.name);
    const x = a[key];
    const y = b[key];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return dir * (x - y) || a.name.localeCompare(b.name);
  });
}

function Dash({ why }: { why: string }) {
  return (
    <span className="text-muted-foreground" title={why}>
      <span aria-hidden>—</span>
      <span className="sr-only">{why}</span>
    </span>
  );
}

function stockText(r: ProductSalesRow) {
  if (r.available === null) return <Dash why="Stock not tracked" />;
  return (
    <>
      {r.available}
      <span className="block text-xs text-muted-foreground">{r.available <= 0 ? "none left" : r.days_left === null ? "no recent sales" : daysLeftText(r.days_left)}</span>
    </>
  );
}

export function SalesTotals({ totals }: { totals: CurrencyTotals[] }) {
  return (
    <ul className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {totals.map((t) => (
        <li key={t.currency} className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">Product sales without tax ({t.currency})</p>
          <p className="text-xl font-semibold tabular-nums">{fmtMoney(t.net_minor, t.currency)}</p>
          <p className="mt-1">
            Estimated profit: {t.profit_minor === null ? <Dash why="No cost set" /> : <span className="font-medium tabular-nums">{fmtMoney(t.profit_minor, t.currency)}</span>}
            {t.profit_minor !== null && t.profit_partial && <span className="block text-xs text-muted-foreground">Only for products that have a cost set.</span>}
          </p>
          {t.other_minor !== 0 && <p className="mt-1 text-xs text-muted-foreground">Also sold without naming a product: {fmtMoney(t.other_minor, t.currency)}</p>}
          {t.refunds_minor !== 0 && <p className="mt-1 text-xs text-muted-foreground">Refunded without naming a product, not taken off above: {fmtMoney(t.refunds_minor, t.currency)}</p>}
        </li>
      ))}
    </ul>
  );
}

const COLUMNS: ReadonlyArray<{ key: SortKey; label: string; num: boolean }> = [
  { key: "name", label: "Product", num: false },
  { key: "units", label: "Units sold", num: true },
  { key: "net_minor", label: "Sales", num: true },
  { key: "profit_minor", label: "Est. profit", num: true },
  { key: "units_per_day", label: "Per day", num: true },
  { key: "days_left", label: "Stock", num: true },
];

export function SalesTable({ rows, sort, desc, onSort }: { rows: ProductSalesRow[]; sort: SortKey; desc: boolean; onSort: (k: SortKey) => void }) {
  return (
    <TableScroller label="Sales by product">
      <table className="w-full min-w-[44rem] text-sm">
        <thead className={THEAD}>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c.key} scope="col" className={cn(TH, c.num && "text-end")} aria-sort={sort === c.key ? (desc ? "descending" : "ascending") : "none"}>
                <button type="button" onClick={() => onSort(c.key)} className="inline-flex min-h-8 items-center gap-1 rounded uppercase tracking-wide hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="sr-only">Sort by </span>
                  {c.label}
                  {sort === c.key && (desc ? <ArrowDown className="h-3 w-3" aria-hidden /> : <ArrowUp className="h-3 w-3" aria-hidden />)}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r, i) => (
            <tr key={`${r.product_id ?? `x${i}`}:${r.currency}`}>
              <th scope="row" className="px-3 py-2 text-start font-medium">
                <bdi>{r.name}</bdi>
                {r.sku && <span className="block text-xs font-normal text-muted-foreground">{r.sku}</span>}
              </th>
              <td className="px-3 py-2 text-end tabular-nums">{r.units}</td>
              <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(r.net_minor, r.currency)}</td>
              <td className={cn("px-3 py-2 text-end tabular-nums", (r.profit_minor ?? 0) < 0 && "text-destructive")}>{r.profit_minor === null ? <Dash why="No cost set in this currency" /> : fmtMoney(r.profit_minor, r.currency)}</td>
              <td className="px-3 py-2 text-end tabular-nums">{r.units_per_day}</td>
              <td className="px-3 py-2 text-end tabular-nums">{stockText(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroller>
  );
}

export function NotMoving({ rows, tied }: { rows: NotMovingRow[]; tied: ProductSalesReport["tied_up"] }) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  return (
    <section className="mt-8" aria-labelledby="not-moving">
      <h2 id="not-moving" className="text-base font-semibold">Not moving</h2>
      <p className="mb-3 text-sm text-muted-foreground">
        {plural(rows.length, "product")} in stock that sold nothing in these dates{tied.length > 0 ? `, with ${tied.map((t) => fmtMoney(t.amount_minor, t.currency)).join(" + ")} tied up at cost` : ""}. Products added during these dates are left out.
      </p>
      <ul className="divide-y divide-border rounded-xl border border-border text-sm">
        {(all ? rows : rows.slice(0, 20)).map((r) => (
          <li key={r.product_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="min-w-0">
              <bdi className="font-medium">{r.name}</bdi>
              {r.sku && <span className="text-muted-foreground"> · {r.sku}</span>}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {r.on_hand} on hand · {r.tied_up_minor === null ? "no cost set" : `${fmtMoney(r.tied_up_minor, r.currency)} at cost`}
            </span>
          </li>
        ))}
      </ul>
      {!all && rows.length > 20 && (
        <Button type="button" variant="outline" size="sm" touch className="mt-3" onClick={() => setAll(true)}>
          Show all {rows.length}
        </Button>
      )}
    </section>
  );
}

const backFrom = (to: string, days: number): string => new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);

export function ProductSalesTab() {
  const [report, setReport] = useState<ProductSalesReport | null>(null);
  /** The server's today, in the workspace's time zone. */
  const [today, setToday] = useState<string | null>(null);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [draft, setDraft] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [custom, setCustom] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("net_minor");
  const [desc, setDesc] = useState(true);
  const [shown, setShown] = useState(PAGE);
  const nextSignal = useAbortable();

  const load = useCallback(async () => {
    const signal = nextSignal();
    setLoading(true);
    setError(null);
    try {
      const { report: r } = await api<{ report: ProductSalesReport }>(`/api/inventory/product-sales${range ? `?from=${range.from}&to=${range.to}` : ""}`, { signal });
      setReport(r);
      setShown(PAGE);
      setDraft({ from: r.from, to: r.to });
      if (!range) setToday(r.to);
    } catch (e) {
      if (!isAbortError(e)) setError(e instanceof Error ? e.message : "Could not load the sales report.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [range, nextSignal]);
  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => sortRows(report?.rows ?? [], sort, desc, q), [report, sort, desc, q]);
  const onSort = (k: SortKey) => {
    // Names read from A, figures from the largest, and stock from what runs out first.
    if (k === sort) setDesc((d) => !d);
    else setDesc(k !== "name" && k !== "days_left");
    setSort(k);
  };
  const preset = custom ? "custom" : String(report?.days ?? 30);

  return (
    <div>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <Field label="Dates" className="sm:w-44">
          <Select
            value={preset}
            onChange={(e) => {
              if (e.target.value === "custom") return setCustom(true);
              setCustom(false);
              if (today) setRange({ from: backFrom(today, Number(e.target.value)), to: today });
            }}
            disabled={!today}
          >
            {PRESETS.map((p) => (
              <option key={p.days} value={p.days}>{p.label}</option>
            ))}
            <option value="custom">Choose dates</option>
          </Select>
        </Field>
        {custom && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setRange({ ...draft });
            }}
          >
            <Field label="From">
              <Input type="date" required value={draft.from} max={draft.to || undefined} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
            </Field>
            <Field label="To">
              <Input type="date" required value={draft.to} min={draft.from || undefined} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
            </Field>
            <Button type="submit" variant="outline" touch disabled={loading} aria-label="Show these dates">Show</Button>
          </form>
        )}
        <SearchField value={q} onChange={setQ} label="Search products sold" placeholder="Search name or SKU" className="sm:max-w-xs sm:flex-1" />
        {report && report.rows.length > 0 && (
          <Button asChild variant="outline" touch>
            <a href={`/api/inventory/product-sales?from=${report.from}&to=${report.to}&format=csv`} download>
              <Download className="h-4 w-4" aria-hidden /> Export CSV
            </a>
          </Button>
        )}
      </div>

      {error && report && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {error && !report ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !report ? (
        <Loading label="Loading sales…" />
      ) : (
        <div aria-busy={loading || undefined} className={cn(loading && "opacity-60")}>
          {report.truncated && <Banner tone="warn">There are too many sales in these dates to add up at once, so these figures are incomplete. Choose fewer days.</Banner>}
          <SalesTotals totals={report.totals} />
          {report.rows.length === 0 ? (
            <Empty icon={<BarChart3 className="h-5 w-5" />} title="No product sales in these dates" text="Paid orders, till sales and sent invoices that include a product from your list show up here." />
          ) : rows.length === 0 ? (
            <Empty icon={<BarChart3 className="h-5 w-5" />} title="Nothing matches that search" text="Try a different name or SKU." />
          ) : (
            <>
              <SalesTable rows={rows.slice(0, shown)} sort={sort} desc={desc} onSort={onSort} />
              {rows.length > shown && (
                <Button type="button" variant="outline" touch className="mt-3" onClick={() => setShown((n) => n + PAGE)}>Show more products</Button>
              )}
            </>
          )}
          <NotMoving rows={report.not_moving} tied={report.tied_up} />
          <p className="mt-6 text-xs text-muted-foreground">
            Counts paid orders, till sales and sent invoices, whether or not the invoice has been paid yet. Amounts are after discounts and without tax. Profit is worked out at today’s cost, not the cost on the day of the sale. Returns come off the day the item was sold. Gift cards are left out.
          </p>
        </div>
      )}
    </div>
  );
}
