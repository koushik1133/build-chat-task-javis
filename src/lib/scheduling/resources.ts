import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { RESOURCE_KINDS, type ResourceKind } from "./pure";
import { partialOf } from "@/lib/validation/partial";

/** Bookable resources: rooms, equipment, vehicles. A vehicle's `location_id` is the van stock that job parts come out of. */

export interface ResourceDTO {
  id: string;
  kind: ResourceKind;
  name: string;
  location_id: string | null;
  capacity: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

const COLS = "id, kind, name, location_id, capacity, active, created_at, updated_at";

export const ResourceInputSchema = z
  .object({
    kind: z.enum(RESOURCE_KINDS),
    name: z.string().trim().min(1).max(120),
    location_id: z.string().max(100).nullable().optional(),
    capacity: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();
export const ResourcePatchSchema = partialOf(ResourceInputSchema).extend({ active: z.boolean().optional() }).strict();

export class ResourceError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "ResourceError";
  }
}

function toDTO(r: ResourceDTO): ResourceDTO {
  return { ...r, capacity: Number(r.capacity), created_at: new Date(r.created_at).toISOString(), updated_at: new Date(r.updated_at).toISOString() };
}

async function assertLocation(dataId: string, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const loc = await queryOne(`SELECT id FROM inventory_locations WHERE user_id = $1 AND id = $2`, [dataId, id]).catch(() => null);
  if (!loc) throw new ResourceError("Stock location not found", 404);
}

export async function listResources(dataId: string, opts: { includeInactive?: boolean; kind?: ResourceKind | null; cursor?: Cursor | null; limit?: number } = {}): Promise<ResourceDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM resources WHERE user_id = $1`;
  if (!opts.includeInactive) sql += ` AND active = TRUE`;
  if (opts.kind) {
    params.push(opts.kind);
    sql += ` AND kind = $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  return (await query<ResourceDTO>(sql, params)).map(toDTO);
}

export async function getResource(dataId: string, id: string): Promise<ResourceDTO | null> {
  const r = await queryOne<ResourceDTO>(`SELECT ${COLS} FROM resources WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return r ? toDTO(r) : null;
}

export async function createResource(dataId: string, input: z.infer<typeof ResourceInputSchema>): Promise<ResourceDTO> {
  await assertLocation(dataId, input.location_id);
  const id = randomUUID();
  await query(`INSERT INTO resources (id, user_id, kind, name, location_id, capacity, active, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, TRUE, NOW(), NOW())`, [
    id,
    dataId,
    input.kind,
    input.name,
    input.location_id ?? null,
    input.capacity ?? 1,
  ]);
  return (await getResource(dataId, id)) as ResourceDTO;
}

export async function updateResource(dataId: string, id: string, patch: z.infer<typeof ResourcePatchSchema>): Promise<ResourceDTO> {
  if (!(await getResource(dataId, id))) throw new ResourceError("Resource not found", 404);
  if (patch.location_id) await assertLocation(dataId, patch.location_id);
  const sets: string[] = [];
  const params: unknown[] = [dataId, id];
  for (const k of ["kind", "name", "location_id", "capacity", "active"] as const) {
    if (patch[k] === undefined) continue;
    params.push(patch[k]);
    sets.push(`${k} = $${params.length}`);
  }
  if (sets.length > 0) await query(`UPDATE resources SET ${sets.join(", ")}, updated_at = NOW() WHERE user_id = $1 AND id = $2`, params);
  return (await getResource(dataId, id)) as ResourceDTO;
}

/** Allocations of a resource in a window (resource calendar). */
export async function resourceSchedule(dataId: string, id: string, from: Date, to: Date): Promise<Array<{ ref_kind: string; ref_id: string; starts_at: string; ends_at: string }>> {
  const rows = await query<{ ref_kind: string; ref_id: string; starts_at: string; ends_at: string }>(
    `SELECT ref_kind, ref_id, starts_at, ends_at FROM resource_allocations WHERE user_id = $1 AND resource_id = $2 AND starts_at < $4 AND ends_at > $3 ORDER BY starts_at ASC LIMIT 500`,
    [dataId, id, from.toISOString(), to.toISOString()]
  );
  return rows.map((r) => ({ ...r, starts_at: new Date(r.starts_at).toISOString(), ends_at: new Date(r.ends_at).toISOString() }));
}
