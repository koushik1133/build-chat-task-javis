import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { formatMoney } from "@/lib/money/items";
import { restaurantAvailable } from "@/lib/restaurant/db";
import { tonight } from "@/lib/restaurant/floor";
import { itemSales } from "@/lib/restaurant/reports";

/** Restaurant tools (read only). Scoped to ctx.userId (org data id). */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const TonightInput = z.object({});
registerTool<z.infer<typeof TonightInput>>({
  name: "restaurant.tonight",
  module: "restaurant",
  description: "The restaurant right now: reservations still to come today with party sizes and times, guests booked and seated, no shows, free and occupied tables, open tabs and their total, the waitlist and guest orders waiting for staff.",
  input: TonightInput,
  parameters: { type: "object", properties: {} },
  scope: "read",
  untrustedOutput: true,
  preview: () => "Tonight at the restaurant",
  async run(ctx) {
    try {
      if (!(await restaurantAvailable())) return fail("The restaurant module is not set up");
      const t = await tonight(ctx.userId);
      return { ok: true, summary: `${t.reservations} reservation${t.reservations === 1 ? "" : "s"} to come (${t.covers_booked} guests), ${t.tables_in_use} table${t.tables_in_use === 1 ? "" : "s"} in use, ${t.open_tabs} open tab${t.open_tabs === 1 ? "" : "s"} worth ${formatMoney(t.open_total_minor, t.currency)}, ${t.waiting} waiting`, data: t };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

const ItemsInput = z.object({ days: z.number().int().min(1).max(366).optional(), from: z.string().max(40).optional(), to: z.string().max(40).optional(), limit: z.number().int().min(1).max(100).optional() });
registerTool<z.infer<typeof ItemsInput>>({
  name: "restaurant.item_sales",
  module: "restaurant",
  description: "Menu items sold in a period: quantity, sales at menu price, recipe cost and food cost percentage per item, plus totals. Defaults to the last 7 days.",
  input: ItemsInput,
  parameters: {
    type: "object",
    properties: {
      days: { type: "integer", description: "Look back this many days (default 7)" },
      from: { type: "string", description: "ISO start (overrides days)" },
      to: { type: "string", description: "ISO end (default now)" },
      limit: { type: "integer", description: "How many items to return (default 25)" },
    },
  },
  scope: "read",
  preview: (i) => `Item sales ${i.from ?? `last ${i.days ?? 7} days`}`,
  async run(ctx, input) {
    try {
      if (!(await restaurantAvailable())) return fail("The restaurant module is not set up");
      const to = input.to ? new Date(input.to) : new Date();
      const from = input.from ? new Date(input.from) : new Date(to.getTime() - (input.days ?? 7) * 86_400_000);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) return fail("Invalid date range");
      const r = await itemSales(ctx.userId, { from, to }, input.limit ?? 25);
      return { ok: true, summary: `${r.total_qty} items sold for ${formatMoney(r.total_sales_minor, r.currency)}${r.food_cost_pct !== null ? `, food cost ${r.food_cost_pct}%` : ""}`, data: r };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
