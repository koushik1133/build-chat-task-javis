import type { PoLine } from "./purchase-orders";

/**
 * Debit note planning: pure, client-safe. Which units may go back, and at what
 * credit. Prices and tax always come from the purchase order's own lines, never
 * from the client (the client may only lower or restate the credit per unit).
 */

export interface ReturnProgress {
  product_id: string;
  ordered: number;
  received: number;
  returned: number;
  /** received - returned, never negative. */
  returnable: number;
}

/** Sum the lines of earlier debit notes per product. */
export function returnedByProduct(notes: ReadonlyArray<ReadonlyArray<{ product_id?: string | null; qty: number }>>): Map<string, number> {
  const out = new Map<string, number>();
  for (const lines of notes) {
    for (const l of lines) {
      if (!l.product_id) continue;
      const q = Math.trunc(Number(l.qty) || 0);
      if (q > 0) out.set(l.product_id, (out.get(l.product_id) ?? 0) + q);
    }
  }
  return out;
}

export function debitNoteProgress(
  ordered: ReadonlyMap<string, number>,
  received: ReadonlyMap<string, number>,
  priorNoteLines: ReadonlyArray<ReadonlyArray<{ product_id?: string | null; qty: number }>>
): ReturnProgress[] {
  const returned = returnedByProduct(priorNoteLines);
  return [...ordered.entries()].map(([product_id, o]) => {
    const r = received.get(product_id) ?? 0;
    const back = returned.get(product_id) ?? 0;
    return { product_id, ordered: o, received: r, returned: back, returnable: Math.max(r - back, 0) };
  });
}

export interface PlannedLine extends PoLine {
  product_id: string;
}

export type PlanResult = { ok: true; lines: PlannedLine[] } | { ok: false; error: string };

/**
 * Validate the requested lines and price them from the purchase order. The same
 * product listed twice is added up before it is checked against what can still go back.
 */
export function planDebitNoteLines(
  requested: ReadonlyArray<{ product_id: string; qty: number; unit_minor?: number }>,
  poItems: readonly PoLine[],
  progress: readonly ReturnProgress[]
): PlanResult {
  const caps = new Map(progress.map((p) => [p.product_id, p]));
  const asked = new Map<string, number>();
  for (const r of requested) asked.set(r.product_id, (asked.get(r.product_id) ?? 0) + Math.trunc(r.qty));
  for (const [pid, q] of asked) {
    const p = caps.get(pid);
    if (!p) return { ok: false, error: `Product ${pid} is not on this purchase order` };
    if (q <= 0) return { ok: false, error: "Return at least one unit per line" };
    if (q > p.returnable) return { ok: false, error: p.returnable === 0 ? `Nothing of product ${pid} is left to return (received ${p.received}, already returned ${p.returned})` : `Only ${p.returnable} of product ${pid} can still be returned (received ${p.received}, already returned ${p.returned})` };
  }
  const lines: PlannedLine[] = [];
  for (const r of requested) {
    const src = poItems.find((i) => i.product_id === r.product_id);
    if (!src) return { ok: false, error: `Product ${r.product_id} is not on this purchase order` };
    if (r.unit_minor !== undefined && r.unit_minor > src.unit_minor) return { ok: false, error: "The credit per unit cannot be more than the price on the purchase order" };
    lines.push({
      description: src.description,
      qty: Math.trunc(r.qty),
      unit_minor: r.unit_minor ?? src.unit_minor,
      tax_rate_bp: src.tax_rate_bp ?? 0,
      tax_rate_id: src.tax_rate_id ?? null,
      tax_rate_ids: src.tax_rate_ids,
      product_id: r.product_id,
    });
  }
  return { ok: true, lines };
}
