import { query } from "@/lib/dsql";
import { ledgerHints } from "@/lib/manufacturing/ledger-hooks";
import { returnToStock } from "./stock";

/**
 * Putting goods back after a sold order is cancelled or partly returned.
 *
 * The old code received every order line into the default location. That
 * switched stock tracking on for products that never tracked it, gave kits
 * stock of their own while their components stayed consumed, added goods a
 * return had already put back, and ignored which location they left from.
 *
 * Now the stock ledger is the source of truth: only what was actually taken
 * for the sale (the `consume` movements of its invoice, components for kits)
 * less what has already come back (earlier cancel restocks and received
 * returns of the same order) can be restocked, at the location it left from.
 * Calling it twice therefore restocks nothing the second time.
 */

export interface RestockLine {
  product_id?: string | null;
  qty: number;
}

export type ReturnCondition = "sellable" | "damaged";

export interface RestockInput {
  /** The sale's invoice: its `consume` movements are what left the shelf. */
  invoiceId: string | null | undefined;
  /** The order this sale belonged to (omit for an invoice raised on its own). */
  orderId?: string | null;
  /** What is coming back; omitted = everything that left and has not come back yet. */
  lines?: readonly RestockLine[] | null;
  /** Where the receipts are recorded: a cancelled order, or a received return. */
  ref: { kind: "order" | "return"; id: string };
  /** A damaged return is not sellable stock and is not put back. */
  condition?: ReturnCondition;
  actorId?: string | null;
  note?: string | null;
}

export interface RestockResult {
  restocked: Array<{ product_id: string; location_id: string | null; qty: number }>;
  /** Units not put back because the condition was damaged. */
  held_back: number;
}

interface Net {
  product_id: string;
  location_id: string | null;
  qty: number;
}

/** Pure: consumed minus restocked per (product, location); only positive balances remain, in a stable order. */
export function netConsumed(rows: ReadonlyArray<{ product_id: string; location_id: string | null; kind: string; qty: number | string }>): Net[] {
  const map = new Map<string, Net>();
  for (const r of rows) {
    const q = Number(r.qty) || 0;
    const sign = r.kind === "consume" ? 1 : r.kind === "receive" ? -1 : 0;
    if (!sign || q <= 0) continue;
    const loc = r.location_id ?? null;
    const key = `${r.product_id}|${loc ?? ""}`;
    const cur = map.get(key) ?? { product_id: r.product_id, location_id: loc, qty: 0 };
    cur.qty += sign * q;
    map.set(key, cur);
  }
  return [...map.values()].filter((n) => n.qty > 0).sort((a, b) => (a.product_id === b.product_id ? (a.location_id ?? "").localeCompare(b.location_id ?? "") : a.product_id.localeCompare(b.product_id)));
}

/**
 * Pure: how many units to put back where. Wanted units are taken from the locations the goods left, in order, and
 * never exceed what is outstanding. `wanted` null means all of it.
 */
export function planRestock(net: readonly Net[], wanted: ReadonlyMap<string, number> | null): Net[] {
  const left = wanted ? new Map(wanted) : null;
  const out: Net[] = [];
  for (const n of net) {
    let take = n.qty;
    if (left) {
      const w = left.get(n.product_id) ?? 0;
      take = Math.min(n.qty, w);
      left.set(n.product_id, w - take);
    }
    if (take > 0) out.push({ product_id: n.product_id, location_id: n.location_id, qty: take });
  }
  return out;
}

export async function restockSoldGoods(dataId: string, input: RestockInput): Promise<RestockResult> {
  const result: RestockResult = { restocked: [], held_back: 0 };
  if (!input.invoiceId) return result;

  const returns = await query<{ id: string }>(`SELECT id FROM return_requests WHERE user_id = $1 AND order_id = $2`, [dataId, input.orderId ?? ""]).catch(() => [] as Array<{ id: string }>);
  // A voided invoice puts goods back as a `return` that points at the invoice itself.
  const returnIds = [...returns.map((r) => r.id), input.invoiceId];
  const rows = await query<{ product_id: string; location_id: string | null; kind: string; qty: number | string }>(
    `SELECT product_id, location_id, kind, qty FROM stock_movements
      WHERE user_id = $1 AND (
        (ref_kind = 'invoice' AND ref_id = $2 AND kind = 'consume')
        OR (ref_kind = 'order' AND ref_id = $3 AND kind = 'receive')
        OR (ref_kind = 'return' AND ref_id = ANY($4::text[]) AND kind = 'receive')
      )`,
    [dataId, input.invoiceId, input.orderId ?? "", returnIds]
  );
  const net = netConsumed(rows);
  if (net.length === 0) return result;

  let wanted: Map<string, number> | null = null;
  if (input.lines) {
    // A kit goes back as its components, exactly as it left.
    const expanded = (await ledgerHints(dataId, input.lines.filter((l) => l.product_id && Number(l.qty) > 0).map((l) => ({ qty: Math.ceil(Number(l.qty)), product_id: l.product_id as string })))).items;
    wanted = new Map();
    for (const it of expanded) {
      if (!it.product_id) continue;
      const q = Math.ceil(Number(it.qty) || 0);
      if (q > 0) wanted.set(it.product_id, (wanted.get(it.product_id) ?? 0) + q);
    }
  }
  const plan = planRestock(net, wanted);
  if (input.condition === "damaged") {
    result.held_back = plan.reduce((s, p) => s + p.qty, 0);
    return result;
  }
  for (const p of plan) {
    const ok = await returnToStock(dataId, p.product_id, p.qty, p.location_id, { kind: input.ref.kind, id: input.ref.id, note: input.note ?? null, actorId: input.actorId ?? null });
    if (ok) result.restocked.push({ product_id: p.product_id, location_id: p.location_id, qty: p.qty });
  }
  return result;
}
