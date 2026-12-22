/**
 * Public forms take any email address, so their answer must not depend on what that address already has here:
 * the membership join page, the class booking form and the supporter fundraising page. Each case sends the
 * same request for an address with a record and one without, compares the two answers, and checks that the
 * record's owner got what they need by email.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const uniq = () => randomUUID().slice(0, 8);
const ip = () => ({ "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 250) + 1}` });

describeDb("public forms never tell what an address already has", () => {
  let org: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg("enum");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  const mails = (to: string, kind: string) =>
    sql<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE $3 ORDER BY created_at ASC`, [org.dataId, to, `%"kind":"${kind}"%`]);

  /* ── memberships ─────────────────────────────────────────────────────── */

  // Yearly, and a long trial below: other suites run the billing sweep over every workspace a few weeks ahead, and
  // nothing here may fall due inside it.
  async function plan(extra: Record<string, unknown>): Promise<{ id: string; slug: string }> {
    const route = await import("@/app/api/memberships/plans/route");
    const made = await api<{ plan: { id: string; slug: string } }>(route.POST, "/api/memberships/plans", { json: { name: `Plan ${uniq()}`, amount_minor: 3000, currency: "USD", interval: "year", ...extra }, expect: 201 });
    return made.body.plan;
  }
  async function join(planSlug: string, email: string) {
    const route = await import("@/app/api/join/[org]/[plan]/route");
    const r = await api<Record<string, unknown>>(route.POST, `/api/join/${org.slug}/${planSlug}`, { json: { contact: { name: "Mallory", email }, consent: { terms: true } }, params: { org: org.slug, plan: planSlug }, headers: ip() });
    return { status: r.status, body: r.body };
  }
  const subs = (planId: string, email: string) =>
    sql<{ id: string; status: string }>(`SELECT s.id, s.status FROM customer_subscriptions s JOIN crm_contacts c ON c.id = s.contact_id WHERE s.user_id = $1 AND s.plan_id = $2 AND c.email = $3`, [org.dataId, planId, email]);

  it("join: an unpaid membership staff made is not handed to whoever types its email", async () => {
    const p = await plan({});
    const member = `member-${uniq()}@example.test`;
    const stranger = `stranger-${uniq()}@example.test`;
    const { addMember } = await import("@/lib/memberships/subscriptions");
    await addMember(org.dataId, { plan_id: p.id, contact: { name: "Real Member", email: member }, quantity: 1, payment: "pay_link" });
    const before = (await mails(member, "membership_invoice")).length;

    const known = await join(p.slug, member);
    const unknown = await join(p.slug, stranger);
    expect(known).toEqual(unknown);
    expect(known).toEqual({ status: 202, body: { status: "check_email" } });
    // The unpaid sign-up is resumed, not duplicated, and its pay link goes to the address on file.
    expect(await subs(p.id, member)).toHaveLength(1);
    const sent = await mails(member, "membership_invoice");
    expect(sent).toHaveLength(before + 1);
    expect(sent[sent.length - 1].body).toContain("/p/pay/");
    expect((await mails(stranger, "membership_invoice"))[0]?.body).toContain("/p/pay/");
  });

  it("join: someone already a member gets no second membership, and only their inbox says so", async () => {
    const p = await plan({});
    const member = `active-${uniq()}@example.test`;
    const { addMember } = await import("@/lib/memberships/subscriptions");
    const added = await addMember(org.dataId, { plan_id: p.id, contact: { name: "Real Member", email: member }, quantity: 1, payment: "cash" });
    expect(added.status).toBe("active");
    // A later duplicate of the same person must not hide the membership held by the first one.
    for (const status of ["active", "trialing", "past_due", "paused"]) {
      await sql(`UPDATE customer_subscriptions SET status = $2 WHERE id = $1`, [added.subscription_id, status]);
      const known = await join(p.slug, member.toUpperCase());
      expect(known).toEqual({ status: 202, body: { status: "check_email" } });
      expect(await sql(`SELECT id, status FROM customer_subscriptions WHERE user_id = $1 AND plan_id = $2`, [org.dataId, p.id])).toEqual([{ id: added.subscription_id, status }]);
    }
    expect(await join(p.slug, `other-${uniq()}@example.test`)).toEqual({ status: 202, body: { status: "check_email" } });
    const sent = await mails(member, "membership_already");
    expect(sent).toHaveLength(4);
    expect(sent[0].body).toContain("already have a membership");
    expect(sent[0].body).not.toContain("/p/pay/");
    expect(await mails(member, "membership_invoice")).toHaveLength(0);

    // Once it has ended they can join again.
    await sql(`UPDATE customer_subscriptions SET status = 'cancelled' WHERE id = $1`, [added.subscription_id]);
    await join(p.slug, member);
    expect(await mails(member, "membership_invoice")).toHaveLength(1);
  });

  it("join: an earlier free trial does not show in the answer", async () => {
    const p = await plan({ trial_days: 200 });
    const former = `former-${uniq()}@example.test`;
    const fresh = `fresh-${uniq()}@example.test`;
    await join(p.slug, former);
    await sql(`UPDATE customer_subscriptions SET status = 'cancelled' WHERE user_id = $1 AND plan_id = $2`, [org.dataId, p.id]);
    // The one with history is billed at once, the other starts a trial: only their own inboxes can tell.
    expect(await join(p.slug, former)).toEqual(await join(p.slug, fresh));
    expect(await mails(former, "membership_invoice")).toHaveLength(1);
    expect(await mails(fresh, "membership_invoice")).toHaveLength(0);
    expect(await mails(fresh, "membership_trial_started")).toHaveLength(1);
  });

  it("join: a free plan still sends an email, so 'check your email' is true", async () => {
    const p = await plan({ amount_minor: 0 });
    const someone = `free-${uniq()}@example.test`;
    expect((await join(p.slug, someone)).body).toEqual({ status: "check_email" });
    expect(await mails(someone, "membership_joined")).toHaveLength(1);
  });

  /* ── classes ─────────────────────────────────────────────────────────── */

  async function session(capacity: number): Promise<string> {
    const types = await import("@/app/api/calendar/booking-types/route");
    const t = await api<{ type: { id: string } }>(types.POST, "/api/calendar/booking-types", { json: { name: "Class", slug: `class-${uniq()}`, duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 });
    const typeId = t.body.type.id;
    const sessions = await import("@/app/api/scheduling/sessions/route");
    const s = await api<{ session: { id: string } }>(sessions.POST, "/api/scheduling/sessions", { json: { booking_type_id: typeId, starts_at: new Date(Date.now() + 3 * 86_400_000).toISOString(), capacity }, expect: 201 });
    return s.body.session.id;
  }
  async function book(sessionId: string, email: string, waitlist = false) {
    const pub = await import("@/app/api/book/[org]/classes/route");
    const r = await api<Record<string, unknown>>(pub.POST, `/api/book/${org.slug}/classes`, { json: { session_id: sessionId, name: "Mallory", email, waitlist }, params: { org: org.slug }, headers: ip() });
    return { status: r.status, body: r.body };
  }
  const seats = async (sessionId: string) => Number((await sqlOne<{ booked_count: number }>(`SELECT booked_count FROM class_sessions WHERE id = $1`, [sessionId]))?.booked_count);
  const cancelToken = (body: string) => /\/book\/cancel\/([A-Za-z0-9_-]+)/.exec(body)?.[1] ?? "";

  it("classes: booking again looks like a first booking, and the seat holder gets a working cancel link", async () => {
    const s = await session(5);
    const holder = `holder-${uniq()}@example.test`;
    await book(s, holder);
    const again = await book(s, holder);
    const first = await book(s, `new-${uniq()}@example.test`);
    expect(again).toEqual(first);
    expect(first).toEqual({ status: 201, body: { seat: { status: "booked" } } });
    expect(await seats(s)).toBe(2);
    const sent = await mails(holder, "class.confirmation");
    expect(sent).toHaveLength(2);
    const cancel = await import("@/app/api/book/cancel/[token]/route");
    const token = cancelToken(sent[1].body);
    await api(cancel.POST, `/api/book/cancel/${token}`, { method: "POST", query: { kind: "class" }, params: { token }, headers: ip(), expect: 200 });
    expect(await seats(s)).toBe(1);
  });

  it("classes: on a full class a seat holder is answered like anyone else", async () => {
    const s = await session(1);
    const holder = `holder-${uniq()}@example.test`;
    await book(s, holder);
    const known = await book(s, holder);
    expect(known).toEqual(await book(s, `new-${uniq()}@example.test`));
    expect(known.status).toBe(409);
    expect(known.body.error).toBe("full");
    const waiting = await book(s, holder, true);
    expect(waiting).toEqual(await book(s, `new-${uniq()}@example.test`, true));
    expect(waiting).toEqual({ status: 202, body: { waitlist: { status: "waiting" } } });
    // The seat holder is not also put in the queue.
    expect(await sql(`SELECT id FROM waitlist_entries WHERE session_id = $1 AND email = $2`, [s, holder])).toHaveLength(0);
  });

  it("classes: an existing waitlist place is not reported back", async () => {
    const s = await session(1);
    await book(s, `first-${uniq()}@example.test`);
    const queued = `queued-${uniq()}@example.test`;
    await book(s, queued, true);
    await book(s, `other-${uniq()}@example.test`, true);
    expect(await book(s, queued, true)).toEqual(await book(s, `new-${uniq()}@example.test`, true));
  });

  /* ── supporter fundraising pages ─────────────────────────────────────── */

  it("give: an address with pages waiting is answered like any other", async () => {
    const campaigns = await import("@/app/api/fundraising/campaigns/route");
    const made = await api<{ campaign: { slug: string; id: string } }>(campaigns.POST, "/api/fundraising/campaigns", { json: { title: `Run ${uniq()}`, goal_minor: 100_000, currency: "USD", status: "active", allow_peer_pages: true }, expect: 201 });
    const slug = made.body.campaign.slug;
    const pages = await import("@/app/api/give/[org]/[campaign]/pages/route");
    const start = async (email: string, title: string) => {
      const r = await api<Record<string, unknown>>(pages.POST, `/api/give/${org.slug}/${slug}/pages`, { json: { owner: { name: "Sam", email }, title, goal_minor: 1000 }, params: { org: org.slug, campaign: slug }, headers: ip() });
      return { status: r.status, body: r.body };
    };
    const busy = `busy-${uniq()}@example.test`;
    for (const t of ["One", "Two", "Three"]) await start(busy, t);
    const full = await start(busy, "Fourth try");
    const other = await start(`new-${uniq()}@example.test`, "Fifth try");
    expect(full).toEqual({ status: 202, body: { status: "pending", slug: "sam-fourth-try" } });
    expect(other).toEqual({ status: 202, body: { status: "pending", slug: "sam-fifth-try" } });
    expect(await sql(`SELECT id FROM fund_pages WHERE campaign_id = $1 AND owner_email = $2`, [made.body.campaign.id, busy])).toHaveLength(3);
    // The owner of the inbox gets a working link to the newest waiting page.
    const sent = await mails(busy, "fundraising_page_verify");
    expect(sent).toHaveLength(4);
    const [, pageSlug, token] = /\/p\/([a-z0-9-]+)\?verify=([A-Za-z0-9_-]+)/.exec(sent[3].body) as RegExpExecArray;
    expect(pageSlug).toBe("sam-three");
    const one = await import("@/app/api/give/[org]/[campaign]/pages/[page]/route");
    await api(one.POST, `/api/give/${org.slug}/${slug}/pages/${pageSlug}`, { json: { token }, params: { org: org.slug, campaign: slug, page: pageSlug }, headers: ip(), expect: 200 });
  });
});
