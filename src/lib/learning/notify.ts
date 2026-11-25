import { queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { appOrigin, issueShareToken } from "@/lib/share-tokens";
import { businessName } from "@/lib/money/quotes";
import { logger } from "@/lib/log/logger";

/**
 * Learner emails (transactional: they relate to a course the learner bought or
 * was given). Customers get a fresh client-portal link; staff get the in-app
 * training page. Never throws.
 */

interface LearnerRef {
  id: string;
  contact_id: string | null;
  staff_id: string | null;
}

interface Recipient {
  name: string | null;
  email: string;
  link: string;
}

async function recipient(dataId: string, e: LearnerRef): Promise<Recipient | null> {
  if (e.contact_id) {
    const c = await queryOne<{ full_name: string | null; email: string | null }>(`SELECT full_name, email FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, e.contact_id]);
    const email = c?.email?.trim();
    if (!email) return null;
    const link = await issueShareToken(dataId, "portal", e.contact_id, 30);
    return { name: c?.full_name ?? null, email, link: `${appOrigin()}/p/c/${link.token}/learn/${e.id}` };
  }
  if (e.staff_id) {
    const s = await queryOne<{ display_name: string | null; email: string | null }>(`SELECT display_name, email FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, e.staff_id]);
    const email = s?.email?.trim();
    if (!email) return null;
    return { name: s?.display_name ?? null, email, link: `${appOrigin()}/learning/training/${e.id}` };
  }
  return null;
}

async function send(dataId: string, e: LearnerRef, kind: string, subject: string, body: (r: Recipient) => string, extra: Record<string, unknown> = {}): Promise<boolean> {
  try {
    const r = await recipient(dataId, e);
    if (!r) return false;
    const from = await businessName(dataId);
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: r.email,
      subject,
      body: `Hello${r.name ? ` ${r.name}` : ""},\n\n${body(r)}\n\n${from}`,
      data: { kind, category: "customers", transactional: true, enrollment_id: e.id, ...extra },
    });
    return true;
  } catch (err) {
    logger.warn("learning notification failed", { kind, err: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

export function notifyEnrolled(dataId: string, course: { id: string; title: string }, e: LearnerRef): Promise<boolean> {
  return send(dataId, e, "learning.enrolled", `You're enrolled: ${course.title}`, (r) => `You now have access to "${course.title}". Start learning here:\n${r.link}`, { course_id: course.id });
}

export function notifyLessonsUnlocked(dataId: string, course: { id: string; title: string }, e: LearnerRef, titles: string[]): Promise<boolean> {
  const list = titles.slice(0, 5).map((t) => `• ${t}`).join("\n");
  return send(dataId, e, "learning.drip_unlocked", `New lesson${titles.length === 1 ? "" : "s"} unlocked in ${course.title}`, (r) => `New content is ready in "${course.title}":\n${list}\n\nContinue here:\n${r.link}`, { course_id: course.id });
}

export function notifyGraded(dataId: string, course: { id: string; title: string }, e: LearnerRef, lessonTitle: string, passed: boolean, feedback: string | null): Promise<boolean> {
  const verdict = passed ? "has been approved" : "needs another look";
  return send(
    dataId,
    e,
    "learning.assignment_graded",
    `Assignment feedback: ${lessonTitle}`,
    (r) => `Your assignment "${lessonTitle}" in "${course.title}" ${verdict}.${feedback ? `\n\nFeedback:\n${feedback.slice(0, 2000)}` : ""}\n\nOpen the course:\n${r.link}`,
    { course_id: course.id }
  );
}

export function notifyCompleted(dataId: string, course: { id: string; title: string }, e: LearnerRef, verifyUrl: string | null): Promise<boolean> {
  return send(
    dataId,
    e,
    "learning.completed",
    `Congratulations — you completed ${course.title}`,
    (r) => `You have completed "${course.title}".${verifyUrl ? `\n\nYour certificate can be verified at:\n${verifyUrl}` : ""}\n\nDownload it from your course page:\n${r.link}`,
    { course_id: course.id }
  );
}
