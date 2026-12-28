import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { escapeLike } from "@/lib/like";
import { dispatch } from "./channels";
import { isNotificationChannel, type NotificationChannel } from "./status";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { notificationAllowed } from "./preferences";
import { isLimitExempt, MAX_WAITING, meteredGroup, noteLimitReached, OutboundLimitError, SendAllowance, SENT_FIRST_SQL } from "./limits";

/**
 * Notification outbox: every outbound message is a row first, then the cron
 * tick drains it through the channel senders, a turn per workspace at a time
 * and within each workspace's daily limit (limits.ts). Simulated sends keep the body so
 * OTPs and invite links are readable in Settings → Outbox during development.
 */

export type OutboxStatus = "queued" | "sent" | "simulated" | "failed" | "read";

export interface OutboxRow {
  id: string;
  user_id: string;
  channel: NotificationChannel;
  recipient: string;
  subject: string | null;
  body: string | null;
  data: string | null;
  status: OutboxStatus;
  attempts: number | null;
  error: string | null;
  scheduled_at: string;
  sent_at: string | null;
  read_at: string | null;
  created_at: string;
}

export interface EnqueueInput {
  channel: NotificationChannel;
  recipient: string;
  subject?: string | null;
  body?: string | null;
  data?: Record<string, unknown> | null;
  scheduledAt?: Date | string | null;
}

const MAX_ATTEMPTS = 3;
/** A claimed row is not due again for this long, so no other worker sends it too. A failed one is retried after it. */
const CLAIM_MINUTES = 5;

/** Returned instead of an outbox id when the member's preferences turned the channel off (no row is written). */
export const SKIPPED_PREFIX = "skipped:";

/** Pass `run` to write the row inside a transaction of your own. */
export async function enqueueNotification(dataId: string, input: EnqueueInput, run: (sql: string, params: unknown[]) => Promise<unknown> = query): Promise<string> {
  if (!isNotificationChannel(input.channel)) throw new Error(`unknown channel ${String(input.channel)}`);
  if (!input.recipient?.trim()) throw new Error("recipient is required");
  const id = randomUUID();
  let scheduled = input.scheduledAt ? new Date(input.scheduledAt) : new Date();
  // Preference gate: notifications that name a member (`data.member_user_id`) and a category
  // (`data.category`) honour that member's channel matrix and quiet hours.
  const category = input.data?.category;
  const member = input.data?.member_user_id;
  if (typeof category === "string" && typeof member === "string" && member) {
    const prefChannel = input.channel === "whatsapp" ? "sms" : input.channel;
    const decision = await notificationAllowed(dataId, member, category, prefChannel);
    if (!decision.allowed) return `${SKIPPED_PREFIX}${id}`;
    if (decision.deferUntil && decision.deferUntil.getTime() > scheduled.getTime()) scheduled = decision.deferUntil;
  }
  // A message written inside someone's transaction belongs to a booking, sale or invoice: never fail that over a queue.
  if (run === query) await assertRoomToWait(dataId, input);
  await run(
    `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, body, data, status, attempts, scheduled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued', 0, $8)`,
    [
      id,
      dataId,
      input.channel,
      input.recipient.trim(),
      input.subject ?? null,
      input.body ?? null,
      input.data ? JSON.stringify(input.data) : null,
      scheduled.toISOString(),
    ]
  );
  return id;
}

/** Refuse more email or texts once thousands are already waiting. A failed count never blocks a message. */
async function assertRoomToWait(dataId: string, input: EnqueueInput): Promise<void> {
  const group = meteredGroup(input.channel);
  if (!group || isLimitExempt(input.data)) return;
  // The worker hands campaigns over in small batches and gives up on a contact whose message is refused, so those wait too.
  if (input.data?.campaign_id || input.data?.sequence_id) return;
  let waiting: { n: string | number } | null = null;
  try {
    waiting = await queryOne<{ n: string | number }>(
      `SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND channel = $2 AND status = 'queued'`,
      [dataId, input.channel]
    );
  } catch (err) {
    console.error("[outbox] could not count waiting messages:", err instanceof Error ? err.message : err);
  }
  if (Number(waiting?.n ?? 0) >= MAX_WAITING) throw new OutboundLimitError(group);
}

