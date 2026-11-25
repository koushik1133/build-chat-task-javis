import { queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";

/**
 * Candidate-facing emails, all through the notification outbox (simulated
 * when email is not live). Bodies are plain text; nothing internal (stage
 * names, scorecards, rejection reasons) is ever included.
 */

export const CANDIDATE_EMAIL_KINDS = ["application_received", "interview_invite", "rejection"] as const;
export type CandidateEmailKind = (typeof CANDIDATE_EMAIL_KINDS)[number];

export async function orgName(dataId: string): Promise<string> {
  const org = await queryOne<{ name: string }>(`SELECT name FROM organizations WHERE owner_user_id = $1 LIMIT 1`, [dataId]).catch(() => null);
  return org?.name ?? "Our team";
}

export interface EmailParts {
  subject: string;
  body: string;
}

/** Pure template renderer (unit-tested). */
export function renderCandidateEmail(kind: CandidateEmailKind, v: { name: string; job: string; org: string; link?: string | null; slots?: string[]; when?: string | null; message?: string | null }): EmailParts {
  const first = v.name.trim().split(/\s+/)[0] || "there";
  const extra = v.message?.trim() ? `\n\n${v.message.trim().slice(0, 2000)}` : "";
  switch (kind) {
    case "application_received":
      return {
        subject: `We received your application — ${v.job}`,
        body: `Hi ${first},\n\nThanks for applying for ${v.job} at ${v.org}. Our team will review your application and get back to you.${extra}\n\n— ${v.org}`,
      };
    case "interview_invite": {
      const how = v.link
        ? `Pick a time that suits you here: ${v.link}`
        : v.slots?.length
          ? `We can offer these times:\n${v.slots.map((s) => `• ${s}`).join("\n")}\n\nReply to this email with the one that works best.`
          : v.when
            ? `Your interview is scheduled for ${v.when}.`
            : "We'll be in touch with times shortly.";
      return { subject: `Interview invitation — ${v.job}`, body: `Hi ${first},\n\nWe'd like to invite you to interview for ${v.job} at ${v.org}.\n\n${how}${extra}\n\n— ${v.org}` };
    }
    case "rejection":
      return {
        subject: `Your application for ${v.job}`,
        body: `Hi ${first},\n\nThank you for your interest in ${v.job} at ${v.org} and for the time you spent on your application. After careful consideration we won't be moving forward with your application this time.${extra}\n\nWe wish you every success.\n\n— ${v.org}`,
      };
  }
}

export async function sendCandidateEmail(
  dataId: string,
  kind: CandidateEmailKind,
  to: { email: string; name: string },
  v: { job: string; applicationId: string; link?: string | null; slots?: string[]; when?: string | null; message?: string | null }
): Promise<string | null> {
  if (!to.email || to.email.startsWith("erased:")) return null;
  const org = await orgName(dataId);
  const parts = renderCandidateEmail(kind, { name: to.name, job: v.job, org, link: v.link, slots: v.slots, when: v.when, message: v.message });
  return enqueueNotification(dataId, {
    channel: "email",
    recipient: to.email,
    subject: parts.subject,
    body: parts.body,
    data: { kind: `recruiting_${kind}`, application_id: v.applicationId, ...(v.link ? { url: v.link } : {}) },
  }).catch((err) => {
    console.error("[recruiting] email enqueue failed", err);
    return null;
  });
}
