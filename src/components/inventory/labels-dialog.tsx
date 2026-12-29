"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, Printer } from "lucide-react";
import { useCanEdit } from "@/components/billing/use-can-edit";
import { api, Banner, Dialog, DialogFooter, Empty, Field, Loading } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { isAbortError, useAbortable, useDebouncedValue } from "@/components/ui/hooks";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { SearchField } from "@/components/ui/search-field";
import { barcodeProblem } from "@/lib/barcode/encode";
import { LABEL_LAYOUT_NAMES, LABEL_LAYOUTS, LABEL_MAX, labelCode, stockCopies, type LabelLayout } from "@/lib/inventory/labels.shared";
import { fmtMoney } from "@/lib/money/format";

export interface LabelProduct {
  id: string; name: string; sku: string | null; barcode?: string | null; kind: string; unit_price_minor: number; currency: string;
  track_stock: boolean; stock_on_hand: number; active: boolean; options?: unknown[] | null; variants?: LabelProduct[];
}

/** What can carry a label: goods that are on sale. A product with options gives its options, which is what the till sells. */
export function labelChoices(products: readonly LabelProduct[]): LabelProduct[] {
  return products.filter((p) => p.active && p.kind !== "service").flatMap((p) => (p.options ? (p.variants ?? []).filter((v) => v.active) : [p]));
}

type Picks = Record<string, { product: LabelProduct; qty: number }>;
export const labelTotal = (picks: Picks): number => Object.values(picks).reduce((n, p) => n + p.qty, 0);

export function LabelRow({ p, qty, canEdit, busy, onQty, onCode }: { p: LabelProduct; qty: number; canEdit: boolean; busy: boolean; onQty: (n: number) => void; onCode: () => void }) {
  const code = labelCode(p);
  const problem = code ? barcodeProblem(code) : null;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0 flex-1">
        <bdi className="block truncate text-sm font-medium">{p.name}</bdi>
        <p className="text-xs text-muted-foreground">
          {code || "No barcode or SKU"} · {fmtMoney(p.unit_price_minor, p.currency)}
          {p.track_stock ? ` · ${p.stock_on_hand} in stock` : ""}
        </p>
        {problem && <p className="text-xs text-destructive">This product {problem}.</p>}
      </div>
      {!code ? (
        canEdit ? (
          <Button type="button" size="sm" touch variant="outline" disabled={busy} onClick={onCode} aria-label={`Create a code for ${p.name}`}>
            Create a code
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">Needs a code first</span>
        )
      ) : (
        !problem && (
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            max={LABEL_MAX}
            step={1}
            className="w-20 text-end"
            aria-label={`Labels for ${p.name}`}
            value={qty || ""}
            placeholder="0"
            onChange={(e) => onQty(Math.min(LABEL_MAX, Math.max(0, Math.floor(Number(e.target.value)) || 0)))}
          />
        )
      )}
    </li>
  );
}

