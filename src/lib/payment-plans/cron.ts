import { runAll } from "@/lib/cron/run-all";
import { resumeCardCharges } from "./cards";
import { sweepDeposits } from "./deposits";
import { runDuePlans, type PlanSweepResult } from "./plans";

/** Every 5 to 10 minutes: due instalments, plan reminders, unpaid deposit holds, interrupted charges. Bounded and re-entrant. */
export async function runPaymentPlansTick(limit = 100, now: Date = new Date()): Promise<{ plans: PlanSweepResult; deposits: { expired: number; resumed: number; stuck_refunds: number }; cards: { resumed: number } }> {
  return runAll("payment-plans", { plans: () => runDuePlans(limit, now), deposits: () => sweepDeposits(limit, now), cards: () => resumeCardCharges(50, now) });
}
