import { randomUUID } from "crypto";
import { query } from "@/lib/dsql";
import { dispatch } from "./channels";
import { enqueueNotification, type EnqueueInput } from "./outbox";

/** Somebody is looking at a spinner: past this the send counts as failed. */
const SEND_TIMEOUT_MS = 15_000;

/**
 * Send a code or sign-in link right now instead of waiting for the background worker. Returns false when it could not
 * be sent, so the caller can say so. The outbox keeps a record without the text: a code or link is for its recipient
 * only. Outside production, without an email provider, the message is queued in full so a developer can read it there.
 */
export async function sendNow(dataId: string, input: EnqueueInput): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), SEND_TIMEOUT_MS); });
    const sending = dispatch({ channel: input.channel, recipient: input.recipient.trim(), subject: input.subject ?? null, body: input.body ?? null, data: input.data ?? null, ownerId: dataId });
    const r = await Promise.race([sending, timeout]);
    if (r.status !== "sent") {
      if (process.env.NODE_ENV === "production") return false;
      await enqueueNotification(dataId, input);
      return true;
    }
  } catch (err) {
    console.error(`[notifications] immediate ${input.channel} failed:`, err instanceof Error ? err.message : err);
    return false;
  } finally {
    clearTimeout(timer);
  }
  const data: Record<string, unknown> = { ...input.data };
  delete data.url;
  await query(
    `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, body, data, status, attempts, scheduled_at, sent_at)
     VALUES ($1, $2, $3, $4, $5, NULL, $6, 'sent', 1, NOW(), NOW())`,
    [randomUUID(), dataId, input.channel, input.recipient.trim(), input.subject ?? null, JSON.stringify(data)]
  ).catch((err) => console.error("[notifications] could not record a sent message:", err));
  return true;
}
