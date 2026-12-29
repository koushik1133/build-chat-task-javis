import { randomUUID, timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { claimJobs, completeJob, failJob, parsePayload } from "@/lib/agents/queue";
import { executeRun, resumeRun } from "@/lib/agents/runner";
import { promoteDueTriggers } from "@/lib/agents/triggers";
import { ensureToolsLoaded } from "@/lib/agents/tools";
import { drainOutbox } from "@/lib/notifications/outbox";
import { runAutomationTick } from "@/lib/automations/tick";
import { publishDuePosts } from "@/lib/social/publish-due";
import { runSlaSweep } from "@/lib/helpdesk/tickets";
import { deliverPending, fanOutNewEvents } from "@/lib/webhooks/dispatch";
import { expireQuotes } from "@/lib/money/quotes";
import { sendQuoteFollowups } from "@/lib/money/quote-followups";
import { syncDueAccounts } from "@/lib/mail/sync";
import { dialNext } from "@/lib/voice/dialer";
import { pruneRateLimits } from "@/lib/request-limits";
import { getSystemState, recordCronTick, setSystemState } from "@/lib/system/state";
import { captureError } from "@/lib/errors/capture";
import { processAccountingEvents, pullDue, pushDue } from "@/lib/accounting/sync";
import { remindDueSoon } from "@/lib/privacy/dsr";
import { applyRetention } from "@/lib/privacy/retention";
import { markOverdue, sendReminders } from "@/lib/money/dunning";
import { runDueSchedules } from "@/lib/money/recurring";
import { businessSteps, runBusinessSweeps, systemStateStore } from "@/lib/cron/business-sweeps";
import { pruneVitals } from "@/lib/vitals";
import { sendDueDigests, sendDueReportSchedules } from "@/lib/reports/digest";
import { expireDocuments } from "@/lib/documents/documents";
import { markOverdueTasks } from "@/lib/projects/overdue";
import { abandonedCartSweep } from "@/lib/storefront/cart";
import { sendBatch, syncDeliveryStatuses } from "@/lib/marketing/campaigns";
import { enrollAudienceJoins, runDueEnrollments } from "@/lib/marketing/sequences";
import { purgeDeletedAttachments } from "@/lib/attachments/store";
import { remindUpcomingShifts } from "@/lib/workforce/shifts";
import { processCalendarEvents, syncDue as calendarSyncDue } from "@/lib/calsync/sync";
import { processChatEvents } from "@/lib/chatops/process";
import { processAlerts } from "@/lib/alerts/process";
import { runPendingMigrations } from "@/lib/db/migrate";
import { grantMonthlyCredits, renewDue } from "@/lib/plans/cron";
import { billDue, sweepExpiring } from "@/lib/memberships/billing";
import { advanceSimulated, syncTracking } from "@/lib/shipping/tracking";
import { taxFilingReminders } from "@/lib/tax-compliance/reminders";
import { processEngagementEvents } from "@/lib/engagement/surveys";
import { expirePoints } from "@/lib/engagement/loyalty";
import { expireGiftCards } from "@/lib/engagement/giftcards";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { recordCronMetrics } from "@/lib/metrics/registry";
import type { JobRow } from "@/lib/agents/types";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * How far into the tick (60 s at most) each long step may still start new work. Whatever is left waits for the next
 * tick; the end is kept free so that messages written during this tick also leave in it.
 */
const FIRST_OUTBOX_MS = 10_000;
const AUTOMATIONS_MS = 20_000;
const SOCIAL_MS = 22_000;
/** Stop claiming new jobs once a tick has been running this long. */
const DRAIN_BUDGET_MS = 35_000;
const SWEEPS_END_MS = 48_000;
/** The last outbox pass starts by now, whether or not the steps before it are done. */
const STEPS_END_MS = 50_000;
const LAST_OUTBOX_MS = 55_000;
/** Steps still running after it get until here; then the tick answers, before the host cuts it off. */
const ANSWER_MS = 57_000;
const OUTBOX_BATCH = 50;
const CLAIM_BATCH = 5;

/**
 * Retention sweeps and DSR reminders are day-granular work that scans every
 * org's policies; running them on every (minute) tick is wasted load. They run
 * at most once per hour, gated by a system_state timestamp shared across
 * instances. Any failure reading the gate falls back to running (old behaviour).
 */
const HOURLY_KEY = "cron:agents:hourly_jobs";
const HOURLY_MS = 60 * 60 * 1000;

async function claimHourlySlot(now: Date): Promise<boolean> {
  try {
    const prev = await getSystemState<{ at?: string }>(HOURLY_KEY);
    const at = prev?.value?.at ? Date.parse(prev.value.at) : Number.NaN;
    if (Number.isFinite(at) && now.getTime() - at < HOURLY_MS) return false;
    await setSystemState(HOURLY_KEY, { at: now.toISOString() });
    return true;
  } catch (err) {
    console.warn("[cron/agents] hourly gate unavailable; running hourly jobs:", err instanceof Error ? err.message : err);
    return true;
  }
}

type PlaybookModule = {
  runPlaybook?: (userId: string, playbookId: string, entityId?: string) => Promise<unknown>;
  runPlaybookDetectors?: (userId?: string) => Promise<unknown>;
};

/** The playbooks module is loaded separately; load it lazily so a broken module only fails playbook jobs. */
async function loadPlaybooks(): Promise<PlaybookModule | null> {
  try {
    return (await import("@/lib/agents/playbooks")) as PlaybookModule;
  } catch {
    return null;
  }
}

async function processJob(job: JobRow): Promise<"done" | "failed"> {
  const payload = parsePayload(job);
  if (!payload) throw new Error("unparseable job payload");

  switch (payload.kind) {
    case "run": {
      const out = await executeRun(payload.runId, job.locked_by ?? "cron");
      if (out.status === "failed") throw new Error(out.error);
      return "done";
    }
    case "resume": {
      const out = await resumeRun(payload.runId, payload.approvalId, job.locked_by ?? "cron");
      if (out.status === "failed") throw new Error(out.error);
      return "done";
    }
    case "eval": {
      const { executeEvalRun } = await import("@/lib/evals/run");
      const out = await executeEvalRun(payload.evalRunId);
      if (out?.status === "failed") throw new Error(out.error ?? "eval failed");
      return "done";
    }
    case "playbook": {
      const mod = await loadPlaybooks();
      if (!mod?.runPlaybook) throw new Error("playbooks module not available");
      await mod.runPlaybook(job.user_id, payload.playbookId, payload.entityId);
      return "done";
    }
    case "outbox":
      return "done"; // no-op kept for older queued jobs
    default:
      throw new Error(`unknown job kind ${(payload as { kind: string }).kind}`);
  }
}

const newCounts = () => ({ promoted: 0, claimed: 0, done: 0, failed: 0, dead: 0, outbox: 0, outbox_last: 0, automations_queued: 0, automations_ran: 0, automations_failed: 0, social_published: 0, social_failed: 0, sla: 0, quotes_expired: 0, quote_followups: 0, webhooks_fanout: 0, webhooks: 0, mail: 0, calls: 0, accounting_events: 0, accounting_push: 0, accounting_pull: 0, privacy_reminders: 0, retention: 0, invoices_overdue: 0, invoice_reminders: 0, recurring_invoices: 0, report_schedules: 0, digests: 0, documents_expired: 0, tasks_overdue: 0, carts_abandoned: 0, marketing_sent: 0, marketing_delivery: 0, sequence_steps: 0, sequence_joins: 0, attachments_purged: 0, shift_reminders: 0, calsync_events: 0, calsync_synced: 0, chat_events: 0, alerts: 0, migrations_applied: 0, migrations_remaining: 0, plans_renewed: 0, plan_credits: 0, memberships_billed: 0, memberships_swept: 0, shipments_advanced: 0, shipments_synced: 0, tax_reminders: 0, engagement_events: 0, points_expired: 0, gift_cards_expired: 0, business_ran: 0, business_failed: 0, business_skipped: 0, hourly_ran: 0, unfinished: 0, ms: 0 });

/** Resolves to false after `ms`. */
const pause = (ms: number) => new Promise<false>((resolve) => { setTimeout(() => resolve(false), Math.max(0, ms)).unref(); });

/** Everything between the two outbox passes. A step that fails is logged and the next one still runs. */
async function runSteps(counts: ReturnType<typeof newCounts>, tickStart: number, worked: number, workerId: string): Promise<void> {
  try {
    const a = await runAutomationTick(worked + AUTOMATIONS_MS);
    counts.automations_queued = a.v2.fanout + a.v2.schedules;
    counts.automations_ran = a.v2.done + a.v2.waiting + a.v2.resumed + a.ran.length;
    counts.automations_failed = a.v2.failed;
  } catch (err) {
    console.error("[cron/agents] automations failed:", err);
  }
  try {
    const social = await publishDuePosts(worked + SOCIAL_MS);
    counts.social_published = social.published.length;
    counts.social_failed = social.failed.length;
  } catch (err) {
    console.error("[cron/agents] social publishing failed:", err);
  }

  try {
    const promoted = await promoteDueTriggers(new Date());
    counts.promoted = promoted.promoted;
  } catch (err) {
    console.error("[cron/agents] promoteDueTriggers failed:", err);
  }

  try {
    const mod = await loadPlaybooks();
    if (mod?.runPlaybookDetectors) await mod.runPlaybookDetectors();
  } catch (err) {
    console.error("[cron/agents] playbook detectors failed:", err);
  }

  while (Date.now() - tickStart < DRAIN_BUDGET_MS) {
    const jobs = await claimJobs(workerId, CLAIM_BATCH).catch((err) => {
      console.error("[cron/agents] claim failed:", err);
      return [] as JobRow[];
    });
    if (jobs.length === 0) break;
    counts.claimed += jobs.length;

    for (const job of jobs) {
      try {
        await processJob(job);
        await completeJob(job.id);
        counts.done++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[cron/agents] job ${job.id} (${job.kind}) failed:`, message);
        void captureError(err, { route: "/api/cron/agents", method: "POST", status: 500 });
        const fate = await failJob(job, message).catch(() => "retry" as const);
        if (fate === "dead") counts.dead++;
        else counts.failed++;
      }
      if (Date.now() - tickStart >= DRAIN_BUDGET_MS) break;
    }
  }

  try {
    const sla = await runSlaSweep(200);
    counts.sla = sla.breachedFirstResponse + sla.breachedResolution;
  } catch (err) {
    console.error("[cron/agents] SLA sweep failed:", err);
  }

  try { counts.quotes_expired = (await expireQuotes(200)).expired; } catch (err) { console.error("[cron/agents] quote expiry sweep failed:", err); }
  try { counts.quote_followups = (await sendQuoteFollowups(100)).sent; } catch (err) { console.error("[cron/agents] quote follow-ups failed:", err); }
  try { counts.webhooks_fanout = (await fanOutNewEvents(200)).created; } catch (err) { console.error("[cron/agents] webhook fan-out failed:", err); }
  try { counts.webhooks = (await deliverPending(50)).delivered; } catch (err) { console.error("[cron/agents] webhook delivery failed:", err); }
  try { counts.mail = (await syncDueAccounts(20)).claimed; } catch (err) { console.error("[cron/agents] mail sync failed:", err); }
  try { counts.calls = (await dialNext(20)).dialed; } catch (err) { console.error("[cron/agents] dialer failed:", err); }

  try { counts.accounting_events = (await processAccountingEvents(200)).pushed; } catch (err) { console.error("[cron/agents] accounting events failed:", err); }
  try { counts.accounting_push = (await pushDue(50)).pushed; } catch (err) { console.error("[cron/agents] accounting push failed:", err); }
  try { counts.accounting_pull = (await pullDue(10)).recorded; } catch (err) { console.error("[cron/agents] accounting pull failed:", err); }
  let hourlyFailed = false;
  const hourly = async (name: string, run: () => Promise<unknown>) => {
    try { await run(); } catch (err) { hourlyFailed = true; console.error(`[cron/agents] ${name} failed:`, err); }
  };
  if (await claimHourlySlot(new Date())) {
    counts.hourly_ran = 1;
    await hourly("privacy reminders", async () => { counts.privacy_reminders = (await remindDueSoon(200)).reminded; });
    await hourly("retention", async () => { counts.retention = Object.values((await applyRetention(500)).affected).reduce((a, b) => a + b, 0); });
    await pruneVitals(30).catch(() => 0);
    await hourly("attachment purge", async () => { counts.attachments_purged = (await purgeDeletedAttachments(30)).purged; });
    await hourly("shift reminders", async () => { counts.shift_reminders = (await remindUpcomingShifts(200)).reminded; });
    await hourly("digests", async () => { counts.digests = (await sendDueDigests(50)).sent; });
  }
  try { counts.report_schedules = (await sendDueReportSchedules(20)).sent; } catch (err) { console.error("[cron/agents] report schedules failed:", err); }
  try { counts.tasks_overdue = (await markOverdueTasks(200)).notified; } catch (err) { console.error("[cron/agents] task overdue sweep failed:", err); }
  try { counts.carts_abandoned = (await abandonedCartSweep(100)).emitted; } catch (err) { console.error("[cron/agents] abandoned cart sweep failed:", err); }
  try { counts.marketing_sent = (await sendBatch(100)).sent; } catch (err) { console.error("[cron/agents] marketing send failed:", err); }
  try { counts.sequence_steps = (await runDueEnrollments(100)).sent; } catch (err) { console.error("[cron/agents] sequence steps failed:", err); }
  try { counts.sequence_joins = (await enrollAudienceJoins(200)).enrolled; } catch (err) { console.error("[cron/agents] sequence joins failed:", err); }
  try { counts.marketing_delivery = (await syncDeliveryStatuses(500)).delivered; } catch (err) { console.error("[cron/agents] marketing delivery sync failed:", err); }
  try { counts.calsync_events = (await processCalendarEvents(200)).pushed; } catch (err) { console.error("[cron/agents] calendar events failed:", err); }
  try { counts.calsync_synced = (await calendarSyncDue(20)).synced; } catch (err) { console.error("[cron/agents] calendar sync failed:", err); }
  try { counts.chat_events = (await processChatEvents(200)).sent; } catch (err) { console.error("[cron/agents] chat events failed:", err); }
  try { counts.plans_renewed = (await renewDue(100)).renewed; } catch (err) { console.error("[cron/agents] plan renewals failed:", err); }
  try { counts.plan_credits = (await grantMonthlyCredits(100)).granted; } catch (err) { console.error("[cron/agents] plan credit grants failed:", err); }
  try { const r = await billDue(100); counts.memberships_billed = r.invoiced; } catch (err) { console.error("[cron/agents] membership billing failed:", err); }
  try { const r = await sweepExpiring(100); counts.memberships_swept = r.trial_reminders + r.incomplete_expired; } catch (err) { console.error("[cron/agents] membership sweep failed:", err); }
  try { counts.shipments_advanced = (await advanceSimulated(100)).shipments; } catch (err) { console.error("[cron/agents] simulated shipping failed:", err); }
  try { counts.shipments_synced = (await syncTracking(50)).polled; } catch (err) { console.error("[cron/agents] tracking sync failed:", err); }
  try { const r = await processEngagementEvents(200); counts.engagement_events = r.scheduled + r.sent; } catch (err) { console.error("[cron/agents] engagement events failed:", err); }
  try { counts.points_expired = (await expirePoints(200)).expired; } catch (err) { console.error("[cron/agents] points expiry failed:", err); }
  try { counts.gift_cards_expired = await expireGiftCards(100); } catch (err) { console.error("[cron/agents] gift card expiry failed:", err); }
  if (counts.hourly_ran) await hourly("tax reminders", async () => { counts.tax_reminders = (await taxFilingReminders(100)).emitted; });
  // Every one of them can run again: after a failure they do so in ten minutes, not in an hour.
  if (hourlyFailed) await setSystemState(HOURLY_KEY, { at: new Date(Date.now() - HOURLY_MS + 10 * 60_000).toISOString() }).catch(() => undefined);
  try { counts.alerts = (await processAlerts(50)).evaluated; } catch (err) { console.error("[cron/agents] alerts failed:", err); }
  try { counts.documents_expired = (await expireDocuments(200)).expired; } catch (err) { console.error("[cron/agents] document expiry failed:", err); }
  try { counts.invoices_overdue = (await markOverdue(200)).marked; } catch (err) { console.error("[cron/agents] overdue sweep failed:", err); }
  try { counts.invoice_reminders = (await sendReminders(100)).sent; } catch (err) { console.error("[cron/agents] reminder sweep failed:", err); }
  try { counts.recurring_invoices = (await runDueSchedules(50)).created; } catch (err) { console.error("[cron/agents] recurring sweep failed:", err); }
  // Throttled steps keep their own slot (not the shared hourly one), so a step skipped for time runs next tick, not next hour.
  try {
    const sweeps = await runBusinessSweeps(businessSteps(), { budgetMs: Math.max(3_000, Math.min(25_000, SWEEPS_END_MS - (Date.now() - tickStart))), store: systemStateStore });
    counts.business_ran = sweeps.ran;
    counts.business_failed = sweeps.failed;
    counts.business_skipped = sweeps.skipped;
  } catch (err) {
    console.error("[cron/agents] business sweeps failed:", err);
  }
  await pruneRateLimits().catch(() => 0);
}

async function handleTick(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 503 });
  }
  const auth = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (auth.length !== want.length || !timingSafeEqual(auth, want)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try { ensureToolsLoaded(); } catch (err) { console.error("[cron/agents] loading tools failed:", err); }
  const tickStart = Date.now();
  const workerId = `cron-${randomUUID().slice(0, 8)}`;

  const counts = newCounts();

  // Optional self-migration so a hosted deployment keeps its schema current without a shell.
  if (process.env.AUTO_MIGRATE === "1") {
    try {
      const m = await runPendingMigrations({ budgetMs: 20_000 });
      counts.migrations_applied = m.applied;
      counts.migrations_remaining = m.remaining;
      if (m.failed.length) console.error("[cron/agents] migration failures:", m.failed.slice(0, 3));
    } catch (err) {
      console.error("[cron/agents] auto-migrate failed:", err);
    }
  }

  // People are waiting for these, so they go before anything that can take long.
  const worked = Date.now(); // time an optional migration took does not count against the first steps
  try { counts.outbox = (await drainOutbox(OUTBOX_BATCH, worked + FIRST_OUTBOX_MS)).claimed; } catch (err) { console.error("[cron/agents] outbox drain failed:", err); }
  // One slow step (a long agent run, a mailbox that hangs) must not use up the time kept for the last outbox pass.
  const steps = runSteps(counts, tickStart, worked, workerId).then(() => true, (err) => { console.error("[cron/agents] steps stopped early:", err); return true; });
  const finished = await Promise.race([steps, pause(tickStart + STEPS_END_MS - Date.now())]);

  // Reminders, receipts and digests written above leave now, not on the next tick (which may be hours away).
  try {
    const until = tickStart + LAST_OUTBOX_MS;
    while (Date.now() < until) {
      const { claimed, more } = await drainOutbox(OUTBOX_BATCH, until);
      counts.outbox_last += claimed;
      if (!more) break;
    }
  } catch (err) {
    console.error("[cron/agents] last outbox drain failed:", err);
  }

  if (!finished && !(await Promise.race([steps, pause(tickStart + ANSWER_MS - Date.now())]))) {
    counts.unfinished = 1;
    console.warn("[cron/agents] some steps were still running when the tick had to end");
  }

  counts.ms = Date.now() - tickStart;
  await recordCronTick(counts).catch(() => undefined);
  try { recordCronMetrics(counts.ms, counts); } catch { /* metrics are best-effort */ }
  return NextResponse.json({ ok: true, worker: workerId, ...counts, server_time: new Date().toISOString() });
}

async function getTick(req: Request) {
  try {
    return await handleTick(req);
  } catch (err) {
    logger.error("cron tick unhandled", { err, route: "/api/cron/agents" });
    return NextResponse.json({ error: "cron failed" }, { status: 500 });
  }
}

async function postTick(req: Request) {
  try {
    return await handleTick(req);
  } catch (err) {
    logger.error("cron tick unhandled", { err, route: "/api/cron/agents" });
    return NextResponse.json({ error: "cron failed" }, { status: 500 });
  }
}

export const GET = withRequestContext(getTick, { route: "/api/cron/agents" });
export const POST = withRequestContext(postTick, { route: "/api/cron/agents" });
