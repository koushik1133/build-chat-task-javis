import { query } from "@/lib/dsql";
import { logger } from "@/lib/log/logger";
import { getFundSettings } from "./settings";
import { issueAnnualReceipts } from "./receipts";
import { sendPledgeReminders } from "./pledges";
import { chargeDueRecurringGifts, type RecurringRunResult } from "./recurring";
import { taxYearOf } from "./pure";

/**
 * Fundraising cron entry points (wire into /api/cron/agents; each is bounded and idempotent):
 *  - `chargeDueRecurringGifts(limit)` every tick
 *  - `sendPledgeReminders(limit)` every tick (claims each reminder once)
 *  - `runAnnualReceipts()` every tick; only acts in January (April for India's financial year)
 */

export { chargeDueRecurringGifts, sendPledgeReminders };

/**
 * Consolidated receipts for the tax year that just ended. Runs in the first month after the year closes
 * (January; April for orgs on the Indian financial year). Each tick issues up to `perOrg` receipts per org
 * and up to `orgLimit` orgs; issue keys make the sweep resumable.
 */
export async function runAnnualReceipts(now: Date = new Date(), opts: { orgLimit?: number; perOrg?: number } = {}): Promise<{ orgs: number; issued: number }> {
  const month = now.getUTCMonth();
  if (month !== 0 && month !== 3) return { orgs: 0, issued: 0 };
  const all = await query<{ user_id: string }>(`SELECT user_id FROM fund_settings WHERE annual_receipts = TRUE ORDER BY user_id ASC LIMIT 5000`);
  // A different window each five-minute slot, so every org gets its turn during the month.
  const size = Math.min(opts.orgLimit ?? 50, 200);
  const windows = Math.max(1, Math.ceil(all.length / size));
  const first = (Math.floor(now.getTime() / 300_000) % windows) * size;
  const orgs = all.slice(first, first + size);
  let issued = 0;
  let touched = 0;
  for (const o of orgs) {
    try {
      const s = await getFundSettings(o.user_id);
      const india = s.receipt_country === "IN";
      if ((india && month !== 3) || (!india && month !== 0)) continue;
      // The year that just closed: for January that is last calendar year; for April last financial year.
      const year = taxYearOf(new Date(now.getTime() - 40 * 86_400_000), s.receipt_country);
      const r = await issueAnnualReceipts(o.user_id, year, { limit: opts.perOrg ?? 200 });
      issued += r.issued;
      touched++;
    } catch (err) {
      logger.error("annual receipts failed", { org: o.user_id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return { orgs: touched, issued };
}

/** One call for the cron route. */
export async function fundraisingTick(now: Date = new Date()): Promise<{ recurring: RecurringRunResult; pledges: { reminded: number; overdue: number }; receipts: { orgs: number; issued: number } }> {
  const recurring = await chargeDueRecurringGifts(100, now);
  const pledges = await sendPledgeReminders(100, now);
  const receipts = await runAnnualReceipts(now);
  return { recurring, pledges, receipts };
}
