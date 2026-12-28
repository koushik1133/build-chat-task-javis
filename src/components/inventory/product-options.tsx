"use client";

import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input } from "@/components/ui/input";
import { Field, fromMinor, minorStep, toMinor } from "@/components/finance/shared";
import { matchCombinations, MAX_OPTIONS, MAX_VARIANTS, optionsProblem, splitValues, variantLabel, type OptionValues, type ProductOption } from "@/lib/inventory/options.shared";

/** The options part of the product editor: the choices (size, colour …) and one line per combination. */

export interface SavedVariant {
  id: string;
  option_values?: OptionValues | null;
  sku: string | null;
  barcode?: string | null;
  unit_price_minor: number;
  cost_minor: number;
  stock_on_hand: number;
  reorder_point: number;
  active: boolean;
}

interface Edit {
  on?: boolean;
  price?: string;
  cost?: string;
  sku?: string;
  barcode?: string;
  stock?: string;
  reorder?: string;
  active?: boolean;
}

interface Draft {
  name: string;
  /** As typed: choices separated by commas. */
  values: string;
}

export function useProductOptions(saved: { options?: ProductOption[] | null; variants?: SavedVariant[] } | null, currency: string) {
  const savedOptions = saved?.options ?? null;
  const [enabled, setEnabled] = useState(Boolean(savedOptions));
  const [drafts, setDrafts] = useState<Draft[]>(() => savedOptions?.map((o) => ({ name: o.name, values: o.values.join(", ") })) ?? [{ name: "Size", values: "" }]);
  const [edits, setEdits] = useState<Record<string, Edit>>({});

  const options = useMemo<ProductOption[]>(() => drafts.map((d) => ({ name: d.name.trim(), values: splitValues(d.values) })).filter((o) => o.name || o.values.length > 0), [drafts]);
  const problem = enabled ? (options.length === 0 ? "Add at least one option, for example Size with S, M, L." : optionsProblem(options)) : null;
  const rows = useMemo(
    () =>
      enabled && !problem
        ? matchCombinations(options, savedOptions, saved?.variants ?? []).map((m) => {
            const v = m.existing;
            const e = edits[m.key] ?? {};
            return {
              ...m,
              label: variantLabel(options, m.values),
              on: e.on ?? m.offered,
              price: e.price ?? (v ? fromMinor(v.unit_price_minor, currency) : ""),
              cost: e.cost ?? (v ? fromMinor(v.cost_minor, currency) : ""),
              sku: e.sku ?? v?.sku ?? "",
              barcode: e.barcode ?? v?.barcode ?? "",
              stock: e.stock ?? "",
              reorder: e.reorder ?? (v ? String(v.reorder_point) : ""),
              active: e.active ?? v?.active ?? true,
            };
          })
        : [],
    [enabled, problem, options, savedOptions, saved?.variants, edits, currency]
  );
  const selected = rows.filter((r) => r.on).length;
  const error = problem ?? (enabled && selected === 0 ? "Keep at least one combination to sell." : selected > MAX_VARIANTS ? `A product can have at most ${MAX_VARIANTS} combinations. Untick or remove some.` : null);

  /** What to add to the save request. `price` and `cost` are the main fields, used where a line is left empty. */
  function payload(price: string, cost: string): Record<string, unknown> {
    if (!enabled) return savedOptions ? { options: [] } : {};
    const whole = (s: string) => Math.max(0, Math.trunc(Number(s) || 0));
    return {
      options,
      variants: rows
        .filter((r) => r.on)
        .map((r) => ({
          ...(r.existing ? { id: r.existing.id } : {}),
          values: r.values,
          sku: r.sku.trim() || null,
          barcode: r.barcode.trim() || null,
          unit_price_minor: toMinor(r.price || price, currency),
          cost_minor: toMinor(r.cost || cost, currency),
          reorder_point: whole(r.reorder),
          active: r.active,
          ...(r.existing ? {} : { stock_on_hand: whole(r.stock) }),
        })),
    };
  }

  return {
    enabled,
    setEnabled,
    drafts,
    setDrafts,
    rows,
    error,
    edit: (key: string, change: Edit) => setEdits((all) => ({ ...all, [key]: { ...all[key], ...change } })),
    payload,
  };
}

