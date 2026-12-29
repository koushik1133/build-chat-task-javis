import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const queryOne = vi.fn();
vi.mock("@/lib/dsql", () => ({
  query: (...args: unknown[]) => query(...args),
  queryOne: (...args: unknown[]) => queryOne(...args),
  withRetry: (fn: () => unknown) => fn(),
  transaction: async (fn: (c: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<void>) =>
    fn({ query: async (sql, params) => ({ rows: ((await query(sql, params)) as unknown[] | undefined) ?? [] }) }),
}));
const isWorkspaceMember = vi.fn<(dataId: string, id: string) => Promise<boolean>>();
vi.mock("@/lib/auth/members", () => ({ isWorkspaceMember: (d: string, id: string) => isWorkspaceMember(d, id) }));
const getOrgSettings = vi.fn<(dataId: string) => Promise<{ timezone: string }>>();
vi.mock("@/lib/org-settings", () => ({ getOrgSettings: (d: string) => getOrgSettings(d) }));
const emitEvent = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined);
vi.mock("@/lib/events/bus", () => ({ emitEvent: (...a: unknown[]) => emitEvent(...a) }));
const enqueueNotification = vi.fn<(...args: unknown[]) => Promise<string>>(async () => "n1");
vi.mock("@/lib/notifications/outbox", () => ({
  enqueueNotification: (...a: unknown[]) => enqueueNotification(...a),
  deliverInAppNow: async () => undefined,
}));

import { TicketClosedError, addMessage, createTicket, listTickets, runSlaSweep, updateTicket } from "@/lib/helpdesk/tickets";

function ticket(over: Record<string, unknown> = {}) {
  return {
    id: "t1", user_id: "org", number: 7, subject: "Login broken", status: "open", priority: "normal", source: "portal",
    contact_id: null, requester_email: "a@b.c", requester_name: "Ada", assigned_to: null, sla_policy_id: null,
    first_response_due_at: "2020-01-01T00:00:00Z", resolution_due_at: "2020-01-02T00:00:00Z", first_responded_at: null, resolved_at: null,
    breached_first_response: false, breached_resolution: false, escalated_at: null, tags: "[]", conversation_id: null,
    created_at: "2019-12-31T00:00:00Z", updated_at: "2019-12-31T00:00:00Z", ...over,
  };
}

beforeEach(() => {
  query.mockReset();
  queryOne.mockReset();
  emitEvent.mockClear();
  enqueueNotification.mockClear();
  isWorkspaceMember.mockReset().mockImplementation(async (_d, id) => id.startsWith("staff"));
  getOrgSettings.mockReset().mockResolvedValue({ timezone: "UTC" });
});

describe("addMessage transitions", () => {
  it("stamps first_responded_at only once and flips open → pending atomically in SQL", async () => {
    queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM ticket_messages") ? { id: "m1" } : ticket()));
    query.mockResolvedValue([]);
    await addMessage("org", "t1", { author_kind: "agent", body: "On it" });
    const upd = query.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE tickets SET"));
    const sql = String(upd?.[0]);
    expect(sql).toContain("first_responded_at = COALESCE(first_responded_at, NOW())");
    expect(sql).toContain("CASE WHEN status = 'open' THEN 'pending' ELSE status END");
    expect(sql).not.toMatch(/status = 'pending'(?!\s*THEN)/);
  });

  it("an internal note does not count as a first response", async () => {
    queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM ticket_messages") ? { id: "m1" } : ticket()));
    query.mockResolvedValue([]);
    await addMessage("org", "t1", { author_kind: "agent", body: "private", is_internal: true });
    const upd = query.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE tickets SET"));
    expect(String(upd?.[0])).not.toContain("first_responded_at");
    expect(String(upd?.[0])).not.toContain("pending");
  });

  it("a customer message re-opens a pending or resolved ticket, decided against the live row", async () => {
    queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM ticket_messages") ? { id: "m1" } : ticket({ status: "resolved" })));
    query.mockResolvedValue([]);
    await addMessage("org", "t1", { author_kind: "customer", body: "still broken" });
    const upd = query.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE tickets SET"));
    expect(String(upd?.[0])).toContain("CASE WHEN status IN ('pending', 'resolved') THEN 'open' ELSE status END");
    expect(String(upd?.[0])).toContain("resolved_at = CASE WHEN status = 'resolved' THEN NULL ELSE resolved_at END");
    expect(String(upd?.[0])).not.toContain("first_responded_at");
  });
});

