import { queryOne } from "@/lib/dsql";
import type { Scope } from "@/lib/auth/scope";
import type { OperationLogDTO, ProductionOrderDTO } from "./production";
import type { VarianceReport } from "./pure";

/**
 * Pay stays private on the shop floor. An operation without its own rate is costed at the worker's hourly
 * rate, so a log's rate, and any labour total that can be divided by its minutes, is that person's pay.
 * People who can see the team area see everything; everyone else sees their own rate only, and no labour money.
 */

/** `time_entries.ref_kind` of labour posted from production. */
export const PRODUCTION_REF = "production_order";

export interface CostViewer {
  /** May see other people's rates (the team area, where staff profiles live). */
  seesRates: boolean;
  staffId: string | null;
}

export type OperationLogView = Omit<OperationLogDTO, "rate_minor"> & { rate_minor: number | null };
export type ProductionOrderView = Omit<ProductionOrderDTO, "operation_logs" | "labour_cost_minor" | "overhead_cost_minor" | "cost_absorbed_minor"> & {
  labour_cost_minor: number | null;
  overhead_cost_minor: number | null;
  cost_absorbed_minor: number | null;
  operation_logs?: OperationLogView[];
};
export type VarianceView = Omit<VarianceReport, "labour"> & {
  labour: Omit<VarianceReport["labour"], "actual" | "variance" | "pct" | "lines"> & {
    actual: number | null;
    variance: number | null;
    pct: number | null;
    lines: Array<Omit<VarianceReport["labour"]["lines"][number], "actual_minor"> & { actual_minor: number | null }>;
  };
};

export async function costViewer(scope: Pick<Scope, "dataId" | "userId" | "can">): Promise<CostViewer> {
  if (scope.can("team")) return { seesRates: true, staffId: null };
  const me = await queryOne<{ id: string }>(`SELECT s.id FROM staff_profiles s JOIN memberships m ON m.id = s.membership_id WHERE s.user_id = $1 AND m.user_id = $2 AND s.active = TRUE LIMIT 1`, [scope.dataId, scope.userId]).catch(() => null);
  return { seesRates: false, staffId: me?.id ?? null };
}

export function viewLog(log: OperationLogDTO, v: CostViewer): OperationLogView {
  return v.seesRates || (log.staff_id !== null && log.staff_id === v.staffId) ? log : { ...log, rate_minor: null };
}

export function viewOrder(o: ProductionOrderDTO, v: CostViewer): ProductionOrderView {
  if (v.seesRates) return o;
  // Overhead is worked out from labour and the absorbed cost contains it, so both would give it away.
  return { ...o, labour_cost_minor: null, overhead_cost_minor: null, cost_absorbed_minor: null, ...(o.operation_logs ? { operation_logs: o.operation_logs.map((l) => viewLog(l, v)) } : {}) };
}

export function viewVariance<T extends VarianceReport>(r: T, v: CostViewer): Omit<T, "labour"> & { labour: VarianceView["labour"] } {
  if (v.seesRates) return r;
  return { ...r, labour: { ...r.labour, actual: null, variance: null, pct: null, lines: r.labour.lines.map((l) => ({ ...l, actual_minor: null })) } };
}
