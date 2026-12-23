import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { query } from "@/lib/dsql";
import { getActiveBom, loadActiveBomGraph } from "@/lib/manufacturing/boms";
import { createProductionOrder, listProductionOrders, orderAvailability } from "@/lib/manufacturing/production";
import { checkAvailability, componentRequirements } from "@/lib/manufacturing/pure";
import { listMaintenance } from "@/lib/assets/assets";

/** Manufacturing + asset tools. Scoped to ctx.userId (org data id). */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const actor = (ctx: { agentId: string | null; runId: string }) => (ctx.agentId ? `agent:${ctx.agentId}` : ctx.runId);

async function resolveProduct(dataId: string, ref: string): Promise<{ id: string; name: string } | null> {
  const rows = await query<{ id: string; name: string }>(
    `SELECT id, name FROM products WHERE user_id = $1 AND deleted_at IS NULL AND options IS NULL AND (id = $2 OR sku = $2 OR LOWER(name) = LOWER($2)) LIMIT 1`,
    [dataId, ref]
  );
  return rows[0] ?? null;
}

/* ---------- manufacturing.availability ---------- */
const AvailInput = z.object({
  production_order_id: z.string().max(100).optional(),
  product: z.string().max(200).optional(),
  qty: z.number().int().min(1).max(1_000_000).optional(),
});
registerTool<z.infer<typeof AvailInput>>({
  name: "manufacturing.availability",
  module: "manufacturing",
  description: "Can we build it? For a production order (production_order_id) or a product + quantity, lists each component's requirement, what is available and any shortage with transfer / purchase suggestions. With no input, lists open production orders that are short.",
  input: AvailInput,
  parameters: {
    type: "object",
    properties: {
      production_order_id: { type: "string", description: "Production order id" },
      product: { type: "string", description: "Finished product id, SKU or exact name" },
      qty: { type: "integer", description: "Units to build (with product)" },
    },
  },
  scope: "read",
  preview: (i) => (i.production_order_id ? `Check materials for order ${i.production_order_id}` : i.product ? `Check materials for ${i.qty ?? 1} × ${i.product}` : "List short production orders"),
  async run(ctx, input) {
    try {
      if (input.production_order_id) {
        const a = await orderAvailability(ctx.userId, input.production_order_id);
        return { ok: true, summary: a.ok ? "Every required component is available." : `${a.shortages.filter((s) => !s.optional).length} component(s) short`, data: a };
      }
      if (input.product) {
        const p = await resolveProduct(ctx.userId, input.product);
        if (!p) return fail(`Product "${input.product}" not found`);
        const bom = await getActiveBom(ctx.userId, p.id);
        if (!bom) return fail(`${p.name} has no active bill of materials`);
        const graph = await loadActiveBomGraph(ctx.userId);
        const reqs = componentRequirements(graph.get(p.id) ?? { id: bom.id, product_id: p.id, kind: bom.kind, output_qty: bom.output_qty, yield_pct: bom.yield_pct, lines: bom.lines, operations: bom.operations }, input.qty ?? 1, graph);
        const rows = await query<{ id: string; name: string; track_stock: boolean; stock_on_hand: number; stock_reserved: number }>(
          `SELECT id, name, track_stock, stock_on_hand, stock_reserved FROM products WHERE user_id = $1 AND id = ANY($2::text[])`,
          [ctx.userId, reqs.map((r) => r.product_id)]
        );
        const avail = new Map(rows.filter((r) => r.track_stock).map((r) => [r.id, Number(r.stock_on_hand) - Number(r.stock_reserved)]));
        const res = checkAvailability(reqs, avail);
        const names = new Map(rows.map((r) => [r.id, r.name]));
        return {
          ok: true,
          summary: res.ok ? `Enough stock to build ${input.qty ?? 1} × ${p.name}.` : `Short on ${res.shortages.map((s) => `${names.get(s.product_id) ?? s.product_id} (${s.short})`).join(", ")}`,
          data: { product_id: p.id, qty: input.qty ?? 1, requirements: reqs.map((r) => ({ ...r, name: names.get(r.product_id) ?? null, available: avail.get(r.product_id) ?? null })), shortages: res.shortages },
        };
      }
      const open = await listProductionOrders(ctx.userId, { open: true, withShortages: true, limit: 50 });
      const short = open.filter((o) => (o.shortage_count ?? 0) > 0);
      return { ok: true, summary: short.length === 0 ? "No open production order is short of materials." : `${short.length} open production order(s) short of materials`, data: { orders: short.map((o) => ({ id: o.id, number: o.number, product: o.product_name, qty_planned: o.qty_planned, status: o.status, shortage_count: o.shortage_count })) } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- manufacturing.create_order ---------- */
const CreateInput = z.object({
  product: z.string().min(1).max(200),
  qty: z.number().int().min(1).max(1_000_000),
  due_at: z.string().max(40).optional(),
  notes: z.string().max(2000).optional(),
});
registerTool<z.infer<typeof CreateInput>>({
  name: "manufacturing.create_order",
  module: "manufacturing",
  description: "Create a draft production order for a finished product using its active bill of materials. Nothing is reserved or consumed until a person releases it.",
  input: CreateInput,
  parameters: {
    type: "object",
    properties: {
      product: { type: "string", description: "Finished product id, SKU or exact name" },
      qty: { type: "integer", description: "Good units to make" },
      due_at: { type: "string", description: "ISO date the goods are needed" },
      notes: { type: "string" },
    },
    required: ["product", "qty"],
  },
  scope: "write",
  requiresApproval: true,
  preview: (i) => `Draft production order: ${i.qty} × ${i.product}`,
  async run(ctx, input) {
    try {
      const p = await resolveProduct(ctx.userId, input.product);
      if (!p) return fail(`Product "${input.product}" not found`);
      const due = input.due_at ? new Date(input.due_at) : null;
      if (due && Number.isNaN(due.getTime())) return fail("due_at must be an ISO date");
      const o = await createProductionOrder(ctx.userId, { product_id: p.id, qty_planned: input.qty, due_at: due ? due.toISOString() : null, notes: input.notes ?? null, source_kind: "manual", assigned_staff_ids: [] }, actor(ctx));
      return { ok: true, summary: `Drafted ${o.number}: ${o.qty_planned} × ${p.name}`, data: { id: o.id, number: o.number, status: o.status, consumptions: o.consumptions } };
    } catch (err) {
      return fail(`Could not create the production order: ${errMsg(err)}`);
    }
  },
});

/* ---------- assets.due_maintenance ---------- */
const DueInput = z.object({ within_days: z.number().int().min(0).max(365).optional() });
registerTool<z.infer<typeof DueInput>>({
  name: "assets.due_maintenance",
  module: "assets",
  description: "Asset maintenance that is overdue or due within the next N days (default 14), with the asset, kind and any linked task/ticket.",
  input: DueInput,
  parameters: { type: "object", properties: { within_days: { type: "integer", description: "Look-ahead in days (default 14)" } } },
  scope: "read",
  preview: (i) => `Maintenance due within ${i.within_days ?? 14} days`,
  async run(ctx, input) {
    try {
      const items = await listMaintenance(ctx.userId, { dueWithinDays: input.within_days ?? 14, limit: 100 });
      const overdue = items.filter((m) => m.overdue).length;
      return {
        ok: true,
        summary: items.length === 0 ? "No maintenance due." : `${items.length} maintenance item(s) due${overdue ? `, ${overdue} overdue` : ""}`,
        data: { items: items.map((m) => ({ id: m.id, asset_id: m.asset_id, asset: m.asset_name, code: m.asset_code, kind: m.kind, title: m.title, due_at: m.due_at, overdue: m.overdue, ref_kind: m.ref_kind, ref_id: m.ref_id })) },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