describe("message text", () => {
  it("drops the null character, which the database refuses", async () => {
    queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM ticket_messages") ? { id: "m1" } : ticket()));
    query.mockResolvedValue([]);
    await addMessage("org", "t1", { author_kind: "customer", body: "he\0llo" });
    const insert = query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO ticket_messages"));
    expect((insert?.[1] as unknown[])[5]).toBe("hello");
  });
});

describe("a closed ticket", () => {
  it("refuses the message in the same statement that moves the ticket, and stores nothing", async () => {
    queryOne.mockResolvedValue(ticket({ status: "open" })); // open when read, closed a moment later
    query.mockResolvedValue([]);
    await expect(addMessage("org", "t1", { author_kind: "customer", body: "hello", refuse_closed: true })).rejects.toBeInstanceOf(TicketClosedError);
    expect(String(query.mock.calls[0][0])).toContain("AND status <> 'closed'");
    expect(query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO ticket_messages"))).toBe(false);
    expect(emitEvent).not.toHaveBeenCalled();
  });
});

describe("assignment", () => {
  const notices = () => enqueueNotification.mock.calls.map((c) => c[1] as { subject: string; data: Record<string, unknown> });
  const updated = () => query.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE tickets SET subject"));

  it("refuses somebody from outside the workspace and saves nothing", async () => {
    queryOne.mockResolvedValue(ticket());
    query.mockResolvedValue([]);
    await expect(updateTicket("org", "t1", { assigned_to: "outsider" })).rejects.toThrow(/must work in this workspace/);
    await expect(createTicket("org", { subject: "x", assigned_to: "outsider" })).rejects.toThrow(/must work in this workspace/);
    expect(query).not.toHaveBeenCalled();
    expect(enqueueNotification).not.toHaveBeenCalled();
  });

  it("tells the new owner once, and only them", async () => {
    queryOne.mockResolvedValue(ticket());
    query.mockResolvedValue([]);
    await updateTicket("org", "t1", { assigned_to: "staff-1" }, { actorId: "staff-2" });
    expect((updated()?.[1] as unknown[])[4]).toBe("staff-1");
    expect((updated()?.[1] as unknown[])[12]).toBe(true);
    expect(notices()).toHaveLength(1);
    expect(notices()[0].data).toMatchObject({ kind: "ticket.assigned", category: "helpdesk", member_user_id: "staff-1", href: "/helpdesk?ticket=t1" });
    // Saving the same owner again is not news.
    queryOne.mockResolvedValue(ticket({ assigned_to: "staff-1" }));
    await updateTicket("org", "t1", { assigned_to: "staff-1", priority: "normal" }, { actorId: "staff-2" });
    expect(notices()).toHaveLength(1);
  });

  it("says nothing to somebody who takes a ticket, or when it is unassigned", async () => {
    query.mockResolvedValue([]);
    queryOne.mockResolvedValue(ticket());
    await updateTicket("org", "t1", { assigned_to: "staff-1" }, { actorId: "staff-1" });
    queryOne.mockResolvedValue(ticket({ assigned_to: "staff-1" }));
    await updateTicket("org", "t1", { assigned_to: "" }, { actorId: "staff-2" });
    expect(updated()).toBeDefined();
    expect(enqueueNotification).not.toHaveBeenCalled();
  });

  it("still lets a ticket be edited after its owner has left", async () => {
    queryOne.mockResolvedValue(ticket({ assigned_to: "gone" }));
    query.mockResolvedValue([]);
    await updateTicket("org", "t1", { subject: "New words" });
    // The owner column is left alone, so somebody assigning the ticket at the same moment is not undone.
    expect(String(updated()?.[0])).toContain("assigned_to = CASE WHEN $13 THEN $5 ELSE assigned_to END");
    expect((updated()?.[1] as unknown[])[12]).toBe(false);
    expect(isWorkspaceMember).not.toHaveBeenCalled();
  });

  it("filters by owner and by nobody", async () => {
    query.mockResolvedValue([]);
    await listTickets("org", { assigned_to: "staff-1" });
    expect(String(query.mock.calls[0][0])).toContain("assigned_to = $2");
    expect(query.mock.calls[0][1]).toEqual(["org", "staff-1", 100]);
    await listTickets("org", { assigned_to: "unassigned", unassigned: true });
    expect(String(query.mock.calls[1][0])).toContain("assigned_to IS NULL");
    expect(query.mock.calls[1][1]).toEqual(["org", 100]);
  });
});

describe("office hours of the workspace", () => {
  const policy = { id: "p1", first_response_minutes: 60, resolution_minutes: 60, business_hours_only: true, priority_overrides: null };
  // Monday 05:00 in New York.
  const createdAt = "2026-11-02T10:00:00Z";
  const firstDue = async () => {
    queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM sla_policies") ? policy : ticket({ sla_policy_id: "p1", created_at: createdAt })));
    query.mockReset().mockResolvedValue([]);
    await updateTicket("org", "t1", { priority: "high" });
    return (query.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE tickets SET subject"))?.[1] as unknown[])[10];
  };

  it("counts them in its own time zone", async () => {
    getOrgSettings.mockResolvedValue({ timezone: "America/New_York" });
    expect(await firstDue()).toBe("2026-11-02T15:00:00.000Z");
  });

  it("falls back to UTC when the settings cannot be read", async () => {
    getOrgSettings.mockRejectedValue(new Error("down"));
    expect(await firstDue()).toBe("2026-11-02T11:00:00.000Z");
  });
});

describe("runSlaSweep idempotency", () => {
  it("flags with a conditional UPDATE and escalates once", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM tickets")) return [ticket()];
      if (sql.includes("breached_first_response = breached_first_response OR")) {
        expect(sql).toContain("AND (($3 AND breached_first_response = FALSE) OR ($4 AND breached_resolution = FALSE))");
        return [{ id: "t1" }];
      }
      if (sql.includes("SET escalated_at = NOW()")) {
        expect(sql).toContain("escalated_at IS NULL");
        return [{ id: "t1" }];
      }
      return [];
    });
    const res = await runSlaSweep(10);
    expect(res).toEqual({ scanned: 1, breachedFirstResponse: 1, breachedResolution: 1, escalated: 1 });
    expect(enqueueNotification).toHaveBeenCalledTimes(1);
  });

  it("a concurrent sweep that already flagged the ticket makes this one a no-op", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM tickets")) return [ticket()];
      return []; // conditional UPDATE matched nothing
    });
    const res = await runSlaSweep(10);
    expect(res).toEqual({ scanned: 1, breachedFirstResponse: 0, breachedResolution: 0, escalated: 0 });
    expect(enqueueNotification).not.toHaveBeenCalled();
    expect(emitEvent).not.toHaveBeenCalled();
  });

  it("does not re-notify a ticket that was escalated earlier", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM tickets")) return [ticket({ breached_first_response: true, escalated_at: "2020-01-01T01:00:00Z" })];
      if (sql.includes("breached_first_response = breached_first_response OR")) return [{ id: "t1" }];
      if (sql.includes("SET escalated_at = NOW()")) throw new Error("must not try to escalate again");
      return [];
    });
    const res = await runSlaSweep(10);
    expect(res).toEqual({ scanned: 1, breachedFirstResponse: 0, breachedResolution: 1, escalated: 0 });
    expect(enqueueNotification).not.toHaveBeenCalled();
  });
});
