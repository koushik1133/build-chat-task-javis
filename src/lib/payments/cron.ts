import { settleUnknownCharges } from "./charges";
import { resumeHolds } from "./holds";
import { settleUnknownRefunds } from "./refunds";
import { sweepSetups } from "./setups";

/** Every 5 to 10 minutes: charges and refunds without an outcome, saved cards whose webhook never came, interrupted decisions. Bounded and re-entrant. */
export async function runPaymentsTick(limit = 50, now: Date = new Date()): Promise<{ charges: { checked: number; settled: number }; refunds: { checked: number; settled: number }; setups: { checked: number; completed: number; expired: number }; holds: { resumed: number } }> {
  return { charges: await settleUnknownCharges(limit, now), refunds: await settleUnknownRefunds(limit, now), setups: await sweepSetups(25, now), holds: await resumeHolds(limit, now) };
}
