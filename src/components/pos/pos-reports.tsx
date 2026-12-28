"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BarChart3 } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/pill";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { formatMoney } from "@/lib/money/items.shared";
import type { RegisterDTO } from "@/lib/pos/registers";
import type { SalesSummary, SessionReport } from "@/lib/pos/reports";
import type { SessionDTO } from "@/lib/pos/sessions";
import { METHOD_LABEL, posFetch } from "./api";
import { ZReportBody } from "./pos-terminal";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

type Tab = "sessions" | "summary" | "staff";

export function PosReports() {
  const workspaceCurrency = useWorkspaceCurrency();
  const [tab, setTab] = useState<Tab>("sessions");
  const [registers, setRegisters] = useState<RegisterDTO[]>([]);
  useEffect(() => {
    void posFetch<{ registers: RegisterDTO[] }>("/api/pos/registers?all=1").then((r) => setRegisters(r.registers)).catch(() => undefined);
  }, []);
  const currency = registers[0]?.currency ?? workspaceCurrency;
  return (
    <PageContainer
      wide
      title="POS reports"
      description="Till sessions, end-of-day reports, and in-store sales by payment method, cashier and hour."
      icon={<BarChart3 className="h-5 w-5" aria-hidden="true" />}
      eyebrow={<Link href="/pos" className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Back to the till</Link>}
    >
      <Tabs id="pos-reports" label="POS reports" value={tab} onChange={setTab} tabs={[{ id: "sessions", label: "Till sessions" }, { id: "summary", label: "Sales" }, { id: "staff", label: "Staff PINs" }]} className="mb-4" />
      <TabPanel id="pos-reports" value="sessions">{tab === "sessions" && <Sessions registers={registers} />}</TabPanel>
      <TabPanel id="pos-reports" value="summary">{tab === "summary" && <Summary currency={currency} />}</TabPanel>
      <TabPanel id="pos-reports" value="staff">{tab === "staff" && <StaffPins />}</TabPanel>
    </PageContainer>
  );
}

