import { enqueueNotification } from "@/lib/notifications/outbox";

/** In app note for the team. Never throws. */
export async function notifyTeam(dataId: string, subject: string, body: string, data: Record<string, unknown> = {}): Promise<void> {
  await enqueueNotification(dataId, { channel: "in_app", recipient: dataId, subject, body, data: { kind: "payments.attention", category: "billing", href: "/settings/payments", ...data } }).catch(() => undefined);
}