export function LabelsDialog({ onClose, onCoded }: { onClose: () => void; onCoded: () => void }) {
  const canEdit = useCanEdit("billing");
  const [q, setQ] = useState("");
  const search = useDebouncedValue(q.trim(), 250);
  const [found, setFound] = useState<LabelProduct[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [picks, setPicks] = useState<Picks>({});
  const [layout, setLayout] = useState<LabelLayout>("a4-65");
  const [show, setShow] = useState({ name: true, price: true, sku: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const nextSignal = useAbortable();

  useEffect(() => {
    const signal = nextSignal();
    api<{ products: LabelProduct[]; next_cursor: string | null }>(`/api/products?grouped=1&order=created&limit=50${search ? `&q=${encodeURIComponent(search)}` : ""}`, { signal })
      .then((r) => {
        setFound(labelChoices(r.products));
        setMore(Boolean(r.next_cursor));
        setLoading(false);
      })
      .catch((e) => {
        if (isAbortError(e)) return;
        setError(e instanceof Error ? e.message : "Could not load products.");
        setLoading(false);
      });
  }, [search, nextSignal]);
  useEffect(() => () => void (file && URL.revokeObjectURL(file)), [file]);

  // What was chosen stays in the list while searching for something else.
  const rows = useMemo(() => {
    const here = new Set(found.map((p) => p.id));
    return [...Object.values(picks).filter((x) => x.qty > 0 && !here.has(x.product.id)).map((x) => x.product), ...found];
  }, [found, picks]);
  const total = labelTotal(picks);

  const setQty = (product: LabelProduct, qty: number) => {
    setFile(null);
    setPicks((prev) => ({ ...prev, [product.id]: { product, qty } }));
  };
  const setListed = (count: (p: LabelProduct) => number) => {
    setFile(null);
    setPicks((prev) => {
      const next = { ...prev };
      for (const p of rows) if (labelCode(p) && !barcodeProblem(labelCode(p))) next[p.id] = { product: p, qty: count(p) };
      return next;
    });
  };

  const createCode = async (p: LabelProduct) => {
    setBusy(true);
    setError(null);
    try {
      const { barcode } = await api<{ barcode: string }>("/api/inventory/labels/codes", { method: "POST", body: JSON.stringify({ product_id: p.id }) });
      setFound((list) => list.map((x) => (x.id === p.id ? { ...x, barcode } : x)));
      setQty({ ...p, barcode }, 1);
      onCoded();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create a code.");
    } finally {
      setBusy(false);
    }
  };

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const items = Object.values(picks).filter((x) => x.qty > 0).map((x) => ({ id: x.product.id, qty: x.qty }));
      const res = await fetch("/api/inventory/labels", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ layout, show, items }) });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { detail?: unknown } | null;
        throw new Error(typeof data?.detail === "string" ? data.detail : "Could not make the labels. Try again.");
      }
      setFile(URL.createObjectURL(await res.blob()));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not make the labels. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Print labels" onClose={onClose}>
      <div>
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        <Field label="Label size">
          <Select value={layout} onChange={(e) => { setFile(null); setLayout(e.target.value as LabelLayout); }}>
            {LABEL_LAYOUTS.map((l) => (
              <option key={l} value={l}>{LABEL_LAYOUT_NAMES[l]}</option>
            ))}
          </Select>
        </Field>
        <fieldset className="mt-3">
          <legend className="mb-1 text-xs font-medium">Show on each label</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {([["name", "Name"], ["price", "Price"], ["sku", "SKU"]] as const).map(([k, label]) => (
              <Checkbox key={k} checked={show[k]} onChange={(e) => { setFile(null); setShow((s) => ({ ...s, [k]: e.target.checked })); }} label={label} />
            ))}
          </div>
          {show.price && <p className="mt-1 text-xs text-muted-foreground">The price is the one saved on the product. If your prices do not include tax, the label will not either.</p>}
        </fieldset>
        <SearchField value={q} onChange={setQ} label="Search products to label" placeholder="Search products" className="mt-4" />
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" touch onClick={() => setListed(() => 1)}>Print one of each</Button>
          <Button type="button" size="sm" variant="outline" touch onClick={() => setListed(stockCopies)}>Print one per item in stock</Button>
          {total > 0 && <Button type="button" size="sm" variant="ghost" touch onClick={() => { setFile(null); setPicks({}); }}>Clear</Button>}
        </div>
        {loading && rows.length === 0 ? (
          <Loading label="Loading products…" />
        ) : rows.length === 0 ? (
          <Empty title="No products to label" text="Labels are for goods that are on sale. Try a different search." />
        ) : (
          <ul className="mt-2 max-h-72 divide-y divide-border overflow-y-auto pe-1" aria-label="Products">
            {rows.map((p) => (
              <LabelRow key={p.id} p={p} qty={picks[p.id]?.qty ?? 0} canEdit={canEdit} busy={busy} onQty={(n) => setQty(p, n)} onCode={() => void createCode(p)} />
            ))}
          </ul>
        )}
        {more && <p className="mt-1 text-xs text-muted-foreground">Showing the first 50 products. Search to find others.</p>}
        <p className="mt-3 text-sm" role="status">
          {total > LABEL_MAX ? <span className="text-destructive">{total} labels chosen. You can print at most {LABEL_MAX} at a time.</span> : file ? "Your labels are ready. Print them at 100% size, not “fit to page”." : `${total} label${total === 1 ? "" : "s"} chosen.`}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Close</Button>
          {file ? (
            <Button asChild touch>
              <a href={file} target="_blank" rel="noopener"><Printer className="h-4 w-4" aria-hidden /> Open labels to print</a>
            </Button>
          ) : (
            <Button type="button" touch disabled={busy || total === 0 || total > LABEL_MAX} onClick={() => void make()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Printer className="h-4 w-4" aria-hidden />} Print labels
            </Button>
          )}
        </DialogFooter>
      </div>
    </Dialog>
  );
}
