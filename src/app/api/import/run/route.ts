export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * POST /api/import/run {csv, target, mapping, dryRun?} → {inserted, skipped, errors[]}
 *
 * The original import endpoint, kept for API callers. It is the guided import (/api/import/guided) with no defaults:
 * the same permission check, plan limit, validation, job log and audit entry, so the two can never drift apart.
 * Segment settings above are literal because Next.js reads them from this file, not from the re-export.
 */
export { POST } from "../guided/route";
