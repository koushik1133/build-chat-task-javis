"use client";

import { useState } from "react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { amountText, parseAmount } from "@/lib/sales/types.shared";
import type { DealDTO } from "@/lib/sales/types";
import { ContactPicker, type PickedContact } from "./contact-picker";
import { errorText, type SalesMeta } from "./shared";

/** Create or edit a deal. */
export function DealDialog({ meta, deal, pipelineId, onClose, onSaved }: { meta: SalesMeta; deal: DealDTO | null; pipelineId: string; onClose: () => void; onSaved: (d: DealDTO) => void }) {
  const [title, setTitle] = useState(deal?.title ?? "");
  const [contact, setContact] = useState<PickedContact | null>(deal?.contact_id ? { id: deal.contact_id, full_name: deal.contact_name ?? "Contact" } : null);
  const [pipeline, setPipeline] = useState(deal?.pipeline_id ?? pipelineId);
  const [currency, setCurrency] = useState(deal?.currency ?? meta.currency);
  const [value, setValue] = useState(deal ? amountText(deal.value_minor, deal.currency) : "");
  const [close, setClose] = useState(deal?.expected_close ?? "");
  const [owner, setOwner] = useState(deal ? deal.owner_user_id ?? "" : meta.user_id);
  const [override, setOverride] = useState(deal?.probability_override === null || deal?.probability_override === undefined ? "" : String(deal.probability_override));
  const [nextStep, setNextStep] = useState(deal?.next_step ?? "");
  const [nextAt, setNextAt] = useState(deal?.next_step_at ? deal.next_step_at.slice(0, 10) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const cur = currency.trim().toUpperCase();
    const minor = value.trim() ? parseAmount(value, cur) : 0;
    if (minor === null) {
      setError("Enter a valid amount");
      return;
    }
    setBusy(true);
    setError(null);
    const body = {
      title: title.trim(),
      contact_id: contact?.id ?? null,
      value_minor: minor,
      currency: cur,
      expected_close: close || null,
      owner_user_id: owner || null,
      next_step: nextStep.trim() || null,
      next_step_at: nextAt ? new Date(`${nextAt}T12:00:00`).toISOString() : null,
    };
    try {
      const r = deal
        ? await api<{ deal: DealDTO }>(`/api/sales/deals/${deal.id}`, { method: "PATCH", body: JSON.stringify({ ...body, probability_override: override.trim() ? Math.min(100, Math.max(0, Math.round(Number(override) || 0))) : null, version: deal.version }) })
        : await api<{ deal: DealDTO }>("/api/sales/deals", { method: "POST", body: JSON.stringify({ ...body, pipeline_id: pipeline }) });
      onSaved(r.deal);
    } catch (err) {
      setError(errorText(err, "Could not save the deal"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={deal ? "Edit deal" : "New deal"} onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} /></Field>
        <Field label="Contact"><ContactPicker value={contact} onChange={setContact} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Value"><Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></Field>
          <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} maxLength={3} /></Field>
          <Field label="Expected close"><Input type="date" value={close} onChange={(e) => setClose(e.target.value)} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Owner">
            <Select value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">No owner</option>
              {meta.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.label}</option>)}
            </Select>
          </Field>
          {deal ? (
            <Field label="Chance to win (%)" hint="Blank uses the stage's own number."><Input type="number" min={0} max={100} value={override} onChange={(e) => setOverride(e.target.value)} /></Field>
          ) : (
            <Field label="Pipeline">
              <Select value={pipeline} onChange={(e) => setPipeline(e.target.value)}>
                {meta.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <Field label="Next step"><Input value={nextStep} onChange={(e) => setNextStep(e.target.value)} maxLength={300} /></Field>
          <Field label="By"><Input type="date" value={nextAt} onChange={(e) => setNextAt(e.target.value)} /></Field>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !title.trim()}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
