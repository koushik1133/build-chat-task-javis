import { query } from "@/lib/dsql";
import { orgTimezone } from "@/lib/calendar/booking";
import { zonedParts } from "@/lib/calendar/slots";
import { listPipelines, requirePipeline } from "./pipelines";
import { salesMembers, type SalesMember } from "./refs";
import { closedStats, forecast, stageProbability, type ClosedDeal, type ForecastCell, type SalesStats, type Stage } from "./types";

/** Weighted forecast by close month and owner, plus win rate and cycle time over a trailing window. */

const MAX_ROWS = 10_000;

export interface ForecastReport {
  cells: ForecastCell[];
  stats: SalesStats;
  by_owner: Array<{ owner_user_id: string | null } & SalesStats>;
  stage_days: Array<{ pipeline_id: string; stage_id: string; stage_name: string; avg_days: number; moves: number }>;
  members: SalesMember[];
  window_days: number;
  /** True when the org has more deals than one report reads. */
  truncated: boolean;
}

export async function forecastReport(dataId: string, opts: { pipeline_id?: string | null; window_days?: number } = {}): Promise<ForecastReport> {
  const windowDays = Math.min(Math.max(opts.window_days ?? 90, 7), 730);
  const p = zonedParts(new Date(), await orgTimezone(dataId));
  const today = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  const filter = opts.pipeline_id ? " AND pipeline_id = $2" : "";
  const params = opts.pipeline_id ? [dataId, opts.pipeline_id] : [dataId];
  const since = new Date(Date.now() - windowDays * 86_400_000).toISOString();
  const [open, closed, moves, members, pipelines] = await Promise.all([
    query<{ pipeline_id: string; stage_id: string; value_minor: string; currency: string; probability_override: number | null; expected_close: string | null; owner_user_id: string | null }>(
      `SELECT pipeline_id, stage_id, value_minor, currency, probability_override, expected_close::text AS expected_close, owner_user_id FROM sales_deals WHERE user_id = $1${filter} AND status = 'open' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ${MAX_ROWS}`,
      params
    ),
    query<{ status: "won" | "lost"; created_at: string | Date; closed_at: string | Date; owner_user_id: string | null; value_minor: string; currency: string; lost_reason: string | null }>(
      `SELECT status, created_at, closed_at, owner_user_id, value_minor, currency, lost_reason FROM sales_deals WHERE user_id = $1${filter} AND status IN ('won', 'lost') AND closed_at >= $${params.length + 1} AND deleted_at IS NULL ORDER BY closed_at DESC LIMIT ${MAX_ROWS}`,
      [...params, since]
    ),
    query<{ pipeline_id: string; stage_id: string; avg_seconds: string; n: string }>(
      `SELECT d.pipeline_id, h.from_stage AS stage_id, AVG(h.seconds_in_stage) AS avg_seconds, COUNT(*) AS n FROM sales_deal_history h JOIN sales_deals d ON d.id = h.deal_id AND d.user_id = h.user_id
        WHERE h.user_id = $1${opts.pipeline_id ? " AND d.pipeline_id = $2" : ""} AND h.from_stage IS NOT NULL AND h.from_status = 'open' AND h.created_at >= $${params.length + 1} AND d.deleted_at IS NULL GROUP BY d.pipeline_id, h.from_stage`,
      [...params, since]
    ),
    salesMembers(dataId),
    listPipelines(dataId),
  ]);
  const stages = new Map<string, Stage[]>(pipelines.map((x) => [x.id, x.stages]));
  for (const id of new Set([...open.map((d) => d.pipeline_id), ...moves.map((m) => m.pipeline_id)])) if (!stages.has(id)) stages.set(id, (await requirePipeline(dataId, id).catch(() => null))?.stages ?? []);
  const closedDeals: ClosedDeal[] = closed.map((d) => ({ status: d.status, created_at: new Date(d.created_at).toISOString(), closed_at: new Date(d.closed_at).toISOString(), owner_user_id: d.owner_user_id, value_minor: Number(d.value_minor), currency: d.currency, lost_reason: d.lost_reason }));
  const owners = [...new Set(closedDeals.map((d) => d.owner_user_id))];
  return {
    cells: forecast(
      open.map((d) => ({ value_minor: Number(d.value_minor), currency: d.currency, expected_close: d.expected_close, owner_user_id: d.owner_user_id, probability: stageProbability(stages.get(d.pipeline_id)?.find((s) => s.id === d.stage_id), d.probability_override) })),
      today
    ),
    stats: closedStats(closedDeals),
    by_owner: owners.map((o) => ({ owner_user_id: o, ...closedStats(closedDeals.filter((d) => d.owner_user_id === o)) })),
    stage_days: moves.map((m) => ({ pipeline_id: m.pipeline_id, stage_id: m.stage_id, stage_name: stages.get(m.pipeline_id)?.find((s) => s.id === m.stage_id)?.name ?? m.stage_id, avg_days: Math.round(Number(m.avg_seconds) / 8640) / 10, moves: Number(m.n) })),
    members,
    window_days: windowDays,
    truncated: open.length >= MAX_ROWS || closed.length >= MAX_ROWS,
  };
}