export function ProductOptionsFields({ state, currency, price, cost, track }: { state: ReturnType<typeof useProductOptions>; currency: string; price: string; cost: string; track: boolean }) {
  const { enabled, setEnabled, drafts, setDrafts, rows, error, edit } = state;
  const change = (i: number, patch: Partial<Draft>) => setDrafts((d) => d.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  // A barcode scanner ends with Enter: keep it from saving the form half-filled.
  const holdEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") e.preventDefault();
  };
  return (
    <fieldset className="rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-medium">Options</legend>
      <Checkbox checked={enabled} onChange={(e) => setEnabled(e.target.checked)} label="This comes in options, such as size or colour" />
      {enabled && (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-muted-foreground">Each combination has its own price, barcode and stock.{track ? "" : " To count stock, tick Track stock below."}</p>
          {drafts.map((d, i) => (
            <div key={i} className="grid grid-cols-[1fr_auto] items-end gap-2 sm:grid-cols-[10rem_1fr_auto]">
              <Field label="Option">
                <Input maxLength={30} value={d.name} onChange={(e) => change(i, { name: e.target.value })} onKeyDown={holdEnter} placeholder="Size" autoComplete="off" />
              </Field>
              {/* On a phone the choices go underneath, so the bin stays beside the option it removes. */}
              <Field label="Choices, separated by commas" className="order-last col-span-2 sm:order-none sm:col-span-1">
                <Input value={d.values} onChange={(e) => change(i, { values: e.target.value })} onKeyDown={holdEnter} placeholder={i === 0 ? "S, M, L" : "Red, Blue"} autoComplete="off" />
              </Field>
              {drafts.length > 1 && (
                <Button type="button" variant="ghost" size="icon" touch aria-label={`Remove option ${d.name || i + 1}`} onClick={() => setDrafts((all) => all.filter((_, k) => k !== i))}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              )}
            </div>
          ))}
          {drafts.length < MAX_OPTIONS && (
            <Button type="button" variant="outline" size="sm" touch onClick={() => setDrafts((all) => [...all, { name: all.length === 1 ? "Colour" : "", values: "" }])}>
              <Plus className="h-4 w-4" aria-hidden /> Add another option
            </Button>
          )}
          {error && <p role="status" className="text-sm text-muted-foreground">{error}</p>}
          {rows.length > 0 && (
            <ul className="space-y-2 sm:max-h-[24rem] sm:overflow-y-auto sm:rounded-md sm:border sm:border-border sm:bg-secondary/30 sm:p-2" aria-label="Combinations">
              {rows.map((r) => (
                <li key={r.key} className="rounded-md border border-border bg-card p-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Checkbox checked={r.on} onChange={(e) => edit(r.key, { on: e.target.checked })} label={<span className="font-medium">{r.label}</span>} />
                    {r.existing && track && <span className="text-xs text-muted-foreground">{r.existing.stock_on_hand} on hand</span>}
                  </div>
                  {r.on && (
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      <Field label="Price">
                        <Input type="number" inputMode="decimal" min={0} step={minorStep(currency)} value={r.price} placeholder={price} aria-label={`Price of ${r.label}`} onChange={(e) => edit(r.key, { price: e.target.value })} />
                      </Field>
                      <Field label="Cost">
                        <Input type="number" inputMode="decimal" min={0} step={minorStep(currency)} value={r.cost} placeholder={cost} aria-label={`Cost of ${r.label}`} onChange={(e) => edit(r.key, { cost: e.target.value })} />
                      </Field>
                      <Field label="SKU">
                        <Input maxLength={64} value={r.sku} aria-label={`SKU of ${r.label}`} onChange={(e) => edit(r.key, { sku: e.target.value })} onKeyDown={holdEnter} spellCheck={false} autoComplete="off" />
                      </Field>
                      <Field label="Barcode">
                        <Input maxLength={100} value={r.barcode} aria-label={`Barcode of ${r.label}`} onChange={(e) => edit(r.key, { barcode: e.target.value })} onKeyDown={holdEnter} spellCheck={false} autoComplete="off" />
                      </Field>
                      {track && !r.existing && (
                        <Field label="Opening stock">
                          <Input type="number" inputMode="numeric" min={0} step={1} value={r.stock} placeholder="0" aria-label={`Opening stock of ${r.label}`} onChange={(e) => edit(r.key, { stock: e.target.value })} />
                        </Field>
                      )}
                      {track && (
                        <Field label="Reorder at">
                          <Input type="number" inputMode="numeric" min={0} step={1} value={r.reorder} placeholder="0" aria-label={`Reorder point of ${r.label}`} onChange={(e) => edit(r.key, { reorder: e.target.value })} />
                        </Field>
                      )}
                      {r.existing && (
                        <div className="flex items-end pb-2">
                          <Checkbox checked={r.active} onChange={(e) => edit(r.key, { active: e.target.checked })} label="On sale" />
                        </div>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </fieldset>
  );
}
