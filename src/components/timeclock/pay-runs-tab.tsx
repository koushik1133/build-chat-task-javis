"use client";

import { useCallback, useEffect, useState } from "react";
import { FileText, Loader2, Plus, RefreshCw, Trash2, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useFormat } from "@/components/i18n/provider";
import { jsonFetch, todayYmd } from "@/components/workforce/shared";
import type { PayRun, PayRunLine } from "@/lib/workforce/pay-runs";
import type { Notify } from "./time-clock-page";

type Detail = { run: PayRun; lines: PayRunLine[] };

export function PayRunsTab({ notify }: { notify: Notify }) {
  const { money } = useFormat();
  const [runs, setRuns] = useState<PayRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Detail | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRuns((await jsonFetch<{ runs: PayRun[] }>("/api/workforce/pay-runs", { fallback: "Could not load pay runs" })).runs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load pay runs");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "That did not work");
    } finally {
      setBusy(false);
    }
  }
  const view = (id: string) => run(async () => setOpen(await jsonFetch<Detail>(`/api/workforce/pay-runs/${id}`)));
  const act = (id: string, action: "approve" | "refresh", text: string) =>
    run(async () => {
      setOpen(await jsonFetch<Detail>(`/api/workforce/pay-runs/${id}`, { method: "POST", body: JSON.stringify({ action }) }));
      notify("success", text);
    });
  const totals = (t: Record<string, number>) => Object.entries(t).map(([c, m]) => money(m, c)).join(" · ") || "0";

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted-foreground">A pay run freezes hours and gross pay for a period. It does not calculate tax, deductions or net pay. Payslips can be printed once it is approved.</p>
        <Button touch onClick={() => setCreating(true)} className="shrink-0"><Plus className="h-4 w-4" aria-hidden /> New pay run</Button>
      </div>
      {!runs ? (
        <SkeletonList count={3} itemClassName="h-14" label="Loading pay runs…" />
      ) : runs.length === 0 ? (
        <Empty icon={<Wallet className="h-6 w-6" aria-hidden />} title="No pay runs yet" text="Create one for a period with clocked hours, approved leave or reimbursements." />
      ) : (
        <ul className="space-y-2">
          {runs.map((r) => (
            <li key={r.id}>
              <button type="button" disabled={busy} onClick={() => void view(r.id)} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-3 text-start text-sm hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span><span className="font-medium">Pay run {r.number}</span> <span className="text-muted-foreground">{r.period_from} – {r.period_to} · {r.line_count ?? 0} people</span></span>
                <span className="flex items-center gap-3"><span className="tabular-nums">{totals(r.totals)}</span><Pill tone={r.status === "approved" ? "success" : "warning"}>{r.status}</Pill></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating && <NewRun onClose={() => setCreating(false)} onCreated={(d) => { setCreating(false); setOpen(d); void load(); }} />}
      {open && (
        <Dialog title={`Pay run ${open.run.number}`} description={`${open.run.period_from} to ${open.run.period_to}, times in ${open.run.timezone}`} onClose={() => setOpen(null)} size="lg">
          <TableScroller label="Pay run lines">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className={THEAD}><tr><th scope="col" className={TH}>Who</th><th scope="col" className={`${TH} text-end`}>Ordinary</th><th scope="col" className={`${TH} text-end`}>Overtime</th><th scope="col" className={`${TH} text-end`}>Paid leave</th><th scope="col" className={`${TH} text-end`}>Gross</th><th scope="col" className={TH}>Payslip</th></tr></thead>
              <tbody>
                {open.lines.map((l) => (
                  <tr key={l.id} className="border-t border-border">
                    <td className="px-3 py-2"><span className="font-medium">{l.display_name}</span>{l.role_title && <span className="block text-xs text-muted-foreground">{l.role_title}</span>}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{l.regular_hours} h</td>
                    <td className="px-3 py-2 text-end tabular-nums">{l.overtime_hours} h</td>
                    <td className="px-3 py-2 text-end tabular-nums">{l.paid_leave_hours} h</td>
                    <td className="px-3 py-2 text-end tabular-nums">{money(l.gross_minor, l.currency)}</td>
                    <td className="px-3 py-2">{open.run.status === "approved" ? <a className="inline-flex min-h-11 items-center gap-1 font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={`/api/workforce/payslips/${l.id}?download=1`}><FileText className="h-4 w-4" aria-hidden /> PDF<span className="sr-only"> for {l.display_name}</span></a> : <span className="text-xs text-muted-foreground">After approval</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
          <p className="mt-3 text-sm font-medium tabular-nums">Gross total: {totals(open.run.totals)}</p>
          <DialogFooter
            start={open.run.status === "draft" ? (
              <Button variant="ghost" touch disabled={busy} onClick={async () => {
                if (!(await confirmDialog({ title: "Delete this draft?", body: "The hours themselves are not changed.", confirmLabel: "Delete", tone: "danger" }))) return;
                const id = open.run.id;
                void run(async () => { await jsonFetch(`/api/workforce/pay-runs/${id}`, { method: "DELETE" }); setOpen(null); notify("success", "Draft deleted."); });
              }}><Trash2 className="h-4 w-4" aria-hidden /> Delete</Button>
            ) : undefined}
          >
            <Button variant="outline" touch onClick={() => setOpen(null)}>Close</Button>
            {open.run.status === "draft" && (
              <>
                <Button variant="outline" touch disabled={busy} onClick={() => void act(open.run.id, "refresh", "Rebuilt from the current hours.")}><RefreshCw className="h-4 w-4" aria-hidden /> Refresh</Button>
                <Button touch disabled={busy} onClick={async () => {
                  if (!(await confirmDialog({ title: "Approve this pay run?", body: "The hours and gross pay are frozen and payslips become available. An approved run cannot be changed.", confirmLabel: "Approve" }))) return;
                  void act(open.run.id, "approve", "Approved. Payslips are ready.");
                }}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Approve</Button>
              </>
            )}
          </DialogFooter>
        </Dialog>
      )}
    </div>
  );
}

function NewRun({ onClose, onCreated }: { onClose: () => void; onCreated: (d: Detail) => void }) {
  const today = todayYmd();
  const [form, setForm] = useState({ from: `${today.slice(0, 8)}01`, to: today, pay_date: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onCreated(await jsonFetch<Detail>("/api/workforce/pay-runs", { method: "POST", body: JSON.stringify({ from: form.from, to: form.to, pay_date: form.pay_date || null }), fallback: "Could not create the pay run" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the pay run");
      setBusy(false);
    }
  }
  return (
    <Dialog title="New pay run" description="Built from clocked hours, approved leave and payroll reimbursements in the period." onClose={onClose} size="sm">
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="From" required><Input type="date" required value={form.from} onChange={(e) => setForm((f) => ({ ...f, from: e.target.value }))} /></Field>
        <Field label="To" required><Input type="date" required min={form.from} value={form.to} onChange={(e) => setForm((f) => ({ ...f, to: e.target.value }))} /></Field>
        <Field label="Pay date (optional)"><Input type="date" value={form.pay_date} onChange={(e) => setForm((f) => ({ ...f, pay_date: e.target.value }))} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Create draft</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
