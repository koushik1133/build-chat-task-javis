import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { SalesError } from "./errors";
import { DEFAULT_STAGES, parseStages, type PipelineDTO, type Stage } from "./types";

/** Pipelines and their stages. The first read gives a new org a starter pipeline. */

interface Row {
  id: string;
  name: string;
  stages: string;
  is_default: boolean;
  created_at: string | Date;
}
const COLS = "id, name, stages, is_default, created_at";
const toDTO = (r: Row): PipelineDTO => ({ id: r.id, name: r.name, stages: parseStages(r.stages), is_default: Boolean(r.is_default), created_at: new Date(r.created_at).toISOString() });

async function rows(dataId: string): Promise<Row[]> {
  return query<Row>(`SELECT ${COLS} FROM sales_pipelines WHERE user_id = $1 AND archived_at IS NULL ORDER BY is_default DESC, created_at ASC LIMIT 50`, [dataId]);
}

export async function listPipelines(dataId: string): Promise<PipelineDTO[]> {
  const existing = await rows(dataId);
  if (existing.length) return existing.map(toDTO);
  // seed_key is unique per org, so two first visits create one pipeline.
  await query(
    `INSERT INTO sales_pipelines (id, user_id, name, stages, is_default, seed_key) VALUES ($1, $2, 'Sales', $3, TRUE, 'default') ON CONFLICT (user_id, seed_key) DO NOTHING`,
    [randomUUID(), dataId, JSON.stringify(DEFAULT_STAGES)]
  );
  return (await rows(dataId)).map(toDTO);
}

export async function getPipeline(dataId: string, id: string): Promise<PipelineDTO | null> {
  const r = await queryOne<Row>(`SELECT ${COLS} FROM sales_pipelines WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return r ? toDTO(r) : null;
}

export async function requirePipeline(dataId: string, id: string): Promise<PipelineDTO> {
  const p = await getPipeline(dataId, id);
  if (!p) throw new SalesError(404, "Pipeline not found");
  return p;
}

export async function defaultPipeline(dataId: string): Promise<PipelineDTO> {
  const all = await listPipelines(dataId);
  const p = all.find((x) => x.is_default) ?? all[0];
  if (!p) throw new SalesError(409, "Create a pipeline first");
  return p;
}

async function makeDefault(dataId: string, id: string): Promise<void> {
  await withRetry(() =>
    transaction(async (c) => {
      await c.query(`UPDATE sales_pipelines SET is_default = FALSE WHERE user_id = $1 AND is_default = TRUE AND id <> $2`, [dataId, id]);
      await c.query(`UPDATE sales_pipelines SET is_default = TRUE, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id]);
    })
  );
}

export async function createPipeline(dataId: string, input: { name: string; stages: Stage[]; is_default?: boolean }): Promise<PipelineDTO> {
  const all = await listPipelines(dataId);
  if (all.length >= 20) throw new SalesError(409, "A workspace can have 20 pipelines at most");
  const id = randomUUID();
  await query(`INSERT INTO sales_pipelines (id, user_id, name, stages, is_default) VALUES ($1, $2, $3, $4, FALSE)`, [id, dataId, input.name, JSON.stringify(input.stages)]);
  if (input.is_default) await makeDefault(dataId, id);
  return requirePipeline(dataId, id);
}

export async function updatePipeline(dataId: string, id: string, patch: { name?: string; stages?: Stage[]; is_default?: true }): Promise<PipelineDTO> {
  const cur = await requirePipeline(dataId, id);
  if (patch.stages) {
    const used = await query<{ stage_id: string; n: string }>(`SELECT stage_id, COUNT(*) AS n FROM sales_deals WHERE user_id = $1 AND pipeline_id = $2 AND deleted_at IS NULL GROUP BY stage_id`, [dataId, id]);
    for (const u of used) {
      const next = patch.stages.find((s) => s.id === u.stage_id);
      const before = cur.stages.find((s) => s.id === u.stage_id);
      if (!next) throw new SalesError(409, `Move the ${u.n} deal${u.n === "1" ? "" : "s"} out of "${before?.name ?? u.stage_id}" before removing that stage`);
      if (before && before.kind !== next.kind) throw new SalesError(409, `"${before.name}" has deals, so it cannot change between open, won and lost`);
    }
  }
  await withRetry(() => query(`UPDATE sales_pipelines SET name = $3, stages = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, patch.name ?? cur.name, JSON.stringify(patch.stages ?? cur.stages)]));
  if (patch.is_default) await makeDefault(dataId, id);
  return requirePipeline(dataId, id);
}

export async function archivePipeline(dataId: string, id: string): Promise<void> {
  const p = await requirePipeline(dataId, id);
  if (p.is_default) throw new SalesError(409, "Make another pipeline the default first");
  const open = await queryOne<{ id: string }>(`SELECT id FROM sales_deals WHERE user_id = $1 AND pipeline_id = $2 AND status = 'open' AND deleted_at IS NULL LIMIT 1`, [dataId, id]);
  if (open) throw new SalesError(409, "Close or move this pipeline's open deals first");
  await query(`UPDATE sales_pipelines SET archived_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id]);
}
