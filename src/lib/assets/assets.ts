import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { likeContains } from "@/lib/like";
import { CurrencySchema } from "@/lib/money/items";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { createTask } from "@/lib/tasks/store";
import { createTicket } from "@/lib/helpdesk/tickets";
import { MfgError } from "@/lib/manufacturing/errors";
import {
  addMonths,
  ASSET_STATUSES,
  bookValueAt,
  DEPRECIATION_METHODS,
  depreciationSchedule,
  disposalGainLoss,
  isPeriodKey,
  MAINTENANCE_KINDS,
  nextMaintenanceDue,
  periodKeyOf,
  previousPeriodKey,
  type AssetStatus,
  type DepreciableAsset,
  type DepreciationMethod,
  type DepreciationRow,
  type MaintenanceKind,
} from "./pure";
import { resolveCurrency } from "@/lib/money/workspace-currency";

/**
 * Fixed-asset register: cost, useful life, depreciation method, location and
 * custodian, maintenance plan, disposal. `runDepreciation(periodKey)` posts one
 * row per asset per month (idempotent via a unique index) and emits
 * `asset.depreciation_posted` with `{asset_id, period_key, amount_minor,
 * currency, accumulated_minor}` for the ledger to consume. This module never
 * writes journal entries itself.
 */

const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");

export const AssetInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    code: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9._-]+$/, "Letters, digits, dot, dash or underscore").optional(),
    category: z.string().trim().max(120).nullable().optional(),
    serial_number: z.string().trim().max(120).nullable().optional(),
    location_id: z.string().max(100).nullable().optional(),
    assigned_staff_id: z.string().max(100).nullable().optional(),
    purchase_date: Ymd,
    cost_minor: z.number().int().min(0).max(1_000_000_000_000),
    currency: CurrencySchema.optional(),
    salvage_minor: z.number().int().min(0).max(1_000_000_000_000).default(0),
    useful_life_months: z.number().int().min(1).max(1200).default(60),
    method: z.enum(DEPRECIATION_METHODS).default("straight_line"),
    supplier_bill_id: z.string().max(100).nullable().optional(),
    attachment_ids: z.array(z.string().min(1).max(100)).max(20).default([]),
    notes: z.string().trim().max(4000).nullable().optional(),
  })
  .strict()
  .refine((v) => v.salvage_minor <= v.cost_minor, { message: "Salvage value cannot exceed cost", path: ["salvage_minor"] });
export type AssetInput = z.infer<typeof AssetInputSchema>;

export const AssetPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    category: z.string().trim().max(120).nullable().optional(),
    serial_number: z.string().trim().max(120).nullable().optional(),
    location_id: z.string().max(100).nullable().optional(),
    assigned_staff_id: z.string().max(100).nullable().optional(),
    status: z.enum(["in_service", "maintenance"]).optional(),
    salvage_minor: z.number().int().min(0).max(1_000_000_000_000).optional(),
    useful_life_months: z.number().int().min(1).max(1200).optional(),
    method: z.enum(DEPRECIATION_METHODS).optional(),
    supplier_bill_id: z.string().max(100).nullable().optional(),
    attachment_ids: z.array(z.string().min(1).max(100)).max(20).optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
  })
  .strict();
export type AssetPatch = z.infer<typeof AssetPatchSchema>;

export const DisposeSchema = z
  .object({ disposed_at: z.string().datetime({ offset: true }).optional(), proceeds_minor: z.number().int().min(0).max(1_000_000_000_000).default(0), notes: z.string().trim().max(2000).nullable().optional() })
  .strict();

export const MaintenanceInputSchema = z
  .object({
    kind: z.enum(MAINTENANCE_KINDS).default("preventive"),
    title: z.string().trim().max(200).nullable().optional(),
    due_at: z.string().datetime({ offset: true }).nullable().optional(),
    interval_days: z.number().int().min(1).max(3650).nullable().optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
  })
  .strict();
export const MaintenanceDoneSchema = z
  .object({
    done_at: z.string().datetime({ offset: true }).optional(),
    cost_minor: z.number().int().min(0).max(1_000_000_000_000).default(0),
    meter_reading: z.number().min(0).max(1_000_000_000).nullable().optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
  })
  .strict();

