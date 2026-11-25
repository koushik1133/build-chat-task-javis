import { queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import type { Locale } from "@/lib/i18n";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";

/**
 * Candidate-facing emails, all through the notification outbox (simulated
 * when email is not live). Bodies are plain text; nothing internal (stage
 * names, scorecards, rejection reasons) is ever included.
 */

export const CANDIDATE_EMAIL_KINDS = ["application_received", "interview_invite", "rejection"] as const;
export type CandidateEmailKind = (typeof CANDIDATE_EMAIL_KINDS)[number];

export async function orgName(dataId: string, locale: Locale = "en"): Promise<string> {
  const org = await queryOne<{ name: string }>(`SELECT name FROM organizations WHERE owner_user_id = $1 LIMIT 1`, [dataId]).catch(() => null);
  return org?.name ?? emailText("email.candidate.orgFallback", locale);
}

export interface EmailParts {
  subject: string;
  body: string;
}

/** Pure template renderer (unit-tested). English output is unchanged from before the catalog. */
export function renderCandidateEmail(
  kind: CandidateEmailKind,
  v: { name: string; job: string; org: string; link?: string | null; slots?: string[]; when?: string | null; message?: string | null },
  locale: Locale = "en"
): EmailParts {
  const name = v.name.trim().split(/\s+/)[0] || emailText("email.candidate.nameFallback", locale);
  const extra = v.message?.trim() ? `\n\n${v.message.trim().slice(0, 2000)}` : "";
  const base = { name, job: v.job, org: v.org, extra };
  switch (kind) {
    case "application_received":
      return pick(renderEmail("candidateReceived", locale, base));
    case "interview_invite": {
      const how = v.link
        ? emailText("email.candidateInterview.howLink", locale, { url: v.link })
        : v.slots?.length
          ? emailText("email.candidateInterview.howSlots", locale, { slots: v.slots.map((s) => `• ${s}`).join("\n") })
          : v.when
            ? emailText("email.candidateInterview.howWhen", locale, { when: v.when })
            : emailText("email.candidateInterview.howLater", locale);
      return pick(renderEmail("candidateInterview", locale, { ...base, how }));
    }
    case "rejection":
      return pick(renderEmail("candidateRejected", locale, base));
  }
}

const pick = (m: EmailParts): EmailParts => ({ subject: m.subject, body: m.body });

export async function sendCandidateEmail(
  dataId: string,
  kind: CandidateEmailKind,
  to: { email: string; name: string },
  v: { job: string; applicationId: string; link?: string | null; slots?: string[]; when?: string | null; message?: string | null }
): Promise<string | null> {
  if (!to.email || to.email.startsWith("erased:")) return null;
  const { locale } = await getRecipientI18n(dataId, { email: to.email });
  const org = await orgName(dataId, locale);
  const parts = renderCandidateEmail(kind, { name: to.name, job: v.job, org, link: v.link, slots: v.slots, when: v.when, message: v.message }, locale);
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
