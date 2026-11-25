import { tableExists } from "@/lib/table-exists";
import { resumeDepositReleases } from "./deposits";
import { resumeHires } from "./hire";
import { syncDueFeeds } from "./ics";
import { sweepLeases } from "./leasing";
import { applyLateFees, runRent } from "./rent";
import { expireStayHolds } from "./stays";

/**
 * Property background work (call `runPropertySweep` from the cron tick, every 1–5 minutes). Each step is
 * claimed row by row, bounded, and independent: one failing step does not stop the others.
 *   stay holds     expire unpaid holds, confirm paid ones the hook missed
 *   leases         e-sign outcome, start, end, renewal reminders
 *   rent           plan and invoice what falls due in the next week, then late fees
 *   deposits, hire releases, refunds and final bills a crash interrupted
 *   calendars      imported feeds not read for 30 minutes
 */
export interface PropertySweepResult {
  holds_expired: number;
  leases: { signed: number; ended: number; reminded: number };
  rent: { planned: number; invoiced: number };
  late_fees: number;
  feeds: { synced: number; failed: number };
}

async function step<T>(name: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    console.error(`[property] ${name} sweep failed:`, err);
    return fallback;
  }
}

export async function runPropertySweep(now: Date = new Date()): Promise<PropertySweepResult> {
  const out: PropertySweepResult = { holds_expired: 0, leases: { signed: 0, ended: 0, reminded: 0 }, rent: { planned: 0, invoiced: 0 }, late_fees: 0, feeds: { synced: 0, failed: 0 } };
  if (!(await tableExists("prop_units"))) return out;
  out.holds_expired = await step("stay holds", () => expireStayHolds(), 0);
  out.leases = await step("leases", () => sweepLeases(now), out.leases);
  out.rent = await step("rent", () => runRent(now), out.rent);
  out.late_fees = await step("late fees", () => applyLateFees(now), 0);
  await step("deposit releases", () => resumeDepositReleases(now), 0);
  await step("hire", () => resumeHires(now), { billed: 0, refunds: 0 });
  out.feeds = await step("calendars", () => syncDueFeeds(), out.feeds);
  return out;
}
