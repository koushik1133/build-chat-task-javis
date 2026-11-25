/**
 * Time clock, pay runs and bank feeds end to end.
 *   kiosk link + PIN (lockout, no enumeration) → clock in/out race → breaks →
 *   crew PIN and location rules → missed punch request → approval race →
 *   pay run (stale draft, overlap race) → ledger once → payslip access →
 *   bank feed connect (token encrypted) → sync race → CSV overlap → disconnect.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, expectEvent, setScope, sql, sqlOne, type TestOrg } from "./setup";
import type { ClockState } from "@/lib/timeclock/pure";
import type { FixDTO } from "@/lib/timeclock/fixes";
import type { PayRun, PayRunLine } from "@/lib/workforce/pay-runs";
import type { FeedLinkDTO } from "@/lib/bankfeeds/feeds";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));
const stepUp = vi.hoisted(() => ({ fail: false, calls: [] as string[] }));
vi.mock("@/lib/security/step-up", async () => {
  const { NextResponse } = await import("next/server");
  class StepUpRequiredError extends Error {}
  return {
    StepUpRequiredError,
    requireStepUp: async (_scope: unknown, action: string) => {
      stepUp.calls.push(action);
      if (stepUp.fail) throw new StepUpRequiredError("step up");
    },
    stepUpErrorResponse: (err: unknown) => (err instanceof StepUpRequiredError ? NextResponse.json({ error: "step_up_required" }, { status: 403 }) : null),
  };
});

const HOUR = 3_600_000;
const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();

describeDb("time clock, pay runs and bank feeds", () => {
  let org: TestOrg;
  let other: TestOrg;
  let ana = "";
  let ben = "";
  let kioskToken = "";
  let fixId = "";

  const kiosk = async (body: Record<string, unknown>, expectStatus: number, token = kioskToken) => {
    const r = await import("@/app/api/time-clock/kiosk/[token]/route");
    return (await api<{ state: ClockState; error?: string }>(r.POST, `/api/time-clock/kiosk/${token}`, { json: body, params: { token }, expect: expectStatus })).body;
  };
  const openRows = async (staff: string) => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM attendance WHERE user_id = $1 AND staff_id = $2 AND clock_out IS NULL`, [org.dataId, staff]))?.n);
  const newStaff = async (o: TestOrg, name: string, rate = 2000) => {
    const id = randomUUID();
    await sql(`INSERT INTO staff_profiles (id, user_id, display_name, hourly_rate_minor, currency, weekly_hours) VALUES ($1, $2, $3, $4, 'USD', 40)`, [id, o.dataId, name, rate]);
    return id;
  };

  beforeAll(async () => {
    org = await createTestOrg("clock");
    other = await createTestOrg("clock-other");
    setScope(org);
    ana = await newStaff(org, "Ana Lopez");
    ben = await newStaff(org, "Ben Crew", 1500);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, other.dataId]);
  });

  it("kiosk link is hashed, shows only people with a PIN, and stops when turned off", async () => {
    const kiosks = await import("@/app/api/time-clock/kiosks/route");
    const pins = await import("@/app/api/time-clock/pins/route");
    const pub = await import("@/app/api/time-clock/kiosk/[token]/route");
    setScope(org, { role: "member", userId: "m1" });
    await api(kiosks.POST, "/api/time-clock/kiosks", { json: { name: "Front" }, expect: 403 });
    setScope(org);
    const made = (await api<{ kiosk: { id: string }; url: string }>(kiosks.POST, "/api/time-clock/kiosks", { json: { name: "Front", site_label: "Depot" }, expect: 201 })).body;
    kioskToken = made.url.split("/m/kiosk/")[1];
    const row = await sqlOne<{ token_hash: string }>(`SELECT token_hash FROM time_clock_kiosks WHERE id = $1`, [made.kiosk.id]);
    expect(row?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.token_hash).not.toContain(kioskToken);

    await api(pins.PUT, "/api/time-clock/pins", { method: "PUT", json: { staff_id: ana, pin: "12" }, expect: 400 });
    await api(pins.PUT, "/api/time-clock/pins", { method: "PUT", json: { staff_id: ana, pin: "4821" }, expect: 200 });
    // A staff id of another workspace is not found.
    const foreign = await newStaff(other, "Foreign");
    await api(pins.PUT, "/api/time-clock/pins", { method: "PUT", json: { staff_id: foreign, pin: "4821" }, expect: 404 });

    setScope(null);
    const info = (await api<{ people: Array<{ id: string; name: string }> }>(pub.GET, `/api/time-clock/kiosk/${kioskToken}`, { params: { token: kioskToken }, expect: 200 })).body;
    expect(info.people).toEqual([{ id: ana, name: "Ana L." }]);
    expect(JSON.stringify(info)).not.toContain("scrypt");
    await api(pub.GET, "/x", { params: { token: "A".repeat(43) }, expect: 404 });

    // Turning a kiosk off ends its link.
    setScope(org);
    const second = (await api<{ kiosk: { id: string }; url: string }>(kiosks.POST, "/api/time-clock/kiosks", { json: { name: "Back" }, expect: 201 })).body;
    const one = await import("@/app/api/time-clock/kiosks/[id]/route");
    await api(one.DELETE, "/x", { method: "DELETE", params: { id: second.kiosk.id }, expect: 200 });
    await kiosk({ action: "status", staff_id: ana, pin: "4821" }, 404, second.url.split("/m/kiosk/")[1]);
  });

  it("a wrong PIN, an unknown person and someone without a PIN look the same; five guesses lock it", async () => {
    const wrong = await kiosk({ action: "status", staff_id: ana, pin: "0000" }, 403);
    const unknown = await kiosk({ action: "clock_in", staff_id: randomUUID(), pin: "0000" }, 403);
    const noPin = await kiosk({ action: "clock_in", staff_id: ben, pin: "0000" }, 403);
    expect(wrong.error).toBe("wrong_pin");
    expect(unknown).toEqual(wrong);
    expect(noPin).toEqual(wrong);
    // Parallel guesses are each counted, so a burst cannot get past the lock.
    const pins = await import("@/lib/timeclock/pins");
    await Promise.all(Array.from({ length: 4 }, () => pins.verifyClockPin(org.dataId, ana, "9999").catch(() => undefined)));
    await expect(pins.verifyClockPin(org.dataId, ana, "4821")).rejects.toMatchObject({ status: 403 });
    await sql(`UPDATE time_clock_pins SET locked_until = NULL, failed = 0 WHERE id = $1`, [ana]);
  });

  it("two clock-ins at the same moment leave one open row; breaks come off the hours", async () => {
    const { punch } = await import("@/lib/timeclock/clock");
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => punch(org.dataId, ana, "clock_in", i % 2 ? "crew" : "self")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await openRows(ana)).toBe(1);
    const again = await kiosk({ action: "clock_in", staff_id: ana, pin: "4821" }, 409);
    expect(again.error).toBe("already_in");

    const b = await kiosk({ action: "break_start", staff_id: ana, pin: "4821" }, 200);
    expect(b.state.on_break_since).not.toBeNull();
    expect((await kiosk({ action: "break_start", staff_id: ana, pin: "4821" }, 409)).error).toBe("already_on_break");
    // 8 hours on the clock with a 45 minute break still running at clock out.
    await sql(`UPDATE attendance SET clock_in = $3 WHERE user_id = $1 AND staff_id = $2 AND clock_out IS NULL`, [org.dataId, ana, isoAgo(8 * HOUR)]);
    await sql(`UPDATE attendance_breaks SET started_at = $3 WHERE user_id = $1 AND staff_id = $2 AND ended_at IS NULL`, [org.dataId, ana, isoAgo(45 * 60_000)]);
    const outs = await Promise.allSettled([punch(org.dataId, ana, "clock_out", "crew"), punch(org.dataId, ana, "clock_out", "crew")]);
    expect(outs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const row = await sqlOne<{ id: string; minutes: number; open_break_id: string | null }>(`SELECT id, minutes, open_break_id FROM attendance WHERE user_id = $1 AND staff_id = $2 ORDER BY clock_in DESC LIMIT 1`, [org.dataId, ana]);
    expect(row).toMatchObject({ minutes: 435, open_break_id: null });
    await expectEvent(org.dataId, "attendance.clocked_out", row?.id);
    expect((await kiosk({ action: "break_end", staff_id: ana, pin: "4821" }, 409)).error).toBe("not_on_break");
    // The person can clock in again afterwards (the slot was released).
    expect((await kiosk({ action: "clock_in", staff_id: ana, pin: "4821" }, 200)).state.clocked_in_at).not.toBeNull();
    await kiosk({ action: "clock_out", staff_id: ana, pin: "4821" }, 200);
    // Payroll reads those hours.
    const { attendedMinutesByStaff } = await import("@/lib/workforce/attendance");
    expect((await attendedMinutesByStaff(org.dataId, isoAgo(24 * HOUR), new Date(Date.now() + HOUR).toISOString())).get(ana)).toBe(435);
  });

  it("crew link obeys the PIN and location rules and never stores coordinates", async () => {
    const settings = await import("@/app/api/time-clock/settings/route");
    setScope(org, { role: "manager", userId: "mgr", can: () => true });
    await api(settings.PATCH, "/x", { method: "PATCH", json: { location_mode: "require" }, expect: 403 });
    setScope(org);
    await api(settings.PATCH, "/x", { method: "PATCH", json: { crew_pin_required: true, location_mode: "require", location_notice: "We check once.", sites: [{ label: "Depot", lat: 51.5, lng: -0.12, radius_m: 100 }] }, expect: 200 });
    const links = await import("@/app/api/team/crew-links/route");
    const link = (await api<{ url: string }>(links.POST, "/api/team/crew-links", { json: { label: "Ana", staff_id: ana, expiresDays: 5 }, expect: 201 })).body;
    const token = link.url.split("/m/")[1];
    const m = await import("@/app/api/m/[token]/route");
    const post = async (json: Record<string, unknown>, status: number) => (await api<{ error?: string; code?: string; state?: ClockState }>(m.POST, `/api/m/${token}`, { json, params: { token }, expect: status })).body;
    setScope(null);

    expect((await post({ action: "clock_in" }, 403)).code).toBe("wrong_pin");
    expect((await post({ action: "clock_in", pin: "4821" }, 422)).code).toBe("location_required");
    // A position without agreeing to the notice is refused before it is looked at.
    expect((await post({ action: "clock_in", pin: "4821", location: { lat: 51.5, lng: -0.12 } }, 422)).code).toBe("consent_required");
    expect((await post({ action: "clock_in", pin: "4821", location: { lat: 40, lng: -3 }, location_consent: true }, 422)).code).toBe("outside_site");
    await post({ action: "clock_in", pin: "4821", location: { lat: 51.5001, lng: -0.1201, accuracy: 5 }, location_consent: true }, 200);
    const row = await sqlOne<{ in_location: string }>(`SELECT in_location FROM attendance WHERE user_id = $1 AND staff_id = $2 AND clock_out IS NULL`, [org.dataId, ana]);
    expect(JSON.parse(row?.in_location ?? "{}")).toEqual({ result: "inside", site: "Depot", distance_m: 50 });
    expect(row?.in_location).not.toMatch(/51\.5|0\.12/);
    // Nobody is kept on the clock by the location rule, and consent can be withdrawn.
    await post({ action: "withdraw_location_consent" }, 200);
    await post({ action: "clock_out", pin: "4821" }, 200);
    const day = (await api<{ clock: { policy: { location_consented: boolean; pin_required: boolean } } }>(m.GET, `/api/m/${token}`, { params: { token }, expect: 200 })).body;
    expect(day.clock.policy).toMatchObject({ location_consented: false, pin_required: true });
    setScope(org);
    await api(settings.PATCH, "/x", { method: "PATCH", json: { crew_pin_required: false, location_mode: "off" }, expect: 200 });
  });

  it("missed punch: someone else's entry is refused, own approval is refused, two approvals change the hours once", async () => {
    const bad = await kiosk({ action: "request_fix", staff_id: ana, pin: "4821", fix: { clock_in: isoAgo(2 * HOUR), clock_out: isoAgo(3 * HOUR), reason: "swapped" } }, 400);
    expect(bad.error).toBe("bad_request");
    const bens = randomUUID();
    await sql(`INSERT INTO attendance (id, user_id, staff_id, clock_in, clock_out, source, minutes) VALUES ($1, $2, $3, $4, $5, 'manual', 60)`, [bens, org.dataId, ben, isoAgo(30 * HOUR), isoAgo(29 * HOUR)]);
    await kiosk({ action: "request_fix", staff_id: ana, pin: "4821", fix: { attendance_id: bens, clock_out: isoAgo(28 * HOUR), reason: "not mine" } }, 404);

    await kiosk({ action: "request_fix", staff_id: ana, pin: "4821", fix: { clock_in: isoAgo(40 * HOUR), clock_out: isoAgo(34 * HOUR), break_minutes: 30, reason: "Kiosk was off" } }, 201);
    const list = await import("@/app/api/time-clock/fixes/route");
    const one = await import("@/app/api/time-clock/fixes/[id]/route");
    const fix = (await api<{ fixes: FixDTO[] }>(list.GET, "/api/time-clock/fixes", { query: { status: "pending" }, expect: 200 })).body.fixes[0];
    fixId = fix.id;
    expect(fix.staff_name).toBe("Ana Lopez");
    setScope(other);
    await api(one.POST, "/x", { json: { decision: "approve" }, params: { id: fixId }, expect: 404 });
    setScope(org, { role: "member", userId: "m1" });
    await api(one.POST, "/x", { json: { decision: "approve" }, params: { id: fixId }, expect: 403 });
    setScope(org);

    const { decideFix } = await import("@/lib/timeclock/fixes");
    await expect(decideFix(org.dataId, fixId, "approve", { userId: "ana-login", role: "admin", staffId: ana })).rejects.toMatchObject({ status: 403 });
    const before = Number((await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM attendance WHERE user_id = $1 AND staff_id = $2`, [org.dataId, ana]))?.n);
    const both = await Promise.allSettled(["a", "b", "c", "d"].map((u) => decideFix(org.dataId, fixId, "approve", { userId: u, role: "admin", staffId: null })));
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rows = await sql<{ id: string; minutes: number; source: string }>(`SELECT id, minutes, source FROM attendance WHERE user_id = $1 AND staff_id = $2 ORDER BY clock_in ASC`, [org.dataId, ana]);
    expect(rows).toHaveLength(before + 1);
    expect(rows[0]).toMatchObject({ minutes: 330, source: "fix" });
    await expectEvent(org.dataId, "attendance.fix_decided", fixId);
    await api(one.POST, "/x", { json: { decision: "reject" }, params: { id: fixId }, expect: 409 });

    // Two requests for overlapping times: only one can be approved.
    const { requestFix } = await import("@/lib/timeclock/fixes");
    const mk = (from: number, to: number) => requestFix(org.dataId, ben, { clock_in: isoAgo(from * HOUR), clock_out: isoAgo(to * HOUR), reason: "forgot" }, { source: "manual", actor: "t" });
    const [f1, f2] = [await mk(60, 55), await mk(58, 53)];
    const overlap = await Promise.allSettled([f1, f2].map((f) => decideFix(org.dataId, f.id, "approve", { userId: "x", role: "admin", staffId: null })));
    expect(overlap.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("flags a missed clock out once and never invents hours", async () => {
    const { sweepMissedPunches } = await import("@/lib/timeclock/fixes");
    const id = randomUUID();
    const carl = await newStaff(org, "Carl Late");
    await sql(`INSERT INTO attendance (id, user_id, staff_id, clock_in, source) VALUES ($1, $2, $3, $4, 'crew')`, [id, org.dataId, carl, isoAgo(30 * HOUR)]);
    await sweepMissedPunches(1000);
    await expectEvent(org.dataId, "attendance.missed_punch", id);
    await sweepMissedPunches(1000);
    expect(Number((await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM events WHERE user_id = $1 AND type = 'attendance.missed_punch' AND entity_id = $2`, [org.dataId, id]))?.n)).toBe(1);
    expect(await openRows(carl)).toBe(1);
    await sql(`DELETE FROM attendance WHERE id = $1`, [id]);
  });

  it("pay run: stale drafts and overlapping approvals are refused, the books get it once, payslips are private", async () => {
    const ledgerOn = await import("@/app/api/ledger/settings/enable/route");
    await api(ledgerOn.POST, "/api/ledger/settings/enable", { json: {} });
    const runs = await import("@/app/api/workforce/pay-runs/route");
    const one = await import("@/app/api/workforce/pay-runs/[id]/route");
    const from = isoAgo(6 * 24 * HOUR).slice(0, 10);
    const to = new Date(Date.now() + 24 * HOUR).toISOString().slice(0, 10);
    setScope(org, { role: "manager", userId: "mgr", can: () => true });
    await api(runs.POST, "/x", { json: { from, to }, expect: 403 });
    setScope(org);
    const a = (await api<{ run: PayRun; lines: PayRunLine[] }>(runs.POST, "/x", { json: { from, to }, expect: 201 })).body;
    const b = (await api<{ run: PayRun; lines: PayRunLine[] }>(runs.POST, "/x", { json: { from, to }, expect: 201 })).body;
    expect(a.lines.map((l) => l.staff_id).sort()).toEqual([ana, ben].sort());

    const slips = await import("@/app/api/workforce/payslips/[id]/route");
    const anaLine = a.lines.find((l) => l.staff_id === ana) as PayRunLine;
    await api(slips.GET, "/x", { params: { id: anaLine.id }, expect: 404 }); // a draft has no payslips

    // Hours changed after the draft: it must be refreshed first.
    await sql(`INSERT INTO attendance (id, user_id, staff_id, clock_in, clock_out, source, minutes) VALUES ($1, $2, $3, $4, $5, 'manual', 60)`, [randomUUID(), org.dataId, ben, isoAgo(72 * HOUR), isoAgo(71 * HOUR)]);
    await api(one.POST, "/x", { json: { action: "approve" }, params: { id: a.run.id }, expect: 409 });
    await api(one.POST, "/x", { json: { action: "refresh" }, params: { id: a.run.id }, expect: 200 });
    await api(one.POST, "/x", { json: { action: "refresh" }, params: { id: b.run.id }, expect: 200 });

    const { approvePayRun } = await import("@/lib/workforce/pay-runs");
    const settled = await Promise.allSettled([approvePayRun(org.dataId, a.run.id, "o"), approvePayRun(org.dataId, b.run.id, "o"), approvePayRun(org.dataId, a.run.id, "o")]);
    expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const approved = (await sql<{ id: string; totals: string }>(`SELECT id, totals FROM pay_runs WHERE user_id = $1 AND status = 'approved'`, [org.dataId]))[0];
    await expectEvent(org.dataId, "payroll.run_approved", approved.id);

    const { syncPayRun, postPayRun, postPayroll } = await import("@/lib/ledger/posting");
    void syncPayRun;
    await Promise.all([postPayRun(org.dataId, approved.id), postPayRun(org.dataId, approved.id)]);
    const entries = await sql<{ gross: string }>(`SELECT SUM(l.credit_minor)::text AS gross FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id AND l.user_id = e.user_id WHERE e.user_id = $1 AND e.source_kind = 'payroll' AND e.status = 'posted' GROUP BY e.id`, [org.dataId]);
    expect(entries.map((e) => Number(e.gross))).toEqual([(JSON.parse(approved.totals) as { USD: number }).USD]);
    // Accruing the same dates by hand is refused, so the pay is in the books once.
    await expect(postPayroll(org.dataId, { from, to })).rejects.toMatchObject({ code: "pay_run_approved" });

    // A fix inside a paid period is refused.
    const { decideFix, requestFix } = await import("@/lib/timeclock/fixes");
    const late = await requestFix(org.dataId, ana, { clock_in: isoAgo(100 * HOUR), clock_out: isoAgo(98 * HOUR), reason: "forgot" }, { source: "manual", actor: "t" });
    await expect(decideFix(org.dataId, late.id, "approve", { userId: "x", role: "admin", staffId: null })).rejects.toMatchObject({ status: 409 });

    const line = (await sqlOne<{ id: string }>(`SELECT id FROM pay_run_lines WHERE run_id = $1 AND staff_id = $2`, [approved.id, ana]))?.id as string;
    const pdf = await slips.GET((await import("./setup")).req("/x") as never, (await import("./setup")).ctx({ id: line }) as never);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    // A colleague (no staff profile link) and another workspace cannot see it.
    setScope(org, { role: "manager", userId: "mgr", can: () => true });
    await api(slips.GET, "/x", { params: { id: line }, expect: 404 });
    setScope(other);
    await api(slips.GET, "/x", { params: { id: line }, expect: 404 });
    setScope(org);
  });

  it("bank feed: step up, encrypted token, sync race, CSV overlap, matching, disconnect", async () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY ??= "integration-test-key-integration-test-key";
    const { registerBankFeedProvider, syncFeedAccount, syncDueBankFeeds } = await import("@/lib/bankfeeds/feeds");
    const today = new Date().toISOString().slice(0, 10);
    const day = isoAgo(48 * HOUR).slice(0, 10);
    const txs = [
      { external_id: "t1", posted_at: day, description: "Wire  In", amount_minor: 50_000, reference: "R1" },
      { external_id: "t2", posted_at: day, description: "Coffee", amount_minor: -450, reference: null },
      { external_id: "t3", posted_at: day, description: "Coffee", amount_minor: -450, reference: null },
      { external_id: "t4", posted_at: today, description: "Not settled", amount_minor: -100, reference: null, pending: true },
    ];
    let mode: "ok" | "reauth" | "down" = "ok";
    let removed: string[] = [];
    registerBankFeedProvider({
      id: "testbank", label: "Test bank", simulated: false, configured: () => true,
      institutions: async () => [{ id: "i1", name: "Test Bank", country: "US" }],
      connect: async () => ({ access_token: "tok-super-secret-123456", institution_name: "Test Bank", accounts: [{ external_id: "x1", name: "Checking", mask: "00001234", currency: "USD" }] }),
      transactions: async (token) => {
        expect(token).toBe("tok-super-secret-123456");
        if (mode === "reauth") throw new (await import("@/lib/bankfeeds/types")).FeedError("reauth", "Consent ended");
        if (mode === "down") throw new Error("socket closed for token=tok-super-secret-123456");
        await new Promise((r) => setTimeout(r, 30));
        // Always the full list: the store must not duplicate it.
        return { transactions: txs, removed, cursor: "c1", has_more: false, balance_minor: 123_456 };
      },
      revoke: async () => undefined,
    });
    process.env.BANK_FEED_PROVIDER = "testbank";

    const feeds = await import("@/app/api/ledger/bank/feeds/route");
    const acct = await import("@/app/api/ledger/bank/feeds/accounts/[id]/route");
    const link = await import("@/app/api/ledger/bank/feeds/[id]/route");
    setScope(org, { role: "manager", userId: "mgr", can: () => true });
    await api(feeds.POST, "/x", { json: { institution_id: "i1" }, expect: 403 });
    setScope(org);
    stepUp.fail = true;
    expect((await api<{ error: string }>(feeds.POST, "/x", { json: { institution_id: "i1" }, expect: 403 })).body.error).toBe("step_up_required");
    expect(await sql(`SELECT id FROM bank_feed_links WHERE user_id = $1`, [org.dataId])).toHaveLength(0);
    stepUp.fail = false;
    const feed = (await api<{ feed: FeedLinkDTO }>(feeds.POST, "/x", { json: { institution_id: "i1" }, expect: 201 })).body.feed;
    expect(stepUp.calls).toContain("bank_details");
    expect(feed.accounts[0]).toMatchObject({ mask: "1234", status: "unmapped" });
    expect(JSON.stringify(feed)).not.toContain("tok-super");
    const stored = await sqlOne<{ token_enc: string }>(`SELECT token_enc FROM bank_feed_links WHERE id = $1`, [feed.id]);
    expect(stored?.token_enc).toMatch(/^v1:/);
    expect(stored?.token_enc).not.toContain("tok-super");

    const fid = feed.accounts[0].id;
    await api(acct.POST, "/x", { json: {}, params: { id: fid }, expect: 409 }); // not mapped yet
    const bank = (await sqlOne<{ id: string }>(`SELECT id FROM ledger_accounts WHERE user_id = $1 AND system_key = 'bank'`, [org.dataId]))?.id as string;
    const revenue = (await sqlOne<{ id: string }>(`SELECT id FROM ledger_accounts WHERE user_id = $1 AND system_key = 'revenue'`, [org.dataId]))?.id as string;
    await api(acct.PATCH, "/x", { method: "PATCH", json: { account_id: revenue }, params: { id: fid }, expect: 400 });
    setScope(other);
    await api(acct.PATCH, "/x", { method: "PATCH", json: { account_id: bank }, params: { id: fid }, expect: 404 });
    setScope(org);
    await api(acct.PATCH, "/x", { method: "PATCH", json: { account_id: bank }, params: { id: fid }, expect: 200 });
    // A second feed cannot write to the same ledger account.
    const dup = (await api<{ feed: FeedLinkDTO }>(feeds.POST, "/x", { json: { institution_id: "i1" }, expect: 201 })).body.feed;
    await api(acct.PATCH, "/x", { method: "PATCH", json: { account_id: bank }, params: { id: dup.accounts[0].id }, expect: 409 });

    // The wire was already imported from a file, and a posted entry waits to be matched.
    const { importStatement } = await import("@/lib/ledger/reconcile");
    await importStatement(org.dataId, { account_id: bank, csv: `Date,Description,Amount\n${day},wire in,500.00\n` });

    const raced = await Promise.all(Array.from({ length: 5 }, () => syncFeedAccount(org.dataId, fid)));
    expect(raced.filter((r) => r.status === "synced")).toHaveLength(1);
    expect(raced.filter((r) => r.status === "busy")).toHaveLength(4);
    const won = raced.find((r) => r.status === "synced");
    expect(won).toMatchObject({ inserted: 2, duplicates: 1 });
    const feedLines = () => sql<{ id: string; description: string; match_status: string; statement_id: string }>(`SELECT l.id, l.description, l.match_status, l.statement_id FROM bank_lines l JOIN bank_statements s ON s.id = l.statement_id WHERE l.user_id = $1 AND s.feed_account_id = $2 ORDER BY l.id`, [org.dataId, fid]);
    expect((await feedLines()).map((l) => l.description)).toEqual(["Coffee", "Coffee"]);
    // Even without the lease, the same bank transaction cannot be stored twice.
    await sql(`UPDATE bank_feed_accounts SET lease_until = NULL, cursor = NULL WHERE id = $1`, [fid]);
    expect(await syncFeedAccount(org.dataId, fid)).toMatchObject({ status: "synced", inserted: 0 });
    expect(await feedLines()).toHaveLength(2);
    const st = await sqlOne<{ closing_minor: string; filename: string }>(`SELECT closing_minor::text, filename FROM bank_statements WHERE feed_account_id = $1`, [fid]);
    expect(st).toMatchObject({ closing_minor: "123456" });
    expect(st?.filename).toContain("Test Bank ••1234");

    // Existing matching works on feed lines: categorise one; a withdrawn line is excluded, a matched one is left alone.
    const { categoriseLine } = await import("@/lib/ledger/reconcile");
    const [l1] = await feedLines();
    const meals = (await sqlOne<{ id: string }>(`SELECT id FROM ledger_accounts WHERE user_id = $1 AND system_key = 'exp_meals'`, [org.dataId]))?.id as string;
    await categoriseLine(org.dataId, { line_id: l1.id, account_id: meals });
    removed = ["t2", "t3"];
    await syncFeedAccount(org.dataId, fid);
    expect((await feedLines()).map((l) => l.match_status).sort()).toEqual(["excluded", "matched"]);

    // Failures back off without leaking the token; an ended consent asks to connect again.
    mode = "down";
    const down = await syncFeedAccount(org.dataId, fid);
    expect(down.status).toBe("failed");
    expect(down.error).not.toContain("tok-super");
    mode = "reauth";
    expect((await syncFeedAccount(org.dataId, fid)).status).toBe("reauth");
    await expectEvent(org.dataId, "bank_feed.failed", fid);
    mode = "ok";
    await sql(`UPDATE bank_feed_accounts SET next_sync_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [fid]);
    await syncDueBankFeeds(100);
    expect((await sqlOne<{ last_error: string | null }>(`SELECT last_error FROM bank_feed_accounts WHERE id = $1`, [fid]))?.last_error).toBeNull();

    setScope(other);
    await api(link.DELETE, "/x", { method: "DELETE", params: { id: feed.id }, expect: 404 });
    setScope(org);
    await api(link.DELETE, "/x", { method: "DELETE", params: { id: feed.id }, expect: 200 });
    expect((await sqlOne<{ token_enc: string | null }>(`SELECT token_enc FROM bank_feed_links WHERE id = $1`, [feed.id]))?.token_enc).toBeNull();
    expect(await feedLines()).toHaveLength(2);
    expect((await syncFeedAccount(org.dataId, fid)).status).toBe("inactive");
    delete process.env.BANK_FEED_PROVIDER;
  });
});
