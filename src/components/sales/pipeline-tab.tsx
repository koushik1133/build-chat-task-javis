"use client";

import { useCallback, useEffect, useState } from "react";
import { Handshake, LayoutGrid, Plus, Settings2, Table2 } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { useDebouncedValue } from "@/components/ui/hooks";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { LoadMore } from "@/components/ui/load-more";
import { StatusPill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { LOST_REASONS, LOST_REASON_LABELS, STAGE_KINDS } from "@/lib/sales/types.shared";
import type { DealDTO, LostReason, PipelineDTO, Stage } from "@/lib/sales/types";
import { cn } from "@/lib/utils";
import { DealDialog } from "./deal-dialog";
import { DealDrawer, STATUS_TONES } from "./deal-drawer";
import { errorText, memberName, money, totalsText, type Notice, type SalesMeta } from "./shared";

/** Deals as a board (drag or pick a stage) or as a table. */
export function PipelineTab({ meta, notify, reload }: { meta: SalesMeta; notify: (n: Notice) => void; reload: () => Promise<void> }) {
  const [pipelineId, setPipelineId] = useState(meta.pipelines.find((p) => p.is_default)?.id ?? meta.pipelines[0]?.id ?? "");
  const [view, setView] = useState<"board" | "table">("board");
  const [owner, setOwner] = useState("");
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 250);
  const [deals, setDeals] = useState<DealDTO[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [losing, setLosing] = useState<{ deal: DealDTO; stage: Stage } | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const pipeline = meta.pipelines.find((p) => p.id === pipelineId) ?? meta.pipelines[0];

  const url = useCallback(
    (next: string | null) => {
      const p = new URLSearchParams({ view, pipeline_id: pipeline?.id ?? "" });
      if (owner) p.set("owner", owner);
      if (dq.trim()) p.set("q", dq.trim());
      if (next) p.set("cursor", next);
      return `/api/sales/deals?${p.toString()}`;
    },
    [view, pipeline?.id, owner, dq]
  );
  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ deals: DealDTO[]; next_cursor: string | null }>(url(null));
      setDeals(r.deals);
      setCursor(r.next_cursor);
    } catch (e) {
      setError(errorText(e, "Could not load deals"));
    }
  }, [url]);
  useEffect(() => {
    void load();
  }, [load]);

  async function loadMore() {
    if (!cursor) return;
    setMore(true);
    try {
      const r = await api<{ deals: DealDTO[]; next_cursor: string | null }>(url(cursor));
      setDeals((d) => [...(d ?? []), ...r.deals]);
      setCursor(r.next_cursor);
    } catch (e) {
      notify({ tone: "error", text: errorText(e, "Could not load more deals") });
    } finally {
      setMore(false);
    }
  }

  async function move(deal: DealDTO, stage: Stage, lost?: { reason: LostReason; note: string }) {
    if (stage.id === deal.stage_id) return;
    if (stage.kind === "lost" && !lost) {
      setLosing({ deal, stage });
      return;
    }
    try {
      const r = await api<{ deal: DealDTO }>(`/api/sales/deals/${deal.id}/move`, { method: "POST", body: JSON.stringify({ stage_id: stage.id, lost_reason: lost?.reason ?? null, note: lost?.note.trim() || null, version: deal.version }) });
      setDeals((d) => (d ?? []).map((x) => (x.id === deal.id ? r.deal : x)));
      setLosing(null);
    } catch (e) {
      notify({ tone: "error", text: errorText(e, "Could not move the deal") });
      void load();
    }
  }

  if (!pipeline) return <Empty icon={<Handshake className="h-5 w-5" aria-hidden />} title="No pipeline yet" text="Create a pipeline to start tracking deals." />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        {meta.pipelines.length > 1 && (
          <Field label="Pipeline" className="min-w-[10rem]"><Select value={pipeline.id} onChange={(e) => setPipelineId(e.target.value)}>{meta.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        )}
        <Field label="Owner" className="min-w-[10rem]">
          <Select value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Everyone</option>
            {meta.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.label}</option>)}
          </Select>
        </Field>
        <SearchField value={q} onChange={setQ} label="Search deals" placeholder="Search deals" className="min-w-[12rem] flex-1" />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" touch aria-pressed={view === "board"} onClick={() => setView("board")}><LayoutGrid className="h-4 w-4" aria-hidden /> Board</Button>
          <Button variant="outline" touch aria-pressed={view === "table"} onClick={() => setView("table")}><Table2 className="h-4 w-4" aria-hidden /> Table</Button>
          {meta.can.edit && <Button variant="outline" touch onClick={() => setSettings(true)}><Settings2 className="h-4 w-4" aria-hidden /> Stages</Button>}
          {meta.can.edit && <Button touch onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden /> New deal</Button>}
        </div>
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !deals ? (
        <Loading label="Loading deals…" />
      ) : view === "board" ? (
        <>
          {cursor && <Banner tone="info">Showing the newest 500 deals. Use the table or a filter to see the rest.</Banner>}
          <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0" role="region" aria-label={`${pipeline.name} board`} tabIndex={0}>
            <div className="flex min-w-max gap-3">
              {pipeline.stages.map((s) => {
                const mine = deals.filter((d) => d.stage_id === s.id);
                const totals: Record<string, number> = {};
                for (const d of mine) totals[d.currency] = (totals[d.currency] ?? 0) + d.value_minor;
                return (
                  <section
                    key={s.id}
                    aria-label={s.name}
                    className={cn("flex w-72 shrink-0 flex-col rounded-lg border border-border bg-secondary/20", dragOver === s.id && "ring-2 ring-ring")}
                    onDragOver={(e) => {
                      if (!meta.can.edit) return;
                      e.preventDefault();
                      setDragOver(s.id);
                    }}
                    onDragLeave={() => setDragOver((v) => (v === s.id ? null : v))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOver(null);
                      const deal = deals.find((d) => d.id === e.dataTransfer.getData("text/plain"));
                      if (deal && meta.can.edit) void move(deal, s);
                    }}
                  >
                    <header className="border-b border-border p-3">
                      <h3 className="flex items-center justify-between gap-2 text-sm font-semibold"><span className="truncate">{s.name}</span><span className="text-xs font-normal text-muted-foreground">{mine.length}</span></h3>
                      <p className="text-xs text-muted-foreground">{totalsText(totals)} · {s.kind === "open" ? `${s.probability}%` : "last 30 days"}</p>
                    </header>
                    <ul className="flex min-h-16 flex-1 flex-col gap-2 p-2">
                      {mine.map((d) => (
                        <li key={d.id} draggable={meta.can.edit} onDragStart={(e) => e.dataTransfer.setData("text/plain", d.id)} className="rounded-md border border-border bg-card p-3 text-sm">
                          <button type="button" className="block w-full text-start font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpen(d.id)}>{d.title}</button>
                          <p className="text-muted-foreground">{money(d.value_minor, d.currency)}{d.contact_name ? ` · ${d.contact_name}` : ""}</p>
                          <p className="text-xs text-muted-foreground">{memberName(meta, d.owner_user_id)}{d.expected_close ? ` · closes ${d.expected_close}` : ""}</p>
                          {d.next_step && <p className="mt-1 text-xs">Next: {d.next_step}</p>}
                          {meta.can.edit && (
                            <Select aria-label={`Move ${d.title} to`} value={d.stage_id} onChange={(e) => { const to = pipeline.stages.find((x) => x.id === e.target.value); if (to) void move(d, to); }} className="mt-2 text-xs">
                              {pipeline.stages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                            </Select>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          </div>
        </>
      ) : deals.length === 0 ? (
        <Empty icon={<Handshake className="h-5 w-5" aria-hidden />} title="No deals here" text="Create one, or let a form create them for you." />
      ) : (
        <>
          <TableScroller label="Deals">
            <table className="w-full text-sm">
              <thead className={THEAD}><tr><th className={TH}>Deal</th><th className={TH}>Contact</th><th className={TH}>Stage</th><th className={TH}>Status</th><th className={cn(TH, "text-end")}>Value</th><th className={cn(TH, "text-end")}>Weighted</th><th className={TH}>Close</th><th className={TH}>Owner</th></tr></thead>
              <tbody className="divide-y divide-border">
                {deals.map((d) => (
                  <tr key={d.id}>
                    <td className="px-3 py-2"><button type="button" className="min-h-11 text-start font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setOpen(d.id)}>{d.title}</button></td>
                    <td className="px-3 py-2">{d.contact_name ?? ""}</td>
                    <td className="px-3 py-2">{d.stage_name}</td>
                    <td className="px-3 py-2"><StatusPill status={d.status} map={STATUS_TONES} /></td>
                    <td className="px-3 py-2 text-end tabular-nums">{money(d.value_minor, d.currency)}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{money(d.weighted_minor, d.currency)}</td>
                    <td className="px-3 py-2">{d.expected_close ?? ""}</td>
                    <td className="px-3 py-2">{memberName(meta, d.owner_user_id)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
          <LoadMore hasMore={Boolean(cursor)} loading={more} count={deals.length} onMore={loadMore} noun="deals" />
        </>
      )}
      {creating && <DealDialog meta={meta} deal={null} pipelineId={pipeline.id} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); notify({ tone: "success", text: "Deal created." }); void load(); }} />}
      {open && <DealDrawer meta={meta} dealId={open} onClose={() => setOpen(null)} onChanged={() => void load()} notify={notify} />}
      {losing && <LostDialog deal={losing.deal} onClose={() => setLosing(null)} onConfirm={(reason, note) => void move(losing.deal, losing.stage, { reason, note })} />}
      {settings && <StagesDialog meta={meta} pipeline={pipeline} onClose={() => setSettings(false)} onSaved={async (text) => { setSettings(false); notify({ tone: "success", text }); await reload(); void load(); }} />}
    </div>
  );
}

function LostDialog({ deal, onClose, onConfirm }: { deal: DealDTO; onClose: () => void; onConfirm: (reason: LostReason, note: string) => void }) {
  const [reason, setReason] = useState<LostReason>("no_response");
  const [note, setNote] = useState("");
  return (
    <Dialog title={`Mark "${deal.title}" as lost`} onClose={onClose} size="sm">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); onConfirm(reason, note); }}>
        <Field label="Why was it lost?" required><Select value={reason} onChange={(e) => setReason(e.target.value as LostReason)}>{LOST_REASONS.map((r) => <option key={r} value={r}>{LOST_REASON_LABELS[r]}</option>)}</Select></Field>
        <Field label="Note"><Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={1000} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch>Mark as lost</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function StagesDialog({ meta, pipeline, onClose, onSaved }: { meta: SalesMeta; pipeline: PipelineDTO; onClose: () => void; onSaved: (text: string) => Promise<void> }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(pipeline.name);
  const [stages, setStages] = useState<Stage[]>(pipeline.stages);
  const [makeDefault, setMakeDefault] = useState(pipeline.is_default);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = (i: number, p: Partial<Stage>) => setStages((s) => s.map((x, n) => (n === i ? { ...x, ...p } : x)));
  const swap = (i: number, j: number) => setStages((s) => { const n = [...s]; [n[i], n[j]] = [n[j], n[i]]; return n; });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), stages: stages.map((s) => ({ ...s, name: s.name.trim() })) };
      if (creating) await api("/api/sales/pipelines", { method: "POST", body: JSON.stringify({ ...body, is_default: makeDefault }) });
      else await api(`/api/sales/pipelines/${pipeline.id}`, { method: "PATCH", body: JSON.stringify({ ...body, ...(makeDefault && !pipeline.is_default ? { is_default: true } : {}) }) });
      await onSaved(creating ? "Pipeline created." : "Pipeline saved.");
    } catch (err) {
      setError(errorText(err, "Could not save the pipeline"));
    } finally {
      setBusy(false);
    }
  }
  async function archive() {
    if (!(await confirmDialog({ title: `Archive "${pipeline.name}"?`, body: "Its closed deals stay in reports.", confirmLabel: "Archive", tone: "danger" }))) return;
    try {
      await api(`/api/sales/pipelines/${pipeline.id}`, { method: "DELETE" });
      await onSaved("Pipeline archived.");
    } catch (err) {
      setError(errorText(err, "Could not archive the pipeline"));
    }
  }

  return (
    <Dialog title={creating ? "New pipeline" : "Pipeline and stages"} description="Chance to win is used for the weighted forecast." onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></Field>
        <ol className="space-y-2">
          {stages.map((s, i) => (
            <li key={s.id} className="grid grid-cols-2 gap-2 rounded-md border border-border p-2 sm:grid-cols-[1fr_6rem_7rem_auto] sm:items-end">
              <Field label="Stage" className="col-span-2 sm:col-span-1"><Input value={s.name} onChange={(e) => patch(i, { name: e.target.value })} required maxLength={60} /></Field>
              <Field label="Chance %"><Input type="number" min={0} max={100} value={s.kind === "won" ? 100 : s.kind === "lost" ? 0 : s.probability} disabled={s.kind !== "open"} onChange={(e) => patch(i, { probability: Math.min(100, Math.max(0, Math.round(Number(e.target.value) || 0))) })} /></Field>
              <Field label="Kind"><Select value={s.kind} onChange={(e) => patch(i, { kind: e.target.value as Stage["kind"] })}>{STAGE_KINDS.map((k) => <option key={k} value={k}>{k === "open" ? "Open" : k === "won" ? "Won" : "Lost"}</option>)}</Select></Field>
              <div className="col-span-2 flex flex-wrap gap-1 sm:col-span-1">
                <Button type="button" variant="outline" size="sm" touch disabled={i === 0} onClick={() => swap(i, i - 1)}>Up</Button>
                <Button type="button" variant="outline" size="sm" touch disabled={i === stages.length - 1} onClick={() => swap(i, i + 1)}>Down</Button>
                <Button type="button" variant="outline" size="sm" touch disabled={stages.length <= 3} onClick={() => setStages((x) => x.filter((_, n) => n !== i))}>Remove</Button>
              </div>
            </li>
          ))}
        </ol>
        <Button type="button" variant="outline" touch disabled={stages.length >= 20} onClick={() => setStages((x) => [...x, { id: `s_${Math.random().toString(36).slice(2, 10)}`, name: "New stage", probability: 50, kind: "open" }])}>Add stage</Button>
        <div><Checkbox checked={makeDefault} disabled={!creating && pipeline.is_default} onChange={(e) => setMakeDefault(e.target.checked)} label="Use as the default pipeline" /></div>
        <DialogFooter
          start={
            !creating && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" touch disabled={meta.pipelines.length >= 20} onClick={() => { setCreating(true); setName(""); setMakeDefault(false); }}>New pipeline</Button>
                {!pipeline.is_default && <Button type="button" variant="outline" touch onClick={() => void archive()}>Archive</Button>}
              </div>
            )
          }
        >
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
