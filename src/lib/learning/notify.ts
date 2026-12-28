import { queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { appOrigin, issueShareToken } from "@/lib/share-tokens";
import { businessName } from "@/lib/money/quotes";
import { emailText, renderEmail } from "@/lib/i18n/email";
import type { I18nBundle } from "@/lib/i18n/public";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { logger } from "@/lib/log/logger";

/**
 * Learner emails (transactional: they relate to a course the learner bought or
 * was given). Customers get a fresh client-portal link; staff get the in-app
 * training page. Never throws.
 */

type MessageI18n = Pick<I18nBundle, "locale" | "tn">;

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

async function send(dataId: string, e: LearnerRef, kind: string, message: (r: Recipient, i18n: MessageI18n) => { subject: string; body: string }, extra: Record<string, unknown> = {}): Promise<boolean> {
  try {
    const r = await recipient(dataId, e);
    if (!r) return false;
    const i18n = await getRecipientI18n(dataId, e.contact_id ? { contactId: e.contact_id } : { email: r.email });
    const from = await businessName(dataId);
    const m = message(r, i18n);
    const greeting = r.name ? emailText("email.customerGreeting.named", i18n.locale, { name: r.name }) : emailText("email.customerGreeting.anon", i18n.locale);
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: r.email,
      subject: m.subject,
      body: `${greeting}\n\n${m.body}\n\n${from}`,
      data: { kind, category: "customers", transactional: true, enrollment_id: e.id, ...extra },
    });
    return true;
  } catch (err) {
    logger.warn("learning notification failed", { kind, err: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

export function notifyEnrolled(dataId: string, course: { id: string; title: string }, e: LearnerRef): Promise<boolean> {
  return send(dataId, e, "learning.enrolled", (r, i18n) => renderEmail("courseEnrolled", i18n.locale, { course: course.title, url: r.link }), { course_id: course.id });
}

export function notifyLessonsUnlocked(dataId: string, course: { id: string; title: string }, e: LearnerRef, titles: string[]): Promise<boolean> {
  const list = titles.slice(0, 5).map((t) => `• ${t}`).join("\n");
  return send(
    dataId,
    e,
    "learning.drip_unlocked",
    (r, i18n) => ({ subject: i18n.tn("email.courseUnlocked.title", titles.length, { course: course.title }), body: emailText("email.courseUnlocked.text", i18n.locale, { course: course.title, list, url: r.link }) }),
    { course_id: course.id }
  );
}

export function notifyGraded(dataId: string, course: { id: string; title: string }, e: LearnerRef, lessonTitle: string, passed: boolean, feedback: string | null): Promise<boolean> {
  return send(
    dataId,
    e,
    "learning.assignment_graded",
    (r, i18n) =>
      renderEmail("courseGraded", i18n.locale, {
        lesson: lessonTitle,
        verdict: emailText(passed ? "email.courseGraded.approved" : "email.courseGraded.revision", i18n.locale, { lesson: lessonTitle, course: course.title }),
        feedbackLine: feedback ? emailText("email.courseGraded.feedbackLine", i18n.locale, { feedback: feedback.slice(0, 2000) }) : "",
        url: r.link,
      }),
    { course_id: course.id }
  );
}

export function notifyCompleted(dataId: string, course: { id: string; title: string }, e: LearnerRef, verifyUrl: string | null): Promise<boolean> {
  return send(
    dataId,
    e,
    "learning.completed",
    (r, i18n) =>
      renderEmail("courseCompleted", i18n.locale, {
        course: course.title,
        verifyLine: verifyUrl ? emailText("email.courseCompleted.verifyLine", i18n.locale, { url: verifyUrl }) : "",
        url: r.link,
      }),
    { course_id: course.id }
  );
}
