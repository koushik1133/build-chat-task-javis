"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/input";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import type { OwingCustomer, StatementBatch } from "@/lib/money/statement-send";
import { batchMessage, BLOCKED_TEXT, chooseAllOwing, MAX_CHOSEN } from "./statements";

/** Choose which customers with open invoices are emailed what they still have to pay. Shows every address before anything is sent. */
export function StatementsDialog({ onClose, onDone }: { onClose: () => void; onDone: (n: { tone: "success" | "info"; text: string }) => void }) {
  const [data, setData] = useState<{ customers: OwingCustomer[]; more: boolean } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);

  const load = useCallback(async () => {
    setData(null);
    setChosen(new Set());
    setLoadError(null);
    try {
      const res = await fetch("/api/billing/statements", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof body?.detail === "string" ? body.detail : "Could not load the customers who owe.");
      setData(body);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load the customers who owe.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const customers = data?.customers ?? [];
  const all = chooseAllOwing(customers);
  const allPicked = all.length > 0 && all.every((id) => chosen.has(id));
  const toggle = (id: string) => setChosen((c) => { const next = new Set(c); if (!next.delete(id)) next.add(id); return next; });
  const tooMany = chosen.size > MAX_CHOSEN;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current || chosen.size === 0 || tooMany) return;
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/billing/statements", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contact_ids: [...chosen] }) });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof body?.detail === "string" ? body.detail : "Could not send the statements.");
      const batch = body as StatementBatch;
      const text = batchMessage(batch, customers);
      if (batch.sent.length > 0) onDone({ tone: batch.skipped.length > 0 ? "info" : "success", text });
      else {
        setError(text);
        await load();
      }
    } catch (e2) {
      // An unclear answer may still have sent some: the reloaded list shows who was just emailed.
      setError(`${e2 instanceof Error ? e2.message : "Could not send the statements."} The list has been loaded again and shows who was already emailed.`);
      await load();
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog title="Send statements" description="Email customers what they still have to pay on their open invoices, with a link to pay online." onClose={() => { if (!saving) onClose(); }} size="lg">
      <form onSubmit={submit} className="space-y-3">
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        {loadError ? <ErrorState message={loadError} onRetry={() => void load()} /> : !data ? <Loading label="Loading customers who owe…" /> : customers.length === 0 ? (
          <Empty title="Nobody owes you anything" text="Customers with a sent invoice that is not fully paid appear here." />
        ) : (
          <>
            {all.length > 1 && <Checkbox label={all.length === MAX_CHOSEN ? `Choose the first ${MAX_CHOSEN}` : "Choose all"} checked={allPicked} disabled={saving} onChange={() => setChosen(allPicked ? new Set() : new Set(all))} />}
            <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Customers with open invoices">
              {customers.map((c) => (
                <li key={c.contact_id} className="flex items-start justify-between gap-3 p-3 text-sm">
                  <Checkbox
                    checked={chosen.has(c.contact_id)}
                    disabled={saving || c.blocked !== null}
                    onChange={() => toggle(c.contact_id)}
                    label={
                      <span className="block min-w-0">
                        <span className="[overflow-wrap:anywhere]">{c.name}{c.company ? ` · ${c.company}` : ""}</span>
                        {c.email && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{c.email}</span>}
                        {c.oldest_due_at && <span className="block text-xs text-muted-foreground">Oldest due date {fmtDate(c.oldest_due_at)}</span>}
                        {c.blocked && <span className="block text-xs text-muted-foreground">{BLOCKED_TEXT[c.blocked]}</span>}
                      </span>
                    }
                  />
                  <span className="shrink-0 text-end tabular-nums">
                    {c.owed.map((o) => (
                      <span key={o.currency} className="block">
                        <span className="block font-medium">{fmtMoney(o.owed_minor, o.currency)}</span>
                        <span className="block text-xs text-muted-foreground">{o.invoices} open{o.overdue > 0 ? `, ${o.overdue} late` : ""}</span>
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
            {data.more && <p className="text-xs text-muted-foreground">The list is long, so only those with the oldest due dates are shown.</p>}
            <p className="text-xs text-muted-foreground">Amounts are the open invoices added up. Credit that is not on an invoice is not taken off. The link in each email opens that customer&apos;s own page and works for 14 days.</p>
          </>
        )}
        {tooMany && <p role="alert" className="text-xs text-destructive">You can email {MAX_CHOSEN} customers at a time. Choose fewer, then send the rest.</p>}
        <DialogFooter start={chosen.size > 0 ? `${chosen.size} customer${chosen.size === 1 ? "" : "s"} will be emailed` : undefined}>
          <Button type="button" variant="ghost" touch onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" touch disabled={saving || chosen.size === 0 || tooMany}>{saving ? "Sending…" : "Email statements"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
