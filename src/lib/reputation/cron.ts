import { runAll } from "@/lib/cron/run-all";
import { processReviewRequests } from "./campaigns";
import { syncDueSources } from "./sources";

/** Every 10 minutes: pull reviews from sources that are due (hourly each), queue and send review requests. */
export async function runReputationTick(limit = 100, now: Date = new Date()): Promise<{ sources: { synced: number; created: number; errors: number }; requests: { scanned: number; scheduled: number; sent: number; skipped: number } }> {
  return runAll("reputation", { sources: () => syncDueSources(20, now), requests: () => processReviewRequests(limit, now) });
}
