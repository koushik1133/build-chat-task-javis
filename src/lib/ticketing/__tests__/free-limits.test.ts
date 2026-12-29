import { beforeEach, describe, expect, it, vi } from "vitest";

/** One visitor cannot take every free seat, and ticket emails cannot be used to flood a stranger's inbox. */
const st = vi.hoisted(() => ({
  log: [] as Array<{ sql: string; params: unknown[] }>,
  byEmail: 0,
  byClient: 0,
  hold: { seats: 2, client_key: "client" as string | null },
}));
const client = vi.hoisted(() => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    st.log.push({ sql, params });
    if (sql.startsWith("SELECT seats, client_key")) return { rows: [st.hold], rowCount: 1 };
    if (sql.includes("lower(h.buyer_email)")) return { rows: [{ n: String(st.byEmail) }], rowCount: 1 };
    if (sql.includes("h.client_key = $3")) return { rows: [{ n: String(st.byClient) }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }),
}));
const db = vi.hoisted(() => ({ query: vi.fn<(sql: string, params?: unknown[]) => Promise<unknown[]>>(async () => []), queryOne: vi.fn<(sql: string, params?: unknown[]) => Promise<unknown>>(async () => null) }));
vi.mock("@/lib/dsql", () => ({ ...db, withRetry: (fn: () => unknown) => fn(), transaction: (fn: (c: typeof client) => unknown) => fn(client) }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
const outbox = vi.hoisted(() => ({ enqueueNotification: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/outbox", () => outbox);

import { resetRateLimits } from "@/lib/request-limits";
import { claimFreeHold, holdClientKey, MAX_FREE_TICKETS_PER_CLIENT, MAX_FREE_TICKETS_PER_EMAIL, overFreeCap } from "../holds";
import { freeOrderMailAllowed, guestTicketMailAllowed, TICKET_MAILS_PER_ADDRESS } from "../mail-limits";
import { transferTicket } from "../tickets";

const claim = () => claimFreeHold("org", "ev", "h1", "o1", "Ann@X.test", 30);
const claimedRow = () => st.log.some((q) => q.sql.includes("SET status = 'ordered'"));

beforeEach(() => {
  st.log = [];
  st.byEmail = 0;
  st.byClient = 0;
  st.hold = { seats: 2, client_key: "client" };
  db.query.mockReset().mockResolvedValue([]);
  db.queryOne.mockReset().mockResolvedValue(null);
  outbox.enqueueNotification.mockClear();
  resetRateLimits();
});

describe("free ticket caps", () => {
  it("a first order is only limited by the event's own maximum, later ones by the cap", () => {
    expect(overFreeCap(0, 50, 10)).toBe(false);
    expect(overFreeCap(8, 2, 10)).toBe(false);
    expect(overFreeCap(9, 2, 10)).toBe(true);
  });

  it("locks the email's and the network's row before counting, always in the same order", async () => {
    expect(await claim()).toBe(true);
    const locks = st.log.filter((q) => q.sql.startsWith("INSERT INTO ticket_hold_clients")).map((q) => String(q.params[0]));
    expect(locks).toHaveLength(2);
    expect([...locks].sort()).toEqual(locks);
    expect(JSON.stringify(locks)).not.toContain("x.test");
    const firstCount = st.log.findIndex((q) => q.sql.includes("SUM(h.seats)"));
    expect(st.log.findLastIndex((q) => q.sql.startsWith("INSERT INTO ticket_hold_clients"))).toBeLessThan(firstCount);
    expect(st.log.find((q) => q.sql.includes("lower(h.buyer_email)"))?.params[2]).toBe("ann@x.test");
  });

  it("refuses over the cap per email and per network, and claims nothing", async () => {
    st.byEmail = MAX_FREE_TICKETS_PER_EMAIL - 1;
    await expect(claim()).rejects.toMatchObject({ code: "free_ticket_limit", status: 409 });
    st.byEmail = 0;
    st.byClient = MAX_FREE_TICKETS_PER_CLIENT - 1;
    await expect(claim()).rejects.toMatchObject({ code: "free_ticket_limit" });
    expect(claimedRow()).toBe(false);
  });

  it("visitors without a known address share a wider bucket", async () => {
    st.hold = { seats: 2, client_key: holdClientKey("org", "ev", "unknown") };
    st.byClient = MAX_FREE_TICKETS_PER_CLIENT + 20;
    expect(await claim()).toBe(true);
  });
});

describe("ticket email limits", () => {
  it("stops the seventh email to one address in an hour, for one business only", async () => {
    for (let i = 0; i < TICKET_MAILS_PER_ADDRESS; i++) expect(await guestTicketMailAllowed("org", "v@x.test")).toBe(true);
    expect(await guestTicketMailAllowed("org", " V@x.test ")).toBe(false);
    expect(await freeOrderMailAllowed("org", "v@x.test")).toBe(false);
    expect(await guestTicketMailAllowed("other", "v@x.test")).toBe(true);
    expect(await guestTicketMailAllowed("org", "w@x.test")).toBe(true);
  });

  it("a transfer over the limit is refused before the old ticket is closed; staff are not limited", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    db.queryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM event_tickets")) return { id: "t1", user_id: "org", event_id: "ev", ticket_type_id: "tt", order_id: "o", line_id: "l", seat_no: 1, code: "ABCDEFGHJK", holder_name: "Bo", holder_email: "bo@x.test", status: "valid", answers: null, contact_id: null, price_minor: 0, currency: "USD", refunded_minor: 0, transfer_count: 0, created_at: future, updated_at: future };
      if (sql.includes("FROM ticketed_events")) return { id: "ev", user_id: "org", slug: "ev", title: "Gig", status: "published", starts_at: future, ends_at: future, timezone: "UTC", currency: "USD", seats_taken: 1, created_at: future, updated_at: future };
      return null;
    });
    for (let i = 0; i < TICKET_MAILS_PER_ADDRESS; i++) await guestTicketMailAllowed("org", "victim@x.test");
    const closes = () => db.query.mock.calls.filter(([sql]) => String(sql).includes("SET status = 'transferred'")).length;
    await expect(transferTicket("org", "t1", { name: "V", email: "Victim@x.test" })).rejects.toMatchObject({ code: "rate_limited", status: 429 });
    expect(closes()).toBe(0);
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
    // Staff get past the limit (and stop here only because the fake database closes no row).
    await expect(transferTicket("org", "t1", { name: "V", email: "victim@x.test" }, "staff")).rejects.toMatchObject({ code: "not_transferable" });
    expect(closes()).toBe(1);
  });
});
