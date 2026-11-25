/**
 * Phase 12/13 security regressions against a real database: POS pay-out and split-refund approval,
 * duplicate refund lines, transferred tickets on the buyer's link, single refund per ticket and donation,
 * access-code guessing, one regular gift per sign-up, blind hiring feedback, quiz answers, contract
 * extraction and approval bypass, and linked ids from another workspace.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const iso = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const tokenOf = (url: string) => url.split("/").pop() as string;

describeDb("security 13 flow", () => {
  let org: TestOrg;
  let other: TestOrg;
  const contactId = randomUUID();
  const foreignContactId = randomUUID();

  beforeAll(async () => {
    org = await createTestOrg("sec13");
    other = await createTestOrg("sec13-other");
    setScope(org);
    for (const [id, owner] of [[contactId, org.dataId], [foreignContactId, other.dataId]]) {
      await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Sec Contact', $3, '[]', 'customer')`, [id, owner, `${id}@example.test`]);
    }
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, other.dataId]);
  });

  it("POS: pay-outs over the threshold and split refunds need a manager", async () => {
    const regs = await import("@/app/api/pos/registers/route");
    const reg = await api<{ register: { id: string } }>(regs.POST, "/api/pos/registers", { json: { name: "Till", currency: "USD", settings: { void_approval_minor: 1000 } }, expect: 201 });
    const sess = await import("@/app/api/pos/sessions/route");
    const s = await api<{ session: { id: string } }>(sess.POST, "/api/pos/sessions", { json: { register_id: reg.body.register.id, opening_float_minor: 50_000 }, expect: 201 });
    const id = s.body.session.id;
    const sales = await import("@/app/api/pos/sales/route");
    const sale = await api<{ sale: { id: string; total_minor: number } }>(sales.POST, "/api/pos/sales", {
      json: { register_id: reg.body.register.id, client_uuid: randomUUID(), lines: [1, 2, 3].map((n) => ({ name: `Item ${n}`, unit_minor: 800, qty: 1 })), tenders: [{ method: "cash", amount_minor: 2400 }] },
      expect: 201,
    });

    setScope(org, { role: "member", userId: "itest-member" });
    const mv = await import("@/app/api/pos/sessions/[id]/movements/route");
    const pay = (amount_minor: number, kind = "pay_out") => api<{ error?: string }>(mv.POST, `/api/pos/sessions/${id}/movements`, { json: { kind, amount_minor }, params: { id } });
    expect((await pay(600)).status).toBe(201);
    // Cumulative: a second small pay-out crosses the threshold.
    const blocked = await pay(600);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe("approval_required");
    expect((await pay(5000, "pay_in")).status).toBe(201);

    const refund = await import("@/app/api/pos/sales/[id]/refund/route");
    const doRefund = (lines: Array<{ line: number; qty: number }>) => api<{ error?: string }>(refund.POST, `/api/pos/sales/${sale.body.sale.id}/refund`, { json: { lines }, params: { id: sale.body.sale.id } });
    expect((await doRefund([{ line: 0, qty: 1 }, { line: 0, qty: 1 }])).status).toBe(400); // same line twice
    expect((await doRefund([{ line: 0, qty: 1 }])).status).toBe(201);
    expect((await doRefund([{ line: 1, qty: 1 }])).status).toBe(403); // 800 + 800 > 1000
    setScope(org);
    expect((await pay(600)).status).toBe(201);
    expect((await doRefund([{ line: 1, qty: 1 }])).status).toBe(201);
  });

  it("ticketing: the buyer's link loses a transferred seat, a ticket refunds once, codes are rate limited", async () => {
    const events = await import("@/app/api/ticketing/events/route");
    const ev = (await api<{ event: { id: string; slug: string } }>(events.POST, "x", { json: { title: "Sec Night", starts_at: iso(48), ends_at: iso(50), currency: "USD", capacity: 20 }, expect: 201 })).body.event;
    const types = await import("@/app/api/ticketing/events/[id]/ticket-types/route");
    const tt = (await api<{ ticket_type: { id: string } }>(types.POST, "x", { json: { name: "GA", price_minor: 1000, quantity: 10 }, params: { id: ev.id }, expect: 201 })).body.ticket_type;
    await api(types.POST, "x", { json: { name: "Comp", price_minor: 0, quantity: 5, hidden: true, access_code: "RIGHT" }, params: { id: ev.id }, expect: 201 });
    const status = await import("@/app/api/ticketing/events/[id]/status/route");
    await api(status.POST, "x", { json: { action: "publish" }, params: { id: ev.id }, expect: 200 });
    const params = { org: org.slug, slug: ev.slug };
    const hold = await import("@/app/api/ticketing/public/[org]/[slug]/hold/route");
    const h = await api<{ hold_token: string }>(hold.POST, "x", { json: { lines: [{ ticket_type_id: tt.id, qty: 3 }] }, params, expect: 201 });
    const checkout = await import("@/app/api/ticketing/public/[org]/[slug]/checkout/route");
    const c = (await api<{ pay_url: string; tickets_url: string }>(checkout.POST, "x", { json: { hold_token: h.body.hold_token, name: "Bo Buyer", email: "bo@example.test" }, params, expect: 201 })).body;
    const payToken = c.pay_url.split("/p/pay/")[1].split("?")[0];
    const pay = await import("@/app/api/p/pay/[token]/route");
    await api(pay.POST, "x", { json: { outcome: "success" }, params: { token: payToken }, expect: 200 });
    const tickets = await sql<{ id: string }>(`SELECT id FROM event_tickets WHERE user_id = $1 AND event_id = $2 ORDER BY seat_no`, [org.dataId, ev.id]);
    expect(tickets).toHaveLength(3);

    // Transfer seat 1; the buyer's link shows the closed row only and cannot pull the seat back.
    const t = await import("@/app/api/ticketing/t/[token]/route");
    const token = tokenOf(c.tickets_url);
    await api(t.POST, "x", { json: { ticket_id: tickets[0].id, name: "Cy", email: "cy@example.test" }, params: { token }, expect: 200 });
    const view = await api<{ tickets: Array<{ id: string; status: string; qr_svg: string | null; holder_email: string }> }>(t.GET, "x", { params: { token }, expect: 200 });
    expect(JSON.stringify(view.body)).not.toContain("cy@example.test");
    expect(view.body.tickets.find((x) => x.id === tickets[0].id)).toMatchObject({ status: "transferred", qr_svg: null });
    expect(view.body.tickets.filter((x) => x.qr_svg)).toHaveLength(2);
    const fresh = await sqlOne<{ id: string }>(`SELECT id FROM event_tickets WHERE user_id = $1 AND holder_email = 'cy@example.test'`, [org.dataId]);
    await api(t.POST, "x", { json: { ticket_id: fresh?.id, name: "Bo", email: "bo@example.test" }, params: { token }, expect: 400 });

    // Two staff refund the same seat at once: the money goes back once.
    const { refundTicket } = await import("@/lib/ticketing/tickets");
    const outs = await Promise.allSettled([refundTicket(org.dataId, tickets[1].id), refundTicket(org.dataId, tickets[1].id)]);
    expect(outs.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    const paid = await sqlOne<{ r: string }>(`SELECT SUM(COALESCE(ip.refunded_minor, 0)) AS r FROM invoice_payments ip JOIN orders o ON o.invoice_id = ip.invoice_id WHERE o.user_id = $1 AND o.channel = 'events'`, [org.dataId]);
    expect(Number(paid?.r)).toBe(1000);
    expect((await sqlOne<{ remaining: number }>(`SELECT remaining FROM ticket_types WHERE id = $1`, [tt.id]))?.remaining).toBe(8);

    // Past the guess limit even the right code is refused, so the limit cannot be used as an oracle.
    const detail = await import("@/app/api/ticketing/public/[org]/[slug]/route");
    const ip = { "x-forwarded-for": "203.0.113.77", "x-real-ip": "203.0.113.77" };
    for (let i = 0; i < 25; i++) await api(detail.GET, "x", { params, query: { code: `guess${i}` }, headers: ip });
    await api(detail.GET, "x", { params, query: { code: "RIGHT" }, headers: ip, expect: 429 });
    await api(detail.GET, "x", { params, headers: ip, expect: 200 });
  });

  it("fundraising: a double-submitted regular gift makes one schedule; a gift refunds once", async () => {
    const campaigns = await import("@/app/api/fundraising/campaigns/route");
    const camp = (await api<{ campaign: { slug: string } }>(campaigns.POST, "x", { json: { title: "Sec Appeal", goal_minor: 10_000, currency: "USD", status: "active", suggested_amounts: [1000], recurring_options: ["month"] }, expect: 201 })).body.campaign;
    const donate = await import("@/app/api/give/[org]/[campaign]/donate/route");
    const send = () => api(donate.POST, "x", { json: { amount_minor: 1000, recurring: "month", donor: { first_name: "Di", last_name: "Donor", email: "di@example.test" }, consent: { recurring_terms: true }, idempotency_key: "double-submit-1" }, params: { org: org.slug, campaign: camp.slug } });
    await send(); // creates the contact so the concurrent pair below races on the schedule only
    await sql(`DELETE FROM fund_donations WHERE user_id = $1`, [org.dataId]);
    await sql(`DELETE FROM fund_recurring_gifts WHERE user_id = $1`, [org.dataId]);
    await Promise.all([send(), send(), send()]);
    expect(await sql(`SELECT id FROM fund_recurring_gifts WHERE user_id = $1`, [org.dataId])).toHaveLength(1);
    expect(await sql(`SELECT id FROM fund_donations WHERE user_id = $1 AND status = 'succeeded'`, [org.dataId])).toHaveLength(1);

    const { simulatedProvider } = await import("@/lib/payments/simulated");
    const spy = vi.spyOn(simulatedProvider, "refund");
    const gift = await sqlOne<{ id: string }>(`SELECT id FROM fund_donations WHERE user_id = $1`, [org.dataId]);
    const { refundDonation } = await import("@/lib/fundraising/donations");
    const outs = await Promise.allSettled([refundDonation(org.dataId, gift?.id as string, null), refundDonation(org.dataId, gift?.id as string, null)]);
    expect(outs.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(await sqlOne(`SELECT status FROM fund_donations WHERE id = $1 AND refunded_at IS NOT NULL`, [gift?.id])).toMatchObject({ status: "refunded" });
  });

  it("recruiting: the timeline does not reveal recommendations to readers of blind scorecards", async () => {
    const { logTimeline, listTimeline } = await import("@/lib/recruiting/applications");
    const appId = randomUUID();
    await logTimeline(org.dataId, appId, "scorecard", "someone", { interview_key: "general", recommendation: "strong_no" });
    expect((await listTimeline(org.dataId, appId, { blind: true }))[0].data).toEqual({ interview_key: "general" });
    expect((await listTimeline(org.dataId, appId))[0].data).toMatchObject({ recommendation: "strong_no" });
  });

  it("learning: quiz answers are for course editors only", async () => {
    const courses = await import("@/app/api/learning/courses/route");
    const course = (await api<{ course: { id: string } }>(courses.POST, "x", { json: { title: "Safety", visibility: "internal" }, expect: 201 })).body.course;
    const [quizId, lessonId] = [randomUUID(), randomUUID()];
    await sql(`INSERT INTO quizzes (id, user_id, course_id, lesson_id, pass_pct, randomize) VALUES ($1, $2, $3, $4, 80, FALSE)`, [quizId, org.dataId, course.id, lessonId]);
    await sql(`INSERT INTO quiz_questions (id, user_id, quiz_id, kind, prompt, options, correct, points, explanation, sort) VALUES ($1, $2, $3, 'single', 'Q', '[{"id":"a","text":"A"}]', '["a"]', 1, 'because', 0)`, [randomUUID(), org.dataId, quizId]);
    const one = await import("@/app/api/learning/courses/[id]/route");
    const read = async () => (await api<{ quizzes: Array<{ questions: Array<{ correct: string[]; explanation: string | null }> }> }>(one.GET, "x", { params: { id: course.id }, expect: 200 })).body.quizzes[0].questions[0];
    setScope(org, { role: "viewer" });
    expect(await read()).toMatchObject({ correct: [], explanation: null });
    setScope(org);
    expect(await read()).toMatchObject({ correct: ["a"], explanation: "because" });
  });

  it("contracts: extraction cannot read HR files and a contract document cannot skip approval", async () => {
    const { attachmentText } = await import("@/lib/contracts/ai");
    const { DEFAULT_MATRIX } = await import("@/lib/auth/roles");
    const attId = randomUUID();
    await sql(`INSERT INTO attachments (id, user_id, entity_kind, entity_id, file_name, content_type, size_bytes, storage_path, sha256, visibility) VALUES ($1, $2, 'employee', 'staff-1', 'salary.txt', 'text/plain', 3, 'none', 'x', 'internal')`, [attId, org.dataId]);
    const memberCan = (area: keyof (typeof DEFAULT_MATRIX)["member"]) => DEFAULT_MATRIX.member[area].view;
    await expect(attachmentText(org.dataId, attId, memberCan)).rejects.toThrow("Attachment not found");

    const { createDocument, updateDocument } = await import("@/lib/documents/documents");
    const { sendForSignature } = await import("@/lib/documents/signing");
    const doc = await createDocument(org.dataId, { title: "MSA", kind: "contract", body_md: "Terms", signers: [{ name: "Sig", email: "sig@example.test" }] } as never, org.userId);
    const cid = randomUUID();
    await sql(`INSERT INTO contracts (id, user_id, number, title, counterparty_kind, counterparty_name, status, document_id) VALUES ($1, $2, 'CTR-T1', 'MSA', 'customer', 'C', 'in_review', $3)`, [cid, org.dataId, doc.id]);
    const send = await import("@/app/api/documents/[id]/send/route");
    await api(send.POST, "x", { json: {}, params: { id: doc.id }, expect: 400 });
    await expect(sendForSignature(org.dataId, doc.id)).rejects.toThrow(/belongs to a contract/);
    await expect(updateDocument(org.dataId, doc.id, { merge_data: { contract_value: "1" } } as never)).rejects.toThrow(/in review or approved/);
    await sql(`UPDATE contracts SET status = 'draft' WHERE id = $1`, [cid]);
    await updateDocument(org.dataId, doc.id, { merge_data: { contract_value: "1" } } as never);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM documents WHERE id = $1`, [doc.id]))?.status).toBe("draft");
  });

  it("linked ids from another workspace are refused", async () => {
    const jobs = await import("@/app/api/jobs/route");
    await api(jobs.POST, "x", { json: { title: "J", contact_id: foreignContactId }, expect: 404 });
    await api(jobs.POST, "x", { json: { title: "J", project_id: randomUUID() }, expect: 404 });
    const job = await api<{ job: { id: string } }>(jobs.POST, "x", { json: { title: "J", contact_id: contactId }, expect: 201 });
    const one = await import("@/app/api/jobs/[id]/route");
    await api(one.PATCH, "x", { method: "PATCH", json: { contact_id: foreignContactId }, params: { id: job.body.job.id }, expect: 404 });

    const { createAsset } = await import("@/lib/assets/assets");
    const staffId = randomUUID();
    await sql(`INSERT INTO staff_profiles (id, user_id, display_name) VALUES ($1, $2, 'Foreign')`, [staffId, other.dataId]);
    await expect(createAsset(org.dataId, { name: "Van", purchase_date: "2026-01-01", cost_minor: 1, currency: "USD", salvage_minor: 0, useful_life_months: 12, method: "straight_line", attachment_ids: [], assigned_staff_id: staffId } as never)).rejects.toThrow("Staff member not found");

    const { joinWaitlist } = await import("@/lib/scheduling/classes");
    const calId = randomUUID();
    const typeId = randomUUID();
    await sql(`INSERT INTO calendars (id, user_id, name, timezone) VALUES ($1, $2, 'Cal', 'UTC')`, [calId, org.dataId]);
    await sql(`INSERT INTO booking_types (id, user_id, calendar_id, name, slug, duration_minutes) VALUES ($1, $2, $3, 'Yoga', 'yoga-sec', 60)`, [typeId, org.dataId, calId]);
    await expect(joinWaitlist(org.dataId, { bookingTypeId: typeId, name: "W", email: "w@example.test", contactId: foreignContactId } as never)).rejects.toThrow("Contact not found");
  });

  it("public limits: class bookings per address and the careers feed per client", async () => {
    const classes = await import("@/app/api/book/[org]/classes/route");
    const email = `${randomUUID()}@example.test`;
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await api(classes.POST, "x", { json: { session_id: "none", name: "N", email }, params: { org: org.slug }, headers: { "x-forwarded-for": `198.51.100.${i}` } });
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 404)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);

    const feed = await import("@/app/api/v1/careers/[org]/jobs/route");
    const headers = { "x-forwarded-for": "198.51.100.200" };
    let last = 0;
    for (let i = 0; i < 121; i++) last = (await api(feed.GET, "/api/v1/careers/x/jobs", { params: { org: org.slug }, headers })).status;
    expect(last).toBe(429);
  });
});
