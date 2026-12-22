import { query, queryOne } from "@/lib/dsql";

const EXPIRE_AFTER = "7 days";

/** Marks approvals nobody answered in time, so they stop being offered and counted. */
export async function expireStaleApprovals(dataId: string): Promise<void> {
  await query(
    `UPDATE approvals SET status = 'expired'
     WHERE user_id = $1 AND status = 'pending'
       AND (expires_at < NOW() OR created_at < NOW() - INTERVAL '${EXPIRE_AFTER}')`,
    [dataId]
  ).catch(() => {});
}

export async function countApprovals(dataId: string, status: string): Promise<number> {
  const row = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM approvals WHERE user_id = $1 AND status = $2`,
    [dataId, status]
  ).catch(() => null);
  return Number(row?.n ?? 0);
}
