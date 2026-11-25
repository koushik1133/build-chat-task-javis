import { runDepreciationAll, runMaintenanceRemindersAll } from "@/lib/assets/assets";
import { runContractSweep } from "@/lib/contracts/sweep";
import { fundraisingTick } from "@/lib/fundraising/cron";
import { processLearningEvents, sendDripNotifications } from "@/lib/learning/cron";
import { processLedgerEvents } from "@/lib/ledger/posting";
import { syncInterviewBookings } from "@/lib/recruiting/interviews";
import { reconcileOffers } from "@/lib/recruiting/offers";
import { expireWaitlistOffers, remindUpcomingClasses } from "@/lib/scheduling/classes";
import { remindUpcomingJobs } from "@/lib/scheduling/jobs";
import { runSpendCron } from "@/lib/spend/cron";
import { runTicketingSweep } from "@/lib/ticketing/cron";

export interface SweepStep {
  name: string;
  run: () => Promise<unknown>;
}

/** Background work of the operations modules. Every step is bounded, idempotent and safe under overlapping ticks. */
export function businessSteps(hourly: boolean): SweepStep[] {
  const steps: SweepStep[] = [
    { name: "ticketing", run: () => runTicketingSweep() },
    { name: "waitlist_offers", run: () => expireWaitlistOffers() },
    { name: "recruiting_offers", run: () => reconcileOffers(200) },
    { name: "recruiting_interviews", run: () => syncInterviewBookings(200) },
    { name: "learning_events", run: () => processLearningEvents(200) },
    { name: "fundraising", run: () => fundraisingTick() },
    // Last of the per-tick steps so entries include events emitted above.
    { name: "ledger", run: () => processLedgerEvents(200) },
  ];
  if (!hourly) return steps;
  return [
    ...steps,
    { name: "learning_drip", run: () => sendDripNotifications(200) },
    { name: "class_reminders", run: () => remindUpcomingClasses() },
    { name: "job_reminders", run: () => remindUpcomingJobs() },
    { name: "contracts", run: () => runContractSweep(200) },
    { name: "spend", run: () => runSpendCron() },
    { name: "asset_depreciation", run: () => runDepreciationAll() },
    { name: "asset_maintenance", run: () => runMaintenanceRemindersAll(3) },
  ];
}

export interface SweepResult {
  ran: number;
  failed: number;
  skipped: number;
}

/**
 * Run the steps in order. One failing step never stops the others; once the time
 * budget is spent the rest wait for the next tick.
 */
export async function runBusinessSweeps(steps: SweepStep[], opts: { budgetMs?: number; now?: () => number } = {}): Promise<SweepResult> {
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.budgetMs ?? 25_000);
  const out: SweepResult = { ran: 0, failed: 0, skipped: 0 };
  for (const step of steps) {
    if (now() >= deadline) {
      out.skipped++;
      continue;
    }
    try {
      await step.run();
      out.ran++;
    } catch (err) {
      out.failed++;
      console.error(`[cron/agents] ${step.name} failed:`, err);
    }
  }
  return out;
}