interface AssetRow {
  id: string;
  user_id: string;
  code: string;
  name: string;
  category: string | null;
  serial_number: string | null;
  location_id: string | null;
  assigned_staff_id: string | null;
  purchase_date: string | Date | null;
  cost_minor: string | number;
  currency: string;
  salvage_minor: string | number;
  useful_life_months: number;
  method: string;
  status: string;
  disposed_at: string | null;
  disposal_proceeds_minor: string | number | null;
  supplier_bill_id: string | null;
  attachment_ids: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  location_name?: string | null;
  staff_name?: string | null;
  accumulated_minor?: string | number | null;
  next_due_at?: string | null;
}

export interface AssetDTO {
  id: string;
  code: string;
  name: string;
  category: string | null;
  serial_number: string | null;
  location_id: string | null;
  location_name: string | null;
  assigned_staff_id: string | null;
  assigned_staff_name: string | null;
  purchase_date: string | null;
  cost_minor: number;
  currency: string;
  salvage_minor: number;
  useful_life_months: number;
  method: DepreciationMethod;
  status: AssetStatus;
  disposed_at: string | null;
  disposal_proceeds_minor: number | null;
  supplier_bill_id: string | null;
  attachment_ids: string[];
  notes: string | null;
  /** Depreciation actually posted so far. */
  posted_accumulated_minor: number;
  /** Book value per the schedule at the end of the current month. */
  book_value_minor: number;
  next_maintenance_due_at: string | null;
  created_at: string;
  updated_at: string;
}

const iso = (v: string | Date | null | undefined): string | null => (v === null || v === undefined ? null : new Date(v).toISOString());
const ymd = (v: string | Date | null): string | null => (v === null ? null : typeof v === "string" ? v.slice(0, 10) : v.toISOString().slice(0, 10));

function parseIds(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function toDepreciable(a: Pick<AssetDTO, "cost_minor" | "salvage_minor" | "useful_life_months" | "method" | "purchase_date" | "disposed_at">): DepreciableAsset {
  return { cost_minor: a.cost_minor, salvage_minor: a.salvage_minor, useful_life_months: a.useful_life_months, method: a.method, purchase_date: a.purchase_date ?? "", disposed_at: a.disposed_at };
}

function toAsset(r: AssetRow): AssetDTO {
  const base = {
    id: r.id,
    code: r.code,
    name: r.name,
    category: r.category,
    serial_number: r.serial_number,
    location_id: r.location_id,
    location_name: r.location_name ?? null,
    assigned_staff_id: r.assigned_staff_id,
    assigned_staff_name: r.staff_name ?? null,
    purchase_date: ymd(r.purchase_date),
    cost_minor: Number(r.cost_minor),
    currency: r.currency,
    salvage_minor: Number(r.salvage_minor),
    useful_life_months: Number(r.useful_life_months),
    method: (r.method === "declining" ? "declining" : "straight_line") as DepreciationMethod,
    status: ((ASSET_STATUSES as readonly string[]).includes(r.status) ? r.status : "in_service") as AssetStatus,
    disposed_at: iso(r.disposed_at),
    disposal_proceeds_minor: r.disposal_proceeds_minor === null ? null : Number(r.disposal_proceeds_minor),
    supplier_bill_id: r.supplier_bill_id,
    attachment_ids: parseIds(r.attachment_ids),
    notes: r.notes,
    posted_accumulated_minor: Number(r.accumulated_minor ?? 0),
    next_maintenance_due_at: iso(r.next_due_at),
    created_at: iso(r.created_at) ?? "",
    updated_at: iso(r.updated_at) ?? "",
  };
  return { ...base, book_value_minor: bookValueAt(toDepreciable(base), periodKeyOf(new Date())).book_value_minor };
}

const ASSET_SELECT = `SELECT a.*, l.name AS location_name, s.display_name AS staff_name,
    (SELECT MAX(d.accumulated_minor) FROM asset_depreciation d WHERE d.user_id = a.user_id AND d.asset_id = a.id) AS accumulated_minor,
    (SELECT MIN(m.due_at) FROM asset_maintenance m WHERE m.user_id = a.user_id AND m.asset_id = a.id AND m.done_at IS NULL) AS next_due_at
  FROM assets a LEFT JOIN locations l ON l.id = a.location_id AND l.user_id = a.user_id LEFT JOIN staff_profiles s ON s.id = a.assigned_staff_id AND s.user_id = a.user_id`;

export interface ListAssetsOpts {
  status?: string | null;
  category?: string | null;
  q?: string | null;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listAssets(dataId: string, opts: ListAssetsOpts = {}): Promise<AssetDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${ASSET_SELECT} WHERE a.user_id = $1`;
  if (opts.status && (ASSET_STATUSES as readonly string[]).includes(opts.status)) {
    params.push(opts.status);
    sql += ` AND a.status = $${params.length}`;
  }
  if (opts.category) {
    params.push(opts.category);
    sql += ` AND a.category = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim()));
    sql += ` AND (a.name ILIKE $${params.length} OR a.code ILIKE $${params.length} OR COALESCE(a.serial_number, '') ILIKE $${params.length} OR COALESCE(a.category, '') ILIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "a." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  sql += ` ORDER BY ${keysetOrder("a.")} LIMIT $${params.length}`;
  return (await query<AssetRow>(sql, params)).map(toAsset);
}

export async function getAsset(dataId: string, id: string): Promise<AssetDTO | null> {
  const r = await queryOne<AssetRow>(`${ASSET_SELECT} WHERE a.user_id = $1 AND (a.id = $2 OR a.code = $2)`, [dataId, id]);
  return r ? toAsset(r) : null;
}

async function mustGet(dataId: string, id: string): Promise<AssetDTO> {
  const a = await getAsset(dataId, id);
  if (!a) throw new MfgError("not_found", "Asset not found");
  return a;
}

class CodeRace extends Error {
  code = "40001";
  constructor() {
    super("asset code race (OC000)");
  }
}

async function nextAssetCode(dataId: string): Promise<string> {
  const r = await queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM assets WHERE user_id = $1`, [dataId]);
  return `AST-${String(Number(r?.n ?? 0) + 1).padStart(5, "0")}`;
}

