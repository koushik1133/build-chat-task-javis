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
 *
 * The record is written first and taken back when nothing was sent. Counting only after that means emails sent at the
 * same moment see each other, so together they cannot pass the limit (at worst the last ones are all refused).
 */
export async function sendDirectEmail(dataId: string, kind: string, email: EmailPayload): Promise<DirectResult> {
  const id = randomUUID();
  const reserved = await query(
    `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, body, data, status, attempts, scheduled_at, sent_at)
     VALUES ($1, $2, 'email', $3, $4, NULL, $5, 'sent', 1, NOW(), NOW())`,
    [id, dataId, email.to.trim(), email.subject, JSON.stringify({ kind })]
  ).then(
    () => true,
    (err) => {
      console.error("[notifications] could not record an email before sending it:", err);
      return false;
    }
  );
  const release = async () => {
    if (!reserved) return;
    await query(`DELETE FROM notification_outbox WHERE id = $1 AND user_id = $2`, [id, dataId]).catch((err) => console.error("[notifications] could not take back the record of an unsent email:", err));
  };

  const limit = await reachedDailyLimit(dataId, "email", reserved ? 1 : 0);
  if (limit !== null) {
    await release();
    return { success: false, limited: true, message: `This workspace has reached its limit of ${limit.toLocaleString("en-US")} emails a day. Try again later.` };
  }
  let sent = false;
  try {
    const result = await sendEmailUnified(email);
    sent = result.success;
    return result;
  } finally {
    if (!sent) await release();
  }
}
