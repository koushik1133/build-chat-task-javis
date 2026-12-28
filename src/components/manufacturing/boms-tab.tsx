"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Pill, StatusPill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useFormat } from "@/components/i18n/provider";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { api, fromMinor, minorStep, toMinor } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";
import type { BomCostView, BomDTO } from "@/lib/manufacturing/boms";
import type { BomKind, CostNode } from "@/lib/manufacturing/pure";
import { errText, SideDrawer, useDrawerNotice, useProducts, type Notice, type ProductLite } from "./shared";

interface LineDraft { component_product_id: string; qty: string; scrap_pct: string; optional: boolean }
interface OpDraft { seq: string; name: string; work_center: string; setup_min: string; run_min_per_unit: string; rate: string }
interface Draft { id: string | null; /** Currency its labour rates are shown in; new ones follow the product. */ currency: string | null; product_id: string; kind: BomKind; output_qty: string; yield_pct: string; notes: string; lines: LineDraft[]; ops: OpDraft[] }

const blank = (): Draft => ({ id: null, currency: null, product_id: "", kind: "standard", output_qty: "1", yield_pct: "100", notes: "", lines: [{ component_product_id: "", qty: "1", scrap_pct: "0", optional: false }], ops: [] });
function fromBom(b: BomDTO, currency: string): Draft {
  return {
    id: b.id,
    currency,
    product_id: b.product_id,
    kind: b.kind,
    output_qty: String(b.output_qty),
    yield_pct: String(b.yield_pct),
    notes: b.notes ?? "",
    lines: b.lines.map((l) => ({ component_product_id: l.component_product_id, qty: String(l.qty), scrap_pct: String(l.scrap_pct), optional: l.optional })),
    ops: b.operations.map((o) => ({ seq: String(o.seq), name: o.name, work_center: o.work_center ?? "", setup_min: String(o.setup_min), run_min_per_unit: String(o.run_min_per_unit), rate: fromMinor(o.labour_rate_minor, currency) })),
  };
}

const STATUS_MAP = { draft: "neutral", active: "success", archived: "warning" } as const;

