/**
 * One caller at a time for a piece of work that has no row of its own to lock yet, such as "add this customer to this
 * plan". A row in `system_state` is the lock: its primary key lets exactly one caller in, on any server. Checking
 * "was I first?" after an insert is not enough, because a row that is still being saved cannot be seen.
 */
import { randomUUID } from "crypto";
import { query, withRetry } from "@/lib/dsql";

/** A holder that died (the server stopped) blocks others for this long. No request may run longer than 60 to 120 s. */
const STALE_SECONDS = 180;
const POLL_MS = 100;

export class WorkLockedError extends Error {
  constructor() {
    super("The same thing is being done right now. Please try again in a moment.");
    this.name = "WorkLockedError";
  }
}

async function take(key: string, holder: string): Promise<boolean> {
  const rows = await withRetry(() =>
    query<{ value: string }>(
      `INSERT INTO system_state (key, value, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
         WHERE system_state.updated_at < NOW() - make_interval(secs => $3) OR system_state.value = EXCLUDED.value
       RETURNING value`,
      [key, holder, STALE_SECONDS]
    )
  );
  return rows.length === 1;
}

/** Run `work` while holding `name`. When someone else holds it: wait up to `waitMs` for them, then throw `WorkLockedError`. */
export async function withWorkLock<T>(name: string, work: () => Promise<T>, waitMs = 0): Promise<T> {
  const key = `lock:${name}`;
  const holder = randomUUID();
  const until = Date.now() + waitMs;
  while (!(await take(key, holder))) {
    if (Date.now() >= until) throw new WorkLockedError();
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  try {
    return await work();
  } finally {
    // Only our own lock: after a long stall someone else may hold it.
    await query(`DELETE FROM system_state WHERE key = $1 AND value = $2`, [key, holder]).catch((err) => console.error("[work-lock] not released:", err instanceof Error ? err.message : err));
  }
}
