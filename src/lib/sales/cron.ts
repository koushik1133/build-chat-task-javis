import { retrySubmissionActions } from "@/lib/forms/submit";
import { accrueCommissions } from "./commissions";
import { reconcileAcceptedQuotes } from "./deals";
import { pruneMissedCalls } from "./missed-call";
import { runLeadScoring } from "./scoring";

/** Every tick: form follow-up that did not finish, accepted quotes, commissions on newly paid invoices. */
export async function runSalesTick(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      out[name] = await run();
    } catch (err) {
      console.error(`[sales] ${name} failed:`, err);
      out[name] = "failed";
    }
  };
  await step("form_actions", () => retrySubmissionActions(50));
  await step("accepted_quotes", () => reconcileAcceptedQuotes(100));
  await step("commissions", () => accrueCommissions(200));
  return out;
}

/** Every 15 minutes or so: scores older than six hours, so decay and new activity show. */
export async function runSalesScoring(): Promise<Record<string, unknown>> {
  return { ...(await runLeadScoring(300)) };
}

/** Daily: old call rows. */
export async function runSalesPrune(): Promise<Record<string, unknown>> {
  return { missed_calls: await pruneMissedCalls() };
}
