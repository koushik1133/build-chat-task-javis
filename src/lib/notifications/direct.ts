import { randomUUID } from "crypto";
import { query } from "@/lib/dsql";
import { sendEmailUnified, type EmailPayload, type SendResult } from "@/lib/email-sender";
import { reachedDailyLimit } from "./limits";

/** `limited` is set when nothing was sent because the workspace used up its emails for the day. */
export type DirectResult = SendResult & { limited?: true };

/**
 * Email somebody at once from the platform's address, for callers that report the result straight away. It counts
 * towards the same daily limit as the outbox, which keeps a record of it without the text. Over the limit it is
 * refused, not queued: the caller is about to say whether it went out.
 */
export async function sendDirectEmail(dataId: string, kind: string, email: EmailPayload): Promise<DirectResult> {
  const limit = await reachedDailyLimit(dataId, "email");
  if (limit !== null) {
    return { success: false, limited: true, message: `This workspace has reached its limit of ${limit.toLocaleString("en-US")} emails a day. Try again later.` };
  }
  const result = await sendEmailUnified(email);
  if (!result.success) return result;
  await query(
    `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, body, data, status, attempts, scheduled_at, sent_at)
     VALUES ($1, $2, 'email', $3, $4, NULL, $5, 'sent', 1, NOW(), NOW())`,
    [randomUUID(), dataId, email.to.trim(), email.subject, JSON.stringify({ kind })]
  ).catch((err) => console.error("[notifications] could not record a sent email:", err));
  return result;
}
