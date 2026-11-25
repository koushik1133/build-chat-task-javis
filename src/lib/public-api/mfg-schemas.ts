import { z } from "zod";
import { Id, ListQuery } from "./schemas";

/** API v1 schemas for manufacturing (BOMs, production orders) and the asset register (Phase 12). */

const Iso = z.string().describe("ISO-8601 timestamp");
const Money = z.number().int().describe("Minor units (e.g. cents)");

export const BomObj = z.object({
  id: Id,
  product_id: z.string(),
  product_name: z.string().nullable(),
  version: z.number().int(),
  name: z.string(),
  status: z.enum(["draft", "active", "archived"]),
  kind: z.enum(["standard", "phantom"]).describe("phantom = kit sold as its components"),
  output_qty: z.number().int(),
  yield_pct: z.number(),
  lines: z.array(z.object({ id: z.string(), component_product_id: z.string(), component_name: z.string().nullable(), qty: z.number(), unit: z.string().nullable(), scrap_pct: z.number(), optional: z.boolean() })),
  operations: z.array(z.object({ id: z.string(), seq: z.number().int(), name: z.string(), work_center: z.string().nullable(), setup_min: z.number(), run_min_per_unit: z.number(), labour_rate_minor: Money })),
  created_at: Iso,
  updated_at: Iso,
});
export const BomListQuery = ListQuery.extend({ product_id: Id.optional(), status: z.enum(["draft", "active", "archived"]).optional(), q: z.string().max(200).optional() });

export const ProductionOrderObj = z.object({
  id: Id,
  number: z.string(),
  product_id: z.string(),
  product_name: z.string().nullable(),
  bom_id: z.string(),
  qty_planned: z.number().int(),
  qty_completed: z.number().int(),
  qty_scrapped: z.number().int(),
  progress_pct: z.number(),
  location_id: z.string().nullable(),
  status: z.enum(["draft", "released", "in_progress", "completed", "cancelled"]),
  due_at: Iso.nullable(),
  started_at: Iso.nullable(),
  completed_at: Iso.nullable(),
  source_kind: z.string(),
  source_id: z.string().nullable(),
  currency: z.string(),
  material_cost_minor: Money,
  labour_cost_minor: Money,
  overhead_cost_minor: Money,
  cost_absorbed_minor: Money,
  consumptions: z.array(z.object({ product_id: z.string(), qty_planned: z.number().int(), qty_reserved: z.number().int(), qty_issued: z.number().int(), cost_minor: Money })).optional(),
  created_at: Iso,
  updated_at: Iso,
});
export const ProductionOrderListQuery = ListQuery.extend({ status: z.enum(["draft", "released", "in_progress", "completed", "cancelled"]).optional(), product_id: Id.optional(), q: z.string().max(200).optional() });

export const AssetObj = z.object({
  id: Id,
  code: z.string(),
  name: z.string(),
  category: z.string().nullable(),
  serial_number: z.string().nullable(),
  location_id: z.string().nullable(),
  assigned_staff_id: z.string().nullable(),
  purchase_date: z.string().nullable().describe("YYYY-MM-DD"),
  cost_minor: Money,
  currency: z.string(),
  salvage_minor: Money,
  useful_life_months: z.number().int(),
  method: z.enum(["straight_line", "declining"]),
  status: z.enum(["in_service", "maintenance", "disposed"]),
  disposed_at: Iso.nullable(),
  disposal_proceeds_minor: Money.nullable(),
  posted_accumulated_minor: Money,
  book_value_minor: Money,
  next_maintenance_due_at: Iso.nullable(),
  created_at: Iso,
  updated_at: Iso,
});
export const AssetListQuery = ListQuery.extend({ status: z.enum(["in_service", "maintenance", "disposed"]).optional(), category: z.string().max(120).optional(), q: z.string().max(200).optional() });