function Sessions({ registers }: { registers: RegisterDTO[] }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [rows, setRows] = useState<SessionDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<SessionReport | null>(null);
  const names = new Map(registers.map((r) => [r.id, r]));
  const load = useCallback(() => {
    setError(null);
    void posFetch<{ sessions: SessionDTO[] }>("/api/pos/sessions?limit=100").then((r) => setRows(r.sessions)).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load sessions"));
  }, []);
  useEffect(load, [load]);
  const show = async (s: SessionDTO) => {
    try {
      const r = await posFetch<{ report: SessionReport }>(`/api/pos/reports/${s.status === "closed" ? "z" : "x"}?session_id=${encodeURIComponent(s.id)}`);
      setOpen(r.report);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the report");
    }
  };
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <Loading label="Loading sessions…" />;
  if (rows.length === 0) return <Empty title="No till sessions yet" text="Open the till to start selling." action={<Button asChild variant="outline" touch><Link href="/pos">Go to the till</Link></Button>} />;
  return (
    <>
      <TableScroller label="Cash sessions">
        <table className="w-full min-w-[640px] text-sm">
          <thead className={THEAD}>
            <tr><th className={TH}>Register</th><th className={TH}>Opened</th><th className={TH}>Closed</th><th className={`${TH} text-right`}>Opening cash</th><th className={`${TH} text-right`}>Expected</th><th className={`${TH} text-right`}>Over or short</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Report</span></th></tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((s) => {
              const reg = names.get(s.register_id);
              const m = (v: number) => formatMoney(v, reg?.currency ?? workspaceCurrency);
              return (
                <tr key={s.id}>
                  <td className="px-3 py-2">{reg?.name ?? "Register"}</td>
                  <td className="px-3 py-2">{new Date(s.opened_at).toLocaleString()}</td>
                  <td className="px-3 py-2">{s.closed_at ? new Date(s.closed_at).toLocaleString() : "–"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{m(s.opening_float_minor)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{s.expected_cash_minor === null ? "–" : m(s.expected_cash_minor)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${(s.variance_minor ?? 0) < 0 ? "text-destructive" : ""}`}>{s.variance_minor === null ? "–" : m(s.variance_minor)}</td>
                  <td className="px-3 py-2"><StatusPill status={s.status} map={{ open: "success", closed: "neutral" }} /></td>
                  <td className="px-3 py-2"><Button type="button" variant="outline" size="sm" touch onClick={() => void show(s)}>{s.status === "closed" ? "Z report" : "X report"}</Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroller>
      {open && (
        <Dialog title={`${open.kind === "z" ? "Z" : "X"} report · ${open.session.register_name}`} onClose={() => setOpen(null)} size="lg">
          <div className="space-y-3 text-sm"><ZReportBody report={open} m={(v) => formatMoney(v, open.currency)} /></div>
        </Dialog>
      )}
    </>
  );
}

const day = (d: Date) => d.toISOString().slice(0, 10);

function Summary({ currency }: { currency: string }) {
  const [from, setFrom] = useState(day(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(day(new Date()));
  const [data, setData] = useState<SalesSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const end = new Date(`${to}T00:00:00`);
    end.setDate(end.getDate() + 1);
    void posFetch<{ summary: SalesSummary }>(`/api/pos/reports/summary?from=${encodeURIComponent(new Date(`${from}T00:00:00`).toISOString())}&to=${encodeURIComponent(end.toISOString())}&tz=${encodeURIComponent(tz)}`)
      .then((r) => setData(r.summary))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load sales"));
  }, [from, to]);
  useEffect(load, [load]);
  const m = (v: number) => formatMoney(v, data?.currency ?? currency);
  const maxHour = Math.max(1, ...(data?.by_hour ?? []).map((h) => h.total_minor));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col text-sm" htmlFor="pos-from">From<Input id="pos-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-11" /></label>
        <label className="flex flex-col text-sm" htmlFor="pos-to">To<Input id="pos-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-11" /></label>
      </div>
      {error ? <ErrorState message={error} onRetry={load} /> : !data ? <Loading label="Loading sales…" /> : data.count === 0 ? <Empty title="No sales in this period" text="Choose other dates, or make a sale at the till." /> : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[["Sales", String(data.count)], ["Gross", m(data.gross_minor)], ["Refunded", m(data.refunded_minor)], ["Net", m(data.net_minor)], ["Average sale", m(data.average_minor)], ["Tax", m(data.tax_minor)], ["Discounts", m(data.discount_minor)], ["Tips", m(data.tip_minor)]].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-border p-3"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-lg font-semibold tabular-nums">{v}</dd></div>
            ))}
          </dl>
          <div className="grid gap-4 lg:grid-cols-2">
            <section aria-labelledby="pos-by-tender" className="rounded-lg border border-border p-3">
              <h2 id="pos-by-tender" className="mb-2 font-medium">By payment method</h2>
              <ul className="space-y-1 text-sm">{data.by_tender.map((t) => <li key={t.method} className="flex justify-between"><span>{METHOD_LABEL[t.method] ?? t.method} ({t.count})</span><span className="tabular-nums">{m(t.amount_minor)}</span></li>)}</ul>
            </section>
            <section aria-labelledby="pos-by-staff" className="rounded-lg border border-border p-3">
              <h2 id="pos-by-staff" className="mb-2 font-medium">By cashier</h2>
              <ul className="space-y-1 text-sm">{data.by_staff.map((s) => <li key={s.staff_id ?? "none"} className="flex justify-between"><span>{s.name} ({s.count})</span><span className="tabular-nums">{m(s.total_minor)}</span></li>)}</ul>
            </section>
          </div>
          <section aria-labelledby="pos-by-hour" className="rounded-lg border border-border p-3">
            <h2 id="pos-by-hour" className="mb-2 font-medium">By hour of day</h2>
            <ul className="space-y-1 text-sm">
              {data.by_hour.map((h) => (
                <li key={h.hour} className="grid grid-cols-[3rem_1fr_6rem] items-center gap-2">
                  <span className="tabular-nums">{String(h.hour).padStart(2, "0")}:00</span>
                  <span className="h-3 rounded bg-primary/70" style={{ width: `${Math.max(2, (h.total_minor / maxHour) * 100)}%` }} aria-hidden="true" />
                  <span className="text-right tabular-nums">{m(h.total_minor)} <span className="text-muted-foreground">({h.count})</span></span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

interface StaffRow { id: string; name: string; manager: boolean; has_pin: boolean }

function StaffPins() {
  const [rows, setRows] = useState<StaffRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pins, setPins] = useState<Record<string, string>>({});
  const load = useCallback(() => void posFetch<{ staff: StaffRow[] }>("/api/pos/staff-pin").then((r) => setRows(r.staff)).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load staff")), []);
  useEffect(load, [load]);
  const save = async (s: StaffRow, patch: { pin?: string | null; manager?: boolean }) => {
    try {
      await posFetch(`/api/pos/staff/${s.id}/pin`, { method: "PUT", json: patch });
      setNotice(`Saved ${s.name}`);
      setPins((p) => ({ ...p, [s.id]: "" }));
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    }
  };
  if (!rows) return error ? <ErrorState message={error} onRetry={load} /> : <Loading label="Loading staff…" />;
  if (rows.length === 0) return <Empty title="No staff profiles" text="Add staff under Workforce, then give each cashier a PIN here." />;
  return (
    <div className="space-y-3">
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {notice && <Banner tone="success" onDismiss={() => setNotice(null)}>{notice}</Banner>}
      <p className="text-sm text-muted-foreground">PINs are 4 to 6 digits and are stored securely. Five wrong tries lock a PIN for 15 minutes. Turn on Manager for people who can approve big discounts, price changes, voids and refunds.</p>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {rows.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-2 p-3">
            <span className="min-w-40 flex-1 font-medium">{s.name}<span className="ml-2 text-xs text-muted-foreground">{s.has_pin ? "PIN set" : "No PIN"}</span></span>
            <Input aria-label={`New PIN for ${s.name}`} inputMode="numeric" autoComplete="off" maxLength={6} placeholder="New PIN" className="h-11 w-28" value={pins[s.id] ?? ""} onChange={(e) => setPins((p) => ({ ...p, [s.id]: e.target.value.replace(/\D/g, "") }))} />
            <Button type="button" size="sm" touch disabled={(pins[s.id] ?? "").length < 4} onClick={() => void save(s, { pin: pins[s.id] })}>Set PIN</Button>
            {s.has_pin && <Button type="button" size="sm" variant="ghost" touch onClick={() => void save(s, { pin: null })}>Clear</Button>}
            <Button type="button" size="sm" variant={s.manager ? "default" : "outline"} touch aria-pressed={s.manager} onClick={() => void save(s, { manager: !s.manager })}>{s.manager ? "Manager: on" : "Manager: off"}</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
