/**
 * Scheduling 2.0 + field service end to end.
 *
 * Classes: booking type → session (1 seat) → public timetable → two concurrent bookings for the
 * last seat (one wins, the other is waitlisted) → cancel via token → waitlist offer (email link)
 * → seat held against strangers → offer expiry chain → claim (single use) → check-in → pack
 * credit consumed by emailed confirmation / refunded → pay-first 402 → no-show fee invoice.
 *
 * Jobs: staff + tracked product + checklist template → job from booking → dispatch board →
 * conflict on a technician on leave → assign → crew link en route (ETA notice, replay no-op) →
 * on site → checklist gate → parts → signature → complete (stock consumed, labour logged,
 * report filed on the contact) → invoice (labour + parts) → report PDF → 401/403.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, call, cleanupDataIds, createTestOrg, describeDb, expectEvent, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

process.env.ATTACHMENTS_LOCAL_DIR = mkdtempSync(join(tmpdir(), "kh-sched-"));

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Seat { id: string; status: string; usedCredit?: boolean }
interface Job { id: string; number: string; status: string; assigned_staff_ids: string[]; checklist: Array<{ id: string; label: string; required: boolean; done: boolean }>; parts: Array<{ product_id: string; qty: number }>; invoice_id: string | null; report_attachment_id: string | null; customer_signature: { name: string } | null }

async function offerToken(dataId: string, recipient: string): Promise<string> {
  const row = await sqlOne<{ body: string }>(
    `SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%waitlist.offer%' ORDER BY created_at DESC, id DESC LIMIT 1`,
    [dataId, recipient]
  );
  const m = /claim=([A-Za-z0-9_-]+)/.exec(row?.body ?? "");
  if (!m) throw new Error(`no offer email for ${recipient}`);
  return m[1];
}

async function confirmToken(dataId: string, recipient: string): Promise<string> {
  const row = await sqlOne<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%class.confirm"%' ORDER BY created_at DESC, id DESC LIMIT 1`, [dataId, recipient]);
  const m = /confirm=([A-Za-z0-9_-]+)/.exec(row?.body ?? "");
  if (!m) throw new Error(`no confirmation email for ${recipient}`);
  return m[1];
}

describeDb("scheduling 2.0 + field service flow", () => {
  let org: TestOrg;
  let typeId: string;
  let sessionId: string;
  const tomorrow10 = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1, 10, 0, 0)).toISOString();

  beforeAll(async () => {
    org = await createTestOrg("scheduling");
    setScope(org);
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    const bt = await import("@/app/api/calendar/booking-types/route");
    const r = await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: "Yoga", slug: "yoga", duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 });
    typeId = r.body.type.id;
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  /* ---------------- classes ---------------- */

  it("schedules a one-seat session and lists it publicly", async () => {
    const sessions = await import("@/app/api/scheduling/sessions/route");
    const s = await api<{ session: { id: string; capacity: number; status: string } }>(sessions.POST, "/api/scheduling/sessions", { json: { booking_type_id: typeId, starts_at: tomorrow10, capacity: 1 }, expect: 201 });
    sessionId = s.body.session.id;
    expect(s.body.session.capacity).toBe(1);
    const pub = await import("@/app/api/book/[org]/classes/route");
    const g = await api<{ sessions: Array<{ id: string; seatsLeft: number; name: string }> }>(pub.GET, `/api/book/${org.slug}/classes`, { params: { org: org.slug }, expect: 200 });
    const mine = g.body.sessions.find((x) => x.id === sessionId);
    expect(mine?.seatsLeft).toBe(1);
    expect(mine?.name).toBe("Yoga");
  });

  let winnerCancel = "";
  it("two concurrent bookings for the last seat: one wins, the other is waitlisted", async () => {
    const pub = await import("@/app/api/book/[org]/classes/route");
    const book = (name: string, email: string) => call<{ seat?: { status: string }; waitlist?: { status: string } }>(pub.POST, req(`/api/book/${org.slug}/classes`, { json: { session_id: sessionId, name, email, waitlist: true } }), { org: org.slug });
    const [a, b] = await Promise.all([book("Ana", "ana@example.test"), book("Ben", "ben@example.test")]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 202]);
    const win = a.status === 201 ? a : b;
    const lose = a.status === 201 ? b : a;
    // The cancel link travels by email only.
    const sent = await sqlOne<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%class.confirmation%' ORDER BY created_at DESC LIMIT 1`, [org.dataId, win === a ? "ana@example.test" : "ben@example.test"]);
    winnerCancel = /\/book\/cancel\/([A-Za-z0-9_-]+)/.exec(sent?.body ?? "")?.[1] ?? "";
    expect(lose.body).toEqual({ waitlist: { status: "waiting" } });
    const row = await sqlOne<{ booked_count: number; waitlist_count: number }>(`SELECT booked_count, waitlist_count FROM class_sessions WHERE id = $1`, [sessionId]);
    expect(Number(row?.booked_count)).toBe(1);
    expect(Number(row?.waitlist_count)).toBe(1);
    const seats = await sql(`SELECT id FROM class_bookings WHERE session_id = $1 AND status = 'booked'`, [sessionId]);
    expect(seats).toHaveLength(1);
    await expectEvent(org.dataId, "class.booked");
    await expectEvent(org.dataId, "waitlist.joined");
    // A third person queues behind.
    const c = await book("Cy", "cy@example.test");
    expect(c.status).toBe(202);
    expect(Number((await sqlOne<{ position: number }>(`SELECT position FROM waitlist_entries WHERE session_id = $1 AND email = 'cy@example.test'`, [sessionId]))?.position)).toBe(2);
  });

  let firstInLine = "";
  it("cancelling via token offers the seat to #1 and holds it against strangers", async () => {
    const waiting = await sql<{ email: string }>(`SELECT email FROM waitlist_entries WHERE session_id = $1 ORDER BY position ASC`, [sessionId]);
    firstInLine = waiting[0].email;
    const cancel = await import("@/app/api/book/cancel/[token]/route");
    const r = await api<{ ok: boolean; seat: { status: string } }>(cancel.POST, `/api/book/cancel/${winnerCancel}`, { method: "POST", query: { kind: "class" }, params: { token: winnerCancel }, expect: 200 });
    expect(r.body.seat.status).toBe("cancelled");
    const offered = await sqlOne<{ status: string; offer_expires_at: string; email: string }>(`SELECT status, offer_expires_at, email FROM waitlist_entries WHERE session_id = $1 AND position = 1`, [sessionId]);
    expect(offered?.status).toBe("offered");
    expect(new Date(offered?.offer_expires_at ?? 0).getTime()).toBeGreaterThan(Date.now());
    await expectEvent(org.dataId, "waitlist.offered");
    expect(await offerToken(org.dataId, firstInLine)).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    // The freed seat is held by the live offer: a stranger is waitlisted, not seated.
    const pub = await import("@/app/api/book/[org]/classes/route");
    await api(pub.POST, `/api/book/${org.slug}/classes`, { json: { session_id: sessionId, name: "Dee", email: "dee@example.test", waitlist: true }, params: { org: org.slug }, expect: 202 });
    expect(Number((await sqlOne<{ position: number }>(`SELECT position FROM waitlist_entries WHERE session_id = $1 AND email = 'dee@example.test'`, [sessionId]))?.position)).toBe(3);
  });

  let claimedSeat = "";
  it("an expired offer passes to the next in line, who claims it once", async () => {
    const expiredToken = await offerToken(org.dataId, firstInLine);
    await sql(`UPDATE waitlist_entries SET offer_expires_at = NOW() - INTERVAL '1 minute' WHERE session_id = $1 AND position = 1`, [sessionId]);
    const { expireWaitlistOffers } = await import("@/lib/scheduling/classes");
    const r = await expireWaitlistOffers();
    expect(r.expired).toBeGreaterThanOrEqual(1);
    const rows = await sql<{ position: number; status: string; email: string }>(`SELECT position, status, email FROM waitlist_entries WHERE session_id = $1 ORDER BY position`, [sessionId]);
    expect(rows.map((x) => x.status)).toEqual(["expired", "offered", "waiting"]);
    const claim = await import("@/app/api/book/[org]/classes/claim/route");
    await api(claim.POST, `/api/book/${org.slug}/classes/claim`, { json: { token: expiredToken }, params: { org: org.slug }, expect: [404, 410] });
    const token = await offerToken(org.dataId, rows[1].email);
    const peek = await api<{ offer: { className: string } }>(claim.GET, `/api/book/${org.slug}/classes/claim`, { query: { token }, params: { org: org.slug }, expect: 200 });
    expect(peek.body.offer.className).toBe("Yoga");
    const ok = await api<{ seat: Seat }>(claim.POST, `/api/book/${org.slug}/classes/claim`, { json: { token }, params: { org: org.slug }, expect: 201 });
    claimedSeat = ok.body.seat.id;
    await api(claim.POST, `/api/book/${org.slug}/classes/claim`, { json: { token }, params: { org: org.slug }, expect: [404, 410] });
    const sess = await sqlOne<{ booked_count: number }>(`SELECT booked_count FROM class_sessions WHERE id = $1`, [sessionId]);
    expect(Number(sess?.booked_count)).toBe(1);
    await expectEvent(org.dataId, "waitlist.claimed");
  });

  it("staff roster shows the claimed seat; check-in marks attendance", async () => {
    const roster = await import("@/app/api/scheduling/sessions/[id]/route");
    const g = await api<{ seats: Array<{ id: string }>; waitlist: Array<{ status: string }> }>(roster.GET, `/api/scheduling/sessions/${sessionId}`, { params: { id: sessionId }, expect: 200 });
    expect(g.body.seats.map((s) => s.id)).toEqual([claimedSeat]);
    expect(g.body.waitlist.length).toBe(1);
    const seats = await import("@/app/api/scheduling/seats/[id]/route");
    const r = await api<{ seat: { status: string; checked_in_at: string | null } }>(seats.PATCH, `/api/scheduling/seats/${claimedSeat}`, { method: "PATCH", json: { action: "attended" }, params: { id: claimedSeat }, expect: 200 });
    expect(r.body.seat.status).toBe("attended");
    expect(r.body.seat.checked_in_at).toBeTruthy();
    await expectEvent(org.dataId, "class.attended", claimedSeat);
  });

  it("pay-first classes consume a pack credit atomically, refund it on cancel, 402 without one; no-show fee invoices", async () => {
    const cfg = await import("@/app/api/scheduling/booking-types/[id]/config/route");
    await api(cfg.PUT, `/api/scheduling/booking-types/${typeId}/config`, { method: "PUT", json: { requires_payment: true, no_show_fee_minor: 1500 }, params: { id: typeId }, expect: 200 });
    const sessions = await import("@/app/api/scheduling/sessions/route");
    const s2 = await api<{ session: { id: string } }>(sessions.POST, "/api/scheduling/sessions", { json: { booking_type_id: typeId, starts_at: new Date(Date.parse(tomorrow10) + 3 * 3_600_000).toISOString(), capacity: 5 }, expect: 201 });
    const contact = await sqlOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND email = 'ana@example.test'`, [org.dataId]);
    expect(contact).toBeTruthy();
    const packs = await import("@/app/api/scheduling/packs/route");
    const p = await api<{ pack: { id: string; remaining: number } }>(packs.POST, "/api/scheduling/packs", { json: { contact_id: contact?.id, sessions: 1, booking_type_id: typeId, price_minor: 5000, currency: "USD" }, expect: 201 });
    const inv = await sqlOne<{ id: string }>(`SELECT invoice_id AS id FROM session_packs WHERE id = $1`, [p.body.pack.id]);
    expect(inv?.id).toBeTruthy();
    // A priced pack waits for its invoice to be paid before its credits work; the owner takes the cash.
    const packAction = await import("@/app/api/packs/[id]/route");
    await api(packAction.POST, `/api/packs/${p.body.pack.id}`, { json: { action: "record_payment", method: "cash" }, params: { id: p.body.pack.id }, expect: 200 });

    const pub = await import("@/app/api/book/[org]/classes/route");
    const ask = (name: string, email: string) => api<{ confirm: { sent: boolean } }>(pub.POST, `/api/book/${org.slug}/classes`, { json: { session_id: s2.body.session.id, name, email }, params: { org: org.slug }, expect: 202 });
    // The form answers the same for everyone and books nothing: the emailed link spends the credit.
    expect((await ask("Ana", "ana@example.test")).body).toEqual((await ask("Eve", "eve@example.test")).body);
    const packLeft = async () => Number((await sqlOne<{ remaining: number }>(`SELECT remaining FROM session_packs WHERE id = $1`, [p.body.pack.id]))?.remaining);
    expect(await packLeft()).toBe(1);
    const confirm = await import("@/app/api/book/[org]/classes/confirm/route");
    const use = (token: string, expectStatus: number) => api<{ error?: string; seat: Seat; cancelPath: string }>(confirm.POST, `/api/book/${org.slug}/classes/confirm`, { json: { token }, params: { org: org.slug }, expect: expectStatus });
    const first = await use(await confirmToken(org.dataId, "ana@example.test"), 201);
    expect(first.body.seat.usedCredit).toBe(true);
    expect(await packLeft()).toBe(0);
    const noPack = await use(await confirmToken(org.dataId, "eve@example.test"), 402);
    expect(noPack.body.error).toBe("payment_required");
    // The failed attempt must not leak a seat.
    expect(Number((await sqlOne<{ booked_count: number }>(`SELECT booked_count FROM class_sessions WHERE id = $1`, [s2.body.session.id]))?.booked_count)).toBe(1);

    const token = first.body.cancelPath.split("/").pop()?.split("?")[0] ?? "";
    const cancel = await import("@/app/api/book/cancel/[token]/route");
    await api(cancel.POST, `/api/book/cancel/${token}`, { method: "POST", query: { kind: "class" }, params: { token }, expect: 200 });
    expect(Number((await sqlOne<{ remaining: number }>(`SELECT remaining FROM session_packs WHERE id = $1`, [p.body.pack.id]))?.remaining)).toBe(1);

    // Staff seat (waived) then no-show → fee invoice, once.
    const seatsRoute = await import("@/app/api/scheduling/sessions/[id]/seats/route");
    const staffSeat = await api<{ seat: { id: string } }>(seatsRoute.POST, `/api/scheduling/sessions/${s2.body.session.id}/seats`, { json: { name: "Ana", contact_id: contact?.id, waive_payment: true }, params: { id: s2.body.session.id }, expect: 201 });
    const seatPatch = await import("@/app/api/scheduling/seats/[id]/route");
    const ns = await api<{ seat: { status: string; fee_invoice_id: string | null } }>(seatPatch.PATCH, `/api/scheduling/seats/${staffSeat.body.seat.id}`, { method: "PATCH", json: { action: "no_show" }, params: { id: staffSeat.body.seat.id }, expect: 200 });
    expect(ns.body.seat.status).toBe("no_show");
    expect(ns.body.seat.fee_invoice_id).toBeTruthy();
    const fee = await sqlOne<{ total_minor: string }>(`SELECT total_minor FROM invoices WHERE id = $1`, [ns.body.seat.fee_invoice_id]);
    expect(Number(fee?.total_minor)).toBe(1500);
    const again = await api<{ seat: { fee_invoice_id: string | null } }>(seatPatch.PATCH, `/api/scheduling/seats/${staffSeat.body.seat.id}`, { method: "PATCH", json: { action: "no_show" }, params: { id: staffSeat.body.seat.id }, expect: 200 });
    expect(again.body.seat.fee_invoice_id).toBe(ns.body.seat.fee_invoice_id);
  });

  /* ---------------- field service ---------------- */

  let staffA = "";
  let staffB = "";
  let productId = "";
  let job: Job;
  let crewToken = "";

  it("creates a job from a booking and puts it on the dispatch board", async () => {
    const staff = await import("@/app/api/workforce/staff/route");
    staffA = (await api<{ staff: { id: string } }>(staff.POST, "/api/workforce/staff", { json: { display_name: "Sam Tech", hourly_rate_minor: 6000 }, expect: 201 })).body.staff.id;
    staffB = (await api<{ staff: { id: string } }>(staff.POST, "/api/workforce/staff", { json: { display_name: "Bo Tech" }, expect: 201 })).body.staff.id;
    const products = await import("@/app/api/products/route");
    productId = (await api<{ product: { id: string } }>(products.POST, "/api/products", { json: { name: "Filter", sku: "F-1", unit_price_minor: 1200, track_stock: true, stock_on_hand: 10 }, expect: 201 })).body.product.id;
    const templates = await import("@/app/api/jobs/templates/route");
    const tpl = await api<{ template: { id: string } }>(templates.POST, "/api/jobs/templates", { json: { name: "Boiler service", items: [{ label: "Isolate power", required: true }, { label: "Photo of meter" }] }, expect: 201 });

    const { createBooking } = await import("@/lib/calendar/booking");
    // Soon, but still today (UTC): the crew link below lists today's jobs, so a run just before midnight must not slip a day.
    const start = new Date(Math.min(Date.now() + 5 * 60_000, new Date().setUTCHours(23, 59, 59, 0)));
    const b = await createBooking(org.dataId, { name: "Hal Home", email: "hal@example.test", startsAt: start, durationMinutes: 60, source: "manual", ignoreRules: true });

    const from = await import("@/app/api/jobs/from/route");
    const r = await api<{ job: Job }>(from.POST, "/api/jobs/from", { json: { kind: "booking", id: b.booking.id, checklist_template_id: tpl.body.template.id }, expect: 201 });
    job = r.body.job;
    expect(job.status).toBe("scheduled");
    expect(job.checklist.map((c) => c.label)).toEqual(["Isolate power", "Photo of meter"]);
    await expectEvent(org.dataId, "job.created", job.id);
    await expectEvent(org.dataId, "job.scheduled", job.id);
    // Idempotent per source.
    const again = await api<{ job: Job }>(from.POST, "/api/jobs/from", { json: { kind: "booking", id: b.booking.id }, expect: 201 });
    expect(again.body.job.id).toBe(job.id);

    const dispatch = await import("@/app/api/jobs/dispatch/route");
    const today = start.toISOString().slice(0, 10);
    const d = await api<{ jobs: Array<{ id: string }>; staff: Array<{ id: string }> }>(dispatch.GET, "/api/jobs/dispatch", { query: { date: today }, expect: 200 });
    expect(d.body.jobs.map((j) => j.id)).toContain(job.id);
    expect(d.body.staff.map((s) => s.id).sort()).toEqual([staffA, staffB].sort());
  });

  it("assignment checks conflicts (leave → 409) and assigns a free technician", async () => {
    const day = new Date().toISOString().slice(0, 10);
    await sql(`INSERT INTO leave_requests (id, user_id, staff_id, kind, starts_on, ends_on, hours, status, created_at) VALUES ($1, $2, $3, 'vacation', $4::date - 1, $4::date + 1, 8, 'approved', NOW())`, [`itest-leave-${job.id}`, org.dataId, staffB, day]);
    const schedule = await import("@/app/api/jobs/[id]/schedule/route");
    const full = await sqlOne<{ scheduled_start: string }>(`SELECT scheduled_start FROM service_jobs WHERE id = $1`, [job.id]);
    const startIso = new Date(full?.scheduled_start ?? Date.now()).toISOString();
    const bad = await api<{ error: string; conflicts: { conflicts: Array<{ staff_id: string; reason: string }> } }>(schedule.POST, `/api/jobs/${job.id}/schedule`, { json: { scheduled_start: startIso, duration_minutes: 60, assigned_staff_ids: [staffB] }, params: { id: job.id }, expect: 409 });
    expect(bad.body.conflicts.conflicts[0]).toEqual({ staff_id: staffB, reason: "on_leave" });
    const ok = await api<{ job: Job }>(schedule.POST, `/api/jobs/${job.id}/schedule`, { json: { scheduled_start: startIso, duration_minutes: 60, assigned_staff_ids: [staffA] }, params: { id: job.id }, expect: 200 });
    expect(ok.body.job.assigned_staff_ids).toEqual([staffA]);
    // Route ordering runs (single job, no coordinates → manual order).
    const dispatch = await import("@/app/api/jobs/dispatch/route");
    const ord = await api<{ order: string[] }>(dispatch.POST, "/api/jobs/dispatch", { json: { date: startIso.slice(0, 10) }, expect: 200 });
    expect(ord.body.order).toContain(job.id);
  });

  it("crew link: en route (ETA notice, replay no-op), on site, checklist gate, parts, signature, complete", async () => {
    const links = await import("@/app/api/team/crew-links/route");
    const c = await api<{ path: string }>(links.POST, "/api/team/crew-links", { json: { label: "Van 1", expiresDays: 7, staff_id: staffA }, expect: 201 });
    crewToken = c.body.path.split("/").pop() ?? "";
    const crew = await import("@/app/api/m/[token]/route");
    const day = await api<{ jobs: Array<{ id: string; status: string }>; products: Array<{ id: string }> }>(crew.GET, `/api/m/${crewToken}`, { query: { tz: "UTC" }, params: { token: crewToken }, expect: 200 });
    expect(day.body.jobs.map((j) => j.id)).toEqual([job.id]);
    expect(day.body.products.map((p) => p.id)).toContain(productId);

    const post = (json: Record<string, unknown>, expect: number | number[] = 200) => api<{ job?: Job; replayed?: boolean; error?: string }>(crew.POST, `/api/m/${crewToken}`, { json, params: { token: crewToken }, expect });
    await post({ action: "job_status", jobId: job.id, status: "en_route" });
    await expectEvent(org.dataId, "job.en_route", job.id);
    const eta = await sqlOne<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = 'hal@example.test' AND data LIKE '%job.en_route%' LIMIT 1`, [org.dataId]);
    expect(eta?.body).toMatch(/on the way/);
    const replay = await post({ action: "job_status", jobId: job.id, status: "en_route" });
    expect(replay.body.replayed).toBe(true);
    await post({ action: "job_status", jobId: job.id, status: "on_site" });
    const gated = await post({ action: "job_status", jobId: job.id, status: "completed" }, 409);
    expect(gated.body.error).toMatch(/Isolate power/);
    await post({ action: "job_checklist", jobId: job.id, itemId: job.checklist[0].id, done: true });
    await post({ action: "job_parts", jobId: job.id, parts: [{ product_id: productId, qty: 2 }] });
    await post({ action: "job_signature", jobId: job.id, name: "Hal Home", svg_path: "<svg>" }, 400);
    const signed = await post({ action: "job_signature", jobId: job.id, name: "Hal Home", svg_path: "M10 10 L50 40 L90 20" });
    expect(signed.body.job?.customer_signature?.name).toBe("Hal Home");
    const done = await post({ action: "job_status", jobId: job.id, status: "completed" });
    expect(done.body.job?.status).toBe("completed");
    expect((done.body as { warnings?: string[] }).warnings ?? []).toEqual([]);
    await expectEvent(org.dataId, "job.completed", job.id);

    const stock = await sqlOne<{ stock_on_hand: number }>(`SELECT stock_on_hand FROM products WHERE id = $1`, [productId]);
    expect(Number(stock?.stock_on_hand)).toBe(8);
    const moves = await sql(`SELECT qty FROM stock_movements WHERE user_id = $1 AND ref_kind = 'service_job' AND ref_id = $2 AND kind = 'consume'`, [org.dataId, job.id]);
    expect(moves).toHaveLength(1);
    const time = await sql<{ staff_id: string; minutes: number }>(`SELECT staff_id, minutes FROM time_entries WHERE user_id = $1 AND ref_kind = 'service_job' AND ref_id = $2`, [org.dataId, job.id]);
    expect(time).toHaveLength(1);
    expect(time[0].staff_id).toBe(staffA);
    const row = await sqlOne<{ report_attachment_id: string | null; invoice_id: string | null; contact_id: string }>(`SELECT report_attachment_id, invoice_id, contact_id FROM service_jobs WHERE id = $1`, [job.id]);
    expect(row?.invoice_id).toBeNull(); // crew completion never bills
    const att = await sqlOne<{ entity_kind: string; visibility: string; content_type: string }>(`SELECT entity_kind, visibility, content_type FROM attachments WHERE id = $1`, [row?.report_attachment_id]);
    expect(att).toEqual({ entity_kind: "contact", visibility: "portal", content_type: "application/pdf" });
  });

  it("office raises the labour + parts invoice once and downloads the report PDF", async () => {
    await sql(`UPDATE service_jobs SET labour_minutes = 90 WHERE id = $1`, [job.id]);
    // Labour is billed at the workspace labour rate, never at what the crew is paid.
    const jobSettings = await import("@/app/api/jobs/settings/route");
    await api(jobSettings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: 6000 }, expect: 200 });
    const status = await import("@/app/api/jobs/[id]/status/route");
    const r = await api<{ job: Job }>(status.POST, `/api/jobs/${job.id}/status`, { json: { status: "invoiced" }, params: { id: job.id }, expect: 200 });
    expect(r.body.job.status).toBe("invoiced");
    expect(r.body.job.invoice_id).toBeTruthy();
    const inv = await sqlOne<{ items: string; total_minor: string }>(`SELECT items, total_minor FROM invoices WHERE id = $1`, [r.body.job.invoice_id]);
    const items = JSON.parse(inv?.items ?? "[]") as Array<{ description: string; qty: number; unit_minor: number; product_id?: string }>;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ qty: 1.5, unit_minor: 6000 });
    expect(items[1]).toMatchObject({ qty: 2, unit_minor: 1200, product_id: productId });
    expect(Number(inv?.total_minor)).toBe(9000 + 2400);
    await expectEvent(org.dataId, "job.invoiced", job.id);
    const invoiceRoute = await import("@/app/api/jobs/[id]/invoice/route");
    const again = await api<{ invoice: { id: string } }>(invoiceRoute.POST, `/api/jobs/${job.id}/invoice`, { method: "POST", params: { id: job.id }, expect: 201 });
    expect(again.body.invoice.id).toBe(r.body.job.invoice_id);
    // Parts are not consumed a second time.
    expect(Number((await sqlOne<{ stock_on_hand: number }>(`SELECT stock_on_hand FROM products WHERE id = $1`, [productId]))?.stock_on_hand)).toBe(8);

    const report = await import("@/app/api/jobs/[id]/report/route");
    const res = await report.GET(req(`/api/jobs/${job.id}/report`), { params: Promise.resolve({ id: job.id }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("enforces auth: 401 signed out, 403 for viewers on writes", async () => {
    const jobs = await import("@/app/api/jobs/route");
    setScope(org, { role: "viewer" });
    await api(jobs.GET, "/api/jobs", { expect: 200 });
    await api(jobs.POST, "/api/jobs", { json: { title: "Nope" }, expect: 403 });
    setScope(null);
    await api(jobs.GET, "/api/jobs", { expect: 401 });
    setScope(org);
  });
});
