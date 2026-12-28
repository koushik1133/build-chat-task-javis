import { queryOne } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { listProductionOrders } from "@/lib/manufacturing/production";
import type { PlaybookDef } from "./types";

/**
 * An open production order (draft / released / in progress) whose required
 * components are short at its location. Entity id = the production order id.
 * The agent explains the shortage and drafts the purchase orders to cover it
 * (approval-gated), preferring stock transfers when another location has it.
 */
export const productionShortage: PlaybookDef = {
  id: "production-shortage",
  name: "Production shortage",
  description: "Spots production orders that cannot be built with the stock on hand and drafts the purchases (or transfers) to unblock them.",
  eventTypes: ["production.shortage", "production.released", "purchase_order.received"],
  cooldownHours: 24,
  defaultTools: ["manufacturing.availability", "procurement.reorder_suggestions", "procurement.create_po"],
  async detect(userId) {
    if (!(await tableExists("production_orders"))) return [];
    const open = await listProductionOrders(userId, { open: true, withShortages: true, limit: 50 }).catch(() => []);
    return open
      .filter((o) => (o.shortage_count ?? 0) > 0)
      .sort((a, b) => (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999"))
      .slice(0, 5)
      .map((o) => o.id);
  },
  async buildPrompt(userId, orderId) {
    const o = await queryOne<{ number: string; qty_planned: number; due_at: string | null; status: string }>(
      `SELECT number, qty_planned, due_at, status FROM production_orders WHERE user_id = $1 AND id = $2`,
      [userId, orderId]
    ).catch(() => null);
    return [
      `Production order ${o?.number ?? orderId} (${o?.qty_planned ?? "?"} units, ${o?.status ?? "open"}${o?.due_at ? `, due ${new Date(o.due_at).toISOString().slice(0, 10)}` : ""}) is short of components.`,
      "",
      `1. Call manufacturing.availability with production_order_id "${orderId}" to see each shortage and the transfer / purchase suggestions.`,
      "2. If another location holds the component, say which transfer would cover it (a person creates the transfer).",
      "3. For the rest, draft one purchase order per supplier with procurement.create_po (pauses for approval), linking each line to its product_id and using the suggested quantity and unit cost.",
      "4. If a component has no preferred supplier, say so clearly and finish.",
    ].join("\n");
  },
};
