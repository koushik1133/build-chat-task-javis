import { query } from "@/lib/dsql";
import { runAutomation } from "@/lib/automation-runner";
import { dueScheduleDate, getLocalNow } from "@/lib/automation-scheduler";
import { claimSchedule, fanOutEvents, fireDueSchedules } from "./triggers";
import { runQueued } from "./engine";

/**
 * One background pass over automations, called by both cron routes. Every step claims its rows first, so the
 * routes may overlap without running anything twice, and a step that fails does not stop the next one.
 */

interface LegacyScheduleRow {
  id: string;
  user_id: string;
  name: string;
  action_type: string;
  action_config: string | null;
  trigger_event: string;
  schedule_time: string | null;
  schedule_timezone: string | null;
  schedule_days: string | null;
  last_scheduled_date: string | null;
  created_at: string | Date | null;
}

export interface LegacyRunReport {
  id: string;
  name: string;
  success: boolean;
  message: string;
  fired_at: string;
  latency_ms: number;
}

export interface AutomationTickResult {
  v2: { fanout: number; schedules: number; done: number; waiting: number; failed: number; resumed: number; reaped: number };
  checked: number;
  due: number;
  ran: LegacyRunReport[];
}

/** Daily automations the v2 engine has not adopted yet (trigger_type IS NULL). */
async function runLegacySchedules(until: number): Promise<Pick<AutomationTickResult, "checked" | "due" | "ran">> {
  // Before the `trigger_type` column exists every row is legacy: fall back to the older query so schedules keep firing.
  const select = `SELECT id::text AS id, user_id, name, action_type, action_config, trigger_event,
            schedule_time, schedule_timezone, schedule_days, last_scheduled_date, created_at::timestamptz AS created_at
     FROM automations
     WHERE status = 'active' AND trigger_event = 'Scheduled (Daily)'`;
  const rows = await query<LegacyScheduleRow>(`${select} AND trigger_type IS NULL`).catch(async (err: unknown) => {
    if (err instanceof Error && /trigger_type/i.test(err.message)) return query<LegacyScheduleRow>(select);
    throw err;
  });

  const ran: LegacyRunReport[] = [];
  let due = 0;
  await Promise.all(
    rows.map(async (row) => {
      const started = Date.now();
      const report = (success: boolean, message: string) =>
        ran.push({ id: row.id, name: row.name, success, message, fired_at: new Date(started).toISOString(), latency_ms: Date.now() - started });
      try {
        const local = getLocalNow(row.schedule_timezone ?? "UTC");
        const date = dueScheduleDate(row, local);
        if (!date) return;
        due++;
        if (!(await claimSchedule(row.id, date, row.last_scheduled_date))) return;
        const run = runAutomation(row.user_id, row, { task_title: `Scheduled run — ${date} ${local.time}`, from_column: "Schedule", to_column: "Run", via_approval: false });
        // Long agent runs may outlast this pass; they carry on for as long as the host lets them.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const outOfTime = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, until - Date.now())); });
        const result = await Promise.race([run, outOfTime]).finally(() => clearTimeout(timer));
        if (result) return void report(result.success, result.message);
        run.catch((err) => console.error(`[automations] background run failed for ${row.id}:`, err));
        report(true, "Started in background");
      } catch (err) {
        console.error(`[automations] scheduled run failed for ${row.id}:`, err);
        report(false, "run failed");
      }
    })
  );
  return { checked: rows.length, due, ran };
}

export async function runAutomationTick(until: number): Promise<AutomationTickResult> {
  const out: AutomationTickResult = { v2: { fanout: 0, schedules: 0, done: 0, waiting: 0, failed: 0, resumed: 0, reaped: 0 }, checked: 0, due: 0, ran: [] };
  try { Object.assign(out, await runLegacySchedules(until)); } catch (err) { console.error("[automations] daily schedules failed:", err); }
  try { out.v2.fanout = (await fanOutEvents(200)).queued; } catch (err) { console.error("[automations] fan-out failed:", err); }
  try { out.v2.schedules = (await fireDueSchedules()).queued; } catch (err) { console.error("[automations] schedules failed:", err); }
  try {
    const { done, waiting, failed, resumed, reaped } = await runQueued(50, undefined, until);
    Object.assign(out.v2, { done, waiting, failed, resumed, reaped });
  } catch (err) { console.error("[automations] run queue failed:", err); }
  return out;
}
