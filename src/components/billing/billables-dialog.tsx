"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/input";
import { fmtMinutes } from "@/components/finance/shared";
import type { ExpenseDTO } from "@/lib/finance/expenses";
import type { TimeEntryDTO } from "@/lib/finance/time";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import { billableRows, billablesBody, chooseAll, MAX_INVOICE_LINES, MAX_PER_KIND, type ProjectName } from "./billables";

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-store" });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((typeof data?.detail === "string" ? data.detail : null) ?? data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

interface Loaded { lines: number; time: TimeEntryDTO[]; expenses: ExpenseDTO[]; projects: ProjectName[] }

/** Put unbilled billable time and expenses on a draft invoice; each one is then marked invoiced. */
export function BillablesDialog({ invoice, onClose, onDone }: { invoice: { id: string; number: string; currency: string; contact_id: string | null; contact_name: string | null }; onClose: () => void; onDone: (msg: string) => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [onlyCustomer, setOnlyCustomer] = useState(true);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);

  const load = useCallback(async () => {
    setData(null);
    setChosen(new Set());
    setLoadError(null);
    try {
      const [inv, t, e, p] = await Promise.all([
        // Its lines as they are now: after an unclear answer, or an edit elsewhere, the list on the page is out of date.
        getJson<{ invoice: { items: unknown[] } }>(`/api/invoices/${encodeURIComponent(invoice.id)}`),
        getJson<{ entries: TimeEntryDTO[] }>("/api/time?unbilled=1"),
        getJson<{ expenses: ExpenseDTO[] }>("/api/expenses?unbilled=1"),
        // Names only: someone without the projects area can still bill the work.
        getJson<{ projects: ProjectName[] }>("/api/projects?archived=1&limit=100").catch(() => ({ projects: [] as ProjectName[] })),
      ]);
      setData({ lines: inv.invoice.items.length, time: t.entries, expenses: e.expenses, projects: p.projects });
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load unbilled work.");
    }
  }, [invoice.id]);
  useEffect(() => { void load(); }, [load]);

  const { rows, otherCurrency } = useMemo(() => (data ? billableRows(data.time, data.expenses, data.projects, invoice.currency) : { rows: [], otherCurrency: 0 }), [data, invoice.currency]);
  const theirs = useMemo(() => (invoice.contact_id ? rows.filter((r) => r.project?.contact_id === invoice.contact_id) : []), [rows, invoice.contact_id]);
  const filtered = onlyCustomer && theirs.length > 0;
  const shown = filtered ? theirs : rows;
  const picked = shown.filter((r) => chosen.has(r.key));
  const total = picked.reduce((s, r) => s + r.amount_minor, 0);
  const lines = data?.lines ?? 0;
  // Work without an hourly rate would be billed at nothing, so it is only added when someone ticks it.
  const all = chooseAll(shown, lines);
  const allPicked = all.length > 0 && all.every((key) => chosen.has(key));
  const tooMany = lines + picked.length > MAX_INVOICE_LINES;
  const toggle = (key: string) => setChosen((c) => { const next = new Set(c); if (!next.delete(key)) next.add(key); return next; });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current || picked.length === 0 || tooMany) return;
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/invoices/${encodeURIComponent(invoice.id)}/billables`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(billablesBody(shown, chosen)) });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error((typeof body?.detail === "string" ? body.detail : null) ?? body?.error ?? "Could not add them.");
      const n = (body?.attached?.time_entries ?? 0) + (body?.attached?.expenses ?? 0);
      onDone(`Added ${n} item${n === 1 ? "" : "s"} to ${invoice.number}.`);
    } catch (e2) {
      setError(`${e2 instanceof Error ? e2.message : "Could not add them."} The list has been loaded again. If something is missing from it, it may already be on the invoice.`);
      await load();
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog title={`Add unbilled work to ${invoice.number}`} description="Billable time and expenses that are not on an invoice yet." onClose={() => { if (!saving) onClose(); }} size="lg">
      <form onSubmit={submit} className="space-y-3">
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        {loadError ? <ErrorState message={loadError} onRetry={() => void load()} /> : !data ? <Loading label="Loading unbilled work…" /> : rows.length === 0 ? (
          <Empty title="Nothing to bill" text="Time and expenses marked billable appear here until they are on an invoice." />
        ) : (
          <>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
            {theirs.length > 0 && theirs.length < rows.length && (
              <Checkbox label={`Only projects for ${invoice.contact_name ?? "this customer"}`} checked={onlyCustomer} onChange={(e) => { setOnlyCustomer(e.target.checked); setChosen(new Set()); }} />
            )}
            {all.length > 1 && <Checkbox label="Choose all" checked={allPicked} onChange={() => setChosen(allPicked ? new Set() : new Set(all))} />}
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Unbilled time and expenses">
              {shown.map((r) => (
                <li key={r.key} className="flex items-start justify-between gap-3 p-3 text-sm">
                  <Checkbox
                    checked={chosen.has(r.key)}
                    disabled={saving}
                    onChange={() => toggle(r.key)}
                    label={
                      <span className="block min-w-0">
                        <span className="line-clamp-3 [overflow-wrap:anywhere]">{r.title}</span>
                        <span className="block text-xs text-muted-foreground">
                          {[r.kind === "time" ? `Time, ${fmtMinutes(r.minutes)}` : "Expense", fmtDate(r.date), r.project?.name].filter(Boolean).join(" · ")}
                        </span>
                        {r.shortened && <span className="block text-xs text-muted-foreground">This is long, so the invoice line will show a shortened version. Your record keeps the full text.</span>}
                      </span>
                    }
                  />
                  <span className="shrink-0 text-right tabular-nums">{r.amount_minor > 0 ? fmtMoney(r.amount_minor, invoice.currency) : <span className="text-xs text-muted-foreground">{r.kind === "time" ? "No hourly rate" : fmtMoney(0, invoice.currency)}</span>}</span>
                </li>
              ))}
            </ul>
            {shown.some((r) => r.kind === "time" && r.amount_minor === 0) && <p className="text-xs text-muted-foreground">Time without an hourly rate is billed at nothing. Set its rate under Finance first if you want to charge for it.</p>}
          </>
        )}
        {tooMany && <p role="alert" className="text-xs text-destructive">An invoice holds {MAX_INVOICE_LINES} lines at most. Choose fewer, and put the rest on another invoice.</p>}
        {otherCurrency > 0 && <p className="text-xs text-muted-foreground">{otherCurrency} more {otherCurrency === 1 ? "is" : "are"} in another currency and cannot go on this invoice, which is in {invoice.currency}.</p>}
        {data && (data.time.length >= MAX_PER_KIND || data.expenses.length >= MAX_PER_KIND) && <p className="text-xs text-muted-foreground">Showing the latest {MAX_PER_KIND} of each. Add these, then open this again for older ones.</p>}
        <DialogFooter start={picked.length > 0 ? <>{picked.length} chosen · <strong className="tabular-nums text-foreground">{fmtMoney(total, invoice.currency)}</strong></> : undefined}>
          <Button type="button" variant="ghost" touch onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" touch disabled={saving || picked.length === 0 || tooMany}>{saving ? "Adding…" : "Add to invoice"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
