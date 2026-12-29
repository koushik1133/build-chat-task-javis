import { runDepreciationAll, runMaintenanceRemindersAll } from "@/lib/assets/assets";
import { syncDueBankFeeds } from "@/lib/bankfeeds/feeds";
import { remindUpcomingBookings } from "@/lib/calendar/reminders";
import { runContractSweep } from "@/lib/contracts/sweep";
import { fundraisingTick } from "@/lib/fundraising/cron";
import { processLearningEvents, sendDripNotifications } from "@/lib/learning/cron";
import { processLedgerEvents } from "@/lib/ledger/posting";
import { catchUpRefunds } from "@/lib/money/credit-notes";
import { runPaymentPlansTick } from "@/lib/payment-plans/cron";
import { runPaymentsTick } from "@/lib/payments/cron";
import { recoverStaleVoids, settleOpenRefunds } from "@/lib/pos/sales";
import { runPropertySweep } from "@/lib/property/cron";
import { syncInterviewBookings } from "@/lib/recruiting/interviews";
import { reconcileOffers } from "@/lib/recruiting/offers";
import { runReputationTick } from "@/lib/reputation/cron";
import { restaurantTick } from "@/lib/restaurant/cron";
import { runSalesPrune, runSalesScoring, runSalesTick } from "@/lib/sales/cron";
import { releaseUnpaidClassPlaces } from "@/lib/scheduling/class-payments";
import { runTuition } from "@/lib/scheduling/tuition";
import { expireWaitlistOffers, remindUpcomingClasses } from "@/lib/scheduling/classes";
import { seatAllEnrolments } from "@/lib/scheduling/enrolments";
import { remindUpcomingJobs } from "@/lib/scheduling/jobs";
import { runSpendCron } from "@/lib/spend/cron";
import { getSystemState, setSystemState } from "@/lib/system/state";
import { sweepMissedPunches } from "@/lib/timeclock/fixes";
import { runTicketingSweep } from "@/lib/ticketing/cron";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

export interface SweepStep {
  name: string;
  run: () => Promise<unknown>;
  /** Run at most this often; each step keeps its own slot. Omitted = every tick. */
  everyMs?: number;
}

/** Background work of the operations modules. Every step is bounded, idempotent and safe under overlapping ticks. */
export function businessSteps(): SweepStep[] {
  return [
    { name: "ticketing", run: () => runTicketingSweep() },
    { name: "waitlist_offers", run: () => expireWaitlistOffers() },
    { name: "class_holds", run: () => releaseUnpaidClassPlaces() },
    { name: "recruiting_offers", run: () => reconcileOffers(200) },
    { name: "recruiting_interviews", run: () => syncInterviewBookings(200) },
    { name: "learning_events", run: () => processLearningEvents(200) },
    { name: "fundraising", run: () => fundraisingTick() },
    { name: "restaurant", run: () => restaurantTick() },
    { name: "property", run: () => runPropertySweep() },
    { name: "tuition", run: () => runTuition(), everyMs: 15 * MINUTE_MS },
    { name: "payments", run: () => runPaymentsTick(), everyMs: 5 * MINUTE_MS },
    { name: "payment_plans", run: () => runPaymentPlansTick(100), everyMs: 5 * MINUTE_MS },
    { name: "reputation", run: () => runReputationTick(100), everyMs: 10 * MINUTE_MS },
    { name: "sales", run: () => runSalesTick() },
    { name: "bank_feeds", run: () => syncDueBankFeeds(20), everyMs: 15 * MINUTE_MS },
    { name: "pos_voids", run: () => recoverStaleVoids(), everyMs: 5 * MINUTE_MS },
    { name: "pos_refunds", run: () => settleOpenRefunds(), everyMs: 5 * MINUTE_MS },
    { name: "refund_catch_up", run: () => catchUpRefunds(), everyMs: HOUR_MS },
    // Last of the per-tick steps so entries include events emitted above.
    { name: "ledger", run: () => processLedgerEvents(200) },
    { name: "learning_drip", run: () => sendDripNotifications(200), everyMs: HOUR_MS },
    { name: "class_reminders", run: () => remindUpcomingClasses(), everyMs: HOUR_MS },
    // Seats enrolled students in sessions added since, and retries sessions that were full. Bounded, and each seat is claimed once.
    { name: "class_enrolments", run: () => seatAllEnrolments(), everyMs: 24 * HOUR_MS },
    { name: "job_reminders", run: () => remindUpcomingJobs(), everyMs: HOUR_MS },
    { name: "booking_reminders", run: () => remindUpcomingBookings(), everyMs: 15 * MINUTE_MS },
    { name: "contracts", run: () => runContractSweep(200), everyMs: HOUR_MS },
    { name: "spend", run: () => runSpendCron(), everyMs: HOUR_MS },
    { name: "sales_scoring", run: () => runSalesScoring(), everyMs: 15 * MINUTE_MS },
    { name: "sales_prune", run: () => runSalesPrune(), everyMs: 24 * HOUR_MS },
    { name: "missed_punches", run: () => sweepMissedPunches(200), everyMs: HOUR_MS },
    { name: "asset_depreciation", run: () => runDepreciationAll(), everyMs: HOUR_MS },
    { name: "asset_maintenance", run: () => runMaintenanceRemindersAll(3), everyMs: HOUR_MS },
  ];
}

