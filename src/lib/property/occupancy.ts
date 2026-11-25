import type { PoolClient } from "pg";
import { notFound, PropertyError } from "./errors";

/**
 * One unit, one occupant. Every booking (lease or stay) first bumps the unit's
 * `occupancy_version` inside its own transaction: on Postgres the second writer
 * waits for the row and then sees the first booking; on DSQL the second commit
 * fails with a conflict, `withRetry` runs it again and it sees the first booking.
 * `prop_stay_nights (unit_id, night)` is unique as well, so two stays can never
 * share a night whatever the code does.
 */
export async function claimUnit(c: PoolClient, dataId: string, unitId: string): Promise<void> {
  const r = await c.query(`UPDATE prop_units SET occupancy_version = occupancy_version + 1 WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING id`, [unitId, dataId]);
  if (r.rowCount === 0) throw notFound("Unit");
}

export interface OccupancyCheck {
  /** First day. */
  from: string;
  /** Day after the last one; null = open ended. */
  to: string | null;
  excludeLeaseId?: string | null;
  excludeStayId?: string | null;
  /** Also refuse days blocked by hand or by an imported calendar. */
  blocks?: boolean;
}

/** Throws 409 when a lease, stay or block covers any day of the range. Call after `claimUnit`. */
export async function assertUnitFree(c: PoolClient, dataId: string, unitId: string, o: OccupancyCheck): Promise<void> {
  const params = [dataId, unitId, o.from, o.to];
  const lease = await c.query(
    `SELECT id FROM prop_leases WHERE user_id = $1 AND unit_id = $2 AND status IN ('out_for_signature', 'signed', 'active', 'notice')
        AND ($4::date IS NULL OR start_date < $4::date) AND (end_date IS NULL OR end_date >= $3::date) AND id <> $5 LIMIT 1`,
    [...params, o.excludeLeaseId ?? ""]
  );
  if ((lease.rowCount ?? 0) > 0) throw new PropertyError("unavailable", "The unit is let for some of these dates", 409);
  const stay = await c.query(
    `SELECT id FROM prop_stays WHERE user_id = $1 AND unit_id = $2 AND status IN ('held', 'confirmed', 'checked_in') AND ($4::date IS NULL OR check_in < $4::date) AND check_out > $3::date AND id <> $5 LIMIT 1`,
    [...params, o.excludeStayId ?? ""]
  );
  if ((stay.rowCount ?? 0) > 0) throw new PropertyError("unavailable", "The unit is booked for some of these dates", 409);
  if (o.blocks) {
    const block = await c.query(`SELECT id FROM prop_blocks WHERE user_id = $1 AND unit_id = $2 AND ($4::date IS NULL OR starts_on < $4::date) AND ends_on > $3::date LIMIT 1`, params);
    if ((block.rowCount ?? 0) > 0) throw new PropertyError("unavailable", "The unit is blocked for some of these dates", 409);
  }
}
