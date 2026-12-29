import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueue = vi.fn<(dataId: string, input: Record<string, unknown>) => Promise<string>>();
const deliver = vi.fn<(dataId: string, id: string) => Promise<void>>();
vi.mock("@/lib/notifications/outbox", () => ({
  enqueueNotification: (d: string, i: Record<string, unknown>) => enqueue(d, i),
  deliverInAppNow: (d: string, id: string) => deliver(d, id),
}));

import { notifyAssigned } from "@/lib/notifications/assigned";

const task = { kind: "task" as const, title: "Order paper", href: "/tasks?task=1", assigneeId: "ann", actorId: "bob" };

beforeEach(() => {
  enqueue.mockReset().mockResolvedValue("n1");
  deliver.mockReset().mockResolvedValue(undefined);
});

describe("notifyAssigned", () => {
  it("puts one in-app notice where only the assignee sees it", async () => {
    await notifyAssigned("org", task);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith("org", {
      channel: "in_app",
      recipient: "org",
      subject: "Task assigned to you",
      body: "Order paper",
      data: { kind: "task.assigned", category: "team", member_user_id: "ann", href: "/tasks?task=1" },
    });
    expect(deliver).toHaveBeenCalledWith("org", "n1");
  });

  it("files tickets under the helpdesk choice", async () => {
    await notifyAssigned("org", { ...task, kind: "ticket" });
    expect(enqueue.mock.calls[0][1]).toMatchObject({ subject: "Ticket assigned to you", data: { category: "helpdesk" } });
  });

  it("stays quiet when people assign something to themselves", async () => {
    await notifyAssigned("org", { ...task, actorId: "ann" });
    await notifyAssigned("org", { ...task, assigneeId: "" });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    enqueue.mockRejectedValue(new Error("down"));
    await expect(notifyAssigned("org", task)).resolves.toBeUndefined();
    quiet.mockRestore();
  });
});
