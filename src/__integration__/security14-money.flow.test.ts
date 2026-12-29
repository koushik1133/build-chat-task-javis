/**
 * Phase 14 review, money findings: till cash and variance in the books exactly once, pay-out PIN, gift card void,
 * employee claims as a liability, POS tax in the returns, agent approval of a claim by its claimant, and amounts in
 * each currency's own minor units with a safe conversion of older rows.
 */
import { randomUUID } from "crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));
// Only the spend tools are needed here; they register themselves when imported.
vi.mock("@/lib/agents/tools/index", () => ({ ensureToolsLoaded: () => undefined }));

const today = new Date().toISOString().slice(0, 10);

describeDb("phase 14 money findings", () => {
  let org: TestOrg;
  let registerId = "";
  let sessionId = "";
  const managerId = randomUUID();
  const claimant = `itest-claimant-${randomUUID()}`;
  const boss = `itest-boss-${randomUUID()}`;
  let claimantStaff = "";

  beforeAll(async () => {
    org = await createTestOrg("sec14money");
    setScope(org);
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(org.dataId, { enabled: true, base_currency: "USD", start_date: "2020-01-01" });
    const { createRegister } = await import("@/lib/pos/registers");
    registerId = (await createRegister(org.dataId, { name: "Till", currency: "USD", settings: { oversell: "block", void_approval_minor: 1000 } } as Parameters<typeof createRegister>[1])).id;
    const memberOf = async (user: string, role: string) => {
      const id = randomUUID();
      await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, accepted_at) VALUES ($1, $2, $3, $4, 'active', NOW())`, [id, org.orgId, user, role]);
      return id;
    };
    const cm = await memberOf(claimant, "admin");
    await memberOf(boss, "admin");
    claimantStaff = randomUUID();
    await sql(`INSERT INTO staff_profiles (id, user_id, display_name, membership_id) VALUES ($1, $2, 'Cleo Claimant', $3)`, [claimantStaff, org.dataId, cm]);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  async function sweep() {
    const { sweepOrg } = await import("@/lib/ledger/posting");
    return sweepOrg(org.dataId);
  }
  async function bal(key: string): Promise<number> {
    const r = await sqlOne<{ b: string | null }>(
      `SELECT SUM(l.base_debit_minor - l.base_credit_minor) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.user_id = $1 AND a.system_key = $2 AND e.status IN ('posted', 'reversed')`,
      [org.dataId, key]
    );
    return Number(r?.b ?? 0);
  }
  async function entries(kind: string, sourceId: string): Promise<number> {
    return Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1 AND source_kind = $2 AND source_id = $3`, [org.dataId, kind, sourceId]))?.n ?? 0);
  }

  it("till float, sales, pay-in, pay-out, drop and variance reach the books exactly once, even with racing sweeps", async () => {
    const { openSession, addCashMovement, closeSession } = await import("@/lib/pos/sessions");
    sessionId = (await openSession(org.dataId, { register_id: registerId, opening_float_minor: 10_000 }, org.dataId)).id;
    const { completeSale } = await import("@/lib/pos/sales");
    const sale = await completeSale(org.dataId, { userId: org.dataId, role: "owner" }, { register_id: registerId, client_uuid: randomUUID(), lines: [{ name: "Tea", unit_minor: 1000, tax_rate_bp: 1000, qty: 2 }], tip_minor: 100, tenders: [{ method: "cash", amount_minor: 2300 }] });
    expect(sale.sale.total_minor).toBe(2300);
    const ins = await addCashMovement(org.dataId, sessionId, { kind: "pay_in", amount_minor: 500 }, org.dataId);
    const outs = await addCashMovement(org.dataId, sessionId, { kind: "pay_out", amount_minor: 300, reason: "Milk" }, org.dataId);
    const drop = await addCashMovement(org.dataId, sessionId, { kind: "drop", amount_minor: 2000 }, org.dataId);
    // expected 10000 + 2300 + 500 - 300 - 2000 = 10500, counted 10450.
    const closed = await closeSession(org.dataId, sessionId, { counted_cash_minor: 10_450 }, org.dataId);
    expect(closed.session.variance_minor).toBe(-50);
    const { syncPosCashMovement, syncPosSession } = await import("@/lib/ledger/posting");
    const { getLedgerSettings } = await import("@/lib/ledger/accounts");
    const ctx = { settings: await getLedgerSettings(org.dataId), from: "2020-01-01" };
    // First use of the new accounts seeds them once; then many workers at the same time.
    await sweep();
    await Promise.all(Array.from({ length: 6 }, () => Promise.all([syncPosSession(org.dataId, sessionId, ctx), ...[ins, outs, drop].map((m) => syncPosCashMovement(org.dataId, m.id, ctx))])));
    await sweep();
    for (const m of [ins, outs, drop]) expect(await entries("pos_cash", m.id)).toBe(1);
    expect(await entries("pos_session", sessionId)).toBe(2); // float and variance
    expect(await bal("cash_drawer")).toBe(10_450);
    expect(await bal("cash_over_short")).toBe(50);
    expect(await bal("bank")).toBe(-10_000 - 500 + 2000);
    expect(await bal("exp_general")).toBe(300);
    // The next session starts from what was counted: only the change moves.
    const next = await openSession(org.dataId, { register_id: registerId, opening_float_minor: 10_000 }, org.dataId);
    await sweep();
    expect(await bal("cash_drawer")).toBe(10_000);
    sessionId = next.id;
    const { getBalanceSheet, getTrialBalance } = await import("@/lib/ledger/reports");
    expect((await getBalanceSheet(org.dataId, "2099-12-31")).balanced).toBe(true);
    expect((await getTrialBalance(org.dataId, "2099-12-31")).balanced).toBe(true);
  });

  it("racing first posts of the same movement give one entry", async () => {
    const { addCashMovement } = await import("@/lib/pos/sessions");
    const { syncPosCashMovement } = await import("@/lib/ledger/posting");
    const { getLedgerSettings } = await import("@/lib/ledger/accounts");
    const ctx = { settings: await getLedgerSettings(org.dataId), from: "2020-01-01" };
    const m = await addCashMovement(org.dataId, sessionId, { kind: "pay_in", amount_minor: 40 }, org.dataId);
    const r = await Promise.all(Array.from({ length: 8 }, () => syncPosCashMovement(org.dataId, m.id, ctx)));
    expect(r.reduce((s, x) => s + x.posted, 0)).toBe(1);
    expect(await entries("pos_cash", m.id)).toBe(1);
  });

  it("a pay-out over the limit needs a manager PIN even on a till signed in as the owner", async () => {
    const mv = await import("@/app/api/pos/sessions/[id]/movements/route");
    const pay = (body: Record<string, unknown>) => api<{ error?: string; reasons?: string[] }>(mv.POST, `/api/pos/sessions/${sessionId}/movements`, { json: { kind: "pay_out", ...body }, params: { id: sessionId } });
    expect((await pay({ amount_minor: 900 })).status).toBe(201); // within the limit
    await sql(`INSERT INTO staff_profiles (id, user_id, display_name, pos_manager) VALUES ($1, $2, 'Morgan', TRUE)`, [managerId, org.dataId]);
    expect((await pay({ amount_minor: 200 })).status).toBe(201); // no manager PIN exists yet: the owner's role decides
    const { setStaffPin } = await import("@/lib/pos/pins");
    await setStaffPin(org.dataId, managerId, "1357", { manager: true });
    const refused = await pay({ amount_minor: 200 });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: "approval_required", reasons: ["manager_pin_required"] });
    expect((await pay({ amount_minor: 200, approval: { staff_id: managerId, pin: "9999" } })).status).toBe(403);
    expect((await pay({ amount_minor: 200, approval: { staff_id: managerId, pin: "1357" } })).status).toBe(201);
  });

  it("the tax return includes till sales and refunds", async () => {
    const { upsertTaxProfile } = await import("@/lib/tax-compliance/store");
    await upsertTaxProfile(org.dataId, { regime: "us_sales", country: "US", state_province: "CA", registration_type: "regular", filing_frequency: "monthly", e_invoicing_enabled: false, settings: {} } as Parameters<typeof upsertTaxProfile>[1]);
    const r = await import("@/app/api/tax/reports/route");
    type Rep = { report: { totals: Record<string, number>; sections: Array<{ rows: unknown[][] }> } };
    const load = async () => (await api<Rep>(r.GET, "/api/tax/reports", { query: { regime: "us_sales", from: today, to: today }, expect: 200 })).body.report;
    const before = await load();
    expect(before.totals).toMatchObject({ tax_collected: 200, taxable_sales: 2000 });
    expect(before.sections[0].rows[0][0]).toBe("CA");
    const { completeSale, refundSale, voidSale } = await import("@/lib/pos/sales");
    const actor = { userId: org.dataId, role: "owner" };
    const a = await completeSale(org.dataId, actor, { register_id: registerId, client_uuid: randomUUID(), lines: [{ name: "Cake", unit_minor: 500, tax_rate_bp: 1000, qty: 2 }, { name: "Book", unit_minor: 700, tax_rate_bp: 0, qty: 1 }], tenders: [{ method: "cash", amount_minor: 1800 }] });
    const b = await completeSale(org.dataId, actor, { register_id: registerId, client_uuid: randomUUID(), lines: [{ name: "Pie", unit_minor: 900, tax_rate_bp: 1000, qty: 1 }], tenders: [{ method: "cash", amount_minor: 990 }] });
    await refundSale(org.dataId, actor, a.sale.id, { lines: [{ line: 0, qty: 1 }] });
    await voidSale(org.dataId, actor, b.sale.id, {});
    const after = await load();
    expect(after.totals.tax_collected - before.totals.tax_collected).toBe(50); // 100 collected, 50 refunded, void ignored
    expect(after.totals.gross_sales - before.totals.gross_sales).toBe(1200);
  });

  it("voiding a gift card releases its liability once, also for cards voided before the ledger row existed", async () => {
    const gc = await import("@/lib/engagement/giftcards");
    const start = await bal("gift_card_liability");
    const promo = await bal("promotions");
    const { card } = await gc.issueGiftCard(org.dataId, { amountMinor: 5000, currency: "USD", issuedVia: "manual", sendEmail: false });
    await gc.redeemGiftCard(org.dataId, card.id, 2000, { refKind: "test", refId: randomUUID() });
    await sweep();
    expect((await bal("gift_card_liability")) - start).toBe(-5000);
    const voids = await Promise.all(Array.from({ length: 5 }, () => gc.voidGiftCard(org.dataId, card.id)));
    expect(voids.every((v) => v.status === "void")).toBe(true);
    expect(await gc.getGiftCard(org.dataId, card.id)).toMatchObject({ status: "void", balance_minor: 0 });
    expect((await gc.giftCardLedger(org.dataId, card.id)).filter((l) => l.kind === "void")).toHaveLength(1);
    await sweep();
    await sweep();
    expect((await bal("gift_card_liability")) - start).toBe(-2000); // the redeemed part moves with its payment
    expect((await bal("promotions")) - promo).toBe(2000);
    await expect(gc.redeemGiftCard(org.dataId, card.id, 100, { refKind: "test", refId: randomUUID() })).rejects.toThrow();

    const old = await gc.issueGiftCard(org.dataId, { amountMinor: 800, currency: "USD", issuedVia: "storefront", sendEmail: false });
    await sweep();
    const income = await bal("other_income");
    await sql(`UPDATE gift_cards SET status = 'void', updated_at = NOW() WHERE id = $1`, [old.card.id]); // how voids used to be written
    await sweep();
    expect((await bal("other_income")) - income).toBe(-800);
    await gc.voidGiftCard(org.dataId, old.card.id); // tidying up the balance later must not release it again
    await sweep();
    expect((await bal("other_income")) - income).toBe(-800);
  });

  it("an invoice refund to a voided gift card goes on a new card, owed once and never a promotion", async () => {
    const gc = await import("@/lib/engagement/giftcards");
    const { card } = await gc.issueGiftCard(org.dataId, { amountMinor: 3000, currency: "USD", issuedVia: "storefront", sendEmail: false });
    const { createInvoice, listPayments } = await import("@/lib/money/invoices");
    const { applyGiftCardToInvoice } = await import("@/lib/engagement/discounts");
    const { refundPayment } = await import("@/lib/money/credit-notes");
    await sweep();
    const liability = await bal("gift_card_liability");
    const promo = await bal("promotions");
    const inv = await createInvoice(org.dataId, { currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: 3000, tax_rate_bp: 0 }], terms_days: 0 });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    await applyGiftCardToInvoice(org.dataId, inv.id, card);
    await gc.voidGiftCard(org.dataId, card.id);
    await sweep();
    expect((await bal("gift_card_liability")) - liability).toBe(3000);
    const [payment] = await listPayments(inv.id);
    await refundPayment(org.dataId, inv.id, { paymentId: payment.id, amount_minor: 3000, reason: null, also_credit: false } as never);
    await sweep();
    await sweep();
    expect(await gc.getGiftCard(org.dataId, card.id)).toMatchObject({ status: "void", balance_minor: 0 });
    const made = await sql<{ balance_minor: string; status: string }>(`SELECT c.balance_minor, c.status FROM gift_cards c JOIN gift_card_ledger l ON l.gift_card_id = c.id WHERE c.user_id = $1 AND l.kind = 'refund' AND l.ref_kind = 'invoice_refund' AND l.ref_id LIKE $2`, [org.dataId, `${inv.id}:%`]);
    expect(made.map((c) => [Number(c.balance_minor), c.status])).toEqual([[3000, "active"]]);
    expect(await bal("gift_card_liability")).toBe(liability);
    expect(await bal("promotions")).toBe(promo);
  });

  it("claims: expenses credit the employee liability and the reimbursement clears it exactly once", async () => {
    const store = await import("@/lib/spend/store");
    const { createBatch, markBatchPaid } = await import("@/lib/spend/reimburse");
    const bank = await bal("bank");
    const claim = await store.createClaim(org.dataId, { title: "Trip", currency: "USD" }, { staffId: claimantStaff, claimantUserId: claimant, source: "app", actorId: claimant });
    await store.addItem(org.dataId, claim.id, { kind: "expense", spent_on: today, merchant: "Diner", category: "meals", amount_minor: 2000, tax_minor: 200, billable: false } as Parameters<typeof store.addItem>[2]);
    const second = await store.addItem(org.dataId, claim.id, { kind: "expense", spent_on: today, merchant: "Cab", category: "travel", amount_minor: 1500, tax_minor: 0, billable: false } as Parameters<typeof store.addItem>[2]);
    await store.submitClaim(org.dataId, claim.id, claimant);
    const viewer = { userId: boss, role: "admin", canEditBilling: true, staffId: null };
    await store.decideClaim(org.dataId, claim.id, { decision: "approve", rejected_items: [] }, viewer);
    await sweep();
    expect(await bal("employee_payable")).toBe(-3500);
    expect(await bal("bank")).toBe(bank); // nothing left the bank yet
    // A card statement line shows the cab was on the company card: that part is no longer owed.
    await sql(`UPDATE expense_claim_items SET paid_by = 'company_card' WHERE id = $1`, [second.id]);
    await store.refreshClaim(org.dataId, claim.id);
    await sweep();
    await sweep();
    expect(await bal("employee_payable")).toBe(-2000);
    const batch = await createBatch(org.dataId, { claim_ids: [claim.id], method: "bank_transfer" }, boss);
    expect(batch.total_minor).toBe(2000);
    await markBatchPaid(org.dataId, batch.id, {});
    const { syncExpenseClaim } = await import("@/lib/ledger/posting");
    const { getLedgerSettings } = await import("@/lib/ledger/accounts");
    const ctx = { settings: await getLedgerSettings(org.dataId), from: "2020-01-01" };
    await Promise.all(Array.from({ length: 6 }, () => syncExpenseClaim(org.dataId, claim.id, ctx)));
    await sweep();
    expect(await entries("claim_payment", claim.id)).toBe(1);
    expect(await bal("employee_payable")).toBe(0);
    expect(await bal("bank")).toBe(bank - 3500);
  });

  it("claims posted the old way (straight to the bank) are not paid out of the bank twice", async () => {
    const store = await import("@/lib/spend/store");
    const { createBatch, markBatchPaid } = await import("@/lib/spend/reimburse");
    const claim = await store.createClaim(org.dataId, { title: "Old trip", currency: "USD" }, { staffId: claimantStaff, claimantUserId: claimant, source: "app", actorId: claimant });
    await store.addItem(org.dataId, claim.id, { kind: "expense", spent_on: today, merchant: "Inn", category: "lodging", amount_minor: 4000, tax_minor: 0, billable: false } as Parameters<typeof store.addItem>[2]);
    await store.submitClaim(org.dataId, claim.id, claimant);
    await store.decideClaim(org.dataId, claim.id, { decision: "approve", rejected_items: [] }, { userId: boss, role: "admin", canEditBilling: true, staffId: null });
    const exp = await sqlOne<{ expense_id: string }>(`SELECT expense_id FROM expense_claim_items WHERE claim_id = $1`, [claim.id]);
    const { postRuleEntry } = await import("@/lib/ledger/journal");
    const { expenseEntry } = await import("@/lib/ledger/rules");
    const bank = await bal("bank");
    const before = await bal("employee_payable");
    const rule = expenseEntry({ id: exp!.expense_id, date: today, currency: "USD", category: "lodging", amount_minor: 4000, tax_minor: 0 });
    await postRuleEntry(org.dataId, rule!, {});
    const batch = await createBatch(org.dataId, { claim_ids: [claim.id], method: "cash" }, boss);
    await markBatchPaid(org.dataId, batch.id, {});
    await sweep();
    await sweep();
    expect(await bal("employee_payable")).toBe(before);
    expect(await bal("bank")).toBe(bank - 4000);
    expect(await entries("claim_payment", claim.id)).toBe(0);
  });

  it("an assistant's claim approval needs an approver who is not the claimant", async () => {
    const store = await import("@/lib/spend/store");
    const claim = await store.createClaim(org.dataId, { title: "Mine", currency: "USD" }, { staffId: claimantStaff, claimantUserId: null, source: "app", actorId: claimant });
    await store.addItem(org.dataId, claim.id, { kind: "expense", spent_on: today, merchant: "Deli", category: "meals", amount_minor: 1200, tax_minor: 0, billable: false } as Parameters<typeof store.addItem>[2]);
    await store.submitClaim(org.dataId, claim.id, claimant);
    const queue = async () => {
      const id = randomUUID();
      await sql(`INSERT INTO approvals (id, user_id, run_id, agent_id, tool_name, input, preview, status, expires_at) VALUES ($1, $2, 'mcp', NULL, 'spend.approve', $3, 'Approve', 'pending', NOW() + INTERVAL '1 day')`, [id, org.dataId, JSON.stringify({ claim_id: claim.id, decision: "approve" })]);
      return id;
    };
    const route = await import("@/app/api/approvals/[id]/route");
    const decide = (id: string) => api<{ error?: string; outcome?: string | null }>(route.PATCH, `/api/approvals/${id}`, { method: "PATCH", json: { decision: "approved" }, params: { id } });
    const id = await queue();
    setScope(org, { role: "admin", userId: claimant });
    const own = await decide(id);
    expect(own.status).toBe(403);
    expect(own.body.error).toMatch(/own claim/);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM approvals WHERE id = $1`, [id]))?.status).toBe("pending");
    // An API key is not a person.
    const { decideApproval } = await import("@/lib/approvals/decide");
    await expect(decideApproval(org.dataId, id, { decision: "approved" }, "api_key:k1")).rejects.toMatchObject({ status: 403 });
    // Nor is a run that nobody approved.
    await import("@/lib/agents/tools/spend");
    const { getTool } = await import("@/lib/agents/registry");
    const tool = getTool("spend.approve")!;
    const auto = await tool.run({ userId: org.dataId, runId: "r", agentId: null, autonomy: "auto" }, { claim_id: claim.id, decision: "approve" });
    expect(auto.ok).toBe(false);
    expect((await store.getClaim(org.dataId, claim.id))?.status).toBe("submitted");
    setScope(org, { role: "admin", userId: boss });
    const ok = await decide(id);
    expect(ok.status).toBe(200);
    expect((await store.getClaim(org.dataId, claim.id))?.status).toBe("approved");
    expect((await sqlOne<{ approver_user_id: string }>(`SELECT approver_user_id FROM expense_claim_approvals WHERE claim_id = $1 AND decision = 'approved'`, [claim.id]))?.approver_user_id).toBe(boss);
    setScope(org);
  });

  it("new amounts use the currency's own minor units; older rows convert once, with a dry run, owners only", async () => {
    const camp = randomUUID();
    const contact = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Dan', 'dan@example.test', '[]', 'lead')`, [contact, org.dataId]);
    // Rows as they were written before: hundredths of a yen.
    await sql(`INSERT INTO fund_campaigns (id, user_id, slug, title, goal_minor, currency, status, suggested_amounts, min_amount_minor, allow_custom, allow_cover_fees, default_cover_fees, allow_tribute, allow_peer_pages) VALUES ($1, $2, $3, 'Roof', 10000000, 'JPY', 'active', '[250000]', 10000, TRUE, TRUE, TRUE, TRUE, FALSE)`, [camp, org.dataId, `roof-${camp.slice(0, 6)}`]);
    const gift = async (source: string, amount: number) => {
      const id = randomUUID();
      await sql(`INSERT INTO fund_donations (id, user_id, campaign_id, contact_id, amount_minor, fee_minor, fee_covered, total_minor, net_minor, currency, method, status, source, anonymous, gift_aid, idempotency_key, attempt, received_at) VALUES ($1, $2, $3, $4, $5, 0, FALSE, $5, $5, 'JPY', 'cash', 'succeeded', $6, FALSE, FALSE, $7, 1, NOW())`, [id, org.dataId, camp, contact, amount, source, randomUUID()]);
      return id;
    };
    const staffGift = await gift("staff", 500_000);
    const webGift = await gift("web", 3000);
    const offerPosting = randomUUID();
    await sql(`INSERT INTO job_postings (id, user_id, slug, title, employment_type, remote, salary_min_minor, salary_currency, salary_period, description_md, status, is_public) VALUES ($1, $2, $3, 'Cook', 'full_time', FALSE, 400000000, 'JPY', 'year', 'x', 'draft', FALSE)`, [offerPosting, org.dataId, `cook-${offerPosting.slice(0, 6)}`]);
    const claimId = randomUUID();
    await sql(`INSERT INTO expense_claims (id, user_id, staff_id, title, status, currency, total_minor, approved_minor, reimbursable_minor, tax_minor, item_count, flag_count, approval_level, source) VALUES ($1, $2, $3, 'Tokyo', 'draft', 'JPY', 120000, 120000, 120000, 0, 1, 0, 0, 'app')`, [claimId, org.dataId, claimantStaff]);
    await sql(`INSERT INTO expense_claim_items (id, user_id, claim_id, kind, spent_on, merchant, category, amount_minor, tax_minor, original_amount_minor, original_currency, billable, paid_by, status, violations) VALUES ($1, $2, $3, 'expense', $4, 'Ramen', 'meals', 120000, 0, 120000, 'JPY', FALSE, 'personal', 'pending', '[]')`, [randomUUID(), org.dataId, claimId, today]);

    // Reads are right before anything is converted, and mixing is refused.
    const { getCampaignRow, toCampaignDTO, createCampaign, CampaignInputSchema } = await import("@/lib/fundraising/campaigns");
    expect(toCampaignDTO((await getCampaignRow(org.dataId, camp))!)).toMatchObject({ goal_minor: 100_000, suggested_amounts: [2500], min_amount_minor: 100 });
    const { getDonation } = await import("@/lib/fundraising/store");
    expect((await getDonation(org.dataId, staffGift))?.total_minor).toBe(5000);
    expect((await getDonation(org.dataId, webGift))?.total_minor).toBe(3000);
    const { getPosting } = await import("@/lib/recruiting/postings");
    expect((await getPosting(org.dataId, offerPosting))?.salary_min_minor).toBe(4_000_000);
    const donations = await import("@/app/api/fundraising/donations/route");
    const blocked = await api<{ error: string }>(donations.POST, "/api/fundraising/donations", { json: { contact_id: contact, campaign_id: camp, amount_minor: 1000, currency: "JPY", method: "cash" } });
    expect([blocked.status, blocked.body.error]).toEqual([409, "amounts_need_conversion"]);

    const r = await import("@/app/api/admin/amount-scale/route");
    setScope(org, { role: "admin", userId: boss });
    await api(r.POST, "/api/admin/amount-scale", { json: {}, expect: 403 });
    setScope(org);
    type Plan = { plan: { convert: number; tables: Array<{ table: string; convert: number; mark: number; rounded: number }> } };
    const dry = (await api<Plan>(r.GET, "/api/admin/amount-scale", { expect: 200 })).body.plan;
    const t = (name: string) => dry.tables.find((x) => x.table === name);
    expect(t("fund_donations")).toMatchObject({ convert: 1, mark: 1 });
    expect(t("fund_campaigns")).toMatchObject({ convert: 1 });
    expect(t("job_postings")).toMatchObject({ convert: 1 });
    expect(t("expense_claims")?.convert).toBe(1);
    expect((await sqlOne<{ goal_minor: string }>(`SELECT goal_minor FROM fund_campaigns WHERE id = $1`, [camp]))?.goal_minor).toBe("10000000"); // dry run wrote nothing

    // Several people press the button at once, in small steps.
    const run = async () => {
      for (let i = 0; i < 50; i++) {
        const s = await api<{ result: { done: boolean } }>(r.POST, "/api/admin/amount-scale", { json: { limit: 2 } });
        if (s.status === 429) break;
        expect(s.status).toBe(200);
        if (s.body.result.done) return;
      }
    };
    await Promise.all([run(), run(), run()]);
    const { convertLegacyScale } = await import("@/lib/money/legacy-scale");
    for (let i = 0; i < 20 && !(await convertLegacyScale(org.dataId, { limit: 1000 })).done; i++);
    expect((await sqlOne<{ a: string }>(`SELECT total_minor AS a FROM fund_donations WHERE id = $1`, [staffGift]))?.a).toBe("5000");
    expect((await sqlOne<{ a: string }>(`SELECT total_minor AS a FROM fund_donations WHERE id = $1`, [webGift]))?.a).toBe("3000");
    expect((await sqlOne<{ a: string }>(`SELECT goal_minor AS a FROM fund_campaigns WHERE id = $1`, [camp]))?.a).toBe("100000");
    expect((await sqlOne<{ a: string; s: number }>(`SELECT salary_min_minor AS a, amount_scale AS s FROM job_postings WHERE id = $1`, [offerPosting]))).toMatchObject({ a: "4000000", s: 0 });
    expect((await sqlOne<{ a: string }>(`SELECT total_minor AS a FROM expense_claims WHERE id = $1`, [claimId]))?.a).toBe("1200");
    expect((await sqlOne<{ a: string }>(`SELECT amount_minor AS a FROM expense_claim_items WHERE claim_id = $1`, [claimId]))?.a).toBe("1200");
    expect(toCampaignDTO((await getCampaignRow(org.dataId, camp))!).goal_minor).toBe(100_000);
    const again = (await api<Plan>(r.GET, "/api/admin/amount-scale", { expect: 200 }).catch(() => null))?.body.plan;
    if (again) expect(again.convert).toBe(0);

    // New rows are stored as typed and never converted again.
    const made = await createCampaign(org.dataId, CampaignInputSchema.parse({ title: "Bell", goal_minor: 50_000, currency: "JPY" }), null);
    expect((await sqlOne<{ s: number }>(`SELECT amount_scale AS s FROM fund_campaigns WHERE id = $1`, [made.id]))?.s).toBe(0);
    const ok = await api<{ donation: { total_minor: number } }>(donations.POST, "/api/fundraising/donations", { json: { contact_id: contact, campaign_id: camp, amount_minor: 1000, currency: "JPY", method: "cash" } });
    expect(ok.status).toBe(201);
    await convertLegacyScale(org.dataId, { limit: 1000 });
    expect((await sqlOne<{ a: string }>(`SELECT SUM(total_minor) AS a FROM fund_donations WHERE campaign_id = $1`, [camp]))?.a).toBe("9000");
  });

  it("opening an old claim converts it once, and racing readers do not convert it twice", async () => {
    const id = randomUUID();
    await sql(`INSERT INTO expense_claims (id, user_id, staff_id, title, status, currency, total_minor, approved_minor, reimbursable_minor, tax_minor, item_count, flag_count, approval_level, source) VALUES ($1, $2, $3, 'Osaka', 'draft', 'JPY', 500000, 500000, 500000, 0, 1, 0, 0, 'app')`, [id, org.dataId, claimantStaff]);
    await sql(`INSERT INTO expense_claim_items (id, user_id, claim_id, kind, spent_on, merchant, category, amount_minor, tax_minor, original_amount_minor, original_currency, billable, paid_by, status, violations) VALUES ($1, $2, $3, 'expense', $4, 'Hotel', 'lodging', 500000, 0, 500000, 'JPY', FALSE, 'personal', 'pending', '[]')`, [randomUUID(), org.dataId, id, today]);
    const { getClaim, refreshClaim } = await import("@/lib/spend/store");
    const seen = await Promise.all(Array.from({ length: 6 }, () => getClaim(org.dataId, id)));
    expect(seen.map((c) => c?.total_minor)).toEqual(Array(6).fill(5000));
    expect((await refreshClaim(org.dataId, id)).claim.total_minor).toBe(5000);
  });
});
