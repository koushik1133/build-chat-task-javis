import { isUndefinedColumn } from "@/lib/dsql";

/**
 * Notes and repeating tasks use columns added to `tasks` later on. Until a workspace's database has them, tasks keep
 * working without: the statement is run again in its older form, and the newer one is tried again after half a minute.
 */
const RECHECK_MS = 30_000;
let missingUntil = 0;

export const TASK_UPGRADE_MESSAGE = "Notes and repeating tasks need a database update that has not been applied yet.";

/** `run(true)` may name the newer columns; `run(false)` must not. */
export async function withTaskColumns<T>(run: (ready: boolean) => Promise<T>): Promise<T> {
  if (Date.now() < missingUntil) return run(false);
  try {
    return await run(true);
  } catch (err) {
    if (!isUndefinedColumn(err)) throw err;
    missingUntil = Date.now() + RECHECK_MS;
    return run(false);
  }
}

/** Test hook. */
export function resetTaskColumns(): void {
  missingUntil = 0;
}
