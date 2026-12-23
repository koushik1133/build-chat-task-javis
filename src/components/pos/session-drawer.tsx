"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Drawer } from "@/components/ui/dialog";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Banner, Loading } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { formatMoney } from "@/lib/money/items.shared";
import { denominationsFor, minorPlaceholder, minorToText } from "@/lib/money/minor";
import { countDenominations } from "@/lib/pos/cart";
import type { SessionReport } from "@/lib/pos/reports";
import { METHOD_LABEL, parseAmount, PosApiError, posFetch } from "./api";

interface Movement {
  id: string;
  kind: string;
  amount_minor: number;
  reason: string | null;
  created_at: string;
}

const KIND_LABEL: Record<string, string> = { pay_in: "Pay in", pay_out: "Pay out", drop: "Move to safe" };

interface Manager {
  id: string;
  name: string;
  manager: boolean;
  has_pin: boolean;
}

/** Session drawer: drawer position, pay-ins / pay-outs / drops, X report, close with a count by denomination. */
export function SessionDrawer({ sessionId, currency, staffToken = null, onClose, onClosed }: { sessionId: string; currency: string; staffToken?: string | null; onClose: () => void; onClosed: (report: SessionReport) => void }) {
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
  const [managers, setManagers] = useState<Manager[]>([]);
  const [manager, setManager] = useState("");
  const [pin, setPin] = useState("");
  const [needsPin, setNeedsPin] = useState(false);

  useEffect(() => {
    posFetch<{ staff: Manager[] }>("/api/pos/staff-pin")
      .then((r) => setManagers(r.staff.filter((s) => s.manager && s.has_pin)))
      .catch(() => setManagers([]));
  }, []);
  const askPin = kind === "pay_out" && managers.length > 0;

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
  const countedMinor = counted.trim() ? parseAmount(counted, currency) : fromCount > 0 ? fromCount : null;

  const addMovement = async () => {
    const a = parseAmount(amount, currency);
    if (!a) return setError("Enter an amount");
    if (askPin && needsPin && (!manager || pin.length < 4)) return setError("A manager needs to choose their name and enter their PIN");
    const approval = kind === "pay_out" && manager && pin.length >= 4 ? { approval: { staff_id: manager, pin } } : {};
    setBusy(true);
    try {
      await posFetch(`/api/pos/sessions/${sessionId}/movements`, { json: { kind, amount_minor: a, ...(reason.trim() ? { reason: reason.trim() } : {}), ...(staffToken ? { staff_token: staffToken } : {}), ...approval } });
      setAmount("");
      setReason("");
      setManager("");
      setNeedsPin(false);
      await load();
    } catch (err) {
      if (err instanceof PosApiError && err.code === "approval_required") {
        setNeedsPin(true);
        if (managers.length === 0) return setError("This pay-out needs a manager. Set a manager PIN in the POS reports page, or sign in as a manager.");
      }
      setError(err instanceof Error ? err.message : "Could not record that");
    } finally {
      // A PIN is never kept on the screen after a try.
      setPin("");
      setBusy(false);
    }
  };

  const close = async () => {
    if (countedMinor === null) return setError("Count the drawer first");
    const difference = report ? countedMinor - report.cash.expected_cash_minor : 0;
    const summary = difference === 0 ? "The count matches what is expected." : `The drawer is ${m(Math.abs(difference))} ${difference < 0 ? "short" : "over"}.`;
    if (!(await confirmDialog({ title: "Close the till?", body: `You counted ${m(countedMinor)}. ${summary} Closing ends this session and cannot be undone.`, confirmLabel: "Close till" }))) return;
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
      header={<h2 id={headingId} className="text-lg font-semibold">Cash drawer</h2>}
    >
      <div className="space-y-5">
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        {!report ? (
          <Loading label="Loading the drawer…" />
        ) : (
          <>
            <section aria-label="Drawer position" className="rounded-lg border border-border p-3 text-sm">
              <dl className="grid grid-cols-2 gap-y-1">
                <dt className="text-muted-foreground">Opening cash</dt><dd className="text-right tabular-nums">{m(report.cash.opening_float_minor)}</dd>
                <dt className="text-muted-foreground">Cash sales</dt><dd className="text-right tabular-nums">{m(report.cash.cash_sales_minor)}</dd>
                <dt className="text-muted-foreground">Cash refunds</dt><dd className="text-right tabular-nums">-{m(report.cash.cash_refunds_minor)}</dd>
                <dt className="text-muted-foreground">Pay-ins</dt><dd className="text-right tabular-nums">{m(report.cash.pay_ins_minor)}</dd>
                <dt className="text-muted-foreground">Pay-outs</dt><dd className="text-right tabular-nums">-{m(report.cash.pay_outs_minor)}</dd>
                <dt className="text-muted-foreground">Moved to safe</dt><dd className="text-right tabular-nums">-{m(report.cash.drops_minor)}</dd>
                <dt className="font-semibold">Expected in drawer</dt><dd className="text-right font-semibold tabular-nums">{m(report.cash.expected_cash_minor)}</dd>
              </dl>
            </section>

            <section aria-labelledby={`${headingId}-x`} className="space-y-2">
              <h3 id={`${headingId}-x`} className="font-medium">So far this session (X report)</h3>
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
                  <option value="drop">Move to safe</option>
                </Select>
                <Input aria-label="Amount" inputMode="decimal" placeholder={minorPlaceholder(currency)} value={amount} onChange={(e) => setAmount(e.target.value)} className="h-12" />
                <Input aria-label="Reason" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} className="col-span-2 h-12" />
                {askPin && (
                  <>
                    <Select aria-label="Approving manager" value={manager} onChange={(e) => setManager(e.target.value)} className="h-12">
                      <option value="">Manager…</option>
                      {managers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </Select>
                    <Input aria-label="Manager PIN" type="password" inputMode="numeric" autoComplete="off" maxLength={6} placeholder="Manager PIN" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} className="h-12" />
                  </>
                )}
              </div>
              {askPin && <p className="text-xs text-muted-foreground">{needsPin ? "This pay-out needs a manager: choose your name and enter your PIN." : "A manager approves a pay-out with their PIN. Small amounts within the till's limit go through without one."}</p>}
              <Button data-creates type="button" variant="secondary" className="h-12 w-full" disabled={busy} onClick={() => void addMovement()}>Record</Button>
              {movements.length > 0 && (
                <ul className="divide-y divide-border text-sm">
                  {movements.map((mv) => (
                    <li key={mv.id} className="flex justify-between py-2"><span>{KIND_LABEL[mv.kind] ?? mv.kind}{mv.reason ? ` · ${mv.reason}` : ""}</span><span className="tabular-nums">{m(mv.amount_minor)}</span></li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby={`${headingId}-close`} className="space-y-2">
              <h3 id={`${headingId}-close`} className="font-medium">Close the till</h3>
              <p className="text-xs text-muted-foreground">Enter how many of each note and coin you have, or type the total.</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {denominationsFor(currency).map((d) => (
                  <label key={d} className="flex items-center justify-between gap-2 text-sm" htmlFor={`${headingId}-d${d}`}>
                    <span className="tabular-nums">{m(d)}</span>
                    <Input id={`${headingId}-d${d}`} inputMode="numeric" className="h-12 w-16 text-right" value={counts[String(d)] ? String(counts[String(d)]) : ""} onChange={(e) => setCounts((c) => ({ ...c, [String(d)]: Number(e.target.value.replace(/\D/g, "")) || 0 }))} />
                  </label>
                ))}
              </div>
              <label className="block text-sm" htmlFor={`${headingId}-counted`}>Counted total {fromCount > 0 ? `(from count: ${m(fromCount)})` : ""}</label>
              <Input id={`${headingId}-counted`} inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} placeholder={fromCount > 0 ? minorToText(fromCount, currency) : minorPlaceholder(currency)} className="h-12" />
              {countedMinor !== null && (
                <p className="text-sm" aria-live="polite">
                  Over or short <strong className={countedMinor - report.cash.expected_cash_minor < 0 ? "text-destructive" : ""}>{m(countedMinor - report.cash.expected_cash_minor)}</strong>
                </p>
              )}
              <Button type="button" variant="destructive" className="h-12 w-full" disabled={busy || countedMinor === null} onClick={() => void close()}>Close till and show Z report</Button>
            </section>
          </>
        )}
      </div>
    </Drawer>
  );
}
