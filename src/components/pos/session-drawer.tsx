"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Drawer, CloseButton } from "@/components/ui/dialog";
import { Banner, Loading } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { formatMoney } from "@/lib/money/items";
import { countDenominations, DEFAULT_DENOMINATIONS } from "@/lib/pos/cart";
import type { SessionReport } from "@/lib/pos/reports";
import { METHOD_LABEL, parseAmount, posFetch } from "./api";

interface Movement {
  id: string;
  kind: string;
  amount_minor: number;
  reason: string | null;
  created_at: string;
}

const KIND_LABEL: Record<string, string> = { pay_in: "Pay in", pay_out: "Pay out", drop: "Safe drop" };

/** Session drawer: drawer position, pay-ins / pay-outs / drops, X report, close with a count by denomination. */
export function SessionDrawer({ sessionId, currency, onClose, onClosed }: { sessionId: string; currency: string; onClose: () => void; onClosed: (report: SessionReport) => void }) {
  const headingId = useId();
  const m = useCallback((v: number) => formatMoney(v, currency), [currency]);
  const [report, setReport] = useState<SessionReport | null>(null);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState("pay_out");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [counted, setCounted] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [x, mv] = await Promise.all([posFetch<{ report: SessionReport }>(`/api/pos/reports/x?session_id=${encodeURIComponent(sessionId)}`), posFetch<{ movements: Movement[] }>(`/api/pos/sessions/${sessionId}/movements`)]);
      setReport(x.report);
      setMovements(mv.movements);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the session");
    }
  }, [sessionId]);
  useEffect(() => {
    void load();
  }, [load]);

  const fromCount = countDenominations(counts);
  const countedMinor = counted.trim() ? parseAmount(counted) : fromCount > 0 ? fromCount : null;

  const addMovement = async () => {
    const a = parseAmount(amount);
    if (!a) return setError("Enter an amount");
    setBusy(true);
    try {
      await posFetch(`/api/pos/sessions/${sessionId}/movements`, { json: { kind, amount_minor: a, ...(reason.trim() ? { reason: reason.trim() } : {}) } });
      setAmount("");
      setReason("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record that");
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    if (countedMinor === null) return setError("Count the drawer first");
    setBusy(true);
    try {
      const r = await posFetch<{ report: SessionReport }>(`/api/pos/sessions/${sessionId}/close`, { json: { counted_cash_minor: countedMinor, ...(fromCount > 0 ? { denominations: Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0)) } : {}) } });
      onClosed(r.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not close the session");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      labelledBy={headingId}
      onClose={onClose}
      header={
        <div className="flex items-center justify-between gap-2">
          <h2 id={headingId} className="text-lg font-semibold">Cash drawer</h2>
          <CloseButton onClick={onClose} />
        </div>
      }
    >
      <div className="space-y-5 p-4">
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        {!report ? (
          <Loading label="Loading session…" />
        ) : (
          <>
            <section aria-label="Drawer position" className="rounded-lg border border-border p-3 text-sm">
              <dl className="grid grid-cols-2 gap-y-1">
                <dt className="text-muted-foreground">Opening float</dt><dd className="text-right tabular-nums">{m(report.cash.opening_float_minor)}</dd>
                <dt className="text-muted-foreground">Cash sales</dt><dd className="text-right tabular-nums">{m(report.cash.cash_sales_minor)}</dd>
                <dt className="text-muted-foreground">Cash refunds</dt><dd className="text-right tabular-nums">-{m(report.cash.cash_refunds_minor)}</dd>
                <dt className="text-muted-foreground">Pay-ins</dt><dd className="text-right tabular-nums">{m(report.cash.pay_ins_minor)}</dd>
                <dt className="text-muted-foreground">Pay-outs</dt><dd className="text-right tabular-nums">-{m(report.cash.pay_outs_minor)}</dd>
                <dt className="text-muted-foreground">Drops</dt><dd className="text-right tabular-nums">-{m(report.cash.drops_minor)}</dd>
                <dt className="font-semibold">Expected in drawer</dt><dd className="text-right font-semibold tabular-nums">{m(report.cash.expected_cash_minor)}</dd>
              </dl>
            </section>

            <section aria-labelledby={`${headingId}-x`} className="space-y-2">
              <h3 id={`${headingId}-x`} className="font-medium">X report</h3>
              <p className="text-sm text-muted-foreground">{report.sales.count} sales · {m(report.sales.gross_minor)} gross · {m(report.refunds.amount_minor)} refunded · {m(report.sales.tax_minor)} tax</p>
              <ul className="text-sm">
                {report.tenders.map((t) => (
                  <li key={t.method} className="flex justify-between"><span>{METHOD_LABEL[t.method] ?? t.method} ({t.count})</span><span className="tabular-nums">{m(t.net_minor)}</span></li>
                ))}
              </ul>
            </section>

            <section aria-labelledby={`${headingId}-mv`} className="space-y-2">
              <h3 id={`${headingId}-mv`} className="font-medium">Pay in / pay out</h3>
              <div className="grid grid-cols-2 gap-2">
                <Select aria-label="Movement type" value={kind} onChange={(e) => setKind(e.target.value)} className="h-12">
                  <option value="pay_out">Pay out</option>
                  <option value="pay_in">Pay in</option>
                  <option value="drop">Safe drop</option>
                </Select>
                <Input aria-label="Amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-12" />
                <Input aria-label="Reason" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} className="col-span-2 h-12" />
              </div>
              <Button type="button" variant="secondary" className="h-12 w-full" disabled={busy} onClick={() => void addMovement()}>Record</Button>
              {movements.length > 0 && (
                <ul className="divide-y divide-border text-sm">
                  {movements.map((mv) => (
                    <li key={mv.id} className="flex justify-between py-2"><span>{KIND_LABEL[mv.kind] ?? mv.kind}{mv.reason ? ` · ${mv.reason}` : ""}</span><span className="tabular-nums">{m(mv.amount_minor)}</span></li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby={`${headingId}-close`} className="space-y-2">
              <h3 id={`${headingId}-close`} className="font-medium">Close session</h3>
              <p className="text-xs text-muted-foreground">Count by denomination, or type the total.</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {DEFAULT_DENOMINATIONS.map((d) => (
                  <label key={d} className="flex items-center justify-between gap-2 text-sm" htmlFor={`${headingId}-d${d}`}>
                    <span className="tabular-nums">{m(d)}</span>
                    <Input id={`${headingId}-d${d}`} inputMode="numeric" className="h-12 w-16 text-right" value={counts[String(d)] ? String(counts[String(d)]) : ""} onChange={(e) => setCounts((c) => ({ ...c, [String(d)]: Number(e.target.value.replace(/\D/g, "")) || 0 }))} />
                  </label>
                ))}
              </div>
              <label className="block text-sm" htmlFor={`${headingId}-counted`}>Counted total {fromCount > 0 ? `(from count: ${m(fromCount)})` : ""}</label>
              <Input id={`${headingId}-counted`} inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} placeholder={fromCount > 0 ? (fromCount / 100).toFixed(2) : "0.00"} className="h-12" />
              {countedMinor !== null && (
                <p className="text-sm" aria-live="polite">
                  Variance <strong className={countedMinor - report.cash.expected_cash_minor < 0 ? "text-destructive" : ""}>{m(countedMinor - report.cash.expected_cash_minor)}</strong>
                </p>
              )}
              <Button type="button" variant="destructive" className="h-12 w-full" disabled={busy || countedMinor === null} onClick={() => void close()}>Close and print Z report</Button>
            </section>
          </>
        )}
      </div>
    </Drawer>
  );
}