/** Linked ids come from the request body: each must belong to this workspace. */
async function assertLinks(dataId: string, input: { location_id?: string | null; assigned_staff_id?: string | null; supplier_bill_id?: string | null }): Promise<void> {
  const checks = [["locations", "Location", input.location_id], ["staff_profiles", "Staff member", input.assigned_staff_id], ["supplier_bills", "Supplier bill", input.supplier_bill_id]] as const;
  for (const [table, label, id] of checks) {
    if (id && !(await queryOne<{ id: string }>(`SELECT id FROM ${table} WHERE user_id = $1 AND id = $2`, [dataId, id]))) throw new MfgError("invalid", `${label} not found`);
  }
}

export async function createAsset(dataId: string, input: AssetInput, actorId?: string | null): Promise<AssetDTO> {
  await assertLinks(dataId, input);
  const id = randomUUID();
  const currency = await resolveCurrency(dataId, input.currency);
  await withRetry(async () => {
    const code = input.code ?? (await nextAssetCode(dataId));
    try {
      await query(
        `INSERT INTO assets (id, user_id, code, name, category, serial_number, location_id, assigned_staff_id, purchase_date, cost_minor, currency, salvage_minor, useful_life_months, method, status, supplier_bill_id, attachment_ids, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'in_service', $15, $16, $17, $18)`,
        [id, dataId, code, input.name, input.category ?? null, input.serial_number ?? null, input.location_id ?? null, input.assigned_staff_id ?? null, input.purchase_date, input.cost_minor, currency, input.salvage_minor, input.useful_life_months, input.method, input.supplier_bill_id ?? null, JSON.stringify(input.attachment_ids), input.notes ?? null, actorId ?? null]
      );
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        if (input.code) throw new MfgError("conflict", `Asset code ${input.code} is already in use`);
        throw new CodeRace();
      }
      throw err;
    }
  }, 5);
  return mustGet(dataId, id);
}

