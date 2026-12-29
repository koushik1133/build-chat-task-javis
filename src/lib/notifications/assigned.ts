import { deliverInAppNow, enqueueNotification } from "./outbox";
import type { NotificationCategory } from "./preferences";

export interface AssignedInput {
  kind: "ticket" | "task";
  title: string;
  /** Page inside the app that opens the item. */
  href: string;
  assigneeId: string;
  /** Who made the change: a person's id, or a word such as "ai" or "api" when nobody did. */
  actorId: string;
}

const WORDING: Record<AssignedInput["kind"], { subject: string; category: NotificationCategory }> = {
  ticket: { subject: "Ticket assigned to you", category: "helpdesk" },
  task: { subject: "Task assigned to you", category: "team" },
};

/**
 * Tell somebody, in the app only, that a ticket or task is now theirs. Only they see it, and their notification
 * choices apply. Nothing is sent to people who assign something to themselves. Never throws: the assignment itself
 * has already been saved. Callers check first that the assignee belongs to the workspace and has really changed.
 */
export async function notifyAssigned(dataId: string, input: AssignedInput): Promise<void> {
  try {
    if (!input.assigneeId || input.assigneeId === input.actorId) return;
    const { subject, category } = WORDING[input.kind];
    const id = await enqueueNotification(dataId, {
      channel: "in_app",
      recipient: dataId,
      subject,
      body: input.title.trim().slice(0, 300),
      data: { kind: `${input.kind}.assigned`, category, member_user_id: input.assigneeId, href: input.href },
    });
    await deliverInAppNow(dataId, id);
  } catch (err) {
    console.error("[notifications] could not tell the assignee:", err instanceof Error ? err.message : err);
  }
}