export interface SweepResult {
  ran: number;
  failed: number;
  skipped: number;
}

/** Where the next tick starts, and when each throttled step last succeeded. */
export interface SweepState {
  next?: string | null;
  last?: Record<string, number>;
}
export interface SweepStore {
  load(): Promise<SweepState>;
  save(state: SweepState): Promise<void>;
}

const STATE_KEY = "cron:agents:business_sweeps";
export const systemStateStore: SweepStore = {
  load: async () => (await getSystemState<SweepState>(STATE_KEY))?.value ?? {},
  save: (s) => setSystemState(STATE_KEY, s),
};

/** Steps in the order this tick runs them: from `next` to the end, then the ones before it. */
export function rotate<T extends { name: string }>(steps: readonly T[], next: string | null | undefined): T[] {
  const i = next ? steps.findIndex((s) => s.name === next) : -1;
  return i <= 0 ? [...steps] : [...steps.slice(i), ...steps.slice(0, i)];
}

/**
 * Run the steps in order. One failing step never stops the others; once the time
 * budget is spent the rest wait for the next tick, which starts with them. The
 * resume point moves past a step BEFORE it runs, so a step that hangs until the
 * platform kills the request cannot starve the ones behind it. A throttled step
 * only uses up its slot when it succeeds, never when it was skipped or failed.
 */
export async function runBusinessSweeps(steps: SweepStep[], opts: { budgetMs?: number; now?: () => number; store?: SweepStore | null } = {}): Promise<SweepResult> {
  const now = opts.now ?? Date.now;
  const store = opts.store ?? null;
  const deadline = now() + (opts.budgetMs ?? 25_000);
  const out: SweepResult = { ran: 0, failed: 0, skipped: 0 };
  let state: SweepState = {};
  if (store) state = await store.load().catch(() => ({}));
  const last: Record<string, number> = { ...(state?.last ?? {}) };
  const save = async (next: string | null) => {
    if (store) await store.save({ next, last }).catch((err) => console.error("[cron/agents] sweep state not saved:", err));
  };
  const order = rotate(steps, state?.next);
  const due = order.filter((s) => !s.everyMs || !Number.isFinite(last[s.name]) || now() - last[s.name] >= s.everyMs);
  let resume: string | null = null;
  for (let i = 0; i < due.length; i++) {
    const step = due[i];
    if (now() >= deadline) {
      out.skipped++;
      resume = resume ?? step.name;
      continue;
    }
    const following = steps[(steps.indexOf(step) + 1) % steps.length];
    await save(following?.name ?? null);
    try {
      await step.run();
      out.ran++;
      if (step.everyMs) last[step.name] = now();
    } catch (err) {
      out.failed++;
      console.error(`[cron/agents] ${step.name} failed:`, err);
    }
  }
  await save(resume);
  return out;
}
