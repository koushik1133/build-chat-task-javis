import { processReviewRequests } from "./campaigns";
import { syncDueSources } from "./sources";

/** Every 10 minutes: pull reviews from sources that are due (hourly each), queue and send review requests. */
export async function runReputationTick(limit = 100, now: Date = new Date()): Promise<{ sources: { synced: number; created: number; errors: number }; requests: { scanned: number; scheduled: number; sent: number; skipped: number } }> {
  return { sources: await syncDueSources(20, now), requests: await processReviewRequests(limit, now) };
}
