/**
 * Jobs and appointments: one visit is charged once, with its tax and its deposit, and the address the customer gave
 * stays theirs. Each case below was a real hole found when reviewing Phase 15.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

process.env.ATTACHMENTS_LOCAL_DIR = mkdtempSync(join(tmpdir(), "kh-jobs15r-"));

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Item { unit_minor: number; tax_rate_bp: number }
interface Inv { id: string; status: string; currency: string; total_minor: number; paid_minor: number; outstanding_minor: number; items: Item[] }

describeDb("jobs and appointments: charged once, taxed, deposit credited", () => {
  let org: TestOrg;
  let contact = "";
  let typeId = "";
  let n = 0;
  let inv: typeof import("@/app/api/bookings/[id]/invoice/route");
  let pay: typeof import("@/app/api/bookings/[id]/invoice/payment/route");
  let one: typeof import("@/app/api/bookings/[id]/route");
  let jobInvoice: typeof import("@/app/api/jobs/[id]/invoice/route");

  async function booking(name = "Val Visit") {
    const { createBooking } = await import("@/lib/calendar/booking");
    n += 1;
    const made = await createBooking(org.dataId, {
      name,
      email: `visit${n}-${org.slug}@example.test`,
      startsAt: new Date(Date.now() + (3 + n) * 86_400_000),
      bookingTypeId: typeId,
      source: "manual",
      ignoreRules: true,
    });
    return made.booking;
  }

  async function deposit(bookingId: string, amount = 3000, currency = "USD") {
    const { requestDeposit, markDepositPaid } = await import("@/lib/payment-plans/deposits");
    const b = await sqlOne<{ contact_id: string }>(`SELECT contact_id FROM bookings WHERE id = $1`, [bookingId]);
    const dep = await requestDeposit(org.dataId, { dedupeKey: `jobs15r:${bookingId}`, sourceKind: "booking", sourceId: bookingId, contactId: b?.contact_id, label: "Visit deposit", terms: { amount_minor: amount, currency, refundable: true, cutoff_hours: 24, hold_minutes: 60 }, notify: false });
    await markDepositPaid(org.dataId, dep.deposit.id, { provider: "manual", providerRef: `jobs15r-${bookingId}` });
    return dep.deposit.id;
  }

  /** A job made from the booking, finished but not billed yet. */
  async function finishedJob(bookingId: string) {
    const { createJobFrom } = await import("@/lib/scheduling/jobs");
    const job = await createJobFrom(org.dataId, "booking", bookingId);
    await sql(`UPDATE service_jobs SET status = 'completed', completed_at = NOW(), labour_minutes = 60 WHERE id = $1`, [job.id]);
    return job.id;
  }

  const invoiceAppointment = (id: string) => api<{ invoice: Inv; created: boolean; note: string | null }>(inv.POST, `/api/bookings/${id}/invoice`, { params: { id }, expect: [200, 201] });
  const invoiceJob = (id: string) => api<{ invoice: Inv; source: string; notes: string[] }>(jobInvoice.POST, `/api/jobs/${id}/invoice`, { params: { id }, expect: [201, 409, 422] });
  const liveInvoices = async (email: string) =>
    Number((await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM invoices i JOIN crm_contacts c ON c.id = i.contact_id WHERE i.user_id = $1 AND i.status <> 'void' AND c.email = $2`, [org.dataId, email]))?.n ?? 0);

  beforeAll(async () => {
    org = await createTestOrg("jobs15r");
    setScope(org);
    contact = `jobs15r-contact-${org.slug}`;
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Rae Review', $3, '[]', 'customer')`, [contact, org.dataId, `rae-${org.slug}@example.test`]);
    inv = await import("@/app/api/bookings/[id]/invoice/route");
    pay = await import("@/app/api/bookings/[id]/invoice/payment/route");
    one = await import("@/app/api/bookings/[id]/route");
    jobInvoice = await import("@/app/api/jobs/[id]/invoice/route");
    const types = await import("@/app/api/calendar/booking-types/route");
    typeId = (await api<{ type: { id: string } }>(types.POST, "/api/calendar/booking-types", { json: { name: "Deep clean", duration_minutes: 60, price_minor: 12000, currency: "USD", min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 })).body.type.id;
    const { createTaxRate } = await import("@/lib/money/tax-rates");
    await createTaxRate(org.dataId, { name: "Sales tax", rate_bp: 1000, kind: "other", is_default: true });
    const settings = await import("@/app/api/jobs/settings/route");
    await api(settings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: 9000 }, expect: 200 });
  });

  afterAll(async () => {
    setScope(null);
    if (org) await cleanupDataIds([org.dataId]);
  });

  it("an invoiced appointment's job uses that invoice instead of raising a second one", async () => {
    const b = await booking();
    const jobId = await finishedJob(b.id);
    // The fixed price can be invoiced even though a job exists, and the screen says the job will use it.
    const first = await invoiceAppointment(b.id);
    expect(first.body.note).toMatch(/will use this invoice/);
    const billed = await invoiceJob(jobId);
    expect(billed.status).toBe(201);
    expect(billed.body.source).toBe("appointment");
    expect(billed.body.invoice.id).toBe(first.body.invoice.id);
    expect(await liveInvoices(b.email as string)).toBe(1);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM service_jobs WHERE id = $1`, [jobId]))?.status).toBe("invoiced");
  });

  it("an appointment whose job is already billed shows the job's invoice", async () => {
    const b = await booking();
    const jobId = await finishedJob(b.id);
    const billed = await invoiceJob(jobId);
    // The booked price (120.00 plus tax), not the 90.00 an hour of labour would come to.
    expect(billed.body.source).toBe("appointment");
    expect(billed.body.invoice.total_minor).toBe(13200);
    const again = await invoiceAppointment(b.id);
    expect(again.body.created).toBe(false);
    expect(again.body.invoice.id).toBe(billed.body.invoice.id);
    expect(await liveInvoices(b.email as string)).toBe(1);
  });

  it("a job from a priced booking charges that price with no labour rate set, and says so once when there is no price", async () => {
    const settings = await import("@/app/api/jobs/settings/route");
    const status = await import("@/app/api/jobs/[id]/status/route");
    const { createJobFrom } = await import("@/lib/scheduling/jobs");
    await api(settings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: null }, expect: 200 });
    const finish = async (bookingId: string) => {
      const job = await createJobFrom(org.dataId, "booking", bookingId);
      await sql(`UPDATE service_jobs SET status = 'on_site', on_site_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [job.id]);
      const r = await api<{ completion: { invoice: Inv | null; invoiceNotes: string[] } }>(status.POST, `/api/jobs/${job.id}/status`, { json: { status: "completed" }, params: { id: job.id }, expect: 200 });
      return r.body.completion;
    };
    try {
      const b = await booking();
      const done = await finish(b.id);
      expect(done.invoice?.total_minor).toBe(13200);
      expect((await invoiceAppointment(b.id)).body.invoice.id).toBe(done.invoice?.id);
      expect((await sqlOne<{ invoice_id: string }>(`SELECT invoice_id FROM bookings WHERE id = $1`, [b.id]))?.invoice_id).toBe(done.invoice?.id);
      expect(await liveInvoices(b.email as string)).toBe(1);

      const free = await booking("Frank Free");
      await sql(`UPDATE bookings SET booking_type_id = NULL WHERE id = $1`, [free.id]);
      const none = await finish(free.id);
      expect(none.invoice).toBeNull();
      expect(none.invoiceNotes.join(" ").match(/no customer labour rate/g)).toHaveLength(1);
    } finally {
      await api(settings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: 9000 }, expect: 200 });
    }
  });

  it("the deposit comes off the job's invoice", async () => {
    const b = await booking();
    await deposit(b.id);
    const jobId = await finishedJob(b.id);
    const billed = await invoiceJob(jobId);
    expect(billed.body.notes.join(" ")).toMatch(/deposit/i);
    const { sendInvoice, getInvoice } = await import("@/lib/money/invoices");
    await sendInvoice(org.dataId, billed.body.invoice.id);
    const after = await getInvoice(org.dataId, billed.body.invoice.id);
    expect(after?.paid_minor).toBe(3000);
  });

  it("the invoice drafted from a deposit is taxed, and its replacement after a void still credits the deposit", async () => {
    const b = await booking();
    await deposit(b.id);
    await api(one.PATCH, `/api/bookings/${b.id}`, { method: "PATCH", json: { action: "complete" }, params: { id: b.id }, expect: 200 });
    const drafted = await invoiceAppointment(b.id);
    expect(drafted.body.created).toBe(false);
    expect(drafted.body.invoice.items[0].tax_rate_bp).toBe(1000);
    expect(drafted.body.invoice.total_minor).toBe(13200);

    const { voidInvoice } = await import("@/lib/money/invoices");
    await voidInvoice(org.dataId, drafted.body.invoice.id);
    const replacement = await invoiceAppointment(b.id);
    expect(replacement.body.created).toBe(true);
    const paid = await api<{ deposit_credited_minor: number; invoice: Inv }>(pay.POST, `/api/bookings/${b.id}/invoice/payment`, { json: { method: "cash" }, params: { id: b.id }, expect: 200 });
    expect(paid.body.deposit_credited_minor).toBe(3000);
    expect(paid.body.invoice.outstanding_minor).toBe(0);
  });

  it("a deposit in another currency never changes what the price means", async () => {
    const b = await booking();
    await deposit(b.id, 3000, "EUR");
    await api(one.PATCH, `/api/bookings/${b.id}`, { method: "PATCH", json: { action: "complete" }, params: { id: b.id }, expect: 200 });
    const r = await invoiceAppointment(b.id);
    expect(r.body.invoice.currency).toBe("USD");
    expect(r.body.invoice.total_minor).toBe(13200);
    expect(r.body.note).toMatch(/another currency/);
  });

  it("a card payment at the appointment lands in the bank account and keeps its method", async () => {
    const b = await booking();
    await invoiceAppointment(b.id);
    const r = await api<{ invoice: Inv }>(pay.POST, `/api/bookings/${b.id}/invoice/payment`, { json: { method: "card" }, params: { id: b.id }, expect: 200 });
    const row = await sqlOne<{ provider: string; method: string | null }>(`SELECT provider, method FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded'`, [r.body.invoice.id]);
    expect(row).toEqual({ provider: "manual", method: "card_machine" });
    const { cashAccountFor } = await import("@/lib/ledger/rules");
    expect(cashAccountFor(row?.provider)).toBe("bank");
  });

  it("a finished appointment cannot be turned into a no-show, nor a cancelled one marked done", async () => {
    const done = await booking();
    const act = (id: string, action: string, expect_: number) => api(one.PATCH, `/api/bookings/${id}`, { method: "PATCH", json: { action }, params: { id }, expect: expect_ });
    await act(done.id, "complete", 200);
    await act(done.id, "complete", 200);
    await act(done.id, "no_show", 400);
    const gone = await booking();
    await act(gone.id, "cancel", 200);
    await act(gone.id, "complete", 400);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [gone.id]))?.status).toBe("cancelled");
  });

  /** Finish a job made from this appointment the way the field screen does. */
  async function completeJob(bookingId: string, billing = true) {
    const status = await import("@/app/api/jobs/[id]/status/route");
    const { createJobFrom } = await import("@/lib/scheduling/jobs");
    const job = await createJobFrom(org.dataId, "booking", bookingId);
    await sql(`UPDATE service_jobs SET status = 'on_site', on_site_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [job.id]);
    if (!billing) setScope(org, { can: (area) => area !== "billing" });
    try {
      const r = await api<{ completion: { invoice: Inv | null; invoiceNotes: string[] } }>(status.POST, `/api/jobs/${job.id}/status`, { json: { status: "completed" }, params: { id: job.id }, expect: 200 });
      return { id: job.id, ...r.body.completion };
    } finally {
      setScope(org);
    }
  }
  const bookingStatus = async (id: string) => (await sqlOne<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [id]))?.status;

  it("completing a job completes its appointment, bills the visit once and links the report", async () => {
    const b = await booking();
    await deposit(b.id);
    const done = await completeJob(b.id);
    expect(await bookingStatus(b.id)).toBe("completed");
    expect(done.invoice?.total_minor).toBe(13200);
    // Calendar offers Invoice on a finished appointment: it is the job's invoice, never a second one.
    const again = await invoiceAppointment(b.id);
    expect(again.body.created).toBe(false);
    expect(again.body.invoice.id).toBe(done.invoice?.id);
    expect(await liveInvoices(b.email as string)).toBe(1);
    const { sendInvoice, getInvoice } = await import("@/lib/money/invoices");
    await sendInvoice(org.dataId, done.invoice!.id);
    expect((await getInvoice(org.dataId, done.invoice!.id))?.paid_minor).toBe(3000);
    const mail = await sqlOne<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND channel = 'email' AND recipient = $2 AND subject LIKE 'Job complete:%'`, [org.dataId, b.email]);
    expect(mail?.body).toMatch(/customer portal:\nhttp\S+\/p\/c\/[\w-]{20,}/);
  });

  it("an appointment completed by a job with no billing access can still be invoiced later, with its deposit", async () => {
    const b = await booking();
    await deposit(b.id);
    const done = await completeJob(b.id, false);
    expect(done.invoice).toBeNull();
    expect(await bookingStatus(b.id)).toBe("completed");
    expect(await liveInvoices(b.email as string)).toBe(0);
    const billed = await invoiceJob(done.id);
    expect(billed.body.invoice.total_minor).toBe(13200);
    expect(billed.body.notes.join(" ")).toMatch(/deposit/i);
    expect(await liveInvoices(b.email as string)).toBe(1);
  });

  it("when a finished job has nothing to bill, the paid deposit still gets its invoice", async () => {
    const settings = await import("@/app/api/jobs/settings/route");
    await api(settings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: null }, expect: 200 });
    try {
      const b = await booking();
      await sql(`UPDATE bookings SET booking_type_id = NULL WHERE id = $1`, [b.id]);
      await deposit(b.id);
      const done = await completeJob(b.id);
      expect(done.invoice).toBeNull();
      expect(done.invoiceNotes.join(" ")).toMatch(/draft invoice was made for the deposit/);
      expect(await bookingStatus(b.id)).toBe("completed");
      expect(await liveInvoices(b.email as string)).toBe(1);
      expect((await invoiceAppointment(b.id)).body.created).toBe(false);
    } finally {
      await api(settings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: 9000 }, expect: 200 });
    }
  });

  it("an appointment stays on while another job for it is open, and a cancelled one is left alone", async () => {
    const b = await booking();
    const { createJobFrom } = await import("@/lib/scheduling/jobs");
    const second = `jobs15r-second-${b.id}`;
    const first = await createJobFrom(org.dataId, "booking", b.id);
    await sql(`INSERT INTO service_jobs (id, user_id, number, booking_id, title, priority, status, assigned_staff_ids, checklist, parts, labour_minutes, created_at, updated_at) VALUES ($1, $2, 'JOB-900001', $3, 'Second visit', 'normal', 'scheduled', '[]', '[]', '[]', 0, NOW(), NOW())`, [second, org.dataId, b.id]);
    const status = await import("@/app/api/jobs/[id]/status/route");
    await sql(`UPDATE service_jobs SET status = 'on_site', on_site_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [first.id]);
    await api(status.POST, `/api/jobs/${first.id}/status`, { json: { status: "completed" }, params: { id: first.id }, expect: 200 });
    expect(await bookingStatus(b.id)).toBe("confirmed");

    const gone = await booking();
    const job = await createJobFrom(org.dataId, "booking", gone.id);
    await sql(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [gone.id]);
    await sql(`UPDATE service_jobs SET status = 'on_site', on_site_at = NOW() WHERE id = $1`, [job.id]);
    await api(status.POST, `/api/jobs/${job.id}/status`, { json: { status: "completed" }, params: { id: job.id }, expect: 200 });
    expect(await bookingStatus(gone.id)).toBe("cancelled");
  });

  it("the invoice details of an appointment need calendar access as well as billing", async () => {
    const b = await booking();
    setScope(org, { can: (area) => area === "billing" });
    try {
      await api(inv.GET, `/api/bookings/${b.id}/invoice`, { params: { id: b.id }, expect: 403 });
    } finally {
      setScope(org);
    }
  });

  it("the job customer search leaves out deleted contacts", async () => {
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle, deleted_at) VALUES ($1, $2, 'general', 'Zed Deleted', NULL, '[]', 'customer', NOW())`, [`jobs15r-del-${org.slug}`, org.dataId]);
    const search = await import("@/app/api/jobs/contacts/route");
    const r = await api<{ contacts: unknown[] }>(search.GET, "/api/jobs/contacts", { query: { q: "zed" }, expect: 200 });
    expect(r.body.contacts).toEqual([]);
  });

  it("a visit address is in the customer's data export and is removed when they are erased", async () => {
    const b = await booking("Ada Address");
    await sql(`UPDATE bookings SET site_address = $2, contact_id = $3 WHERE id = $1`, [b.id, JSON.stringify({ line1: "9 Private Road", city: "Springfield" }), contact]);
    const { buildSubjectExport, eraseSubject } = await import("@/lib/privacy/dsr");
    const out = await buildSubjectExport(org.dataId, { kind: "contact", id: contact });
    expect(out.bookings.find((x) => x.id === b.id)?.site_address).toEqual({ line1: "9 Private Road", city: "Springfield" });
    await eraseSubject(org.dataId, { kind: "contact", id: contact }, { mode: "anonymize" });
    expect((await sqlOne<{ site_address: string | null }>(`SELECT site_address FROM bookings WHERE id = $1`, [b.id]))?.site_address).toBeNull();
  });
});
