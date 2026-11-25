import { getRecipientI18n } from "@/lib/i18n/public-server";
import { emailText, type EmailKey } from "@/lib/i18n/email";
import { dispatch } from "@/lib/notifications/channels";
import { enqueueNotification } from "@/lib/notifications/outbox";

/**
 * Account security emails. They are filed under the person's own (personal) workspace, so no other workspace's
 * administrators can read them in an outbox. They ignore notification preferences on purpose.
 */
export type SecurityEmail = "newDevice" | "twoStepOn" | "twoStepOff" | "recoveryUsed" | "codesReplaced" | "resetRequested" | "resetDone" | "signedOutAll" | "ownerTransferred";

export function accountSecurityUrl(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/$/, "");
  return `${base}/settings/security`;
}

async function render(userId: string, email: string, kind: SecurityEmail | "code", vars: Record<string, string>): Promise<{ subject: string; body: string }> {
  const locale = await getRecipientI18n(userId, { email }).then((i) => i.locale).catch(() => "en" as const);
  const message = emailText(`email.security.${kind}.body` as EmailKey, locale, vars);
  return {
    subject: emailText(`email.security.${kind}.subject` as EmailKey, locale, vars),
    body: emailText("email.security.wrap" as EmailKey, locale, { message, email, url: accountSecurityUrl() }),
  };
}

/** Queue one. Never throws: the action it reports has already happened. */
export async function sendSecurityEmail(userId: string, email: string, kind: SecurityEmail, vars: Record<string, string> = {}): Promise<void> {
  try {
    const m = await render(userId, email, kind, vars);
    await enqueueNotification(userId, { channel: "email", recipient: email, subject: m.subject, body: m.body, data: { kind: `security.${kind}` } });
  } catch (err) {
    console.error(`[security] could not queue the ${kind} email:`, err instanceof Error ? err.message : err);
  }
}

/**
 * Send a confirmation code right now. The code never reaches the outbox table, except for the simulated channel outside
 * production where the outbox is how a developer reads it. Returns false when no real email could be sent.
 */
export async function sendCodeEmail(userId: string, email: string, code: string): Promise<boolean> {
  const m = await render(userId, email, "code", { code });
  const r = await dispatch({ channel: "email", recipient: email, subject: m.subject, body: m.body, data: null, ownerId: null });
  if (r.status === "sent") return true;
  if (process.env.NODE_ENV === "production") return false;
  await enqueueNotification(userId, { channel: "email", recipient: email, subject: m.subject, body: m.body, data: { kind: "security.code" } });
  return true;
}