export async function updateAsset(dataId: string, id: string, patch: AssetPatch): Promise<AssetDTO> {
  const a = await mustGet(dataId, id);
  if (a.status === "disposed") throw new MfgError("bad_state", "Disposed assets are read-only");
  await assertLinks(dataId, patch);
  const n = { ...a, ...patch };
  if (n.salvage_minor > a.cost_minor) throw new MfgError("invalid", "Salvage value cannot exceed cost");
  await query(
    `UPDATE assets SET name = $3, category = $4, serial_number = $5, location_id = $6, assigned_staff_id = $7, status = $8, salvage_minor = $9, useful_life_months = $10, method = $11, supplier_bill_id = $12, attachment_ids = $13, notes = $14, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status <> 'disposed'`,
    [a.id, dataId, n.name, n.category, n.serial_number, n.location_id, n.assigned_staff_id, n.status, n.salvage_minor, n.useful_life_months, n.method, n.supplier_bill_id, JSON.stringify(n.attachment_ids), n.notes]
  );
  return mustGet(dataId, a.id);
}

export interface DisposeResult {
  asset: AssetDTO;
  book_value_minor: number;
  gain_minor: number;
}

/** Dispose: stops depreciation at the disposal date and reports the gain/loss against book value. */
export async function disposeAsset(dataId: string, id: string, input: z.infer<typeof DisposeSchema>): Promise<DisposeResult> {
  const a = await mustGet(dataId, id);
  if (a.status === "disposed") throw new MfgError("bad_state", "Asset is already disposed");
  const at = input.disposed_at ?? new Date().toISOString();
  if (a.purchase_date && new Date(at).getTime() < new Date(`${a.purchase_date}T00:00:00Z`).getTime()) throw new MfgError("invalid", "Disposal date is before the purchase date");
  const rows = await query<{ id: string }>(
    `UPDATE assets SET status = 'disposed', disposed_at = $3, disposal_proceeds_minor = $4, notes = COALESCE($5, notes), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'disposed' RETURNING id`,
    [a.id, dataId, at, input.proceeds_minor, input.notes ?? null]
  );
  if (rows.length === 0) throw new MfgError("bad_state", "Asset is already disposed");
  const gl = disposalGainLoss({ ...toDepreciable(a), disposed_at: at }, input.proceeds_minor);
  return { asset: await mustGet(dataId, a.id), ...gl };
}

export async function assetSchedule(dataId: string, id: string): Promise<{ asset: AssetDTO; schedule: Array<DepreciationRow & { posted: boolean }> }> {
  const a = await mustGet(dataId, id);
  const posted = new Set((await query<{ period_key: string }>(`SELECT period_key FROM asset_depreciation WHERE user_id = $1 AND asset_id = $2`, [dataId, a.id])).map((r) => r.period_key));
  return { asset: a, schedule: depreciationSchedule(toDepreciable(a)).map((r) => ({ ...r, posted: posted.has(r.period_key) })) };
}

/* ── depreciation run ───────────────────────────────────────────────────── */

export interface DepreciationPosting {
  asset_id: string;
  period_key: string;
  amount_minor: number;
  currency: string;
  accumulated_minor: number;
}

/**
 * Post one month's depreciation for every asset of the org that has a
 * scheduled amount in `periodKey`. Idempotent: a unique (asset, period) index
 * means a re-run inserts nothing and emits nothing.
 */
