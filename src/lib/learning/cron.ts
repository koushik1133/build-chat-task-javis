import { query, queryOne } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { logger } from "@/lib/log/logger";
import { enrollFromOrder, enrollFromSubscription } from "./enrollments";
import { orderedLessons, getCourse } from "./courses";
import { notifyLessonsUnlocked } from "./notify";
import { dripAnchor, newlyUnlocked } from "./pure";

/**
 * Cron work for the learning module (call once per worker tick):
 *  1. Event consumer past the `learning` cursor: `order.paid` → enrol buyers in
 *     linked courses; `membership.subscribed` / `membership.renewed` → enrol members
 *     in courses their plan unlocks. Enrolment is idempotent, so replays are safe.
 *  2. Drip notifications: email learners once per newly unlocked lesson.
 */

const CURSOR = "learning";
const EVENT_TYPES = ["order.paid", "membership.subscribed", "membership.renewed"] as const;

export interface LearningEventsResult {
  scanned: number;
  enrolled: number;
}

export async function processLearningEvents(limit = 200, budgetMs = 20_000): Promise<LearningEventsResult> {
  if (!(await tableExists("course_enrollments"))) return { scanned: 0, enrolled: 0 };
  const deadline = Date.now() + budgetMs;
  const cur = await queryOne<{ name: string }>(`SELECT name FROM learning_cursors WHERE name = $1`, [CURSOR]);
  if (!cur) {
    // First run: start a day back so a purchase made just before the module went live is still honoured.
    await query(`INSERT INTO learning_cursors (name, last_event_at, last_event_id, updated_at) VALUES ($1, NOW() - INTERVAL '1 day', '', NOW()) ON CONFLICT (name) DO NOTHING`, [CURSOR]);
  }
  const events = await query<{ id: string; user_id: string; type: string; entity_id: string }>(
    `SELECT e.id, e.user_id, e.type, e.entity_id FROM events e, learning_cursors c
      WHERE c.name = $1 AND e.type = ANY($3::text[]) AND (e.created_at > COALESCE(c.last_event_at, 'epoch'::timestamptz) OR (e.created_at = c.last_event_at AND e.id > COALESCE(c.last_event_id, '')))
      ORDER BY e.created_at ASC, e.id ASC LIMIT $2`,
    [CURSOR, Math.min(Math.max(limit, 1), 1000), [...EVENT_TYPES]]
  );
  let done = 0;
  let enrolled = 0;
  const hasCourses = new Map<string, boolean>();
  for (const evt of events) {
    if (done > 0 && Date.now() > deadline) break;
    done++;
    let any = hasCourses.get(evt.user_id);
    if (any === undefined) {
      any = Boolean(await queryOne(`SELECT 1 AS ok FROM courses WHERE user_id = $1 AND status = 'published' LIMIT 1`, [evt.user_id]));
      hasCourses.set(evt.user_id, any);
    }
    if (!any) continue;
    try {
      enrolled += evt.type === "order.paid" ? await enrollFromOrder(evt.user_id, evt.entity_id) : await enrollFromSubscription(evt.user_id, evt.entity_id);
    } catch (err) {
      // One bad event must not stall the cursor; log and move on (enrolment can be granted manually).
      logger.error("learning event failed", { type: evt.type, event_id: evt.id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  if (done > 0) {
    await query(`UPDATE learning_cursors SET last_event_at = (SELECT created_at FROM events WHERE id = $2), last_event_id = $2, updated_at = NOW() WHERE name = $1`, [CURSOR, events[done - 1].id]);
  }
  return { scanned: done, enrolled };
}

/** Lessons that unlocked more than this long ago are not announced (avoids a flood after imports or long outages). */
const MAX_LOOKBACK_MS = 3 * 86_400_000;

export async function sendDripNotifications(limit = 200, now: Date = new Date()): Promise<{ checked: number; notified: number }> {
  if (!(await tableExists("learning_drip_notices"))) return { checked: 0, notified: 0 };
  // Only enrolments in courses that actually drip, least-recently checked first, at most hourly each.
  const rows = await query<{ id: string; user_id: string; course_id: string; contact_id: string | null; staff_id: string | null; enrolled_at: string | Date; cohort_id: string | null; drip_checked_at: string | Date | null; cohort_start: string | null }>(
    `SELECT e.id, e.user_id, e.course_id, e.contact_id, e.staff_id, e.enrolled_at, e.cohort_id, e.drip_checked_at, ch.start_date::text AS cohort_start
       FROM course_enrollments e
       LEFT JOIN course_cohorts ch ON ch.id = e.cohort_id AND ch.user_id = e.user_id
      WHERE e.status = 'active' AND (e.drip_checked_at IS NULL OR e.drip_checked_at < $1)
        AND EXISTS (SELECT 1 FROM lessons l WHERE l.user_id = e.user_id AND l.course_id = e.course_id AND l.drip_days > 0)
        AND EXISTS (SELECT 1 FROM courses c WHERE c.user_id = e.user_id AND c.id = e.course_id AND c.status = 'published')
      ORDER BY e.drip_checked_at ASC NULLS FIRST LIMIT $2`,
    [new Date(now.getTime() - 3_600_000).toISOString(), Math.min(Math.max(limit, 1), 500)]
  );
  let notified = 0;
  for (const r of rows) {
    try {
      const lessons = await orderedLessons(r.user_id, r.course_id);
      const anchor = dripAnchor(r.enrolled_at, r.cohort_start);
      const since = new Date(Math.max(r.drip_checked_at ? new Date(r.drip_checked_at).getTime() : 0, now.getTime() - MAX_LOOKBACK_MS, anchor.getTime()));
      const fresh = newlyUnlocked(lessons, anchor, since, now);
      const claimed: string[] = [];
      for (const lessonId of fresh) {
        const ins = await query<{ lesson_id: string }>(
          `INSERT INTO learning_drip_notices (user_id, enrollment_id, lesson_id) VALUES ($1, $2, $3) ON CONFLICT (user_id, enrollment_id, lesson_id) DO NOTHING RETURNING lesson_id`,
          [r.user_id, r.id, lessonId]
        );
        if (ins[0]) claimed.push(lessonId);
      }
      if (claimed.length > 0) {
        const course = await getCourse(r.user_id, r.course_id);
        if (course && (await notifyLessonsUnlocked(r.user_id, course, r, lessons.filter((l) => claimed.includes(l.id)).map((l) => l.title)))) notified++;
      }
      await query(`UPDATE course_enrollments SET drip_checked_at = $3 WHERE user_id = $1 AND id = $2`, [r.user_id, r.id, now.toISOString()]);
    } catch (err) {
      logger.warn("drip check failed", { enrollment_id: r.id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return { checked: rows.length, notified };
}

/** One call per cron tick. Never throws. */
export async function runLearningTick(): Promise<{ events: LearningEventsResult; drip: { checked: number; notified: number } }> {
  const events = await processLearningEvents(200).catch((err: unknown) => {
    logger.error("learning events tick failed", { err: err instanceof Error ? err.message : String(err) });
    return { scanned: 0, enrolled: 0 };
  });
  const drip = await sendDripNotifications(200).catch((err: unknown) => {
    logger.error("learning drip tick failed", { err: err instanceof Error ? err.message : String(err) });
    return { checked: 0, notified: 0 };
  });
  return { events, drip };
}
