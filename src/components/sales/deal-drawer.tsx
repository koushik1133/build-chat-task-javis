"use client";

import { useCallback, useEffect, useState } from "react";
import { FileText, Pencil, Trash2 } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/pill";
import { ACTIVITY_KINDS, LOST_REASON_LABELS } from "@/lib/sales/types.shared";
import type { ActivityKind, DealDetail } from "@/lib/sales/types";
import { DealDialog } from "./deal-dialog";
import { errorText, memberName, money, type Notice, type SalesMeta } from "./shared";

const KIND_LABEL: Record<ActivityKind, string> = { note: "Note", call: "Call", email: "Email", meeting: "Meeting", todo: "To do" };
export const STATUS_TONES = { open: "info", won: "success", lost: "neutral" } as const;

/** One deal: details, next step, activities, quotes and invoices, stage history. */
export function DealDrawer({ meta, dealId, onClose, onChanged, notify }: { meta: SalesMeta; dealId: string; onClose: () => void; onChanged: () => void; notify: (n: Notice) => void }) {
  const [deal, setDeal] = useState<DealDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState<ActivityKind>("note");
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setDeal((await api<{ deal: DealDetail }>(`/api/sales/deals/${dealId}`)).deal);
    } catch (e) {
      setError(errorText(e, "Could not load the deal"));
    }
  }, [dealId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<void>, fallback: string) {
    setBusy(true);
    setFormError(null);
    try {
      await fn();
    } catch (e) {
      setFormError(errorText(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  const addActivity = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ deal: DealDetail }>(`/api/sales/deals/${dealId}/activities`, { method: "POST", body: JSON.stringify({ kind, title: title.trim(), due_at: due ? new Date(`${due}T12:00:00`).toISOString() : null }) });
      setDeal(r.deal);
      setTitle("");
      setDue("");
    }, "Could not add the activity");
  };
  const toggle = (id: string, done: boolean) => void run(async () => setDeal((await api<{ deal: DealDetail }>(`/api/sales/deals/${dealId}/activities`, { method: "PATCH", body: JSON.stringify({ activity_id: id, done }) })).deal), "Could not update the activity");
  const quote = () =>
    void run(async () => {
      const r = await api<{ quote_id: string; number: string }>(`/api/sales/deals/${dealId}/quote`, { method: "POST", body: JSON.stringify({}) });
      notify({ tone: "success", text: `Draft quote ${r.number} created. Finish and send it from Billing.` });
      await load();
    }, "Could not create the quote");
  async function remove() {
    if (!deal) return;
    if (!(await confirmDialog({ title: `Delete "${deal.title}"?`, body: "The deal leaves the pipeline and the forecast. Its quotes and invoices stay in Billing.", confirmLabel: "Delete", tone: "danger" }))) return;
    void run(async () => {
      await api(`/api/sales/deals/${dealId}`, { method: "DELETE" });
      notify({ tone: "success", text: "Deal deleted." });
      onChanged();
      onClose();
    }, "Could not delete the deal");
  }

  const pipeline = meta.pipelines.find((p) => p.id === deal?.pipeline_id);
  const stageName = (id: string | null) => pipeline?.stages.find((s) => s.id === id)?.name ?? id ?? "";
  const heading = `deal-${dealId}`;
  return (
    <Drawer
      labelledBy={heading}
      onClose={onClose}
      className="sm:max-w-2xl"
      header={
        <div className="min-w-0">
          <h2 id={heading} className="truncate text-lg font-semibold">{deal?.title ?? "Deal"}</h2>
          {deal && <p className="truncate text-sm text-muted-foreground">{deal.stage_name} · {money(deal.value_minor, deal.currency)}</p>}
        </div>
      }
    >
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !deal ? (
        <Loading label="Loading deal…" />
      ) : (
        <div className="space-y-6">
          {formError && <Banner tone="error" onDismiss={() => setFormError(null)}>{formError}</Banner>}
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <Item label="Status"><StatusPill status={deal.status} map={STATUS_TONES} /></Item>
            <Item label="Contact">{deal.contact_name ?? "None"}</Item>
            <Item label="Owner">{memberName(meta, deal.owner_user_id)}</Item>
            <Item label="Expected close">{deal.expected_close ?? "Not set"}</Item>
            <Item label="Chance to win">{deal.probability}%</Item>
            <Item label="Weighted">{money(deal.weighted_minor, deal.currency)}</Item>
            {deal.lost_reason && <Item label="Lost because">{LOST_REASON_LABELS[deal.lost_reason]}</Item>}
            {deal.next_step && <Item label="Next step" wide>{deal.next_step}{deal.next_step_at ? ` (by ${new Date(deal.next_step_at).toLocaleDateString()})` : ""}</Item>}
          </dl>
          {meta.can.edit && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" touch onClick={() => setEditing(true)}><Pencil className="h-4 w-4" aria-hidden /> Edit</Button>
              {meta.can.quote && deal.status === "open" && <Button variant="outline" touch disabled={busy} onClick={quote}><FileText className="h-4 w-4" aria-hidden /> Create quote</Button>}
              <Button variant="outline" touch disabled={busy} onClick={() => void remove()}><Trash2 className="h-4 w-4" aria-hidden /> Delete</Button>
            </div>
          )}

          <section aria-labelledby={`${heading}-act`} className="space-y-2">
            <h3 id={`${heading}-act`} className="font-semibold">Activities</h3>
            {meta.can.edit && (
              <form onSubmit={addActivity} className="grid gap-2 sm:grid-cols-[8rem_1fr_9rem_auto] sm:items-end">
                <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value as ActivityKind)}>{ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
                <Field label="What happened or is next"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
                <Field label="Due"><Input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
                <Button data-creates type="submit" touch disabled={busy || !title.trim()}>Add</Button>
              </form>
            )}
            {deal.activities.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing yet.</p>
            ) : (
              <ul className="divide-y divide-border rounded-md border border-border">
                {deal.activities.map((a) => (
                  <li key={a.id} className="flex items-start justify-between gap-3 p-3 text-sm">
                    <div className="min-w-0">
                      <p className={a.done_at ? "line-through opacity-70" : ""}><span className="font-medium">{KIND_LABEL[a.kind]}:</span> {a.title}</p>
                      <p className="text-xs text-muted-foreground">{memberName(meta, a.actor_id)} · {new Date(a.created_at).toLocaleDateString()}{a.due_at ? ` · due ${new Date(a.due_at).toLocaleDateString()}` : ""}</p>
                    </div>
                    {meta.can.edit && a.kind !== "note" && <Checkbox checked={Boolean(a.done_at)} disabled={busy} onChange={(e) => toggle(a.id, e.target.checked)} label="Done" />}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby={`${heading}-docs`} className="space-y-2">
            <h3 id={`${heading}-docs`} className="font-semibold">Quotes and invoices</h3>
            {deal.links.length === 0 ? (
              <p className="text-sm text-muted-foreground">No quote yet. When the customer accepts one made from this deal, the deal is marked won.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {deal.links.map((l) => (
                  <li key={`${l.kind}-${l.ref_id}`} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{l.kind === "quote" ? "Quote" : "Invoice"} {l.number ?? ""}</span>
                    {l.status && <StatusPill status={l.status} />}
                    {l.total_minor !== null && l.currency && <span className="text-muted-foreground">{money(l.total_minor, l.currency)}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby={`${heading}-hist`} className="space-y-2">
            <h3 id={`${heading}-hist`} className="font-semibold">Stage history</h3>
            <ol className="space-y-1 text-sm">
              {deal.history.map((h) => (
                <li key={h.id}>
                  <span className="text-muted-foreground">{new Date(h.created_at).toLocaleString()}</span>: {h.from_stage ? `${stageName(h.from_stage)} to ${stageName(h.to_stage)}` : `Started in ${stageName(h.to_stage)}`}
                  {h.days_in_stage !== null ? ` after ${h.days_in_stage} days` : ""}{h.note ? ` (${h.note})` : ""}
                </li>
              ))}
            </ol>
          </section>
          {editing && <DealDialog meta={meta} deal={deal} pipelineId={deal.pipeline_id} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void load(); onChanged(); }} />}
        </div>
      )}
    </Drawer>
  );
}

function Item({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "col-span-2 sm:col-span-3" : ""}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}
