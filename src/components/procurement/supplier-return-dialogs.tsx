"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { api, Banner, Dialog, DialogFooter, Field, Loading } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";

/**
 * Procurement: send goods back to a supplier (debit note) and close a part-received order short.
 * Both talk to /api/purchase-orders/[id]/debit-notes and /close-short.
 */

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

export interface ReturnablePo {
  id: string;
  number: string;
  currency: string;
  supplier_name: string | null;
  items: Array<{ product_id?: string; description: string; unit_minor: number }>;
}

interface Returnable { product_id: string; ordered: number; received: number; returned: number; returnable: number }
interface DebitNote { id: string; number: string; total_minor: number; applied_minor: number; unapplied_minor: number; currency: string; created_at: string; reason: string | null }

export function ReturnGoodsDialog({ po, onClose, onSaved }: { po: ReturnablePo; onClose: () => void; onSaved: (msg: string) => void }) {
  const [rows, setRows] = useState<Returnable[] | null>(null);
  const [notes, setNotes] = useState<DebitNote[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // One key per opening of the dialog: a double click or a retry returns the same debit note instead of a second one.
  const requestKey = useMemo(() => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `rk-${Date.now()}-${Math.random().toString(36).slice(2)}`), []);
  const meta = useMemo(() => {
    const m = new Map<string, { name: string; unit: number }>();
    for (const it of po.items) if (it.product_id && !m.has(it.product_id)) m.set(it.product_id, { name: it.description, unit: it.unit_minor });
    return m;
  }, [po.items]);

  useEffect(() => {
    api<{ debit_notes: DebitNote[]; returnable: Returnable[] }>(`/api/purchase-orders/${po.id}/debit-notes`)
      .then((d) => {
        setRows(d.returnable);
        setNotes(d.debit_notes);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "Could not load the order."));
  }, [po.id]);

  const credit = useMemo(() => Object.entries(qty).reduce((s, [pid, v]) => s + Math.max(0, Math.trunc(Number(v) || 0)) * (meta.get(pid)?.unit ?? 0), 0), [qty, meta]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      const lines = Object.entries(qty)
        .map(([product_id, v]) => ({ product_id, qty: Math.trunc(Number(v) || 0) }))
        .filter((l) => l.qty > 0);
      if (lines.length === 0) throw new Error("Enter how many to send back for at least one line");
      const out = await api<{ debit_note: DebitNote }>(`/api/purchase-orders/${po.id}/debit-notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lines, reason: reason.trim() || null, request_key: requestKey }),
      });
      const dn = out.debit_note;
      onSaved(`${dn.number} created: ${fmtMoney(dn.total_minor, dn.currency)} credit from ${po.supplier_name ?? "the supplier"}. Stock reduced${dn.unapplied_minor > 0 ? `; ${fmtMoney(dn.unapplied_minor, dn.currency)} is credit still held with the supplier` : "; what you owe went down"}.`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not return the goods.");
    } finally {
      setSaving(false);
    }
  };

  const anyReturnable = (rows ?? []).some((r) => r.returnable > 0);
  return (
    <Dialog title={`Return goods on ${po.number}`} description="Send received goods back to the supplier. Stock goes down and a debit note lowers what you owe." onClose={onClose} size="lg">
      <form onSubmit={submit} className="space-y-4">
        {err && <Banner tone="error">{err}</Banner>}
        {!rows ? (
          <Loading label="Loading what can be returned…" />
        ) : rows.length === 0 || !anyReturnable ? (
          <Banner tone="warn">Nothing is left to return on this order. Goods can only be returned after they were received.</Banner>
        ) : (
          <ul className="space-y-2" aria-label="Lines to return">
            {rows.map((r) => (
              <li key={r.product_id} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 rounded-lg border border-border p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{meta.get(r.product_id)?.name ?? r.product_id}</p>
                  <p className="text-xs text-muted-foreground">Received {r.received} · already returned {r.returned} · {r.returnable} can go back{meta.get(r.product_id) ? ` · ${fmtMoney(meta.get(r.product_id)!.unit, po.currency)} each` : ""}</p>
                </div>
                <Field label="Send back" className="w-24">
                  <Input type="number" inputMode="numeric" min={0} max={r.returnable} value={qty[r.product_id] ?? ""} onChange={(e) => setQty((prev) => ({ ...prev, [r.product_id]: e.target.value }))} disabled={r.returnable === 0} />
                </Field>
              </li>
            ))}
          </ul>
        )}
        <Field label="Reason" hint="Shown on the debit note, for example damaged in transit.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={1000} />
        </Field>
        {credit > 0 && <p className="text-sm text-muted-foreground">Credit before tax: <span className="font-medium text-foreground tabular-nums">{fmtMoney(credit, po.currency)}</span>. Tax is added at the rates on the order.</p>}
        {notes.length > 0 && (
          <div>
            <h3 className="text-sm font-medium">Earlier debit notes</h3>
            <ul className="mt-1 space-y-1 text-sm text-muted-foreground" aria-label="Earlier debit notes">
              {notes.map((n) => (
                <li key={n.id} className="flex justify-between gap-2"><span>{n.number}{n.reason ? ` · ${n.reason}` : ""}</span><span className="tabular-nums">{fmtMoney(n.total_minor, n.currency)}</span></li>
              ))}
            </ul>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={saving || !rows || !anyReturnable}>
            {saving && spinner} Return goods and create debit note
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

export function CloseShortDialog({ po, onClose, onSaved }: { po: { id: string; number: string }; onClose: () => void; onSaved: (msg: string) => void }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await api(`/api/purchase-orders/${po.id}/close-short`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ note: note.trim() || null }) });
      onSaved(`${po.number} closed short. Nothing more can be received on it.`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not close the order.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog title={`Close ${po.number} short?`} description="The rest of this order will not arrive. It is marked received and nothing more can be received on it. A bill already entered for the full amount is not changed: edit it or ask the supplier for a credit." onClose={onClose} size="sm">
      <form onSubmit={submit} className="space-y-4">
        {err && <Banner tone="error">{err}</Banner>}
        <Field label="Note" hint="Optional, for example supplier out of stock.">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Keep open</Button>
          <Button type="submit" touch disabled={saving}>{saving && spinner} Close short</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
