/**
 * Correctness review of phase 14: one long mixed run over every new money movement, after which the books balance and
 * tie out, plus the date rules, races and gaps that were fixed on the way.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const day = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const hour = (n: number): string => new Date(Date.now() + n * 3_600_000).toISOString();

describeDb("phase 14 correctness", () => {
  let org: TestOrg;
  let contact: string;
  const D = () => org.dataId;

  async function sweep(): Promise<void> {
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await sql(`UPDATE ledger_settings SET last_sweep_at = NOW() - INTERVAL '2 days', start_date = '2000-01-01' WHERE user_id = $1`, [D()]);
    expect((await sweepOrg(D())).errors).toBe(0);
  }
  async function bal(key: string): Promise<number> {
    const r = await sqlOne<{ b: string | null }>(
      `SELECT SUM(l.base_debit_minor - l.base_credit_minor) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id WHERE l.user_id = $1 AND a.system_key = $2 AND e.status IN ('posted', 'reversed')`,
      [D(), key]
    );
    return Number(r?.b ?? 0);
  }
  /** Post everything twice: nothing may change the second time, every entry balances, and the books tie out. */
  async function booksAgree(): Promise<void> {
    await sweep();
    const count = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1`, [D()]))?.n);
    const n = await count();
    await sweep();
    expect(await count()).toBe(n);
    const off = await sql(`SELECT e.source_kind, e.source_id FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id WHERE e.user_id = $1 GROUP BY e.id, e.source_kind, e.source_id HAVING SUM(l.debit_minor) <> SUM(l.credit_minor) OR SUM(l.base_debit_minor) <> SUM(l.base_credit_minor)`, [D()]);
    expect(off).toEqual([]);
    const { getBalanceSheet, getTieOut, getTrialBalance } = await import("@/lib/ledger/reports");
    expect((await getTrialBalance(D(), "2099-12-31")).balanced).toBe(true);
    expect((await getBalanceSheet(D(), "2099-12-31")).balanced).toBe(true);
    expect((await getTieOut(D(), { from: "2000-01-01", to: "2099-12-31" })).rows.filter((r) => !r.ok)).toEqual([]);
  }
  async function invoice(minor: number, taxBp = 0): Promise<string> {
    const { createInvoice } = await import("@/lib/money/invoices");
    const inv = await createInvoice(D(), { contact_id: contact, currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: minor, tax_rate_bp: taxBp }] });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    return inv.id;
  }
  async function pay(invoiceId: string, minor: number, provider = "bank"): Promise<void> {
    const { recordPayment } = await import("@/lib/money/invoices");
    await recordPayment({ invoiceId, provider, providerRef: randomUUID(), amountMinor: minor, currency: "USD" });
  }
  const inv = (id: string) => sqlOne<{ status: string; paid_minor: string; total_minor: string; due_at: Date | null }>(`SELECT status, paid_minor, total_minor, due_at FROM invoices WHERE id = $1`, [id]);

  beforeAll(async () => {
    org = await createTestOrg("review14");
    setScope(org);
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(D(), { enabled: true, start_date: "2000-01-01", base_currency: "USD" } as Parameters<typeof setBookkeeping>[1]);
    contact = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Mia Mixed', $3, '[]', 'customer')`, [contact, D(), `mia-${Date.now()}@example.test`]);
  });
  afterAll(async () => {
    await cleanupDataIds([D()]);
  });

  it("sale to commission: a form answer becomes a deal, a quote, an invoice and a commission that is clawed back by a refund", async () => {
    const { createDeal, createQuoteFromDeal, onQuoteAccepted, getDeal } = await import("@/lib/sales/deals");
    const rep = org.userId;
    const deal = await createDeal(D(), { title: "Kitchen", contact_id: contact, value_minor: 1_000_00, currency: "USD", owner_user_id: rep }, { actorId: rep, source: "form", sourceId: randomUUID() });
    const q = await createQuoteFromDeal(D(), deal.id, { items: [{ description: "Kitchen", qty: 1, unit_minor: 1_000_00, tax_rate_bp: 1000 }] });
    await sql(`UPDATE quotes SET status = 'accepted', accepted_at = NOW() WHERE id = $1`, [q.quote_id]);
    await Promise.all([onQuoteAccepted(D(), q.quote_id), onQuoteAccepted(D(), q.quote_id)]);
    expect(await getDeal(D(), deal.id)).toMatchObject({ status: "won", value_minor: 1_000_00 });
    const { createInvoice } = await import("@/lib/money/invoices");
    const i = await createInvoice(D(), { contact_id: contact, quote_id: q.quote_id, currency: "USD", items: [{ description: "Kitchen", qty: 1, unit_minor: 1_000_00, tax_rate_bp: 1000 }] } as Parameters<typeof createInvoice>[1]);
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [i.id]);
    await pay(i.id, 1_100_00);
    const { createPlan, assignPlan, accrueOrg, openStatementDetail, approveStatement, markStatementPaid } = await import("@/lib/sales/commissions");
    const plan = await createPlan(D(), { name: "Ten", kind: "percent", basis: "net", rate_bp: 1000, tiers: [], tier_period: "month", currency: null });
    await assignPlan(D(), plan.id, { member_user_id: rep, starts_on: "2020-01-01", ends_on: null });
    await Promise.all([accrueOrg(D()), accrueOrg(D())]);
    const period = new Date().toISOString().slice(0, 7);
    const open = await openStatementDetail(D(), { member: rep, period, currency: "USD" });
    expect(open.total_minor).toBe(100_00);
    const st = await approveStatement(D(), { member_user_id: rep, period_key: period, currency: "USD", expected_total_minor: 100_00 }, { userId: rep, isOwner: true });
    await markStatementPaid(D(), st.id as string, { payment_ref: "x" }, { userId: rep });
    await booksAgree();
    expect(await bal("payroll_payable")).toBe(0);
    const p = await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [i.id]);
    const { refundPayment } = await import("@/lib/money/credit-notes");
    await refundPayment(D(), i.id, { paymentId: p!.id, amount_minor: 550_00 });
    await sql(`UPDATE invoice_payments SET refunded_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [p!.id]);
    await Promise.all([accrueOrg(D()), accrueOrg(D())]);
    expect((await openStatementDetail(D(), { member: rep, period, currency: "USD" })).total_minor).toBe(-50_00);
    await booksAgree();
  });

  it("customer deposits: kept, applied, refunded, returned by the bank; instalments; an overpayment kept as a deposit", async () => {
    const { requestDeposit, recordManualDeposit, applyDepositTo, refundDeposit, forfeitDeposit, depositRefundReturned, getDeposit } = await import("@/lib/payment-plans/deposits");
    const start = await bal("customer_deposits");
    const take = async (minor: number): Promise<string> => {
      const { deposit } = await requestDeposit(D(), { dedupeKey: randomUUID(), sourceKind: "manual", contactId: contact, label: "Booking", terms: { amount_minor: minor, currency: "USD", refundable: true, cutoff_hours: 24, hold_minutes: 30 } as Parameters<typeof requestDeposit>[1]["terms"], notify: false });
      await recordManualDeposit(D(), deposit.id, "bank");
      return deposit.id;
    };
    const [a, b] = [await take(300_00), await take(80_00)];
    await booksAgree();
    expect(await bal("customer_deposits")).toBe(start - 380_00);
    const i = await invoice(200_00);
    await applyDepositTo(D(), a, i);
    expect(await inv(i)).toMatchObject({ status: "paid" });
    await refundDeposit(D(), a);
    await forfeitDeposit(D(), b);
    await booksAgree();
    expect(await bal("customer_deposits")).toBe(start);
    // The bank sends a refund back: the money is held again, once.
    await Promise.all([1, 2, 3].map(() => depositRefundReturned(D(), a, "refund-1", 100_00)));
    expect(await getDeposit(D(), a)).toMatchObject({ status: "held", refunded_minor: 0 });
    await booksAgree();
    expect(await bal("customer_deposits")).toBe(start - 100_00);

    const { createPlan, reconcilePlan, getPlan, runDuePlans } = await import("@/lib/payment-plans/plans");
    const pi = await invoice(301_00);
    const plan = (await createPlan(D(), { invoice_id: pi, count: 3, interval: "month", notify: false }, null)).plan;
    expect(plan.instalments.map((x) => x.amount_minor)).toEqual([100_34, 100_33, 100_33]);
    await sql(`UPDATE payment_plans SET status = 'active', next_action_at = NOW() WHERE id = $1`, [plan.id]);
    await pay(pi, 100_34);
    await reconcilePlan(D(), pi);
    expect((await getPlan(D(), plan.id))?.instalments.map((x) => x.status)).toEqual(["paid", "scheduled", "scheduled"]);
    // All collected and then refunded, while past due: the sweep must let go of the plan.
    await sql(`UPDATE payment_plan_instalments SET status = 'paid' WHERE plan_id = $1`, [plan.id]);
    await sql(`UPDATE payment_plans SET status = 'past_due', base_paid_minor = base_paid_minor + 100_34, next_action_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [plan.id]);
    await runDuePlans(500);
    expect((await sqlOne<{ n: Date | null }>(`SELECT next_action_at AS n FROM payment_plans WHERE id = $1`, [plan.id]))?.n).toBeNull();

    const o = await invoice(50_00);
    await pay(o, 50_00, "simulated");
    const { insertPaymentRow, recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    await insertPaymentRow({ invoiceId: o, provider: "simulated", providerRef: randomUUID(), amountMinor: 50_00, currency: "USD", status: "succeeded", accountId: null });
    await recomputeInvoiceStatus(o);
    const { checkOverpayment, listHolds, resolveHold } = await import("@/lib/payments/holds");
    await Promise.all([checkOverpayment(D(), o), checkOverpayment(D(), o)]);
    const hold = (await listHolds(D())).filter((h) => h.invoice_id === o);
    expect(hold.map((h) => h.amount_minor)).toEqual([50_00]);
    const res = await Promise.allSettled([resolveHold(D(), hold[0].id, "credit", "u"), resolveHold(D(), hold[0].id, "credit", "u")]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await booksAgree();
    expect(await bal("customer_deposits")).toBe(start - 150_00);
  });

  it("till cash, tips, returns and a count that is short", async () => {
    const { createRegister } = await import("@/lib/pos/registers");
    const { openSession, addCashMovement, closeSession } = await import("@/lib/pos/sessions");
    const { completeSale, refundSale } = await import("@/lib/pos/sales");
    const reg = await createRegister(D(), { name: "Till", currency: "USD", settings: { oversell: "block", void_approval_minor: 1_000_000 } } as Parameters<typeof createRegister>[1]);
    const s = await openSession(D(), { register_id: reg.id, opening_float_minor: 100_00 }, D());
    const actor = { userId: D(), role: "owner" };
    const line = { name: "Soup", unit_minor: 1000, tax_rate_bp: 1000, qty: 2 };
    const a = await completeSale(D(), actor, { register_id: reg.id, client_uuid: randomUUID(), lines: [line], tip_minor: 300, tenders: [{ method: "cash", amount_minor: 3000 }] });
    await refundSale(D(), actor, a.sale.id, { lines: [{ line: 0, qty: 1 }] });
    await addCashMovement(D(), s.id, { kind: "drop", amount_minor: 50_00 }, D());
    await addCashMovement(D(), s.id, { kind: "pay_out", amount_minor: 5_00, reason: "Milk" }, D());
    await closeSession(D(), s.id, { counted_cash_minor: 59_00 }, D());
    await booksAgree();
    // 100 + 25 sale and tip - 11 returned - 50 dropped - 5 paid out = 59.
    expect(await bal("cash_drawer")).toBe(59_00);
  });

  it("rent: proration, late fee, deposits held, a repair billed to the tenant, notice in the middle of a billed month, owner statement and payout", async () => {
    const { createProperty, createUnit, createOwner, setOwnership } = await import("@/lib/property/store");
    const { createLease, runLeaseAction } = await import("@/lib/property/leasing");
    const { listCharges, recordRentPayment, creditRentAfterEnd, applyLateFees, tenantStatement } = await import("@/lib/property/rent");
    const prop = await createProperty(D(), { name: "Oak", currency: "USD", timezone: "UTC", mgmt_fee_bp: 1000 } as Parameters<typeof createProperty>[1], D());
    const unit = await createUnit(D(), { property_id: prop.id, name: "Flat 1", kind: "apartment", rent_minor: 900_00, deposit_minor: 500_00, currency: "USD" } as Parameters<typeof createUnit>[1]);
    const owner = await createOwner(D(), { name: "Olive Owner" } as Parameters<typeof createOwner>[1]);
    await setOwnership(D(), prop.id, { owners: [{ owner_id: owner.id, share_bp: 10_000 }] });
    const lease = await createLease(D(), { unit_id: unit.id, contact_id: contact, start_date: day(-40), frequency: "weekly", notice_days: 3, late_fee_kind: "percent", late_fee_bp: 0, auto_send: false } as Parameters<typeof createLease>[1], D());
    await runLeaseAction(D(), lease.id, { action: "mark_signed", note: "Signed on paper" }, D());
    const { runRent } = await import("@/lib/property/rent");
    await Promise.all([runRent(), runRent()]);
    const rent = () => listCharges(D(), { leaseId: lease.id }).then((c) => c.filter((x) => x.kind === "rent").sort((x, y) => (x.due_date < y.due_date ? -1 : 1)));
    let charges = await rent();
    // Weeks from day -40: -40, -33, -26, -19, -12, -5, +2 (the next one starts on day 9, outside the week ahead).
    expect(charges.map((c) => c.due_date)).toEqual([-40, -33, -26, -19, -12, -5, 2].map(day));
    // A percentage rule of nothing must not sit at the head of the queue.
    await applyLateFees();
    const head = await sql(`SELECT id FROM prop_charges WHERE user_id = $1 AND kind = 'late_fee'`, [D()]);
    expect(head).toHaveLength(0);
    await sql(`UPDATE prop_leases SET late_fee_kind = 'fixed', late_fee_minor = 2500 WHERE id = $1`, [lease.id]);
    await Promise.all([applyLateFees(), applyLateFees()]);
    const fees = await sql<{ n: string }>(`SELECT COUNT(*) AS n FROM prop_charges WHERE user_id = $1 AND kind = 'late_fee'`, [D()]);
    // Five days of grace: the week that fell due five days ago is not late yet.
    expect(Number(fees[0].n)).toBe(5);
    for (const c of charges) await recordRentPayment(D(), { charge_id: c.id, amount_minor: c.amount_minor, method: "bank", reference: `R-${c.due_date}` } as Parameters<typeof recordRentPayment>[1]);

    const { depositFor, releaseDeposit, resumeDepositReleases } = await import("@/lib/property/deposits");
    const dep = (await depositFor(D(), "lease", lease.id))!;
    await pay(dep.invoice_id as string, 500_00);
    await booksAgree();
    expect(await bal("deposits_held")).toBe(-500_00);
    const late = (await listCharges(D(), { leaseId: lease.id })).find((c) => c.kind === "late_fee")!;
    await releaseDeposit(D(), dep.id, { kind: "deduct", invoice_id: late.invoice_id as string, amount_minor: 25_00, note: "late fee" }, D());
    // A release that died after its claim is finished from what really happened, once.
    const entry = randomUUID();
    await sql(`UPDATE prop_deposits SET released_minor = released_minor + 10000 WHERE id = $1`, [dep.id]);
    await sql(`INSERT INTO prop_deposit_entries (id, user_id, deposit_id, kind, status, amount_minor, currency, method, note, created_by, updated_at) VALUES ($1,$2,$3,'refund','pending',10000,'USD','provider','x',$2, NOW() - INTERVAL '1 hour')`, [entry, D(), dep.id]);
    await Promise.all([resumeDepositReleases(), resumeDepositReleases()]);
    expect(await sqlOne(`SELECT status FROM prop_deposit_entries WHERE id = $1`, [entry])).toEqual({ status: "failed" });
    expect((await depositFor(D(), "lease", lease.id))?.held_minor).toBe(475_00);
    await releaseDeposit(D(), dep.id, { kind: "refund", method: "bank", amount_minor: 75_00, note: "part" }, D());
    await booksAgree();
    expect(await bal("deposits_held")).toBe(-400_00);

    // Notice: the last day is day 4, in the week that started on day 2 and is already paid.
    await runLeaseAction(D(), lease.id, { action: "give_notice", by: "tenant", given_on: day(0), end_date: day(4) } as Parameters<typeof runLeaseAction>[2], D());
    charges = await rent();
    const lastWeek = charges.find((c) => c.due_date === day(2))!;
    // 3 of 7 days are owed; 4 of 7 come back as a credit note.
    const owed = Math.floor((900_00 * 3) / 7 + 0.5);
    expect(lastWeek.credited_minor).toBe(900_00 - owed);
    const notes = await sql<{ total_minor: string }>(`SELECT total_minor FROM credit_notes WHERE user_id = $1 AND invoice_id = $2`, [D(), lastWeek.invoice_id]);
    expect(notes.map((n) => Number(n.total_minor))).toEqual([900_00 - owed]);
    await Promise.all([creditRentAfterEnd(D(), lease.id), creditRentAfterEnd(D(), lease.id)]);
    expect((await sql(`SELECT id FROM credit_notes WHERE user_id = $1 AND invoice_id = $2`, [D(), lastWeek.invoice_id]))).toHaveLength(1);
    const st = await tenantStatement(D(), lease.id);
    expect(st.lines.filter((l) => l.kind === "credit").map((l) => l.credit_minor)).toEqual([900_00 - owed]);
    await booksAgree();

    // Owner months: a skipped month with money in it blocks the next one; a refund in two months is taken off once.
    const { finaliseStatements, recordPayout } = await import("@/lib/property/owners");
    const month = (n: number): string => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + n, 15)).toISOString();
    const rents = (await rent()).map((c) => c.invoice_id as string);
    await sql(`UPDATE invoice_payments SET created_at = $2 WHERE invoice_id = ANY($1::text[])`, [rents, month(-3)]);
    await sql(`UPDATE invoice_payments SET refunded_minor = 10000, refunded_at = $2 WHERE invoice_id = $1`, [rents[0], month(-3)]);
    const one = await finaliseStatements(D(), prop.id, month(-3).slice(0, 7), D());
    expect(one[0].collected_minor).toBe(7 * 900_00 - 100_00);
    await sql(`UPDATE invoice_payments SET refunded_minor = 15000, refunded_at = $2 WHERE invoice_id = $1`, [rents[0], month(-2)]);
    await expect(finaliseStatements(D(), prop.id, month(-1).slice(0, 7), D())).rejects.toMatchObject({ code: "earlier_month_open" });
    const two = await finaliseStatements(D(), prop.id, month(-2).slice(0, 7), D());
    expect(two[0].collected_minor).toBe(-50_00);
    expect(two[0].opening_minor).toBe(one[0].net_minor);
    await recordPayout(D(), two[0].id, { method: "bank", paid_on: day(0) }, D());
    await sql(`UPDATE invoice_payments SET refunded_minor = 0, refunded_at = NULL WHERE invoice_id = $1`, [rents[0]]);
    await booksAgree();
    expect(await bal("owner_payable")).toBe(0);
  });

  it("notice before anyone paid: the invoice is voided and billed again for the days that are owed", async () => {
    const { createUnit, listProperties } = await import("@/lib/property/store");
    const { createLease, runLeaseAction } = await import("@/lib/property/leasing");
    const { listCharges, runRent } = await import("@/lib/property/rent");
    const prop = (await listProperties(D()))[0];
    const unit = await createUnit(D(), { property_id: prop.id, name: "Flat 2", kind: "apartment", rent_minor: 700_00, currency: "USD" } as Parameters<typeof createUnit>[1]);
    const lease = await createLease(D(), { unit_id: unit.id, contact_id: contact, start_date: day(0), frequency: "weekly", notice_days: 0, auto_send: false } as Parameters<typeof createLease>[1], D());
    await runLeaseAction(D(), lease.id, { action: "mark_signed", note: "Signed on paper" }, D());
    await runRent();
    const before = (await listCharges(D(), { leaseId: lease.id })).sort((a, b) => (a.due_date < b.due_date ? -1 : 1));
    expect(before.map((c) => c.amount_minor)).toEqual([700_00, 700_00]);
    await runLeaseAction(D(), lease.id, { action: "give_notice", by: "tenant", given_on: day(0), end_date: day(1) } as Parameters<typeof runLeaseAction>[2], D());
    const after = (await listCharges(D(), { leaseId: lease.id })).sort((a, b) => (a.due_date < b.due_date ? -1 : 1));
    expect(after.map((c) => [c.status, c.outstanding_minor])).toEqual([["invoiced", 200_00], ["void", 0]]);
    expect(after[0].invoice_id).not.toBe(before[0].invoice_id);
    expect(await inv(before[0].invoice_id as string)).toMatchObject({ status: "void" });
    await booksAgree();
  });

  it("hire: a paid booking that is cancelled gives the hire and the deposit back, in full or in part; a lost bill is made later", async () => {
    const { createHireItem, createHireBooking, runHireAction, resumeHires, getHireBooking, pricingStart } = await import("@/lib/property/hire");
    const { depositFor } = await import("@/lib/property/deposits");
    const item = await createHireItem(D(), { kind: "equipment", name: "Mixer", qty: 4, currency: "USD", daily_minor: 100_00, deposit_minor: 50_00, tax_bp: 1000, late_hourly_minor: 10_00 } as Parameters<typeof createHireItem>[1]);
    const book = (qty = 1) => createHireBooking(D(), { item_id: item.id, contact_id: contact, qty, customer_name: "Mia", customer_email: "mia@example.test", starts_at: hour(24), ends_at: hour(48) } as Parameters<typeof createHireBooking>[1], D());
    const a = await book();
    await pay(a.invoice_id as string, 110_00, "simulated");
    await pay((await depositFor(D(), "hire", a.id))!.invoice_id as string, 50_00, "simulated");
    const tries = await Promise.allSettled([1, 2].map(() => runHireAction(D(), a.id, { action: "cancel" }, D())));
    expect(tries.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    expect(await getHireBooking(D(), a.id)).toMatchObject({ status: "cancelled", refund_status: "refunded", refund_minor: 110_00 });
    expect(await inv(a.invoice_id as string)).toMatchObject({ status: "void", paid_minor: "0" });
    expect((await depositFor(D(), "hire", a.id))?.held_minor).toBe(0);
    await booksAgree();

    const b = await book();
    await pay(b.invoice_id as string, 110_00, "simulated");
    await runHireAction(D(), b.id, { action: "cancel", refund_minor: 60_00 }, D());
    // 50 kept and 60 credited cover the 110: settled, nothing chased.
    expect(await inv(b.invoice_id as string)).toMatchObject({ status: "paid", paid_minor: "5000", due_at: null });
    // What is not kept was never earned.
    expect((await sql<{ t: string }>(`SELECT total_minor AS t FROM credit_notes WHERE user_id = $1 AND invoice_id = $2`, [D(), b.invoice_id])).map((x) => Number(x.t))).toEqual([60_00]);
    await booksAgree();

    // Died between the claim and the refund: the sweep finishes it, once.
    const c = await book(2);
    expect(c.total_minor).toBe(200_00);
    await pay(c.invoice_id as string, 220_00, "simulated");
    await sql(`UPDATE hire_bookings SET status = 'cancelled', refund_status = 'refunding', kept_minor = 0, updated_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [c.id]);
    await Promise.all([resumeHires(), resumeHires()]);
    expect(await inv(c.invoice_id as string)).toMatchObject({ status: "void", paid_minor: "0" });
    // The worker that lost the claim issued no credit note (it used to when its refund came back 0).
    expect(await sql(`SELECT id FROM credit_notes WHERE user_id = $1 AND invoice_id = $2`, [D(), c.invoice_id])).toHaveLength(0);

    // Back three hours late: every unit is late, and a bill that was never written is written later.
    const d = await book(2);
    await runHireAction(D(), d.id, { action: "check_out", condition: {}, skip_deposit: true }, D());
    await sql(`UPDATE hire_bookings SET starts_at = NOW() - INTERVAL '27 hours', ends_at = NOW() - INTERVAL '3 hours' + INTERVAL '1 minute' WHERE id = $1`, [d.id]);
    const back = await runHireAction(D(), d.id, { action: "check_in", condition: {}, damage_minor: 20_00 }, D());
    expect(back.booking).toMatchObject({ extra_minor: 2 * 3 * 10_00, damage_minor: 20_00 });
    await sql(`UPDATE hire_bookings SET final_invoice_id = NULL, updated_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [d.id]);
    await Promise.all([resumeHires(), resumeHires()]);
    expect((await getHireBooking(D(), d.id))?.final_invoice_id).toBe(back.booking.final_invoice_id);
    await booksAgree();

    // Over the night the clocks change, "same time tomorrow" is one day.
    expect(pricingStart(new Date("2026-10-31T13:00:00Z"), new Date("2026-11-01T14:00:00Z"), "America/New_York").toISOString()).toBe("2026-10-31T14:00:00.000Z");
    expect(pricingStart(new Date("2026-03-07T14:00:00Z"), new Date("2026-03-08T13:00:00Z"), "America/New_York").toISOString()).toBe("2026-03-07T13:00:00.000Z");
  });

  it("a refund that is still waiting for the provider is not in the books, and posts once when it is answered", async () => {
    const i = await invoice(90_00);
    await pay(i, 90_00, "simulated");
    const p = await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [i]);
    await booksAgree();
    const before = await bal("clearing");
    const rid = randomUUID();
    await sql(`INSERT INTO payment_refunds (id, user_id, refund_key, provider, source_kind, source_id, invoice_id, provider_ref, amount_minor, currency, origin, status, attempts, claimed_at) VALUES ($1,$2,$1,'simulated','invoice',$3,$4,'x',4000,'USD','app','open',1,NOW())`, [rid, D(), p!.id, i]);
    // The open row first, then the amount on the payment: the order the sender uses, and the one the books read.
    await sql(`UPDATE invoice_payments SET refunded_minor = 4000, refunded_at = NOW() WHERE id = $1`, [p!.id]);
    await sweep();
    expect(await bal("clearing")).toBe(before);
    await sql(`UPDATE payment_refunds SET status = 'succeeded', claimed_at = NULL WHERE id = $1`, [rid]);
    const { recomputeInvoiceStatus } = await import("@/lib/money/invoices");
    await recomputeInvoiceStatus(i);
    await booksAgree();
    expect(await bal("clearing")).toBe(before - 4000);
  });

  it("tax on purchases: an expense's amount does not include its tax", async () => {
    const { createExpense } = await import("@/lib/finance/expenses");
    await createExpense(D(), { category: "software", vendor: "V", description: "Tool", amount_minor: 100_00, tax_minor: 20_00, currency: "GBP", spent_at: "2026-02-10T00:00:00.000Z", ref_kind: null, ref_id: null, billable: false } as unknown as Parameters<typeof createExpense>[1], D());
    const { loadReport } = await import("@/lib/tax-compliance/reports-data");
    const r = await loadReport(D(), "uk_vat", "2026-02-01", "2026-02-28");
    const text = JSON.stringify(r);
    expect(text).toContain("10000");
    expect(text).not.toContain("8000");
    await sql(`DELETE FROM expenses WHERE user_id = $1 AND currency = 'GBP'`, [D()]);
  });

  it("one bank line per entry when two are matched at once; a feed and a file never bring the same line in twice", async () => {
    const i = await invoice(77_00);
    await pay(i, 77_00);
    await sweep();
    const entry = await sqlOne<{ id: string }>(`SELECT e.id FROM journal_entries e WHERE e.user_id = $1 AND e.source_kind = 'payment' AND e.source_id IN (SELECT id FROM invoice_payments WHERE invoice_id = $2)`, [D(), i]);
    const bank = await sqlOne<{ id: string }>(`SELECT id FROM ledger_accounts WHERE user_id = $1 AND system_key = 'bank'`, [D()]);
    const { importStatement, matchLine } = await import("@/lib/ledger/reconcile");
    const d = day(0);
    const first = await importStatement(D(), { account_id: bank!.id, csv: `Date,Description,Amount\n${d},Wire,77.00\n${d},Wire,77.00\n`, filename: "a.csv" } as Parameters<typeof importStatement>[1]);
    expect(first.inserted).toBe(2);
    const lines = await sql<{ id: string }>(`SELECT id FROM bank_lines WHERE user_id = $1 AND statement_id = $2`, [D(), first.statement!.id]);
    const res = await Promise.allSettled(lines.map((l) => matchLine(D(), l.id, entry!.id)));
    expect(res.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await sql(`SELECT id FROM bank_lines WHERE user_id = $1 AND matched_entry_id = $2`, [D(), entry!.id])).toHaveLength(1);

    const { registerBankFeedProvider, connectBank, configureFeedAccount, syncFeedAccount } = await import("@/lib/bankfeeds/feeds");
    let txs = [{ external_id: "a", posted_at: d, description: "Wire", amount_minor: 77_00, reference: null }, { external_id: "b", posted_at: d, description: "WIRE ", amount_minor: 77_00, reference: null }, { external_id: "c", posted_at: d, description: "Fee", amount_minor: -5_00, reference: null }];
    registerBankFeedProvider({
      id: "r14bank", label: "Test bank", simulated: false, configured: () => true, institutions: async () => [{ id: "i1", name: "Bank", country: "US" }],
      connect: async () => ({ access_token: "tok-secret-r14", institution_name: "Bank", accounts: [{ external_id: "x1", name: "Checking", mask: "1234", currency: "USD" }] }),
      transactions: async () => ({ transactions: txs, removed: [], cursor: "c", has_more: false, balance_minor: 0 }), revoke: async () => undefined,
    } as Parameters<typeof registerBankFeedProvider>[0]);
    const prev = process.env.BANK_FEED_PROVIDER;
    process.env.BANK_FEED_PROVIDER = "r14bank";
    process.env.CREDENTIAL_ENCRYPTION_KEY = process.env.CREDENTIAL_ENCRYPTION_KEY || Buffer.alloc(32, 7).toString("base64");
    try {
      const feed = await connectBank(D(), { institution_id: "i1" }, D());
      await configureFeedAccount(D(), feed.accounts[0].id, { account_id: bank!.id, start_date: d });
      expect(await syncFeedAccount(D(), feed.accounts[0].id)).toMatchObject({ inserted: 1, duplicates: 2 });
      // A third payment of the same amount is a new line: both file lines already stand for another one.
      txs = [...txs, { external_id: "e", posted_at: d, description: "Wire", amount_minor: 77_00, reference: null }];
      expect(await syncFeedAccount(D(), feed.accounts[0].id)).toMatchObject({ inserted: 1, duplicates: 3 });
      // The bank's file afterwards: the fee and the third payment are already here.
      const again = await importStatement(D(), { account_id: bank!.id, csv: `Date,Description,Amount\n${d},Wire,77.00\n${d},Wire,77.00\n${d},Wire,77.00\n${d},Fee,-5.00\n${d},Interest,1.00\n`, filename: "b.csv" } as Parameters<typeof importStatement>[1]);
      expect(again.inserted).toBe(1);
    } finally {
      if (prev === undefined) delete process.env.BANK_FEED_PROVIDER;
      else process.env.BANK_FEED_PROVIDER = prev;
    }
    await booksAgree();
  });

  it("the whole year's books can be rebuilt without changing anything", async () => {
    const { backfillLedger } = await import("@/lib/ledger/posting");
    const n = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1`, [D()]))?.n);
    const before = await n();
    let cursor: string | null = null;
    for (let i = 0; i < 50; i++) {
      const r = await backfillLedger(D(), { from: "2000-01-01", cursor, limit: 500 });
      expect(r.errors).toBe(0);
      cursor = r.cursor;
      if (r.done) break;
    }
    expect(await n()).toBe(before);
    await booksAgree();
  });
});