export function BomsTab({ selectedId, onSelect, notify }: { selectedId: string | null; onSelect: (id: string | null) => void; notify: (n: Notice) => void }) {
  const [boms, setBoms] = useState<BomDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const { products, byId } = useProducts();
  const org = useFormat().currency;
  // Read when a bill of materials opens; a later product load must not reset what is being edited.
  const currencyOf = useRef<(id: string) => string>(() => org);
  currencyOf.current = (id) => byId.get(id)?.currency ?? org;
  const load = useCallback(async () => {
    try {
      setBoms((await api<{ boms: BomDTO[] }>(`/api/manufacturing/boms?limit=200${q ? `&q=${encodeURIComponent(q)}` : ""}`)).boms);
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load bills of materials"));
    }
  }, [q]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!selectedId) return;
    api<{ bom: BomDTO }>(`/api/manufacturing/boms/${selectedId}`).then((r) => setDraft(fromBom(r.bom, currencyOf.current(r.bom.product_id)))).catch(() => undefined);
  }, [selectedId]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!boms) return <Loading label="Loading bills of materials…" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchField value={q} onChange={setQ} label="Search bills of materials" placeholder="Product or name" className="w-full sm:w-64" />
        <Button className="ml-auto" touch onClick={() => { onSelect(null); setDraft(blank()); }}>
          <Plus className="h-4 w-4" aria-hidden /> New bill of materials
        </Button>
      </div>
      {boms.length === 0 ? (
        <Empty
          title={q ? "No matches" : "No bills of materials"}
          text={q ? "Try another product or name." : "A bill of materials is the recipe for a product: the parts and steps needed to make it. Choose the Kit type for a bundle sold as its parts."}
          action={q ? <Button variant="outline" touch onClick={() => setQ("")}>Clear search</Button> : <Button data-creates touch onClick={() => setDraft(blank())}>New bill of materials</Button>}
        />
      ) : (
        <TableScroller label="Bills of materials">
          <table className="w-full min-w-[560px] text-sm">
            <thead className={THEAD}><tr><th className={TH}>Name</th><th className={TH}>Product</th><th className={TH}>Type</th><th className={TH}>Status</th><th className={TH}>Components</th></tr></thead>
            <tbody>
              {boms.map((b) => (
                <tr key={b.id} className="border-t border-border">
                  <td className="px-3 py-2"><button type="button" className="font-medium text-primary hover:underline" onClick={() => onSelect(b.id)}>{b.name}</button></td>
                  <td className="px-3 py-2">{b.product_name}</td>
                  <td className="px-3 py-2">{b.kind === "phantom" ? <Pill tone="violet">Kit</Pill> : "Make"}</td>
                  <td className="px-3 py-2"><StatusPill status={b.status} map={STATUS_MAP} /></td>
                  <td className="px-3 py-2 tabular-nums">{b.line_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {draft && <BomEditor draft={draft} setDraft={setDraft} products={products} byId={byId} onClose={() => { setDraft(null); onSelect(null); }} onSaved={(b, msg) => { notify({ tone: "success", text: msg }); void load(); setDraft(fromBom(b, draft.currency ?? currencyOf.current(b.product_id))); onSelect(b.id); }} notify={notify} />}
    </div>
  );
}

function BomEditor({ draft, setDraft, products, byId, onClose, onSaved, notify }: { draft: Draft; setDraft: (d: Draft) => void; products: ProductLite[]; byId: Map<string, ProductLite>; onClose: () => void; onSaved: (b: BomDTO, msg: string) => void; notify: (n: Notice) => void }) {
  const [busy, setBusy] = useState(false);
  const { banner, report } = useDrawerNotice(notify);
  const org = useFormat().currency;
  const currency = draft.currency ?? byId.get(draft.product_id)?.currency ?? org;
  const [bom, setBom] = useState<BomDTO | null>(null);
  const [cost, setCost] = useState<BomCostView | null>(null);
  const loadCost = useCallback(async (id: string) => {
    try {
      const [b, c] = await Promise.all([api<{ bom: BomDTO }>(`/api/manufacturing/boms/${id}`), api<BomCostView>(`/api/manufacturing/boms/${id}/cost`)]);
      setBom(b.bom);
      setCost(c);
    } catch {
      setCost(null);
    }
  }, []);
  useEffect(() => {
    if (draft.id) void loadCost(draft.id);
  }, [draft.id, loadCost]);

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const readOnly = bom?.status === "archived";

  async function save() {
    setBusy(true);
    try {
      const body = {
        name: undefined,
        kind: draft.kind,
        output_qty: Math.max(1, Math.trunc(Number(draft.output_qty) || 1)),
        yield_pct: Math.min(100, Math.max(1, Number(draft.yield_pct) || 100)),
        notes: draft.notes || null,
        lines: draft.lines.filter((l) => l.component_product_id).map((l) => ({ component_product_id: l.component_product_id, qty: Number(l.qty) || 1, scrap_pct: Number(l.scrap_pct) || 0, optional: l.optional })),
        operations: draft.ops.filter((o) => o.name.trim()).map((o, i) => ({ seq: Math.trunc(Number(o.seq)) || (i + 1) * 10, name: o.name.trim(), work_center: o.work_center || null, setup_min: Math.trunc(Number(o.setup_min) || 0), run_min_per_unit: Number(o.run_min_per_unit) || 0, labour_rate_minor: toMinor(o.rate, currency) })),
      };
      const out = draft.id
        ? await api<{ bom: BomDTO }>(`/api/manufacturing/boms/${draft.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : await api<{ bom: BomDTO }>("/api/manufacturing/boms", { method: "POST", body: JSON.stringify({ ...body, product_id: draft.product_id }) });
      const saved = draft.id ? "Bill of materials saved" : "Draft bill of materials created";
      onSaved(out.bom, saved);
      report({ tone: "success", text: saved });
      await loadCost(out.bom.id);
    } catch (e) {
      report({ tone: "error", text: errText(e, "Could not save") });
    } finally {
      setBusy(false);
    }
  }
  async function action(a: "activate" | "archive" | "version") {
    if (!draft.id) return;
    if (a === "archive" && !(await confirmDialog({ title: "Archive this bill of materials?", body: "It can no longer be edited or used for new production orders.", confirmLabel: "Archive", tone: "danger" }))) return;
    setBusy(true);
    try {
      const out = await api<{ bom: BomDTO }>(`/api/manufacturing/boms/${draft.id}/${a}`, { method: "POST", body: "{}" });
      const done = a === "activate" ? "Now the active bill of materials" : a === "archive" ? "Archived" : `Version ${out.bom.version} created`;
      onSaved(out.bom, done);
      report({ tone: "success", text: done });
      await loadCost(out.bom.id);
    } catch (e) {
      report({ tone: "error", text: errText(e, "Action failed") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <SideDrawer title={draft.id ? bom?.name ?? "Bill of materials" : "New bill of materials"} onClose={onClose}>
      <div className="space-y-4 text-sm">
        {banner}
        {bom && <div className="flex flex-wrap gap-2"><StatusPill status={bom.status} map={STATUS_MAP} /><span className="text-muted-foreground">v{bom.version}</span></div>}
        <Field label="Finished product" required>
          <Select value={draft.product_id} disabled={Boolean(draft.id)} onChange={(e) => set({ product_id: e.target.value })}>
            <option value="">Choose…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.sku ? `${p.name} (${p.sku})` : p.name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="Type">
            <Select value={draft.kind} disabled={readOnly} onChange={(e) => set({ kind: e.target.value === "phantom" ? "phantom" : "standard" })}>
              <option value="standard">Make</option>
              <option value="phantom">Kit</option>
            </Select>
          </Field>
          <Field label="Batch output"><Input type="number" min={1} inputMode="numeric" disabled={readOnly} value={draft.output_qty} onChange={(e) => set({ output_qty: e.target.value })} /></Field>
          <Field label="Yield %"><Input type="number" min={1} max={100} step="any" inputMode="decimal" disabled={readOnly} value={draft.yield_pct} onChange={(e) => set({ yield_pct: e.target.value })} /></Field>
        </div>

        <fieldset className="space-y-2" disabled={readOnly}>
          <legend className="font-semibold">Components (per batch)</legend>
          {draft.lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[1fr_4.5rem_4rem_auto] items-end gap-2">
              <Field label="Component">
                <Select value={l.component_product_id} onChange={(e) => set({ lines: draft.lines.map((x, j) => (j === i ? { ...x, component_product_id: e.target.value } : x)) })}>
                  <option value="">Choose…</option>
                  {products.filter((p) => p.id !== draft.product_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
              <Field label="Qty"><Input type="number" min={0} step="any" inputMode="decimal" value={l.qty} onChange={(e) => set({ lines: draft.lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)) })} /></Field>
              <Field label="Scrap %"><Input type="number" min={0} max={100} step="any" inputMode="decimal" value={l.scrap_pct} onChange={(e) => set({ lines: draft.lines.map((x, j) => (j === i ? { ...x, scrap_pct: e.target.value } : x)) })} /></Field>
              <Button variant="ghost" size="icon" touch aria-label="Remove component" onClick={() => set({ lines: draft.lines.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" aria-hidden /></Button>
              <div className="col-span-4 -mt-1"><Checkbox label="Optional" checked={l.optional} onChange={(e) => set({ lines: draft.lines.map((x, j) => (j === i ? { ...x, optional: e.target.checked } : x)) })} /></div>
            </div>
          ))}
          <Button variant="outline" size="sm" touch onClick={() => set({ lines: [...draft.lines, { component_product_id: "", qty: "1", scrap_pct: "0", optional: false }] })}><Plus className="h-4 w-4" aria-hidden /> Component</Button>
        </fieldset>

        {draft.kind === "standard" && (
          <fieldset className="space-y-2" disabled={readOnly}>
            <legend className="font-semibold">Operations</legend>
            {draft.ops.map((o, i) => (
              <div key={i} className="grid grid-cols-2 items-end gap-2 rounded-md border border-border p-2 sm:grid-cols-[3.5rem_1fr_4.5rem_4.5rem_5rem_auto]">
                <Field label="Step"><Input type="number" inputMode="numeric" value={o.seq} onChange={(e) => set({ ops: draft.ops.map((x, j) => (j === i ? { ...x, seq: e.target.value } : x)) })} /></Field>
                <Field label="Name"><Input value={o.name} onChange={(e) => set({ ops: draft.ops.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /></Field>
                <Field label="Setup min"><Input type="number" min={0} inputMode="numeric" value={o.setup_min} onChange={(e) => set({ ops: draft.ops.map((x, j) => (j === i ? { ...x, setup_min: e.target.value } : x)) })} /></Field>
                <Field label="Min / unit"><Input type="number" min={0} step="any" inputMode="decimal" value={o.run_min_per_unit} onChange={(e) => set({ ops: draft.ops.map((x, j) => (j === i ? { ...x, run_min_per_unit: e.target.value } : x)) })} /></Field>
                <Field label="Rate / h"><Input type="number" min={0} step={minorStep(currency)} inputMode="decimal" value={o.rate} onChange={(e) => set({ ops: draft.ops.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)) })} /></Field>
                <Button variant="ghost" size="icon" touch aria-label="Remove operation" onClick={() => set({ ops: draft.ops.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" aria-hidden /></Button>
              </div>
            ))}
            <Button variant="outline" size="sm" touch onClick={() => set({ ops: [...draft.ops, { seq: String((draft.ops.length + 1) * 10), name: "", work_center: "", setup_min: "0", run_min_per_unit: "0", rate: fromMinor(0, currency) }] })}><Plus className="h-4 w-4" aria-hidden /> Operation</Button>
          </fieldset>
        )}
        <Field label="Notes"><Textarea rows={2} disabled={readOnly} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>

        <div className="flex flex-wrap gap-2">
          {!readOnly && <Button touch disabled={busy || !draft.product_id} onClick={() => void save()}>{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Save</Button>}
          {bom && bom.status === "draft" && <Button variant="outline" touch disabled={busy} onClick={() => void action("activate")}>Activate</Button>}
          {bom && bom.status !== "archived" && <Button variant="ghost" touch disabled={busy} onClick={() => void action("archive")}>Archive</Button>}
          {bom && <Button data-creates variant="ghost" touch disabled={busy} onClick={() => void action("version")}>New version</Button>}
        </div>

        {cost && <CostPanel cost={cost} byId={byId} />}
      </div>
    </SideDrawer>
  );
}

function CostPanel({ cost, byId }: { cost: BomCostView; byId: Map<string, ProductLite> }) {
  const r = cost.rollup;
  const name = (id: string) => cost.products[id]?.name ?? byId.get(id)?.name ?? id;
  return (
    <section aria-label="Cost roll-up" className="rounded-md border border-border p-3">
      <h3 className="mb-2 font-semibold">Cost roll-up</h3>
      <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
        <dt className="text-muted-foreground">Material</dt><dd className="tabular-nums">{fmtMoney(r.material_minor, cost.currency)}</dd>
        <dt className="text-muted-foreground">Labour</dt><dd className="tabular-nums">{fmtMoney(r.labour_minor, cost.currency)}</dd>
        <dt className="text-muted-foreground">Overhead ({cost.overhead_pct}%)</dt><dd className="tabular-nums">{fmtMoney(r.overhead_minor, cost.currency)}</dd>
        <dt className="font-medium">Unit cost</dt><dd className="font-medium tabular-nums">{fmtMoney(r.unit_cost_minor, cost.currency)}</dd>
      </dl>
      <p className="mb-2 text-xs text-muted-foreground">Per batch of {r.good_units} good unit(s); components at weighted-average cost, scrap included.</p>
      <ul role="tree" aria-label="Component tree" className="space-y-1 text-xs">
        {r.tree.map((n) => <TreeNode key={n.product_id} node={n} name={name} currency={cost.currency} />)}
      </ul>
      {r.warnings.length > 0 && <p className="mt-2 text-xs text-amber-600">{r.warnings.join(" ")}</p>}
    </section>
  );
}

function TreeNode({ node, name, currency }: { node: CostNode; name: (id: string) => string; currency: string }) {
  return (
    <li role="treeitem" aria-selected={false} aria-expanded={node.children.length > 0 ? true : undefined}>
      <div className="flex items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-secondary/40" style={{ paddingLeft: `${(node.depth - 1) * 16 + 4}px` }}>
        <span className="truncate">{name(node.product_id)} × {Math.round(node.qty_per_parent * 1000) / 1000}{node.source === "make" && <span className="ml-1 text-muted-foreground">(made)</span>}{node.optional && <span className="ml-1 text-muted-foreground">(optional)</span>}</span>
        <span className="shrink-0 tabular-nums">{fmtMoney(Math.round(node.extended_minor), currency)}</span>
      </div>
      {node.children.length > 0 && <ul role="group">{node.children.map((c) => <TreeNode key={c.product_id} node={c} name={name} currency={currency} />)}</ul>}
    </li>
  );
}
