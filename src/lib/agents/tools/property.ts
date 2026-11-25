import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { formatMoney } from "@/lib/money/items";
import { hireAvailability, listHireItems } from "@/lib/property/hire";
import { addDays, daysBetween, isYmd, ymd } from "@/lib/property/pure";
import { arrears, rentRoll } from "@/lib/property/rent";
import { availability } from "@/lib/property/stays";

/** Property tools, read only: rent roll with arrears, and what is free to stay in or hire. Scoped to ctx.userId (org data id). */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const RentRollInput = z.object({ property_id: z.string().max(100).optional(), arrears_only: z.boolean().optional(), vacant_only: z.boolean().optional() });
registerTool<z.infer<typeof RentRollInput>>({
  name: "property.rent_roll",
  module: "property",
  description: "Rent roll: every unit with its tenant, rent, lease dates, deposit held and arrears, plus arrears by age. Filter by property, units in arrears or vacant units.",
  input: RentRollInput,
  parameters: { type: "object", properties: { property_id: { type: "string", description: "One property" }, arrears_only: { type: "boolean", description: "Only units behind on rent" }, vacant_only: { type: "boolean", description: "Only units without a tenant" } } },
  scope: "read",
  untrustedOutput: true,
  preview: () => "Read the rent roll",
  async run(ctx, input) {
    try {
      const [all, owed] = await Promise.all([rentRoll(ctx.userId), arrears(ctx.userId)]);
      const rows = all.filter((r) => (!input.property_id || r.property_id === input.property_id) && (!input.arrears_only || r.arrears_minor > 0) && (!input.vacant_only || !r.lease_id));
      const let_ = rows.filter((r) => r.lease_id).length;
      return {
        ok: true,
        summary: `${rows.length} unit${rows.length === 1 ? "" : "s"}, ${let_} let, ${rows.filter((r) => r.arrears_minor > 0).length} in arrears`,
        data: {
          units: rows.slice(0, 100).map((r) => ({ unit: r.unit_name, property: r.property_name, tenant: r.tenant_name, rent: r.lease_id ? formatMoney(r.rent_minor, r.currency) : null, frequency: r.frequency, lease: r.lease_number, ends: r.end_date, deposit_held: formatMoney(r.deposit_held_minor, r.currency), arrears: formatMoney(r.arrears_minor, r.currency) })),
          arrears_by_age: owed.totals.map((t) => ({ currency: t.currency, total: formatMoney(t.total_minor, t.currency), days_1_30: formatMoney(t.ageing.d1_30, t.currency), days_31_60: formatMoney(t.ageing.d31_60, t.currency), days_61_90: formatMoney(t.ageing.d61_90, t.currency), over_90: formatMoney(t.ageing.d90_plus, t.currency) })),
        },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

const AvailabilityInput = z.object({ from: z.string().max(10).optional(), to: z.string().max(10).optional(), unit_id: z.string().max(100).optional(), include_hire: z.boolean().optional() });
registerTool<z.infer<typeof AvailabilityInput>>({
  name: "property.availability",
  module: "property",
  description: "Which units are free between two dates (nights taken by leases, stays, blocks and imported calendars), and with include_hire how many of each hire item are free. Dates are YYYY-MM-DD; default is the next 14 days.",
  input: AvailabilityInput,
  parameters: { type: "object", properties: { from: { type: "string", description: "First night, YYYY-MM-DD" }, to: { type: "string", description: "Departure day, YYYY-MM-DD" }, unit_id: { type: "string", description: "One unit" }, include_hire: { type: "boolean", description: "Also list vehicles and equipment" } } },
  scope: "read",
  preview: (i) => `Read availability${i.from ? ` from ${i.from}` : ""}`,
  async run(ctx, input) {
    try {
      const from = input.from ?? ymd(new Date());
      const to = input.to ?? addDays(isYmd(from) ? from : ymd(new Date()), 14);
      if (!isYmd(from) || !isYmd(to) || daysBetween(from, to) <= 0 || daysBetween(from, to) > 366) return fail("Give dates as YYYY-MM-DD, at most a year apart");
      const rows = await availability(ctx.userId, from, to, { unitId: input.unit_id ?? null });
      const hire = input.include_hire ? await Promise.all((await listHireItems(ctx.userId, { limit: 50 })).map(async (h) => ({ item: h.name, kind: h.kind, free: await hireAvailability(ctx.userId, h.id, new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`)), of: h.qty }))) : undefined;
      return { ok: true, summary: `${rows.filter((r) => r.booked_nights.length === 0).length} of ${rows.length} units free for all of ${from} to ${to}`, data: { units: rows.map((r) => ({ unit_id: r.unit_id, unit: r.unit_name, property: r.property_name, free_nights: r.free_nights, taken: r.booked_nights.slice(0, 60) })), ...(hire ? { hire } : {}) } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