/**
 * An in-app row is the alert itself, and the bell lists only delivered ones. For news that should not wait for the
 * next background run. A row held back for later (quiet hours) or skipped is left alone.
 */
export async function deliverInAppNow(dataId: string, id: string): Promise<void> {
  if (id.startsWith(SKIPPED_PREFIX)) return;
  await query(
    `UPDATE notification_outbox SET status = 'sent', sent_at = NOW(), attempts = 1
      WHERE id = $1 AND user_id = $2 AND channel = 'in_app' AND status = 'queued' AND scheduled_at <= NOW() + INTERVAL '1 minute'`,
    [id, dataId]
  );
}

export function parseOutboxData(row: Pick<OutboxRow, "data">): Record<string, unknown> | null {
  if (!row.data) return null;
  try {
    const v = JSON.parse(row.data);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface DrainResult {
  claimed: number;
  sent: number;
  simulated: number;
  failed: number;
  /** Set when a full batch was due and some of it was handled: call again for the rest. */
  more?: true;
}

/**
 * Deliver up to `limit` due rows, starting none after `until` (epoch ms). Codes, sign-in links and invites go first,
 * then one message per workspace in turn, so nobody's backlog holds up the others. Each row is claimed with a
 * conditional UPDATE that also moves it out of the due window, so concurrent workers never double-send. Never throws.
 */
export async function drainOutbox(limit = 50, until = Number.POSITIVE_INFINITY): Promise<DrainResult> {
  const result: DrainResult = { claimed: 0, sent: 0, simulated: 0, failed: 0 };
  const allowance = await SendAllowance.load();
  const blocked = await allowance.blocked();
  for (const b of blocked) await noteLimitReached(b.dataId, b.group, b.limit);

  let due: Array<{ id: string; user_id: string; channel: NotificationChannel; first: boolean; invite: boolean }> = [];
  try {
    due = await query<{ id: string; user_id: string; channel: NotificationChannel; first: boolean; invite: boolean }>(
      `SELECT id, user_id, channel, first, invite FROM (
         SELECT id, user_id, channel, scheduled_at, first, invite,
                ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY first DESC, scheduled_at, id) AS turn
           FROM (SELECT id, user_id, channel, scheduled_at, ${SENT_FIRST_SQL} AS first, COALESCE(data, '') LIKE '%"kind":"team_invite"%' AS invite
                   FROM notification_outbox
                  WHERE status = 'queued' AND scheduled_at <= NOW()) d
          WHERE (first AND NOT invite)
             OR NOT ((user_id || ':' || CASE channel WHEN 'email' THEN 'email' WHEN 'sms' THEN 'sms' WHEN 'whatsapp' THEN 'sms' ELSE '-' END) = ANY($2::text[]))
       ) q
        ORDER BY first DESC, turn, scheduled_at LIMIT $1`,
      [Math.max(1, Math.min(500, limit)), blocked.map((b) => b.key)]
    );
  } catch (err) {
    console.error("[outbox] could not list due rows:", err);
    return result;
  }

  for (const { id, user_id, channel, first, invite } of due) {
    if (Date.now() >= until) break;
    const group = meteredGroup(channel);
    if (group && !(first && !invite) && (await allowance.usedUp(user_id, group))) continue; // waits for tomorrow's allowance
    let row: OutboxRow | null = null;
    try {
      row = await withRetry(() =>
        queryOne<OutboxRow>(
          `UPDATE notification_outbox
              SET attempts = COALESCE(attempts, 0) + 1, scheduled_at = NOW() + INTERVAL '${CLAIM_MINUTES} minutes'
            WHERE id = $1 AND status = 'queued' AND scheduled_at <= NOW()
            RETURNING *`,
          [id]
        )
      );
    } catch (err) {
      console.error(`[outbox] claim ${id} failed:`, err);
      continue;
    }
    if (!row) continue; // another worker took it
    result.claimed++;
    if (due.length >= limit) result.more = true;

    try {
      const outcome = await dispatch({
        channel: row.channel,
        recipient: row.recipient,
        subject: row.subject,
        body: row.body,
        data: parseOutboxData(row),
        ownerId: row.user_id,
      });
      // The message is out. Not being able to note that is no failed send, so it must not end up in the retry below.
      await withRetry(() =>
        query(
          `UPDATE notification_outbox SET status = $2, sent_at = NOW(), error = NULL WHERE id = $1`,
          [id, outcome.status]
        )
      ).catch((e) => console.error(`[outbox] ${id} was sent but could not be marked:`, e));
      if (outcome.status === "sent") {
        result.sent++;
        if (group) allowance.sent(row.user_id, group);
      } else result.simulated++;
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
      const attempts = Number(row.attempts ?? 1);
      const final = attempts >= MAX_ATTEMPTS;
      await query(
        `UPDATE notification_outbox SET status = $2, error = $3 WHERE id = $1`,
        [id, final ? "failed" : "queued", message]
      ).catch((e) => console.error(`[outbox] could not record failure for ${id}:`, e));
      if (final) result.failed++;
      console.error(`[outbox] ${row.channel} → ${row.recipient} failed (attempt ${attempts}):`, message);
    }
  }
  return result;
}

/** SQL fragment: rows addressed to everyone in the org, or specifically to this member. */
export function memberClause(member: string, values: unknown[]): string {
  values.push(`%"member_user_id":"${escapeLike(member)}"%`);
  return `(data IS NULL OR data NOT LIKE '%"member_user_id"%' OR data LIKE $${values.length})`;
}

export interface ListOutboxOptions {
  channel?: NotificationChannel | null;
  status?: OutboxStatus | null;
  /** Only unread in-app rows (status sent, read_at null). */
  unreadInApp?: boolean;
  /** With `unreadInApp`: only rows for everyone or for this person. */
  member?: string;
  limit?: number;
  /** Keyset cursor (created_at, id). */
  cursor?: Cursor | null;
}

export async function listOutbox(dataId: string, opts: ListOutboxOptions = {}): Promise<OutboxRow[]> {
  const where: string[] = ["user_id = $1"];
  const values: unknown[] = [dataId];
  if (opts.unreadInApp) {
    where.push(`channel = 'in_app'`, `status = 'sent'`, `read_at IS NULL`, `(snoozed_until IS NULL OR snoozed_until <= NOW())`);
    if (opts.member) where.push(memberClause(opts.member, values));
  } else {
    if (opts.channel) {
      values.push(opts.channel);
      where.push(`channel = $${values.length}`);
    }
    if (opts.status) {
      values.push(opts.status);
      where.push(`status = $${values.length}`);
    }
  }
  const keyset = keysetClause(opts.cursor, values);
  values.push(Math.min(201, Math.max(1, opts.limit ?? 50)));
  return query<OutboxRow>(
    `SELECT * FROM notification_outbox WHERE ${where.join(" AND ")}${keyset}
      ORDER BY ${keysetOrder()} LIMIT $${values.length}`,
    values
  );
}

export async function countUnreadInApp(dataId: string, member: string): Promise<number> {
  const values: unknown[] = [dataId];
  const mine = memberClause(member, values);
  const row = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM notification_outbox
      WHERE user_id = $1 AND channel = 'in_app' AND status = 'sent' AND read_at IS NULL
        AND (snoozed_until IS NULL OR snoozed_until <= NOW()) AND ${mine}`,
    values
  );
  return parseInt(row?.count ?? "0", 10);
}

export async function markInAppRead(dataId: string, member: string, ids: string[] | "all"): Promise<void> {
  const values: unknown[] = [dataId];
  const mine = memberClause(member, values);
  if (ids === "all") {
    await query(
      `UPDATE notification_outbox SET status = 'read', read_at = NOW()
        WHERE user_id = $1 AND channel = 'in_app' AND read_at IS NULL
          AND (snoozed_until IS NULL OR snoozed_until <= NOW()) AND ${mine}`,
      values
    );
    return;
  }
  const list = ids.slice(0, 200).map(String);
  if (list.length === 0) return;
  await query(
    `UPDATE notification_outbox SET status = 'read', read_at = NOW()
      WHERE user_id = $1 AND channel = 'in_app' AND read_at IS NULL AND ${mine} AND id = ANY($${values.length + 1})`,
    [...values, list]
  );
}
