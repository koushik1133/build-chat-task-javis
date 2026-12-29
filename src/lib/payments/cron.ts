import { runAll } from "@/lib/cron/run-all";
import { finishSentRefunds } from "@/lib/money/credit-notes";
import { settleUnknownCharges } from "./charges";
import { resumeHolds } from "./holds";
import { settleUnknownRefunds } from "./refunds";
import { sweepSetups } from "./setups";

/** Every 5 to 10 minutes: charges and refunds without an outcome, refunds that were sent but cut off before the invoice was updated, saved cards whose webhook never came, interrupted decisions. Bounded and re-entrant. */
export async function runPaymentsTick(limit = 50, now: Date = new Date()): Promise<{ charges: { checked: number; settled: number }; refunds: { checked: number; settled: number }; refundFollowUps: { checked: number; finished: number }; setups: { checked: number; completed: number; expired: number }; holds: { resumed: number } }> {
  return runAll("payments", { charges: () => settleUnknownCharges(limit, now), refunds: () => settleUnknownRefunds(limit, now), refundFollowUps: () => finishSentRefunds(limit, now), setups: () => sweepSetups(25, now), holds: () => resumeHolds(limit, now) });
}
