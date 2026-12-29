import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn(), transaction: vi.fn(), isUndefinedColumn: () => false }));
const outbox = vi.hoisted(() => ({ enqueueNotification: vi.fn(async () => "n1"), deliverInAppNow: vi.fn(async () => undefined) }));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/outbox", () => outbox);
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => true }));

import { addComment, deleteComment, listComments } from "@/lib/tasks/comments";
import { deleteTask } from "@/lib/tasks/store";

const TASK = "11111111-1111-4111-8111-111111111111";
const who = (userId: string, moderator = false) => ({ userId, moderator, canEdit: true });
let author = "ana";
let found = true;

beforeEach(() => {
  author = "ana";
  found = true;
  db.query.mockReset().mockResolvedValue([]);
  outbox.enqueueNotification.mockClear();
  db.queryOne.mockReset().mockImplementation(async (sql: string, p: unknown[]) => {
    if (sql.includes("FROM tasks t")) return found ? { id: TASK, title: "Fit door", done: false, assignee_id: "ana", project_id: "p1", created_at: "2026-01-01" } : null;
    if (sql.includes("COUNT(*)")) return { n: "0" };
    if (sql.includes("INSERT INTO task_comments")) return { id: p[0], author_id: p[3], body: p[4], created_at: p[5] };
    if (sql.includes("SELECT author_id")) return { author_id: author };
    return null;
  });
});

describe("task comments", () => {
  it("answers 404 for a task of another workspace or a bad id", async () => {
    found = false;
    await expect(listComments("org", TASK, who("ana"))).rejects.toMatchObject({ status: 404 });
    await expect(addComment("org", "nope", "hi", who("ana"))).rejects.toMatchObject({ status: 404 });
  });

  it("lists oldest first, with an order that cannot wobble", async () => {
    db.query.mockResolvedValueOnce([{ id: "b", author_id: "ben", body: "2", created_at: "2026-01-02" }, { id: "a", author_id: "ana", body: "1", created_at: "2026-01-01" }]);
    const list = await listComments("org", TASK, who("ana"));
    expect(list.map((c) => [c.id, c.can_delete])).toEqual([["a", true], ["b", false]]);
    expect(db.query.mock.calls[0][0]).toContain("created_at DESC, id DESC");
  });

  it("tells the assignee about somebody else's comment, not their own", async () => {
    await addComment("org", TASK, "Done half", who("ana"));
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
    await addComment("org", TASK, "Any news?", who("ben"));
    expect(outbox.enqueueNotification).toHaveBeenCalledWith("org", expect.objectContaining({ channel: "in_app", recipient: "org", data: expect.objectContaining({ member_user_id: "ana", category: "team", href: "/projects/p1?tab=tasks" }) }));
  });

  it("lets only the author, an owner or an admin delete", async () => {
    expect(await deleteComment("org", TASK, "c1", who("ben"))).toBe("forbidden");
    expect(db.query).not.toHaveBeenCalled();
    expect(await deleteComment("org", TASK, "c1", who("ana"))).toBe("deleted");
    expect(await deleteComment("org", TASK, "c1", who("boss", true))).toBe("deleted");
  });

  it("deletes a task and its comments together", async () => {
    const client = { query: vi.fn(async () => ({ rows: [{ id: TASK }] })) };
    db.transaction.mockImplementation(async (fn: (c: typeof client) => Promise<void>) => fn(client));
    expect(await deleteTask("org", TASK)).toBe(true);
    expect((client.query.mock.calls as unknown as string[][]).map((c) => c[0].split(" WHERE")[0])).toEqual(["DELETE FROM tasks", "DELETE FROM task_comments"]);
  });
});