export async function runDepreciation(dataId: string, periodKey: string = previousPeriodKey(), opts: { registeredBy?: string | null } = {}): Promise<{ period_key: string; posted: DepreciationPosting[]; skipped: number }> {
  if (!isPeriodKey(periodKey)) throw new MfgError("invalid", "period_key must be YYYY-MM");
  const assets = await query<AssetRow>(
    `SELECT a.* FROM assets a WHERE a.user_id = $1 AND a.purchase_date IS NOT NULL AND a.cost_minor > a.salvage_minor
        AND (a.status <> 'disposed' OR a.disposed_at >= to_date($2, 'YYYY-MM'))
        AND ($3::text IS NULL OR a.created_at < to_date($3, 'YYYY-MM'))
        AND NOT EXISTS (SELECT 1 FROM asset_depreciation d WHERE d.user_id = a.user_id AND d.asset_id = a.id AND d.period_key = $2)
      ORDER BY a.created_at ASC LIMIT 2000`,
    [dataId, periodKey, opts.registeredBy ?? null]
  );
  const posted: DepreciationPosting[] = [];
  let skipped = 0;
  for (const r of assets) {
    const a = toAsset(r);
    const row = depreciationSchedule(toDepreciable(a)).find((x) => x.period_key === periodKey);
    if (!row || row.amount_minor <= 0) {
      skipped++;
      continue;
    }
    const inserted = await query<{ id: string }>(
      `INSERT INTO asset_depreciation (id, user_id, asset_id, period_key, amount_minor, accumulated_minor, currency) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, asset_id, period_key) DO NOTHING RETURNING id`,
      [randomUUID(), dataId, a.id, periodKey, row.amount_minor, row.accumulated_minor, a.currency]
    );
    if (inserted.length === 0) {
      skipped++;
      continue;
    }
    const payload: DepreciationPosting = { asset_id: a.id, period_key: periodKey, amount_minor: row.amount_minor, currency: a.currency, accumulated_minor: row.accumulated_minor };
    posted.push(payload);
    await emitEvent(dataId, { type: "asset.depreciation_posted", entity: "asset", entityId: a.id, data: { ...payload, asset_code: a.code, asset_name: a.name, book_value_minor: row.book_value_minor, method: a.method } });
  }
  return { period_key: periodKey, posted, skipped };
}

/** Months the cron looks back for missed runs. */
const CATCH_UP_MONTHS = 12;

/**
 * Cron hook: post `periodKey` (default: last month) for every org with something
 * left to post, plus months a scheduler outage missed. The look-back never goes
 * further than the month before the asset was registered: earlier depreciation is
 * the opening balance the org already has in its books. Orgs already posted drop
 * out of the query, so the per-run bound never starves the rest.
 */
export async function runDepreciationAll(periodKey: string = previousPeriodKey()): Promise<{ orgs: number; posted: number }> {
  const seen = new Set<string>();
  let posted = 0;
  for (let back = CATCH_UP_MONTHS - 1; back >= 0; back--) {
    const key = addMonths(periodKey, -back);
    const orgs = await query<{ user_id: string }>(
      `SELECT DISTINCT a.user_id FROM assets a
        WHERE a.purchase_date IS NOT NULL AND a.cost_minor > a.salvage_minor
          AND (a.status <> 'disposed' OR a.disposed_at >= to_date($1, 'YYYY-MM'))
          AND a.purchase_date < to_date($1, 'YYYY-MM') + INTERVAL '1 month'
          AND a.purchase_date + (a.useful_life_months + 1) * INTERVAL '1 month' >= to_date($1, 'YYYY-MM')
          AND ($2::boolean OR a.created_at < to_date($1, 'YYYY-MM') + INTERVAL '2 months')
          AND NOT EXISTS (SELECT 1 FROM asset_depreciation d WHERE d.user_id = a.user_id AND d.asset_id = a.id AND d.period_key = $1)
        ORDER BY a.user_id LIMIT 500`,
      [key, back === 0]
    ).catch((err: unknown) => {
      console.error("[assets] depreciation scan failed:", err);
      return [];
    });
    for (const o of orgs) {
      seen.add(o.user_id);
      try {
        posted += (await runDepreciation(o.user_id, key, { registeredBy: back === 0 ? null : addMonths(key, 2) })).posted.length;
      } catch (err) {
        console.error(`[assets] depreciation failed for ${o.user_id}:`, err);
      }
    }
  }
  return { orgs: seen.size, posted };
}

/* ── maintenance ────────────────────────────────────────────────────────── */

