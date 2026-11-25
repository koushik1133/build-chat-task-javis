/**
 * Fundraising end-to-end: staff campaign (401/403, strict body) + fund + sponsor match → public list/detail →
 * public donate with fee cover + tribute (thank-you + receipt email, tribute notice, events) → receipt PDF by
 * the emailed link → replayed submit never charges twice → decline → monthly gift charges the next period on
 * the cron (double run and concurrent runs = one charge) → card goes bad → dunning + recurring_gift.failed →
 * peer page (pending until the emailed link, wrong token refused) → page attribution + leaderboard → match
 * capped → goal reached once → receipt numbering under concurrency → re-issue / void → refund reverses the
 * match → pledge fulfilment → annual receipts idempotent → Gift Aid claim + CSV (UK org) → donors/RFM →
 * v1 lists 401 → tenant isolation.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, call, cleanupDataIds, createTestOrg, describeDb, eventsFor, expectEvent, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const DAY = 86_400_000;
let ipSeq = 1;
const ip = () => ({ "x-forwarded-for": `10.13.${Math.floor(ipSeq / 200)}.${ipSeq++ % 200}` });

interface DonateOut {
  status: string;
  donation_id: string | null;
  recurring_gift_id: string | null;
  amount_minor: number;
  fee_minor: number;
  total_minor: number;
}

describeDb("fundraising flow", () => {
  let A: TestOrg;
  let B: TestOrg;
  let campaignId = "";
  let campaignSlug = "";
  let fundId = "";
  let matchId = "";
  let firstDonationId = "";
  let recurringId = "";
  let pageSlug = "";

  const outbox = (dataId: string, recipient: string) =>
    sql<{ subject: string | null; body: string | null; data: string | null }>(`SELECT subject, body, data FROM notification_outbox WHERE user_id = $1 AND recipient = $2 ORDER BY created_at ASC`, [dataId, recipient]);
  const donate = async (org: TestOrg, slug: string, body: Record<string, unknown>, expectStatus: number | number[] = 201) => {
    const r = await import("@/app/api/give/[org]/[campaign]/donate/route");
    return api<DonateOut & { error?: string }>(r.POST, `/api/give/${org.slug}/${slug}/donate`, { json: body, params: { org: org.slug, campaign: slug }, headers: ip(), expect: expectStatus });
  };
  const donor = (email: string, first = "Ada", last = "Donor") => ({ first_name: first, last_name: last, email });

  beforeAll(async () => {
    A = await createTestOrg("fundA");
    B = await createTestOrg("fundB");
    setScope(A);
  });
  afterAll(async () => {
    await sql(`DELETE FROM doc_counters WHERE user_id = ANY($1)`, [[A.dataId, B.dataId]]).catch(() => undefined);
    await cleanupDataIds([A.dataId, B.dataId]);
  });

  it("staff: campaign create enforces auth, strict bodies, funds, sponsor match", async () => {
    const campaigns = await import("@/app/api/fundraising/campaigns/route");
    const settings = await import("@/app/api/fundraising/settings/route");
    const funds = await import("@/app/api/fundraising/funds/route");
    setScope(null);
    await api(campaigns.GET, "/api/fundraising/campaigns", { expect: 401 });
    setScope(A, { role: "viewer", userId: "itest-viewer" });
    await api(campaigns.POST, "/api/fundraising/campaigns", { json: { title: "X", goal_minor: 100 }, expect: 403 });
    setScope(A);
    await api(campaigns.POST, "/api/fundraising/campaigns", { json: { title: "X", goal_minor: 100, bogus: true }, expect: 400 });
    await api(settings.PUT, "/api/fundraising/settings", { json: { receipt_country: "US", legal_name: "Open Shelter Inc", tax_id: "12-3456789", fee_pct_bp: 290, fee_fixed_minor: 30, receipt_prefix: "OS" }, expect: 200 });
    const f = await api<{ fund: { id: string } }>(funds.POST, "/api/fundraising/funds", { json: { name: "Winter beds", restricted: true }, expect: 201 });
    fundId = f.body.fund.id;
    const made = await api<{ campaign: { id: string; slug: string; status: string } }>(campaigns.POST, "/api/fundraising/campaigns", {
      json: { title: "Winter Appeal", summary: "Beds for winter", story_md: "We need **beds**.", goal_minor: 20000, currency: "USD", status: "active", suggested_amounts: [2000, 5000, 10000], recurring_options: ["month"], allow_cover_fees: true, allow_tribute: true, allow_peer_pages: true, fund_ids: [fundId], default_fund_id: fundId },
      expect: 201,
    });
    campaignId = made.body.campaign.id;
    campaignSlug = made.body.campaign.slug;
    expect(campaignSlug).toBe("winter-appeal");
    await api(campaigns.POST, "/api/fundraising/campaigns", { json: { title: "Dup", slug: "winter-appeal", goal_minor: 1 }, expect: 409 });
    await api(campaigns.POST, "/api/fundraising/campaigns", { json: { title: "Reserved", slug: "manage", goal_minor: 1 }, expect: 400 });
    const matches = await import("@/app/api/fundraising/campaigns/[id]/matches/route");
    const m = await api<{ match: { id: string; cap_minor: number } }>(matches.POST, `/api/fundraising/campaigns/${campaignId}/matches`, { json: { sponsor_name: "Acme Foundation", ratio_bp: 10000, cap_minor: 3000 }, params: { id: campaignId }, expect: 201 });
    matchId = m.body.match.id;
  });

  it("public: org list and campaign detail (drafts hidden, no private fields)", async () => {
    const campaigns = await import("@/app/api/fundraising/campaigns/route");
    await api(campaigns.POST, "/api/fundraising/campaigns", { json: { title: "Secret Draft", goal_minor: 100 }, expect: 201 });
    const list = await import("@/app/api/give/[org]/route");
    const l = await api<{ campaigns: Array<{ slug: string }> }>(list.GET, `/api/give/${A.slug}`, { params: { org: A.slug }, headers: ip(), expect: 200 });
    expect(l.body.campaigns.map((c) => c.slug)).toEqual(["winter-appeal"]);
    const one = await import("@/app/api/give/[org]/[campaign]/route");
    const d = await api<{ campaign: { fee: { pct_bp: number }; funds: Array<{ id: string }>; open: boolean; gift_aid_available: boolean } }>(one.GET, `/api/give/${A.slug}/${campaignSlug}`, { params: { org: A.slug, campaign: campaignSlug }, headers: ip(), expect: 200 });
    expect(d.body.campaign).toMatchObject({ open: true, gift_aid_available: false, fee: { pct_bp: 290 } });
    expect(d.body.campaign.funds.map((f) => f.id)).toEqual([fundId]);
    expect(JSON.stringify(d.body)).not.toMatch(/created_by|user_id/);
    await api(one.GET, `/api/give/${A.slug}/secret-draft`, { params: { org: A.slug, campaign: "secret-draft" }, headers: ip(), expect: 404 });
    await api(one.GET, `/api/give/no-such-org/${campaignSlug}`, { params: { org: "no-such-org", campaign: campaignSlug }, headers: ip(), expect: 404 });
  });

  it("donate with fee cover + tribute → thank-you with receipt link, tribute notice, match, events, receipt PDF; replay is idempotent", async () => {
    const { feeBreakdown } = await import("@/lib/fundraising/pure");
    const expected = feeBreakdown(5000, { pct_bp: 290, fixed_minor: 30 }, true);
    const body = { amount_minor: 5000, recurring: "none", cover_fees: true, donor: donor("ada@example.test", "Ada", "Lovelace"), tribute: { kind: "memory", name: "Grace Hopper", notify_email: "family@example.test", message: "With love" }, consent: { marketing: true }, payment: { simulate: "success" }, idempotency_key: "it-key-first-gift" };
    const r = await donate(A, campaignSlug, body);
    expect(r.body).toMatchObject({ status: "succeeded", amount_minor: 5000, total_minor: expected.total_minor, fee_minor: expected.fee_minor });
    firstDonationId = r.body.donation_id as string;
    const row = await sqlOne<{ status: string; fee_covered: boolean; net_minor: string; fund_id: string; tribute_notified_at: string | null; finalized_at: string | null; contact_id: string }>(`SELECT status, fee_covered, net_minor, fund_id, tribute_notified_at, finalized_at, contact_id FROM fund_donations WHERE id = $1`, [firstDonationId]);
    expect(row).toMatchObject({ status: "succeeded", fee_covered: true, fund_id: fundId });
    expect(Number(row?.net_minor)).toBeGreaterThanOrEqual(5000);
    expect(row?.tribute_notified_at).not.toBeNull();
    expect(row?.finalized_at).not.toBeNull();
    // Sponsor matched 1:1 up to its 3000 cap.
    const alloc = await sqlOne<{ amount_minor: string }>(`SELECT amount_minor FROM fund_match_allocations WHERE donation_id = $1`, [firstDonationId]);
    expect(Number(alloc?.amount_minor)).toBe(3000);
    expect(await sqlOne(`SELECT status FROM fund_matches WHERE id = $1`, [matchId])).toMatchObject({ status: "exhausted" });
    // Consent recorded for the new contact; event emitted.
    expect(await sqlOne(`SELECT status FROM consent_records WHERE user_id = $1 AND subject_id = $2 AND purpose = 'marketing_email'`, [A.dataId, row?.contact_id])).toMatchObject({ status: "granted" });
    const ev = await expectEvent(A.dataId, "donation.received", firstDonationId);
    expect(JSON.parse(ev.data ?? "{}")).toMatchObject({ matched_minor: 3000, fee_covered: true, tribute: "memory", currency: "USD" });
    // Emails: thank-you with the receipt link, tribute notice without the amount.
    const mails = await outbox(A.dataId, "ada@example.test");
    expect(mails).toHaveLength(1);
    expect(mails[0].body).toMatch(/Winter Appeal/);
    const token = /\/api\/give\/receipt\/([A-Za-z0-9_-]+)/.exec(mails[0].body ?? "")?.[1];
    expect(token).toBeTruthy();
    const tribute = await outbox(A.dataId, "family@example.test");
    expect(tribute).toHaveLength(1);
    expect(tribute[0].subject).toMatch(/in memory of Grace Hopper/);
    expect(tribute[0].body).not.toMatch(/\$|50\.00/);
    // Receipt row + public PDF.
    const receipt = await sqlOne<{ number: string; status: string; emailed_at: string | null; legal_text: string }>(`SELECT number, status, emailed_at, legal_text FROM fund_receipts WHERE user_id = $1 AND donation_id = $2`, [A.dataId, firstDonationId]);
    expect(receipt?.number).toMatch(/^OS-\d{4}-000001$/);
    expect(receipt?.emailed_at).not.toBeNull();
    expect(receipt?.legal_text).toMatch(/501\(c\)\(3\).*12-3456789/);
    const pdf = await import("@/app/api/give/receipt/[token]/route");
    const got = await call(pdf.GET, req(`/api/give/receipt/${token}`, { headers: ip() }), { token: token as string }, 200);
    expect(got.res.headers.get("content-type")).toBe("application/pdf");
    expect(got.text.startsWith("%PDF-1.4")).toBe(true);
    await call(pdf.GET, req(`/api/give/receipt/not-a-real-token`, { headers: ip() }), { token: "not-a-real-token" }, 404);
    // Replaying the same submit: same donation, no second charge, no second email.
    const again = await donate(A, campaignSlug, body);
    expect(again.body.donation_id).toBe(firstDonationId);
    expect(Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM fund_donations WHERE user_id = $1 AND idempotency_key = 'web:it-key-first-gift'`, [A.dataId]))?.n)).toBe(1);
    expect(await outbox(A.dataId, "ada@example.test")).toHaveLength(1);
  });

  it("a declined card fails cleanly with no receipt; invalid input is refused", async () => {
    const r = await donate(A, campaignSlug, { amount_minor: 2000, donor: donor("declined@example.test"), payment: { simulate: "decline" } }, 402);
    expect(r.body.status).toBe("failed");
    expect(await sqlOne(`SELECT status FROM fund_donations WHERE id = $1`, [r.body.donation_id])).toMatchObject({ status: "failed" });
    expect(await sqlOne(`SELECT id FROM fund_receipts WHERE donation_id = $1`, [r.body.donation_id])).toBeNull();
    await donate(A, campaignSlug, { amount_minor: 50, donor: donor("tiny@example.test") }, 400);
    await donate(A, campaignSlug, { amount_minor: 2000, recurring: "month", donor: donor("noterms@example.test") }, 400);
    await donate(A, campaignSlug, { amount_minor: 2000, recurring: "year", consent: { recurring_terms: true }, donor: donor("year@example.test") }, 400);
    await donate(A, campaignSlug, { amount_minor: 2000, donor: donor("x@example.test"), sneaky: 1 }, 400);
    await donate(A, campaignSlug, { amount_minor: 2000, donor: donor("ga@example.test"), gift_aid: { declared: true, house: "1", postcode: "SW1A 1AA" } }, 400);
  });

  it("monthly gift: first period charged now, the next period on the cron; re-runs and concurrent runs never double-charge", async () => {
    const r = await donate(A, campaignSlug, { amount_minor: 2000, recurring: "month", cover_fees: false, donor: donor("monthly@example.test", "Mo", "Nthly"), consent: { recurring_terms: true }, payment: { simulate: "success" } });
    recurringId = r.body.recurring_gift_id as string;
    expect(r.body.status).toBe("succeeded");
    const g = await sqlOne<{ status: string; next_charge_at: string }>(`SELECT status, next_charge_at FROM fund_recurring_gifts WHERE id = $1`, [recurringId]);
    expect(g?.status).toBe("active");
    const next = new Date(g?.next_charge_at as string);
    expect(next.getTime() - Date.now()).toBeGreaterThan(27 * DAY);
    const mail = await outbox(A.dataId, "monthly@example.test");
    expect(mail[0].body).toMatch(new RegExp(`/give/${A.slug}/manage/[A-Za-z0-9_-]+`));
    const countGifts = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM fund_donations WHERE recurring_gift_id = $1 AND status = 'succeeded'`, [recurringId]))?.n);
    expect(await countGifts()).toBe(1);

    const { chargeDueRecurringGifts, chargeGiftNow } = await import("@/lib/fundraising/recurring");
    const later = new Date(next.getTime() + DAY);
    const first = await chargeDueRecurringGifts(500, later);
    expect(first.charged).toBeGreaterThanOrEqual(1);
    expect(await countGifts()).toBe(2);
    await chargeDueRecurringGifts(500, later);
    expect(await countGifts()).toBe(2);

    // Two workers racing for the next period: one charge.
    const period3 = new Date((await sqlOne<{ next_charge_at: string }>(`SELECT next_charge_at FROM fund_recurring_gifts WHERE id = $1`, [recurringId]))?.next_charge_at as string);
    const at3 = new Date(period3.getTime() + DAY);
    const outs = await Promise.all([chargeGiftNow(A.dataId, recurringId, at3), chargeGiftNow(A.dataId, recurringId, at3), chargeGiftNow(A.dataId, recurringId, at3)]);
    expect(outs.filter((o) => o.outcome === "succeeded")).toHaveLength(1);
    expect(await countGifts()).toBe(3);
    const keys = await sql<{ idempotency_key: string }>(`SELECT idempotency_key FROM fund_donations WHERE recurring_gift_id = $1 ORDER BY created_at`, [recurringId]);
    expect(new Set(keys.map((k) => k.idempotency_key)).size).toBe(3);

    // The card goes bad: dunning, past_due, event, listed as failing.
    await sql(`UPDATE fund_recurring_gifts SET payment_ref = 'simpm_decline_card' WHERE id = $1`, [recurringId]);
    const period4 = new Date((await sqlOne<{ next_charge_at: string }>(`SELECT next_charge_at FROM fund_recurring_gifts WHERE id = $1`, [recurringId]))?.next_charge_at as string);
    const fail = await chargeGiftNow(A.dataId, recurringId, new Date(period4.getTime() + 60_000));
    expect(fail.outcome).toBe("retry");
    expect(await sqlOne(`SELECT status, failed_attempts FROM fund_recurring_gifts WHERE id = $1`, [recurringId])).toMatchObject({ status: "past_due", failed_attempts: 1 });
    const fev = await expectEvent(A.dataId, "recurring_gift.failed", recurringId);
    expect(JSON.parse(fev.data ?? "{}")).toMatchObject({ attempt: 1, final: false, reason: "card_declined" });
    const failing = await import("@/app/api/fundraising/recurring/route");
    const l = await api<{ recurring: Array<{ id: string; status: string }> }>(failing.GET, "/api/fundraising/recurring", { query: { failing: "true" }, expect: 200 });
    expect(l.body.recurring.map((x) => x.id)).toContain(recurringId);
    // Card fixed, staff retries: the same pending period donation completes (no new row).
    await sql(`UPDATE fund_recurring_gifts SET payment_ref = 'simpm_ok_card' WHERE id = $1`, [recurringId]);
    const act = await import("@/app/api/fundraising/recurring/[id]/route");
    const rr = await api<{ recurring: { status: string; failed_attempts: number } }>(act.POST, `/api/fundraising/recurring/${recurringId}`, { json: { action: "retry" }, params: { id: recurringId }, expect: 200 });
    expect(rr.body.recurring).toMatchObject({ status: "active", failed_attempts: 0 });
    expect(await countGifts()).toBe(4);
    expect(Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM fund_donations WHERE recurring_gift_id = $1`, [recurringId]))?.n)).toBe(4);
  });

  it("peer page: pending until the emailed link, then gifts attribute to it and it leads the board", async () => {
    const pages = await import("@/app/api/give/[org]/[campaign]/pages/route");
    const one = await import("@/app/api/give/[org]/[campaign]/pages/[page]/route");
    const created = await api<{ status: string; slug: string; token?: string }>(pages.POST, `/api/give/${A.slug}/${campaignSlug}/pages`, { json: { owner: { name: "Sam Runner", email: "sam@example.test" }, title: "Sam runs 10k", goal_minor: 10000 }, params: { org: A.slug, campaign: campaignSlug }, headers: ip(), expect: 202 });
    pageSlug = created.body.slug;
    expect(created.body.token).toBeUndefined();
    const p = { org: A.slug, campaign: campaignSlug, page: pageSlug };
    await api(one.GET, `/api/give/${A.slug}/${campaignSlug}/pages/${pageSlug}`, { params: p, headers: ip(), expect: 404 });
    await donate(A, campaignSlug, { amount_minor: 2000, page: pageSlug, donor: donor("early@example.test") }, 404);
    const mail = await outbox(A.dataId, "sam@example.test");
    const token = /verify=([A-Za-z0-9_-]+)/.exec(mail[0]?.body ?? "")?.[1] as string;
    expect(token).toBeTruthy();
    await api(one.POST, `/api/give/${A.slug}/${campaignSlug}/pages/${pageSlug}`, { json: { token: "x".repeat(32) }, params: p, headers: ip(), expect: 400 });
    await api(one.POST, `/api/give/${A.slug}/${campaignSlug}/pages/${pageSlug}`, { json: { token }, params: p, headers: ip(), expect: 200 });
    await api(one.POST, `/api/give/${A.slug}/${campaignSlug}/pages/${pageSlug}`, { json: { token }, params: p, headers: ip(), expect: 400 });
    const g = await donate(A, campaignSlug, { amount_minor: 4000, page: pageSlug, donor: donor("friend@example.test", "Fr", "Iend") });
    expect(await sqlOne(`SELECT page_id IS NOT NULL AS attributed FROM fund_donations WHERE id = $1`, [g.body.donation_id])).toMatchObject({ attributed: true });
    const pg = await api<{ page: { progress: { raised_minor: number; pct: number } } }>(one.GET, `/api/give/${A.slug}/${campaignSlug}/pages/${pageSlug}`, { params: p, headers: ip(), expect: 200 });
    expect(pg.body.page.progress).toMatchObject({ raised_minor: 4000, pct: 40 });
    expect(JSON.stringify(pg.body)).not.toMatch(/sam@example\.test/);
    const detail = await import("@/app/api/give/[org]/[campaign]/route");
    const d = await api<{ campaign: { leaderboard: Array<{ slug: string; progress: { raised_minor: number } }> } }>(detail.GET, `/api/give/${A.slug}/${campaignSlug}`, { params: { org: A.slug, campaign: campaignSlug }, headers: ip(), expect: 200 });
    expect(d.body.campaign.leaderboard[0]).toMatchObject({ slug: pageSlug, progress: { raised_minor: 4000 } });
  });

  it("match stays capped; the goal-reached event fires exactly once", async () => {
    expect(Number((await sqlOne<{ m: string }>(`SELECT matched_minor AS m FROM fund_matches WHERE id = $1`, [matchId]))?.m)).toBe(3000);
    expect(Number((await sqlOne<{ s: string }>(`SELECT COALESCE(SUM(amount_minor), 0) AS s FROM fund_match_allocations WHERE match_id = $1 AND reversed = FALSE`, [matchId]))?.s)).toBe(3000);
    // 5000 + 4×2000 + 4000 + 3000 matched = 20000 → goal (20000) reached.
    const { getCampaign } = await import("@/lib/fundraising/campaigns");
    const c = await getCampaign(A.dataId, campaignId);
    expect(c?.progress.total_minor).toBe(20000);
    expect(c?.goal_reached_at).not.toBeNull();
    await donate(A, campaignSlug, { amount_minor: 2500, donor: donor("after@example.test") });
    const evs = await eventsFor(A.dataId, "campaign.goal_reached", campaignId);
    expect(evs).toHaveLength(1);
    expect(JSON.parse(evs[0].data ?? "{}")).toMatchObject({ goal_minor: 20000, matched_minor: 3000 });
  });

  it("receipt numbers stay unique and gap-free under concurrency; re-issue and void keep the trail", async () => {
    const { nextReceiptNumber } = await import("@/lib/fundraising/receipts");
    const nums = await Promise.all(Array.from({ length: 12 }, () => nextReceiptNumber(A.dataId, 2031, "OS")));
    expect(new Set(nums).size).toBe(12);
    expect(nums.map((n) => Number(n.slice(-6))).sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const all = await sql<{ number: string }>(`SELECT number FROM fund_receipts WHERE user_id = $1`, [A.dataId]);
    expect(all.every((r) => /^OS-\d{4}-\d{6}$/.test(r.number))).toBe(true);
    expect(new Set(all.map((r) => r.number)).size).toBe(all.length);

    const first = await sqlOne<{ id: string; number: string }>(`SELECT id, number FROM fund_receipts WHERE donation_id = $1`, [firstDonationId]);
    const route = await import("@/app/api/fundraising/receipts/[id]/route");
    const re = await api<{ receipt: { id: string; number: string; replaces_id: string } }>(route.POST, `/api/fundraising/receipts/${first?.id}`, { json: { action: "reissue", reason: "Name spelling" }, params: { id: first?.id as string }, expect: 201 });
    expect(re.body.receipt.number).not.toBe(first?.number);
    expect(re.body.receipt.replaces_id).toBe(first?.id);
    expect(await sqlOne(`SELECT status, replaced_by_id FROM fund_receipts WHERE id = $1`, [first?.id])).toMatchObject({ status: "void", replaced_by_id: re.body.receipt.id });
    await api(route.POST, `/api/fundraising/receipts/${first?.id}`, { json: { action: "reissue" }, params: { id: first?.id as string }, expect: 409 });
    const pdf = await call(route.GET, req(`/api/fundraising/receipts/${re.body.receipt.id}`, { query: { format: "pdf" } }), { id: re.body.receipt.id }, 200);
    expect(pdf.res.headers.get("content-type")).toBe("application/pdf");
    await api(route.POST, `/api/fundraising/receipts/${re.body.receipt.id}`, { json: { action: "void" }, params: { id: re.body.receipt.id }, expect: 400 });
  });

  it("refund reverses the sponsor match and voids the receipt", async () => {
    const route = await import("@/app/api/fundraising/donations/[id]/route");
    setScope(A, { role: "viewer", userId: "itest-viewer" });
    await api(route.POST, `/api/fundraising/donations/${firstDonationId}`, { json: { action: "refund" }, params: { id: firstDonationId }, expect: 403 });
    setScope(A);
    const r = await api<{ donation: { status: string } }>(route.POST, `/api/fundraising/donations/${firstDonationId}`, { json: { action: "refund", reason: "Donor request" }, params: { id: firstDonationId }, expect: 200 });
    expect(r.body.donation.status).toBe("refunded");
    expect(await sqlOne(`SELECT matched_minor, status FROM fund_matches WHERE id = $1`, [matchId])).toMatchObject({ status: "active" });
    expect(Number((await sqlOne<{ m: string }>(`SELECT matched_minor AS m FROM fund_matches WHERE id = $1`, [matchId]))?.m)).toBe(0);
    expect(Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM fund_receipts WHERE donation_id = $1 AND status = 'issued'`, [firstDonationId]))?.n)).toBe(0);
    await api(route.POST, `/api/fundraising/donations/${firstDonationId}`, { json: { action: "refund" }, params: { id: firstDonationId }, expect: 409 });
  });

  it("pledges: offline gifts linked to the pledge fulfil it", async () => {
    const contact = await sqlOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND email = 'monthly@example.test'`, [A.dataId]);
    const pledges = await import("@/app/api/fundraising/pledges/route");
    const p = await api<{ pledge: { id: string; status: string } }>(pledges.POST, "/api/fundraising/pledges", { json: { contact_id: contact?.id, total_minor: 6000, currency: "USD", schedule: "monthly", installments: 2, start_date: new Date().toISOString() }, expect: 201 });
    const gifts = await import("@/app/api/fundraising/donations/route");
    for (let i = 0; i < 2; i++) {
      await api(gifts.POST, "/api/fundraising/donations", { json: { contact_id: contact?.id, pledge_id: p.body.pledge.id, amount_minor: 3000, currency: "USD", method: "cheque" }, expect: 201 });
    }
    expect(await sqlOne(`SELECT status, fulfilled_minor FROM fund_pledges WHERE id = $1`, [p.body.pledge.id])).toMatchObject({ status: "fulfilled" });
    await api(gifts.POST, "/api/fundraising/donations", { json: { contact_id: contact?.id, amount_minor: 3000, currency: "USD", method: "card" }, expect: 400 });
  });

  it("annual receipts are consolidated per donor and idempotent", async () => {
    const { issueAnnualReceipts } = await import("@/lib/fundraising/receipts");
    const year = new Date().getUTCFullYear();
    const r1 = await issueAnnualReceipts(A.dataId, year, { email: false });
    expect(r1.issued).toBeGreaterThan(0);
    const r2 = await issueAnnualReceipts(A.dataId, year, { email: false });
    expect(r2.issued).toBe(0);
    const monthly = await sqlOne<{ amount_minor: string; gift_count: number }>(`SELECT r.amount_minor, r.gift_count FROM fund_receipts r JOIN crm_contacts c ON c.id = r.contact_id WHERE r.user_id = $1 AND r.kind = 'annual' AND c.email = 'monthly@example.test'`, [A.dataId]);
    expect(Number(monthly?.gift_count)).toBe(6); // 4 monthly + 2 pledge cheques
    expect(Number(monthly?.amount_minor)).toBe(4 * 2000 + 2 * 3000);
  });

  it("donors: rollups and segments; staff lists filter; v1 requires a key", async () => {
    const donors = await import("@/app/api/fundraising/donors/route");
    const d = await api<{ donors: Array<{ email: string; segment: string; gift_count: number; recurring_active: boolean }>; segments: Record<string, number> }>(donors.GET, "/api/fundraising/donors", { query: { q: "monthly" }, expect: 200 });
    expect(d.body.donors[0]).toMatchObject({ email: "monthly@example.test", gift_count: 6, recurring_active: true, segment: "recurring" });
    const donations = await import("@/app/api/fundraising/donations/route");
    const l = await api<{ donations: Array<{ status: string }> }>(donations.GET, "/api/fundraising/donations", { query: { status: "refunded" }, expect: 200 });
    expect(l.body.donations).toHaveLength(1);
    await api(donations.GET, "/api/fundraising/donations", { query: { status: "bogus" }, expect: 400 });
    const v1 = await import("@/app/api/v1/fundraising/donations/route");
    await api(v1.GET, "/api/v1/fundraising/donations", { expect: 401 });
    const summary = await import("@/app/api/fundraising/summary/route");
    const s = await api<{ recurring: { active: number } }>(summary.GET, "/api/fundraising/summary", { expect: 200 });
    expect(s.body.recurring.active).toBe(1);
  });

  it("Gift Aid (UK org): declaration on a GBP gift → claim batch → HMRC CSV; isolated from org A", async () => {
    setScope(B);
    const settings = await import("@/app/api/fundraising/settings/route");
    await api(settings.PUT, "/api/fundraising/settings", { json: { receipt_country: "UK", legal_name: "River Trust", registration_number: "1234567", gift_aid_enabled: true }, expect: 200 });
    const campaigns = await import("@/app/api/fundraising/campaigns/route");
    const c = await api<{ campaign: { slug: string } }>(campaigns.POST, "/api/fundraising/campaigns", { json: { title: "River Clean", goal_minor: 100000, currency: "GBP", status: "active" }, expect: 201 });
    const r = await donate(B, c.body.campaign.slug, { amount_minor: 2000, donor: donor("uk@example.test", "Edmund", "Hillary"), gift_aid: { declared: true, title: "Sir", house: "12", postcode: "sw1a1aa", address: "Downing St" } });
    await donate(B, c.body.campaign.slug, { amount_minor: 1000, donor: donor("nogift@example.test") });
    const ga = await import("@/app/api/fundraising/gift-aid/route");
    const sum = await api<{ eligible_count: number; claimable_minor: number }>(ga.GET, "/api/fundraising/gift-aid", { expect: 200 });
    expect(sum.body).toMatchObject({ eligible_count: 1, claimable_minor: 500 });
    const made = await api<{ claim: { id: string; donation_count: number; claim_value_minor: number } }>(ga.POST, "/api/fundraising/gift-aid", { expect: 201 });
    expect(made.body.claim).toMatchObject({ donation_count: 1, claim_value_minor: 500 });
    await api(ga.POST, "/api/fundraising/gift-aid", { expect: 409 });
    const one = await import("@/app/api/fundraising/gift-aid/[id]/route");
    const csv = await call(one.GET, req(`/api/fundraising/gift-aid/${made.body.claim.id}`), { id: made.body.claim.id }, 200);
    expect(csv.text.split("\r\n")[1]).toMatch(/^1,Sir,Edmund,Hillary,12,SW1A 1AA,,,\d{2}\/\d{2}\/\d{2},20\.00$/);
    expect(await sqlOne(`SELECT gift_aid_claim_id FROM fund_donations WHERE id = $1`, [r.body.donation_id])).toMatchObject({ gift_aid_claim_id: made.body.claim.id });
    // Org A cannot see org B's claim; B's receipts carry UK wording.
    setScope(A);
    await api(one.GET, `/api/fundraising/gift-aid/${made.body.claim.id}`, { params: { id: made.body.claim.id }, expect: 404 });
    const rec = await sqlOne<{ legal_text: string; number: string }>(`SELECT legal_text, number FROM fund_receipts WHERE user_id = $1 AND donation_id = $2`, [B.dataId, r.body.donation_id]);
    expect(rec?.legal_text).toMatch(/registered charity \(number 1234567\)/);
    expect(rec?.number).toMatch(/^RCPT-\d{4}-000001$/);
    const donation = await import("@/app/api/fundraising/donations/[id]/route");
    await api(donation.GET, `/api/fundraising/donations/${r.body.donation_id}`, { params: { id: r.body.donation_id as string }, expect: 404 });
  });
});
