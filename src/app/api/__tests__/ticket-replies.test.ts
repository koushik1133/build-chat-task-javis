/** Customer replies from the portal, and who may use the saved replies and the assignee list. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ID = "7f1c2f7e-3b0a-4d52-9f51-0a4a4a1f9b10";
const h = vi.hoisted(() => ({ ticket: null as Record<string, unknown> | null, canEdit: true, dataId: "org1" }));

vi.mock("@/lib/portal-auth", () => ({ authPortalToken: async (t: string) => (t === "good" ? { dataId: "org1", contactId: "c1" } : null) }));
const limit = vi.fn<(key: string) => Promise<{ allowed: boolean }>>();
vi.mock("@/lib/request-limits", async () => ({ ...(await vi.importActual<object>("@/lib/request-limits")), rateLimitAsync: (key: string) => limit(key) }));
const addMessage = vi.fn<(...a: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/helpdesk/tickets", async () => ({
  ...(await vi.importActual<object>("@/lib/helpdesk/tickets")),
  getTicketRow: async () => h.ticket,
  addMessage: (...a: unknown[]) => addMessage(...a),
}));
const notify = vi.fn<(...a: unknown[]) => Promise<void>>();
vi.mock("@/lib/helpdesk/notices", () => ({ notifyCustomerReply: (...a: unknown[]) => notify(...a) }));
vi.mock("@/lib/auth/scope", () => {
  class Denied extends Error {}
  return {
    requireScope: async (o: { edit?: boolean }) => {
      if (o.edit && !h.canEdit) throw new Denied("forbidden");
      return { userId: "ann", dataId: h.dataId, orgName: "Lamps Ltd" };
    },
    scopeErrorResponse: (e: unknown) => (e instanceof Denied ? Response.json({ error: "forbidden" }, { status: 403 }) : null),
  };
});
const store = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/helpdesk/saved-replies", () => ({ listSavedReplies: store.list, createSavedReply: store.create, updateSavedReply: store.update, deleteSavedReply: store.remove }));
vi.mock("@/lib/sales/refs", () => ({ salesMembers: async () => [{ user_id: "ann", label: "Ann", staff_id: "s1" }] }));

import { GET as members } from "@/app/api/helpdesk/members/route";
import { DELETE, PATCH } from "@/app/api/helpdesk/saved-replies/[id]/route";
import { GET as list, POST as create } from "@/app/api/helpdesk/saved-replies/route";
import { POST as reply } from "@/app/api/p/tickets/[token]/[id]/messages/route";
import { TicketClosedError } from "@/lib/helpdesk/tickets";

const post = (body: unknown, method = "POST") => new NextRequest("http://localhost/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const send = (body: unknown, token = "good", id = ID) => reply(post(body), { params: Promise.resolve({ token, id }) });
const row = { id: ID, number: 7, subject: "Lamp", status: "open", contact_id: "c1", assigned_to: "ann", requester_email: "a@b.c" };

beforeEach(() => {
  h.ticket = row;
  h.canEdit = true;
  limit.mockReset().mockResolvedValue({ allowed: true });
  notify.mockReset().mockResolvedValue(undefined);
  addMessage.mockReset().mockResolvedValue({ ticket: row, message: { id: "m1", author_kind: "customer", author_id: "c1", body: "Still broken", is_internal: false, created_at: "2026-11-02T10:00:00Z" } });
  for (const f of Object.values(store)) f.mockReset();
});

describe("a customer's reply from the portal", () => {
  it("is stored as theirs, tells staff, and shows nothing internal", async () => {
    const res = await send({ body: "  Still broken " });
    expect(res.status).toBe(201);
    expect(addMessage).toHaveBeenCalledWith("org1", ID, { author_kind: "customer", author_id: "c1", body: "Still broken", refuse_closed: true });
    expect(notify).toHaveBeenCalledTimes(1);
    const text = await res.text();
    expect(JSON.parse(text).message).toEqual({ id: "m1", author_kind: "you", body: "Still broken", created_at: "2026-11-02T10:00:00Z" });
    expect(text).not.toMatch(/assigned_to|requester_email|author_id/);
  });

  it("answers 404 for a dead link, another customer's ticket, a missing one and a made-up id", async () => {
    expect((await send({ body: "x" }, "revoked")).status).toBe(404);
    h.ticket = { ...row, contact_id: "c2" };
    expect((await send({ body: "x" })).status).toBe(404);
    h.ticket = { ...row, contact_id: null };
    expect((await send({ body: "x" })).status).toBe(404);
    h.ticket = null;
    expect((await send({ body: "x" })).status).toBe(404);
    expect((await send({ body: "x" }, "good", "nope")).status).toBe(404);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it("refuses a closed ticket in words the page can show", async () => {
    addMessage.mockRejectedValue(new TicketClosedError());
    const res = await send({ body: "x" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("ticket_closed");
    expect(notify).not.toHaveBeenCalled();
  });

  it("refuses empty and over-long text, extra fields, and too many at once", async () => {
    for (const body of [{ body: " " }, { body: "x".repeat(5001) }, { body: "x", is_internal: true }]) expect((await send(body)).status).toBe(400);
    limit.mockImplementation(async (key) => ({ allowed: !key.startsWith("p:tickets:reply:") }));
    expect((await send({ body: "x" })).status).toBe(429);
    expect(limit.mock.calls.some(([k]) => k === "p:tickets:reply:org1:c1")).toBe(true);
  });
});

describe("saved replies and the assignee list", () => {
  const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });

  it("lets a viewer read and nothing more", async () => {
    h.canEdit = false;
    store.list.mockResolvedValue([]);
    expect((await list()).status).toBe(200);
    expect((await create(post({ title: "a", body: "b" }))).status).toBe(403);
    expect((await PATCH(post({ title: "a" }, "PATCH"), ctx())).status).toBe(403);
    expect((await DELETE(post({}, "DELETE"), ctx())).status).toBe(403);
    expect(store.create).not.toHaveBeenCalled();
  });

  it("asks only for this workspace's rows", async () => {
    store.create.mockResolvedValue({ id: ID });
    store.update.mockResolvedValue(null);
    store.remove.mockResolvedValue(false);
    expect((await create(post({ title: " Refunds ", body: "Five days" }))).status).toBe(201);
    expect(store.create).toHaveBeenCalledWith("org1", { title: "Refunds", body: "Five days" }, "ann");
    expect((await PATCH(post({ body: "Six days" }, "PATCH"), ctx())).status).toBe(404);
    expect(store.update).toHaveBeenCalledWith("org1", ID, { body: "Six days" });
    expect((await DELETE(post({}, "DELETE"), ctx())).status).toBe(404);
    expect((await DELETE(post({}, "DELETE"), ctx("nope"))).status).toBe(404);
    expect(store.remove).toHaveBeenCalledTimes(1);
  });

  it("gives ids and names of staff, and no more", async () => {
    expect(await (await members()).json()).toEqual({ me: "ann", members: [{ id: "ann", name: "Ann" }] });
  });
});