interface MaintRow {
  id: string;
  asset_id: string;
  kind: string;
  title: string | null;
  due_at: string | null;
  done_at: string | null;
  interval_days: number | null;
  meter_reading: string | number | null;
  cost_minor: string | number;
  notes: string | null;
  ref_kind: string | null;
  ref_id: string | null;
  reminded_at: string | null;
  created_at: string;
  asset_name?: string | null;
  asset_code?: string | null;
}
export interface MaintenanceDTO {
  id: string;
  asset_id: string;
  asset_name: string | null;
  asset_code: string | null;
  kind: MaintenanceKind;
  title: string | null;
  due_at: string | null;
  done_at: string | null;
  overdue: boolean;
  interval_days: number | null;
  meter_reading: number | null;
  cost_minor: number;
  notes: string | null;
  ref_kind: string | null;
  ref_id: string | null;
  reminded_at: string | null;
  created_at: string;
}
function toMaint(r: MaintRow, now = Date.now()): MaintenanceDTO {
  const due = iso(r.due_at);
  return {
    id: r.id,
    asset_id: r.asset_id,
    asset_name: r.asset_name ?? null,
    asset_code: r.asset_code ?? null,
    kind: ((MAINTENANCE_KINDS as readonly string[]).includes(r.kind) ? r.kind : "preventive") as MaintenanceKind,
    title: r.title,
    due_at: due,
    done_at: iso(r.done_at),
    overdue: Boolean(!r.done_at && due && new Date(due).getTime() < now),
    interval_days: r.interval_days === null ? null : Number(r.interval_days),
    meter_reading: r.meter_reading === null ? null : Number(r.meter_reading),
    cost_minor: Number(r.cost_minor),
    notes: r.notes,
    ref_kind: r.ref_kind,
    ref_id: r.ref_id,
    reminded_at: iso(r.reminded_at),
    created_at: iso(r.created_at) ?? "",
  };
}
const MAINT_SELECT = `SELECT m.*, a.name AS asset_name, a.code AS asset_code FROM asset_maintenance m LEFT JOIN assets a ON a.id = m.asset_id AND a.user_id = m.user_id`;

export async function listMaintenance(dataId: string, opts: { assetId?: string | null; open?: boolean; dueWithinDays?: number | null; limit?: number } = {}): Promise<MaintenanceDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${MAINT_SELECT} WHERE m.user_id = $1`;
  if (opts.assetId) {
    params.push(opts.assetId);
    sql += ` AND m.asset_id = $${params.length}`;
  }
  if (opts.open) sql += ` AND m.done_at IS NULL`;
  if (opts.dueWithinDays !== null && opts.dueWithinDays !== undefined) {
    params.push(Math.min(Math.max(Math.trunc(opts.dueWithinDays), 0), 3650));
    sql += ` AND m.done_at IS NULL AND m.due_at IS NOT NULL AND m.due_at <= NOW() + ($${params.length}::int * INTERVAL '1 day')`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  sql += ` ORDER BY (m.done_at IS NULL) DESC, m.due_at ASC NULLS LAST, m.created_at DESC LIMIT $${params.length}`;
  return (await query<MaintRow>(sql, params)).map((r) => toMaint(r));
}

export async function createMaintenance(dataId: string, assetId: string, input: z.infer<typeof MaintenanceInputSchema>): Promise<MaintenanceDTO> {
  const a = await mustGet(dataId, assetId);
  if (a.status === "disposed") throw new MfgError("bad_state", "Disposed assets cannot be scheduled for maintenance");
  const id = randomUUID();
  await query(
    `INSERT INTO asset_maintenance (id, user_id, asset_id, kind, title, due_at, interval_days, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, dataId, a.id, input.kind, input.title ?? null, input.due_at ?? null, input.interval_days ?? null, input.notes ?? null]
  );
  const r = await queryOne<MaintRow>(`${MAINT_SELECT} WHERE m.user_id = $1 AND m.id = $2`, [dataId, id]);
  if (!r) throw new Error("Maintenance row vanished after insert");
  return toMaint(r);
}

/** Mark done; recurring work (interval_days) schedules the next occurrence from the done date. */
export async function completeMaintenance(dataId: string, id: string, input: z.infer<typeof MaintenanceDoneSchema>): Promise<{ done: MaintenanceDTO; next: MaintenanceDTO | null }> {
  const cur = await queryOne<MaintRow>(`${MAINT_SELECT} WHERE m.user_id = $1 AND m.id = $2`, [dataId, id]);
  if (!cur) throw new MfgError("not_found", "Maintenance item not found");
  if (cur.done_at) return { done: toMaint(cur), next: null };
  const doneAt = input.done_at ?? new Date().toISOString();
  const claimed = await query<{ id: string }>(
    `UPDATE asset_maintenance SET done_at = $3, cost_minor = $4, meter_reading = $5, notes = COALESCE($6, notes), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND done_at IS NULL RETURNING id`,
    [id, dataId, doneAt, input.cost_minor, input.meter_reading ?? null, input.notes ?? null]
  );
  let next: MaintenanceDTO | null = null;
  const nextDue = nextMaintenanceDue(doneAt, cur.interval_days);
  if (claimed.length > 0 && nextDue) {
    next = await createMaintenance(dataId, cur.asset_id, { kind: toMaint(cur).kind, title: cur.title, due_at: nextDue, interval_days: cur.interval_days, notes: null });
  }
  const done = await queryOne<MaintRow>(`${MAINT_SELECT} WHERE m.user_id = $1 AND m.id = $2`, [dataId, id]);
  return { done: toMaint(done ?? cur), next };
}

