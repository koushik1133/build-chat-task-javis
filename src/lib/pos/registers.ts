import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { getLocation } from "@/lib/inventory/locations";
import { CurrencySchema } from "@/lib/money/items";
import { tableExists } from "@/lib/table-exists";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { parseRegisterSettings, type RegisterSettings } from "./cart";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";
import { partialOf } from "@/lib/validation/partial";

/** POS registers: one till / tablet, tied to a stock location. */

export class PosError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly detail: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "PosError";
  }
}

export async function posAvailable(): Promise<boolean> {
  return tableExists("pos_registers");
}

interface RegisterRow {
  id: string;
  user_id: string;
  location_id: string | null;
  name: string;
  receipt_header: string | null;
  receipt_footer: string | null;
  default_tax_inclusive: boolean;
  currency: string;
  settings: string | null;
  active: boolean;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface RegisterDTO {
  id: string;
  location_id: string | null;
  name: string;
  receipt_header: string | null;
  receipt_footer: string | null;
  default_tax_inclusive: boolean;
  currency: string;
  settings: RegisterSettings;
  active: boolean;
  created_at: string;
  updated_at: string;
}

const COLS = "id, user_id, location_id, name, receipt_header, receipt_footer, default_tax_inclusive, currency, settings, active, created_at, updated_at";

export function toRegisterDTO(r: RegisterRow): RegisterDTO {
  return {
    id: r.id,
    location_id: r.location_id,
    name: r.name,
    receipt_header: r.receipt_header,
    receipt_footer: r.receipt_footer,
    default_tax_inclusive: Boolean(r.default_tax_inclusive),
    currency: r.currency,
    settings: parseRegisterSettings(r.settings),
    active: Boolean(r.active),
    created_at: new Date(r.created_at).toISOString(),
    updated_at: new Date(r.updated_at).toISOString(),
  };
}

export const RegisterSettingsSchema = z
  .object({
    quick_keys: z.array(z.string().max(100)).max(60).optional(),
    tip_presets: z.array(z.number().positive().max(100)).max(4).optional(),
    rounding: z.object({ increment: z.number().int().min(1).max(10_000), mode: z.enum(["nearest", "up", "down"]) }).strict().optional(),
    oversell: z.enum(["allow", "block"]).optional(),
    discount_approval_pct: z.number().min(0).max(100).optional(),
    void_approval_minor: z.number().int().min(0).max(1_000_000_000_000).optional(),
    variance_alert_minor: z.number().int().min(0).max(1_000_000_000_000).optional(),
  })
  .strict();

export const RegisterInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    location_id: z.string().max(100).nullable().optional(),
    receipt_header: z.string().max(1000).nullable().optional(),
    receipt_footer: z.string().max(1000).nullable().optional(),
    default_tax_inclusive: z.boolean().optional(),
    currency: CurrencySchema.optional(),
    settings: RegisterSettingsSchema.optional(),
  })
  .strict();
export type RegisterInput = z.infer<typeof RegisterInputSchema>;
export const RegisterPatchSchema = partialOf(RegisterInputSchema).extend({ active: z.boolean().optional() }).strict();
export type RegisterPatch = z.infer<typeof RegisterPatchSchema>;

async function assertLocation(dataId: string, locationId: string | null | undefined): Promise<void> {
  if (!locationId) return;
  const l = await getLocation(dataId, locationId).catch(() => null);
  if (!l) throw new PosError(400, "invalid_location", "Location not found");
  if (!l.active) throw new PosError(400, "invalid_location", "Location is archived");
}

async function defaultCurrency(dataId: string): Promise<string> {
  // A till sells in the workspace currency, not whatever the newest product happens to use.
  return getWorkspaceCurrency(dataId);
}

export async function listRegisters(dataId: string, opts: { includeInactive?: boolean; limit?: number; cursor?: Cursor | null } = {}): Promise<RegisterDTO[]> {
  if (!(await posAvailable())) return [];
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM pos_registers WHERE user_id = $1`;
  if (!opts.includeInactive) sql += ` AND active = TRUE`;
  if (opts.cursor !== undefined) {
    sql += keysetClause(opts.cursor, params);
    params.push(Math.min(Math.max(opts.limit ?? 50, 1), 200));
    sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  } else {
    params.push(Math.min(Math.max(opts.limit ?? 100, 1), 200));
    sql += ` ORDER BY created_at ASC, id ASC LIMIT $${params.length}`;
  }
  return (await query<RegisterRow>(sql, params)).map(toRegisterDTO);
}

export async function getRegister(dataId: string, id: string): Promise<RegisterDTO | null> {
  const row = await queryOne<RegisterRow>(`SELECT ${COLS} FROM pos_registers WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return row ? toRegisterDTO(row) : null;
}

export async function createRegister(dataId: string, input: RegisterInput): Promise<RegisterDTO> {
  await assertLocation(dataId, input.location_id);
  const id = randomUUID();
  const settings = parseRegisterSettings(input.settings ?? {});
  await query(
    `INSERT INTO pos_registers (id, user_id, location_id, name, receipt_header, receipt_footer, default_tax_inclusive, currency, settings, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)`,
    [id, dataId, input.location_id ?? null, input.name, input.receipt_header?.trim() || null, input.receipt_footer?.trim() || null, input.default_tax_inclusive === true, input.currency ?? (await defaultCurrency(dataId)), JSON.stringify(settings)]
  );
  const r = await getRegister(dataId, id);
  if (!r) throw new Error("Register vanished after insert");
  return r;
}

export async function updateRegister(dataId: string, id: string, patch: RegisterPatch): Promise<RegisterDTO> {
  const cur = await getRegister(dataId, id);
  if (!cur) throw new PosError(404, "not_found", "Register not found");
  if (patch.location_id !== undefined) await assertLocation(dataId, patch.location_id);
  const sets: string[] = ["updated_at = NOW()"];
  const params: unknown[] = [id, dataId];
  const set = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name);
  if (patch.location_id !== undefined) set("location_id", patch.location_id);
  if (patch.receipt_header !== undefined) set("receipt_header", patch.receipt_header?.trim() || null);
  if (patch.receipt_footer !== undefined) set("receipt_footer", patch.receipt_footer?.trim() || null);
  if (patch.default_tax_inclusive !== undefined) set("default_tax_inclusive", patch.default_tax_inclusive);
  if (patch.currency !== undefined) set("currency", patch.currency);
  if (patch.active !== undefined) set("active", patch.active);
  if (patch.settings !== undefined) set("settings", JSON.stringify(parseRegisterSettings({ ...cur.settings, ...patch.settings })));
  if ((patch.location_id !== undefined && patch.location_id !== cur.location_id) || patch.active === false || (patch.currency !== undefined && patch.currency !== cur.currency)) {
    const open = await queryOne<{ id: string }>(`SELECT id FROM pos_sessions WHERE user_id = $1 AND register_id = $2 AND status = 'open'`, [dataId, id]);
    if (open) throw new PosError(409, "session_open", "Close the open session before changing the location, currency or status of this register");
  }
  await query(`UPDATE pos_registers SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2`, params);
  const r = await getRegister(dataId, id);
  if (!r) throw new PosError(404, "not_found", "Register not found");
  return r;
}

/** Registers with history are archived, never deleted, so reports keep their names. */
export async function archiveRegister(dataId: string, id: string): Promise<RegisterDTO> {
  return updateRegister(dataId, id, { active: false });
}
