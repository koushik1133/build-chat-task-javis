"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState, Loading } from "@/components/ui/feedback";
import { StatusPill } from "@/components/ui/pill";
import { useFormat } from "@/components/i18n/provider";
import { errText, FormDialog, moneyText, post, STATUS, useDay, useLoad, type FormField } from "@/components/property/shared";
import type { TuitionView } from "@/lib/scheduling/tuition";
import { tuitionFormStart } from "@/lib/scheduling/tuition-form.shared";

/** Automatic tuition invoices for one enrolled person: switch on, change, stop, and see what was raised. */
export function TuitionDialog({ enrolmentId, onClose, onSaved }: { enrolmentId: string; onClose: () => void; onSaved: (text: string) => void }) {
  const view = useLoad<TuitionView>(`/api/scheduling/enrolments/${enrolmentId}/billing`);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const { money } = useFormat();
  const day = useDay();

  if (view.error || !view.data) {
    return (
      <Dialog title="Automatic billing" onClose={onClose} size="md">
        {view.error ? <ErrorState message={view.error} onRetry={() => void view.reload()} /> : <Loading label="Loading…" />}
      </Dialog>
    );
  }
  const { enrolment, currency, settings, charges, next } = view.data;
  const on = settings?.on === true;

  async function stop() {
    const ok = await confirmDialog({ title: `Stop billing ${enrolment.name}?`, body: "No new invoices are raised. Invoices already raised stay, and late fees still apply to them.", confirmLabel: "Stop billing", cancelLabel: "Keep on" });
    if (!ok) return;
    setStopping(true);
    setStopError(null);
    try {
      await post(`/api/scheduling/enrolments/${enrolmentId}/billing`, undefined, "DELETE");
      onSaved(`Automatic billing for ${enrolment.name} is off.`);
    } catch (e) {
      setStopError(errText(e, "Could not stop billing"));
      setStopping(false);
    }
  }

  const fields: FormField[] = [
    { key: "amount_minor", label: "Fee each time", type: "money", required: true, initial: settings ? moneyText(settings.amount_minor, currency) : "" },
    { key: "frequency", label: "Bill every", type: "select", options: [{ value: "monthly", label: "Month" }, { value: "weekly", label: "Week" }], initial: settings?.frequency ?? "monthly" },
    { key: "start_date", label: "Start billing from", type: "date", required: true, initial: tuitionFormStart(settings, new Date().toISOString().slice(0, 10)) },
    { key: "bill_day", label: "Day of the month it is due", type: "number", hint: "1 to 28.", initial: String(settings?.bill_day ?? 1), when: (v) => v.frequency === "monthly" },
    { key: "late_fee_kind", label: "Late fee", type: "select", options: [{ value: "none", label: "None" }, { value: "fixed", label: "Fixed amount" }, { value: "percent", label: "Percent of what is owed" }], initial: settings?.late_fee_kind ?? "none" },
    { key: "late_grace_days", label: "Days before a late fee", type: "number", initial: String(settings?.late_grace_days ?? 5), when: (v) => v.late_fee_kind !== "none" },
    { key: "late_fee_minor", label: "Fixed late fee", type: "money", initial: moneyText(settings?.late_fee_minor ?? 0, currency), when: (v) => v.late_fee_kind === "fixed" },
    { key: "late_fee_bp", label: "Late fee (% of what is owed)", type: "percent", initial: String((settings?.late_fee_bp ?? 0) / 100), when: (v) => v.late_fee_kind === "percent" },
    { key: "auto_send", label: "Email each invoice to the customer", type: "checkbox", initial: settings?.auto_send ?? true },
  ];

  const intro = (
    <div className="space-y-2">
      <p>
        {on ? "Automatic billing is on." : "Automatic billing is off."} Each invoice is raised a week before it is due, only for weeks or months that have a class. A part week or month is charged by the day. It stops when the enrolment ends.
      </p>
      {on && next && <p className="text-foreground">Next invoice: {money(next.amount_minor, currency)}, due {day(next.due_date)}.</p>}
      {charges.length > 0 && (
        <ul className="divide-y divide-border text-foreground" aria-label="Invoices raised">
          {charges.slice(0, 6).map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span className="min-w-0 truncate">{c.invoice_number ? `${c.invoice_number} · ` : ""}{c.kind === "late_fee" ? "Late fee" : "Fee"}, due {day(c.due_date)}</span>
              <span className="flex items-center gap-2 tabular-nums">{money(c.amount_minor, c.currency)} <StatusPill status={c.invoice_status ?? c.status} map={STATUS} /></span>
            </li>
          ))}
        </ul>
      )}
      {on && <Button type="button" size="sm" variant="outline" touch disabled={stopping} onClick={() => void stop()}>Stop billing</Button>}
      {stopError && <p role="alert" className="text-destructive">{stopError}</p>}
    </div>
  );

  return (
    <FormDialog
      title={`Automatic billing: ${enrolment.name}`}
      currency={currency}
      saveLabel={on ? "Save" : "Turn on"}
      intro={intro}
      fields={fields}
      onClose={onClose}
      onSave={async (body) => {
        await post(`/api/scheduling/enrolments/${enrolmentId}/billing`, body, "PUT");
        onSaved(`Automatic billing for ${enrolment.name} is on.`);
      }}
    />
  );
}