/**
 * Maintenance reminders for one org: every open item due within `withinDays`
 * (or overdue) that has not been reminded yet becomes a task (preventive /
 * inspection) or a helpdesk ticket (repair), linked back on the item. Claimed
 * with a conditional UPDATE so two ticks never create duplicates.
 */
export async function runMaintenanceReminders(dataId: string, withinDays = 3): Promise<{ created: Array<{ maintenance_id: string; ref_kind: string; ref_id: string }> }> {
  const due = await query<MaintRow>(
    `${MAINT_SELECT} WHERE m.user_id = $1 AND m.done_at IS NULL AND m.reminded_at IS NULL AND m.due_at IS NOT NULL AND m.due_at <= NOW() + ($2::int * INTERVAL '1 day')
       AND (a.status IS NULL OR a.status <> 'disposed') ORDER BY m.due_at ASC LIMIT 100`,
    [dataId, withinDays]
  );
  const created: Array<{ maintenance_id: string; ref_kind: string; ref_id: string }> = [];
  for (const r of due) {
    const claim = await query<{ id: string }>(`UPDATE asset_maintenance SET reminded_at = NOW() WHERE id = $1 AND user_id = $2 AND reminded_at IS NULL RETURNING id`, [r.id, dataId]);
    if (claim.length === 0) continue;
    const label = `${r.title ?? `${r.kind[0].toUpperCase()}${r.kind.slice(1)} maintenance`}: ${r.asset_name ?? "asset"}${r.asset_code ? ` (${r.asset_code})` : ""}`;
    try {
      let ref: { kind: string; id: string };
      if (r.kind === "repair") {
        const t = await createTicket(dataId, { subject: label.slice(0, 300), body: r.notes ?? `Repair due ${iso(r.due_at)?.slice(0, 10) ?? ""}`, priority: "high", source: "manual" });
        ref = { kind: "ticket", id: t.id };
      } else {
        const t = await createTask(dataId, { title: label.slice(0, 300), due_at: iso(r.due_at), priority: "normal" }, "asset_maintenance");
        ref = { kind: "task", id: t.id };
      }
      await query(`UPDATE asset_maintenance SET ref_kind = $3, ref_id = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, dataId, ref.kind, ref.id]);
      created.push({ maintenance_id: r.id, ref_kind: ref.kind, ref_id: ref.id });
      void emitEvent(dataId, { type: "asset.maintenance_due", entity: "asset", entityId: r.asset_id, data: { maintenance_id: r.id, kind: r.kind, due_at: iso(r.due_at), ref_kind: ref.kind, ref_id: ref.id } });
    } catch (err) {
      // Let the next tick retry.
      await query(`UPDATE asset_maintenance SET reminded_at = NULL WHERE id = $1 AND user_id = $2`, [r.id, dataId]).catch(() => undefined);
      console.error(`[assets] maintenance reminder failed for ${r.id}:`, err);
    }
  }
  return { created };
}

/** Cron hook: reminders for every org with open maintenance (bounded). */
export async function runMaintenanceRemindersAll(withinDays = 3): Promise<{ orgs: number; created: number }> {
  const orgs = await query<{ user_id: string }>(`SELECT DISTINCT user_id FROM asset_maintenance WHERE done_at IS NULL AND reminded_at IS NULL ORDER BY user_id LIMIT 500`).catch(() => []);
  let created = 0;
  for (const o of orgs) {
    try {
      created += (await runMaintenanceReminders(o.user_id, withinDays)).created.length;
    } catch (err) {
      console.error(`[assets] reminders failed for ${o.user_id}:`, err);
    }
  }
  return { orgs: orgs.length, created };
}
