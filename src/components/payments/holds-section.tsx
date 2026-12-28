"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Pill } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { HoldDTO } from "@/lib/payments/holds";

type Notice = { tone: "success" | "info" | "error"; text: string };

/** Money that came in twice, waiting for a decision. Renders nothing when there is none. */
export function HoldsSection({ onNotice, onChanged }: { onNotice: (n: Notice) => void; onChanged?: () => void }) {
  const [rows, setRows] = useState<HoldDTO[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ holds: HoldDTO[] }>("/api/payments/holds").catch(() => null);
    if (r) setRows(r.holds);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function resolve(h: HoldDTO, action: "refund" | "credit") {
    const amount = fmtMinorMoney(h.amount_minor, h.currency);
    const ok = await confirmDialog(
      action === "refund"
        ? { title: `Refund ${amount}?`, body: "The extra payment goes back to the customer the way it was paid.", confirmLabel: "Refund", tone: "danger" }
        : { title: `Keep ${amount} as a deposit?`, body: "It stays the customer's money: you can use it on another invoice or refund it later.", confirmLabel: "Keep as deposit" }
    );
    if (!ok) return;
    setBusy(h.id);
    try {
      await api(`/api/payments/holds/${h.id}`, { method: "POST", body: JSON.stringify({ action }) });
      onNotice({ tone: "success", text: action === "refund" ? `${amount} refunded.` : `${amount} kept as a deposit.` });
      onChanged?.();
    } catch (e) {
      onNotice({ tone: "error", text: e instanceof Error ? e.message : "That did not work." });
    } finally {
      setBusy(null);
      await load();
    }
  }

  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="holds-h">
      <h2 id="holds-h" className="mb-2 text-sm font-semibold">Paid twice</h2>
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {rows.map((h) => (
          <li key={h.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between" aria-busy={busy === h.id || undefined}>
            <div className="min-w-0 text-sm">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums">{fmtMinorMoney(h.amount_minor, h.currency)}</span>
                <Pill tone={h.status === "held" ? "warning" : "info"}>{h.status === "held" ? "Needs a decision" : h.status === "checking" ? "Being checked" : "In progress"}</Pill>
              </p>
              <p className="text-muted-foreground">
                {h.contact_name ?? "Customer"}{h.invoice_number ? ` · invoice ${h.invoice_number}` : ""} · {fmtDate(h.created_at)}
                {h.status === "checking" && " · the customer paid by link while a card charge has no outcome yet"}
              </p>
            </div>
            {h.status === "held" && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void resolve(h, "refund")}>{busy === h.id && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Refund</Button>
                {h.can_credit && <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void resolve(h, "credit")}>Keep as deposit</Button>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
