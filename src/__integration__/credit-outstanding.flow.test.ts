/**
 * Credit notes lower what is owed, everywhere money is asked for or shown as owed:
 *   unpaid, part paid and fully paid invoices; several notes; a note larger than what is left; drafts; void; another
 *   currency; refunds afterwards (with and without the note); pay links, saved card charges and plan payoffs, also while
 *   a note is written; reminders, overdue and late fees; the portal, the public page, PDFs, statements, reports, AR
 *   ageing, the cash forecast and commissions; and the books tie out with every credit counted once.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, eventsFor, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const day = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describeDb("credit notes and what is owed", () => {
  let org: TestOrg;
  let contact: string;
  const D = () => org.dataId;

  const money = () => import("@/lib/money/invoices");
  const notes = () => import("@/lib/money/credit-notes");
  async function invoice(minor: number, o: { dueDays?: number; currency?: string } = {}): Promise<string> {
    const { createInvoice } = await money();
    const inv = await createInvoice(D(), { contact_id: contact, currency: o.currency ?? "USD", items: [{ description: "Work", qty: 1, unit_minor: minor, tax_rate_bp: 0 }] });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW(), due_at = $2 WHERE id = $1`, [inv.id, new Date(Date.now() + (o.dueDays ?? 14) * 86_400_000).toISOString()]);
    return inv.id;
  }
  async function pay(invoiceId: string, minor: number, provider = "bank"): Promise<string> {
    const { recordPayment } = await money();
    const ref = randomUUID();
    await recordPayment({ invoiceId, provider, providerRef: ref, amountMinor: minor, currency: "USD" });
    return (await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider_ref = $2`, [invoiceId, ref]))!.id;
  }
  async function credit(invoiceId: string, minor: number, o: { issue?: boolean; currency?: string } = {}) {
    const { createCreditNote } = await notes();
    return createCreditNote(D(), { invoice_id: invoiceId, items: [{ description: "Goodwill", qty: 1, unit_minor: minor, tax_rate_bp: 0 }], issue: o.issue ?? true, ...(o.currency ? { currency: o.currency } : {}) });
  }
  async function get(id: string) {
    const { getInvoice } = await money();
    return (await getInvoice(D(), id))!;
  }
  const owed = async (id: string) => {
    const i = await get(id);
    return { status: i.status, paid: i.paid_minor, credited: i.credited_minor, outstanding: i.outstanding_minor, back: i.refund_due_minor };
  };
  async function booksAgree(): Promise<void> {
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await sql(`UPDATE ledger_settings SET last_sweep_at = NOW() - INTERVAL '2 days', start_date = '2000-01-01' WHERE user_id = $1`, [D()]);
    expect((await sweepOrg(D())).errors).toBe(0);
    const { getTieOut, getTrialBalance } = await import("@/lib/ledger/reports");
    expect((await getTrialBalance(D(), "2099-12-31")).balanced).toBe(true);
    const tie = await getTieOut(D(), { from: "2000-01-01", to: "2099-12-31" });
    expect(tie.rows.filter((r) => !r.ok)).toEqual([]);
  }
  /** Receivables on the books for this one invoice (issue, payments, refunds, its credit notes). */
  async function arFor(invoiceId: string): Promise<number> {
    const r = await sqlOne<{ s: string | null }>(
      `SELECT SUM(l.debit_minor - l.credit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
        WHERE l.user_id = $1 AND a.system_key = 'ar' AND e.status IN ('posted', 'reversed') AND (e.source_id = $2 OR e.source_id IN (SELECT id FROM invoice_payments WHERE invoice_id = $2) OR e.source_id IN (SELECT id FROM credit_notes WHERE invoice_id = $2))`,
      [D(), invoiceId]
    );
    return Number(r?.s ?? 0);
  }

  beforeAll(async () => {
    org = await createTestOrg("credits");
    setScope(org);
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(D(), { enabled: true, start_date: "2000-01-01", base_currency: "USD" } as Parameters<typeof setBookkeeping>[1]);
    contact = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle) VALUES ($1, $2, 'general', 'Cara Credit', $3, '+15550001111', '[]', 'customer')`, [contact, D(), `cara-${Date.now()}@example.test`]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await cleanupDataIds([D()]);
  });

  it("unpaid: a note lowers what the pay link, the portal, the public page, the PDF, the statement, reports and the forecast ask for; a draft does nothing", async () => {
    const id = await invoice(100_00);
    await credit(id, 10_00, { issue: false });
    expect(await owed(id)).toEqual({ status: "sent", paid: 0, credited: 0, outstanding: 100_00, back: 0 });
    await credit(id, 40_00);
    expect(await owed(id)).toEqual({ status: "sent", paid: 0, credited: 40_00, outstanding: 60_00, back: 0 });

    // Pay link: the page and the simulated checkout both take 60.
    const { createPayLink } = await money();
    const link = await createPayLink(D(), id);
    const payRoute = await import("@/app/api/p/pay/[token]/route");
    const { api } = await import("./setup");
    expect((await api<{ outstanding_minor: number }>(payRoute.GET, `/api/p/pay/${link.token}`, { params: { token: link.token }, expect: 200 })).body.outstanding_minor).toBe(60_00);

    // Portal, public page, PDF.
    const { getPortalData } = await import("@/lib/portal");
    const portal = await getPortalData(D(), contact);
    expect(portal?.invoices.find((i) => i.id === id)).toMatchObject({ outstandingMinor: 60_00, creditedMinor: 40_00, payable: true });
    const { toPublicInvoice } = await import("@/lib/money/public");
    expect(await toPublicInvoice(await get(id), D())).toMatchObject({ total_minor: 100_00, credited_minor: 40_00, outstanding_minor: 60_00 });
    const { buildInvoicePdf } = await import("@/lib/pdf/documents");
    const pdf = Buffer.from((await buildInvoicePdf(D(), await get(id))).bytes).toString("latin1");
    expect(pdf).toContain("Credited");
    expect(pdf).toContain("Balance due");

    // Statement, report, forecast.
    const { contactBalances } = await import("@/lib/money/statements");
    expect((await contactBalances(D(), contact)).find((b) => b.currency === "USD")?.closing_minor).toBe(60_00);
    const { runReport } = await import("@/lib/reports/query");
    const { ReportSpecSchema } = await import("@/lib/reports/spec");
    const number = (await get(id)).number;
    const rep = await runReport(D(), ReportSpecSchema.parse({ dataset: "invoices", columns: ["number", "credited_minor", "outstanding_minor"], filters: [{ field: "number", op: "eq", value: number }] }));
    expect(rep.rows).toEqual([expect.objectContaining({ number, credited_minor: 40_00, outstanding_minor: 60_00 })]);
    const { loadCashflowInputs } = await import("@/lib/optimize");
    const { cashflowForecast } = await import("@/lib/optimize/cashflow");
    const inputs = await loadCashflowInputs(D());
    expect(cashflowForecast({ ...inputs, invoices: inputs.invoices.filter((i) => i.id === id) }).summary.receivablesOpen).toBe(60_00);

    // Paid what is left by the link: settled, nothing held.
    await api(payRoute.POST, `/api/p/pay/${link.token}`, { json: { outcome: "success" }, params: { token: link.token }, expect: 200 });
    expect(await owed(id)).toEqual({ status: "paid", paid: 60_00, credited: 40_00, outstanding: 0, back: 0 });
    expect((await sql(`SELECT id FROM payment_holds WHERE invoice_id = $1`, [id]))).toHaveLength(0);
    await expect(createPayLink(D(), id)).rejects.toThrow(/already paid/);
    expect((await contactBalances(D(), contact)).find((b) => b.currency === "USD")?.closing_minor).toBe(0);
    await booksAgree();
    expect(await arFor(id)).toBe(0);
  });

  it("covered by payments and credits: settled, not overdue, not reminded, no late fee; a note alone settles without counting as money", async () => {
    const { markOverdue, sendReminders } = await import("@/lib/money/dunning");
    // Part paid, past due: the reminder asks for what is left after the credit.
    const part = await invoice(100_00, { dueDays: -3 });
    await pay(part, 30_00);
    await credit(part, 20_00);
    await markOverdue(1000);
    expect(await owed(part)).toMatchObject({ status: "overdue", outstanding: 50_00 });
    expect((await eventsFor(D(), "invoice.overdue", part)).map((e) => (JSON.parse(e.data ?? "{}") as { outstanding_minor: number }).outstanding_minor)).toEqual([50_00]);
    await sendReminders(500);
    expect((await eventsFor(D(), "invoice.reminder_sent", part)).map((e) => (JSON.parse(e.data ?? "{}") as { outstanding_minor: number }).outstanding_minor)).toEqual([50_00]);

    // The rest is credited: settled and never chased again.
    await credit(part, 50_00);
    expect(await owed(part)).toEqual({ status: "paid", paid: 30_00, credited: 70_00, outstanding: 0, back: 0 });
    await sql(`UPDATE invoices SET last_reminder_at = NOW() - INTERVAL '3 days' WHERE id = $1`, [part]);
    await sendReminders(500, new Date(Date.now() + 30 * 86_400_000));
    expect(await eventsFor(D(), "invoice.reminder_sent", part)).toHaveLength(1);

    // Credited in full, nothing paid: settled, but not paid: no paid event, no paid date, no money.
    const free = await invoice(80_00, { dueDays: -2 });
    await credit(free, 80_00);
    const f = await get(free);
    expect(f).toMatchObject({ status: "paid", paid_minor: 0, outstanding_minor: 0, paid_at: null });
    expect(await eventsFor(D(), "invoice.paid", free)).toHaveLength(0);
    const { shownStatus } = await import("@/lib/money/credits");
    expect(shownStatus(f)).toBe("credited");
    const { voidInvoice, createPayLink } = await money();
    await expect(createPayLink(D(), free)).rejects.toThrow(/already paid/);
    await expect(voidInvoice(D(), free)).rejects.toThrow(/paid invoice cannot be voided/);

    // A note written before credits counted (status never settled) is settled by the overdue run.
    const old = await invoice(50_00, { dueDays: -1 });
    await credit(old, 50_00);
    await sql(`UPDATE invoices SET status = 'overdue' WHERE id = $1`, [old]);
    await markOverdue(1000);
    expect((await get(old)).status).toBe("paid");
    await booksAgree();
  });

  it("late fees are charged on rent less its credits, and never on rent a note covers", async () => {
    const { createProperty, createUnit } = await import("@/lib/property/store");
    const { createLease, runLeaseAction } = await import("@/lib/property/leasing");
    const { listCharges, runRent, applyLateFees, arrears } = await import("@/lib/property/rent");
    const prop = await createProperty(D(), { name: "Elm", currency: "USD", timezone: "UTC", mgmt_fee_bp: 0 } as Parameters<typeof createProperty>[1], D());
    const unit = await createUnit(D(), { property_id: prop.id, name: "Flat 9", kind: "apartment", rent_minor: 500_00, deposit_minor: 0, currency: "USD" } as Parameters<typeof createUnit>[1]);
    const lease = await createLease(D(), { unit_id: unit.id, contact_id: contact, start_date: day(-20), frequency: "weekly", notice_days: 3, late_fee_kind: "percent", late_fee_bp: 1000, auto_send: false } as Parameters<typeof createLease>[1], D());
    await runLeaseAction(D(), lease.id, { action: "mark_signed", note: "Signed" }, D());
    await runRent();
    const rent = (await listCharges(D(), { leaseId: lease.id })).filter((c) => c.kind === "rent").sort((a, b) => (a.due_date < b.due_date ? -1 : 1));
    const [first, second] = rent;
    expect(first.due_date).toBe(day(-20));
    await credit(first.invoice_id as string, 500_00);
    await credit(second.invoice_id as string, 200_00);
    await applyLateFees();
    const fees = await sql<{ source_charge_id: string; amount_minor: string }>(`SELECT source_charge_id, amount_minor FROM prop_charges WHERE user_id = $1 AND lease_id = $2 AND kind = 'late_fee'`, [D(), lease.id]);
    // The credited week has none; the second is charged on the 300 still owed.
    expect(fees.find((f) => f.source_charge_id === first.id)).toBeUndefined();
    expect(Number(fees.find((f) => f.source_charge_id === second.id)?.amount_minor)).toBe(30_00);
    const after = await listCharges(D(), { leaseId: lease.id });
    expect(after.find((c) => c.id === first.id)).toMatchObject({ outstanding_minor: 0, credited_minor: 500_00 });
    expect(after.find((c) => c.id === second.id)).toMatchObject({ outstanding_minor: 300_00, credited_minor: 200_00 });
    // AR ageing counts what is owed after credits.
    const ageing = await arrears(D());
    const row = ageing.rows.find((r) => r.lease_id === lease.id);
    const open = (await listCharges(D(), { leaseId: lease.id })).filter((c) => c.status === "invoiced").reduce((a, c) => a + c.outstanding_minor, 0);
    expect(Object.values(row?.ageing ?? {}).reduce((a, b) => a + b, 0)).toBe(open);
    expect(open).toBe(300_00 + rent.slice(2).reduce((a, c) => a + c.outstanding_minor, 0) + fees.reduce((a, f) => a + Number(f.amount_minor), 0));
    await booksAgree();
  });

  it("fully paid: a note is money to give back, not a negative balance; a refund on the note pays it once; refunds afterwards raise what is owed", async () => {
    const { refundPayment } = await notes();
    const id = await invoice(100_00);
    const p = await pay(id, 100_00);
    const cn = await credit(id, 30_00);
    expect(await owed(id)).toEqual({ status: "paid", paid: 100_00, credited: 30_00, outstanding: 0, back: 30_00 });
    // Known when the note was written: a person is told, nothing is held.
    expect((await sql(`SELECT id FROM payment_holds WHERE invoice_id = $1`, [id]))).toHaveLength(0);
    expect(await sql(`SELECT subject FROM notification_outbox WHERE user_id = $1 AND subject LIKE $2`, [D(), `Credit note ${cn.number}%`])).toHaveLength(1);
    const { contactBalances } = await import("@/lib/money/statements");
    const before = (await contactBalances(D(), contact)).find((b) => b.currency === "USD")!.closing_minor;
    await refundPayment(D(), id, { paymentId: p, amount_minor: 30_00, credit_note_id: cn.id });
    expect(await owed(id)).toEqual({ status: "paid", paid: 70_00, credited: 30_00, outstanding: 0, back: 0 });
    expect((await sqlOne<{ status: string }>(`SELECT status FROM credit_notes WHERE id = $1`, [cn.id]))?.status).toBe("refunded");
    // The statement moved by the refund only: the note and its refund cancel out.
    expect((await contactBalances(D(), contact)).find((b) => b.currency === "USD")!.closing_minor).toBe(before + 30_00);

    // A refund without a note on a part credited invoice: owed again.
    const two = await invoice(100_00);
    const p2 = await pay(two, 100_00);
    await credit(two, 40_00);
    await refundPayment(D(), two, { paymentId: p2, amount_minor: 60_00 });
    expect(await owed(two)).toEqual({ status: "partially_paid", paid: 40_00, credited: 40_00, outstanding: 20_00, back: 0 });

    // A note that named no invoice, refunded through this one, belongs to it now: nothing is asked for again.
    const three = await invoice(50_00);
    const p3 = await pay(three, 50_00);
    const { createCreditNote } = await notes();
    const loose = await createCreditNote(D(), { contact_id: contact, currency: "USD", items: [{ description: "Account credit", qty: 1, unit_minor: 20_00, tax_rate_bp: 0 }], issue: true });
    expect(loose.status).toBe("issued");
    await refundPayment(D(), three, { paymentId: p3, amount_minor: 20_00, credit_note_id: loose.id });
    expect(await owed(three)).toEqual({ status: "paid", paid: 30_00, credited: 20_00, outstanding: 0, back: 0 });
    await booksAgree();
    for (const i of [id, three]) expect(await arFor(i)).toBe(0);
    expect(await arFor(two)).toBe(20_00);
  });

  it("several notes stay inside the invoice; drafts racing each other cannot pass it; void and another currency are refused", async () => {
    const { issueCreditNote, createCreditNote } = await notes();
    const id = await invoice(100_00);
    await credit(id, 30_00);
    await credit(id, 30_00);
    await expect(credit(id, 50_00)).rejects.toThrow(/exceeds the invoice total/);
    const a = await credit(id, 40_00, { issue: false });
    const b = await credit(id, 40_00, { issue: false });
    const raced = await Promise.allSettled([issueCreditNote(D(), a.id), issueCreditNote(D(), b.id)]);
    expect(raced.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await owed(id)).toEqual({ status: "paid", paid: 0, credited: 100_00, outstanding: 0, back: 0 });

    const eur = await invoice(100_00);
    await expect(createCreditNote(D(), { invoice_id: eur, currency: "EUR", items: [{ description: "x", qty: 1, unit_minor: 10_00, tax_rate_bp: 0 }] })).rejects.toThrow(/does not match invoice currency/);

    const { voidInvoice } = await money();
    const v = await invoice(100_00);
    await voidInvoice(D(), v);
    await expect(credit(v, 10_00)).rejects.toThrow(/void/);
    const w = await invoice(100_00);
    await credit(w, 10_00);
    await expect(voidInvoice(D(), w)).rejects.toThrow(/credit note/);
    const { updateInvoice } = await money();
    await expect(updateInvoice(D(), w, { items: [{ description: "Less", qty: 1, unit_minor: 5_00, tax_rate_bp: 0 }] })).rejects.toThrow(/credit note/);
    await booksAgree();
  });

  it("a note and a payment at the same moment: both counted, and money that crossed the note is held", async () => {
    // Concurrent: whatever the order, the end state counts both.
    const id = await invoice(100_00);
    await Promise.all([credit(id, 40_00), pay(id, 60_00)]);
    expect(await owed(id)).toEqual({ status: "paid", paid: 60_00, credited: 40_00, outstanding: 0, back: 0 });

    // A checkout opened for the full amount is paid after a note: the extra is held for a decision.
    const { createPayLink, applyPaymentEvent } = await money();
    const crossed = await invoice(100_00);
    const link = await createPayLink(D(), crossed);
    await credit(crossed, 40_00);
    await applyPaymentEvent("simulated", { type: "payment.succeeded", eventId: randomUUID(), providerRef: link.providerRef as string, invoiceId: crossed, amountMinor: 100_00, currency: "USD", raw: {} });
    expect(await owed(crossed)).toEqual({ status: "paid", paid: 100_00, credited: 40_00, outstanding: 0, back: 40_00 });
    const { listHolds } = await import("@/lib/payments/holds");
    expect((await listHolds(D())).filter((h) => h.invoice_id === crossed)).toMatchObject([{ status: "held", amount_minor: 40_00, reason: "overpaid" }]);
    await booksAgree();
  });

  it("payment plans: credits come off the last instalments, the payoff charges what is left, a note during a card charge is held, a credited plan ends", async () => {
    const { createPlan, acceptPlan, getPlan, payOffPlan } = await import("@/lib/payment-plans/plans");
    // Credit, then pay off: the saved card is charged exactly what is left.
    const a = await invoice(90_00);
    const pa = (await createPlan(D(), { invoice_id: a, count: 3, interval: "month", notify: false }, "u")).plan;
    await acceptPlan(D(), pa.id, { autopay: true, simulate: "ok" });
    expect(await owed(a)).toMatchObject({ paid: 30_00, outstanding: 60_00 });
    await credit(a, 15_00);
    const pre = (await getPlan(D(), pa.id))!;
    expect(pre.remaining_minor).toBe(45_00);
    expect(pre.instalments.map((i) => i.due_minor)).toEqual([0, 30_00, 15_00]);
    const done = await payOffPlan(D(), pa.id);
    expect(done.status).toBe("completed");
    expect(await owed(a)).toEqual({ status: "paid", paid: 75_00, credited: 15_00, outstanding: 0, back: 0 });
    expect(await sql(`SELECT amount_minor::int AS a FROM payment_charges WHERE invoice_id = $1 ORDER BY created_at`, [a])).toEqual([{ a: 30_00 }, { a: 45_00 }]);

    // A note is written while the payoff charge is with the provider: the charge lands, the extra is held.
    const b = await invoice(90_00);
    const pb = (await createPlan(D(), { invoice_id: b, count: 3, interval: "month", notify: false }, "u")).plan;
    await acceptPlan(D(), pb.id, { autopay: true, simulate: "ok" });
    const { simulatedProvider } = await import("@/lib/payments/simulated");
    const real = simulatedProvider.chargeSaved.bind(simulatedProvider);
    vi.spyOn(simulatedProvider, "chargeSaved").mockImplementation(async (input) => {
      if (input.amountMinor === 60_00) await credit(b, 20_00);
      return real(input);
    });
    await payOffPlan(D(), pb.id);
    expect(await owed(b)).toEqual({ status: "paid", paid: 90_00, credited: 20_00, outstanding: 0, back: 20_00 });
    const { listHolds } = await import("@/lib/payments/holds");
    expect((await listHolds(D())).filter((h) => h.invoice_id === b)).toMatchObject([{ status: "held", amount_minor: 20_00 }]);
    expect((await getPlan(D(), pb.id))?.status).toBe("completed");
    vi.restoreAllMocks();

    // The rest of a plan is credited: it ends, the unpaid instalment is cancelled, not marked paid.
    const c = await invoice(60_00);
    const pc = (await createPlan(D(), { invoice_id: c, count: 2, interval: "month", notify: false }, "u")).plan;
    await acceptPlan(D(), pc.id, { autopay: true, simulate: "ok" });
    await credit(c, 30_00);
    const ended = (await getPlan(D(), pc.id))!;
    expect(ended.status).toBe("completed");
    expect(ended.instalments.map((i) => i.status)).toEqual(["paid", "cancelled"]);
    await booksAgree();
  });

  it("commission: a credit takes back its share once, also when the note is then paid out as a refund", async () => {
    const { accrueOrg } = await import("@/lib/sales/commissions");
    const { refundPayment } = await notes();
    const id = await invoice(100_00);
    const p = await pay(id, 100_00);
    const entry = randomUUID();
    await sql(`INSERT INTO sales_commission_entries (id, user_id, source_key, kind, plan_id, member_user_id, invoice_id, base_minor, currency, period_key, earned_at) VALUES ($1,$2,$3,'earn',$4,'rep',$5,10000,'USD','2026-01',NOW())`, [entry, D(), `earn:${id}:p`, randomUUID(), id]);
    const cn = await credit(id, 40_00);
    await Promise.all([accrueOrg(D()), accrueOrg(D())]);
    await refundPayment(D(), id, { paymentId: p, amount_minor: 40_00, credit_note_id: cn.id });
    await sql(`UPDATE invoice_payments SET refunded_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [p]);
    await accrueOrg(D());
    expect(await sql(`SELECT base_minor::int AS b FROM sales_commission_entries WHERE ref_entry_id = $1`, [entry])).toEqual([{ b: -40_00 }]);
    await booksAgree();
  });
});
