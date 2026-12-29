import { query } from "@/lib/dsql";
import { getEntitlements } from "@/lib/plans/entitlements";
import type { PlanKey } from "@/lib/plans/catalog";
import { workspaceTwilio, type NotificationChannel } from "./status";

/**
 * How much one workspace may send through the shared email sender and phone number in a day. Messages over the limit
 * wait in the outbox and go out as the last 24 hours free up; nothing is dropped. This is what stops a new free
 * account from mailing strangers in bulk from the platform's address.
 */

export type MeteredGroup = "email" | "sms";

const DAILY_LIMITS: Record<PlanKey, Record<MeteredGroup, number>> = {
  free: { email: 300, sms: 100 },
  starter: { email: 2_000, sms: 300 },
  growth: { email: 10_000, sms: 1_000 },
  scale: { email: 50_000, sms: 5_000 },
  enterprise: { email: 200_000, sms: 20_000 },
};

/** No workspace has a lower limit than this, so below it nobody's plan has to be looked up. */
export const LOWEST_LIMIT = DAILY_LIMITS.free;

/** Messages of one kind a workspace may have waiting. A full campaign fits; an endless loop does not. */
export const MAX_WAITING = 5_000;

export class OutboundLimitError extends Error {
  constructor(group: MeteredGroup) {
    super(`Too many ${group === "email" ? "emails" : "text messages"} are already waiting to be sent from this workspace. Try again once some have gone out.`);
    this.name = "OutboundLimitError";
  }
}

export function meteredGroup(channel: NotificationChannel): MeteredGroup | null {
  if (channel === "email") return "email";
  return channel === "sms" || channel === "whatsapp" ? "sms" : null;
}

/** Kinds sent ahead of everything else: a person is waiting for them on screen. */
const FIRST_KINDS = ["security.", "document_otp", "quote_otp", "dsr_otp", "portal.link", "fundraising_page_verify", "team_invite"];

/** SQL test for those rows. `data` is written with JSON.stringify, so text inside a value cannot fake the key. */
export const SENT_FIRST_SQL = `(${FIRST_KINDS.map((k) => `COALESCE(data, '') LIKE '%"kind":"${k}${k.endsWith(".") ? "" : '"'}%'`).join(" OR ")})`;

/** Codes and sign-in links never wait for the daily limit (their own request limits apply). Invites do: they go to any address. */
export function isLimitExempt(data: Record<string, unknown> | null | undefined): boolean {
  const kind = typeof data?.kind === "string" ? data.kind : "";
  return kind !== "team_invite" && FIRST_KINDS.some((k) => (k.endsWith(".") ? kind.startsWith(k) : kind === k));
}

/** A free trial counts as the free plan: anyone can start one. A workspace that texts from its own number has no limit here. */
export async function dailyLimit(dataId: string, group: MeteredGroup): Promise<number> {
  if (group === "sms" && (await workspaceTwilio(dataId))) return Number.POSITIVE_INFINITY;
  const ent = await getEntitlements(dataId);
  return DAILY_LIMITS[ent.trial.active && !ent.overridden ? "free" : ent.plan][group];
}

/**
 * The daily limit when this workspace has used it up, else null. For mail sent at once instead of through the outbox.
 * `reserved` is how many of the counted rows stand for the message being asked about, so it does not count against itself.
 */
export async function reachedDailyLimit(dataId: string, group: MeteredGroup, reserved = 0): Promise<number | null> {
  try {
    const [row] = await query<{ n: string | number }>(
      `SELECT COUNT(*) AS n FROM notification_outbox
        WHERE user_id = $1 AND status = 'sent' AND channel = ANY($2::text[]) AND sent_at > NOW() - INTERVAL '24 hours'`,
      [dataId, group === "email" ? ["email"] : ["sms", "whatsapp"]]
    );
    const sent = Number(row?.n ?? 0) - reserved;
    if (sent < LOWEST_LIMIT[group]) return null;
    const limit = await dailyLimit(dataId, group).catch(() => LOWEST_LIMIT[group]);
    return sent >= limit ? limit : null;
  } catch (err) {
    console.error("[notifications] could not count sent messages:", err);
    return null;
  }
}

/** Sent counts of the last 24 hours for every workspace with messages waiting, with the limit checked on demand. */
export class SendAllowance {
  private readonly limits = new Map<string, number>();
  private constructor(private readonly used: Map<string, number>) {}

  static async load(): Promise<SendAllowance> {
    const used = new Map<string, number>();
    try {
      const rows = await query<{ user_id: string; grp: MeteredGroup; n: string | number }>(
        `SELECT user_id, CASE WHEN channel = 'email' THEN 'email' ELSE 'sms' END AS grp, COUNT(*) AS n
           FROM notification_outbox
          WHERE status = 'sent' AND channel IN ('email', 'sms', 'whatsapp') AND sent_at > NOW() - INTERVAL '24 hours'
            AND user_id IN (SELECT user_id FROM notification_outbox WHERE status = 'queued' AND scheduled_at <= NOW() AND channel IN ('email', 'sms', 'whatsapp'))
          GROUP BY 1, 2`
      );
      for (const r of rows) used.set(`${r.user_id}:${r.grp}`, Number(r.n));
    } catch (err) {
      console.error("[outbox] could not count sent messages:", err);
    }
    return new SendAllowance(used);
  }

  async usedUp(dataId: string, group: MeteredGroup): Promise<boolean> {
    const key = `${dataId}:${group}`;
    const n = this.used.get(key) ?? 0;
    if (n < LOWEST_LIMIT[group]) return false;
    let limit = this.limits.get(key);
    if (limit === undefined) {
      // When the plan cannot be read the lowest limit holds: messages wait, they are not lost.
      limit = await dailyLimit(dataId, group).catch(() => LOWEST_LIMIT[group]);
      this.limits.set(key, limit);
    }
    return n >= limit;
  }

  sent(dataId: string, group: MeteredGroup): void {
    const key = `${dataId}:${group}`;
    this.used.set(key, (this.used.get(key) ?? 0) + 1);
  }

  /** `workspace:group` keys that have nothing left today. */
  async blocked(): Promise<Array<{ key: string; dataId: string; group: MeteredGroup; limit: number }>> {
    const out: Array<{ key: string; dataId: string; group: MeteredGroup; limit: number }> = [];
    for (const key of this.used.keys()) {
      const cut = key.lastIndexOf(":");
      const dataId = key.slice(0, cut);
      const group = key.slice(cut + 1) as MeteredGroup;
      if (await this.usedUp(dataId, group)) out.push({ key, dataId, group, limit: this.limits.get(key) ?? LOWEST_LIMIT[group] });
    }
    return out;
  }
}

/** Tell the workspace once a day that messages are waiting for the limit. */
export async function noteLimitReached(dataId: string, group: MeteredGroup, limit: number): Promise<void> {
  const what = group === "email" ? "emails" : "text messages";
  await query(
    `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, body, data, status, attempts, scheduled_at, sent_at)
     VALUES ($1, $2, 'in_app', $2, $3, $4, $5, 'sent', 1, NOW(), NOW()) ON CONFLICT (id) DO NOTHING`,
    [
      `limit:${dataId}:${group}:${new Date().toISOString().slice(0, 10)}`,
      dataId,
      `Daily limit for ${what} reached`,
      `This workspace can send ${limit.toLocaleString("en-US")} ${what} a day. The rest are waiting and go out on their own as the limit frees up.`,
      JSON.stringify({ kind: "outbound_limit", href: "/settings/outbox" }),
    ]
  ).catch((err) => console.error("[outbox] could not note the limit:", err));
}
