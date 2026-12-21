/**
 * Jobs and appointments (Phase 15) end to end.
 *
 * Job billing: an accepted quote's invoice is reused (never a second one) → labour at the customer rate (not the staff
 * pay rate) with the workspace default tax plus parts → nothing to bill says why → a voided invoice is never shown as
 * the job's invoice and can be regenerated.
 * Customers: a job takes its customer on create and on edit; a booking-made job keeps the contact and the visit address.
 * Home visits: the public booking page asks for an address only for marked types, validates it, and passes it to the job.
 * Appointments: staff move a booking (clash refused, customer emailed), mark it done, and invoice it once, with a held
 * deposit credited and payment taken.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, call, cleanupDataIds, createTestOrg, describeDb, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

process.env.ATTACHMENTS_LOCAL_DIR = mkdtempSync(join(tmpdir(), "kh-jobs15-"));

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Job {
  id: string;
  number: string;
  status: string;
  contact_id: string | null;
  invoice_id: string | null;
  invoice_status?: string | null;
  voided_invoice_number?: string | null;
  site_address: { line1?: string; city?: string } | null;
  address_text: string;
}
interface Completion { invoice: { id: string; number: string } | null; invoiceNotes: string[]; warnings: string[] }
interface InvoiceItem { description: string; qty: number; unit_minor: number; tax_rate_bp: number; product_id?: string }

const soon = (mins: number) => new Date(Date.now() + mins * 60_000).toISOString();

describeDb("jobs and appointments flow", () => {
  let org: TestOrg;
  let contact = "";
  let staffId = "";
  let productId = "";
  let jobs: typeof import("@/app/api/jobs/route");
  let status: typeof import("@/app/api/jobs/[id]/status/route");
  let schedule: typeof import("@/app/api/jobs/[id]/schedule/route");
  let jobInvoice: typeof import("@/app/api/jobs/[id]/invoice/route");
  let jobFrom: typeof import("@/app/api/jobs/from/route");
  let jobId: typeof import("@/app/api/jobs/[id]/route");
  let settings: typeof import("@/app/api/jobs/settings/route");

  async function complete(id: string): Promise<Completion> {
    await api(schedule.POST, `/api/jobs/${id}/schedule`, { json: { scheduled_start: soon(120), duration_minutes: 60, force: true }, params: { id }, expect: 200 });
    const r = await api<{ job: Job; completion: Completion }>(status.POST, `/api/jobs/${id}/status`, { json: { status: "completed" }, params: { id }, expect: 200 });
    return r.body.completion;
  }

  beforeAll(async () => {
    org = await createTestOrg("jobs15");
    setScope(org);
    contact = `jobs15-contact-${org.slug}`;
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle) VALUES ($1, $2, 'general', 'Hal Home', $3, '+15550001234', '[]', 'customer')`, [contact, org.dataId, `hal-${org.slug}@example.test`]);
    jobs = await import("@/app/api/jobs/route");
    status = await import("@/app/api/jobs/[id]/status/route");
    schedule = await import("@/app/api/jobs/[id]/schedule/route");
    jobInvoice = await import("@/app/api/jobs/[id]/invoice/route");
    jobFrom = await import("@/app/api/jobs/from/route");
    jobId = await import("@/app/api/jobs/[id]/route");
    settings = await import("@/app/api/jobs/settings/route");
    const staff = await import("@/app/api/workforce/staff/route");
    staffId = (await api<{ staff: { id: string } }>(staff.POST, "/api/workforce/staff", { json: { display_name: "Sam Tech", hourly_rate_minor: 6000 }, expect: 201 })).body.staff.id;
    const products = await import("@/app/api/products/route");
    productId = (await api<{ product: { id: string } }>(products.POST, "/api/products", { json: { name: "Filter", sku: "F-15", unit_price_minor: 1200, track_stock: false }, expect: 201 })).body.product.id;
  });

  afterAll(async () => {
    setScope(null);
    if (org) await cleanupDataIds([org.dataId]);
  });

  /* ---------------- customers on jobs ---------------- */

  it("a job takes its customer when created and when edited; the customer search is workspace-scoped", async () => {
    const created = await api<{ job: Job }>(jobs.POST, "/api/jobs", { json: { title: "Leaky tap", contact_id: contact }, expect: 201 });
    expect(created.body.job.contact_id).toBe(contact);

    // Another workspace's contact is refused.
    const other = await createTestOrg("jobs15-other");
    const foreign = `jobs15-foreign-${other.slug}`;
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Hal Elsewhere', $3, '[]', 'customer')`, [foreign, other.dataId, `x-${other.slug}@example.test`]);
    await api(jobs.POST, "/api/jobs", { json: { title: "Nope", contact_id: foreign }, expect: 404 });

    const bare = await api<{ job: Job }>(jobs.POST, "/api/jobs", { json: { title: "No customer yet" }, expect: 201 });
    expect(bare.body.job.contact_id).toBeNull();
    const patched = await api<{ job: Job }>(jobId.PATCH, `/api/jobs/${bare.body.job.id}`, { method: "PATCH", json: { contact_id: contact }, params: { id: bare.body.job.id }, expect: 200 });
    expect(patched.body.job.contact_id).toBe(contact);
    const detail = await api<{ contact: { full_name: string } | null }>(jobId.GET, `/api/jobs/${bare.body.job.id}`, { params: { id: bare.body.job.id }, expect: 200 });
    expect(detail.body.contact?.full_name).toBe("Hal Home");

    const search = await import("@/app/api/jobs/contacts/route");
    const hit = await api<{ contacts: Array<{ id: string }> }>(search.GET, "/api/jobs/contacts", { query: { q: "hal" }, expect: 200 });
    expect(hit.body.contacts.map((c) => c.id)).toEqual([contact]);
    expect((await api<{ contacts: unknown[] }>(search.GET, "/api/jobs/contacts", { query: { q: "h" }, expect: 200 })).body.contacts).toEqual([]);
    await cleanupDataIds([other.dataId]);
  });

  /* ---------------- job billing ---------------- */

  it("a job from an accepted quote bills the quote's invoice, not a second one", async () => {
    const { createQuote } = await import("@/lib/money/quotes");
    const { createInvoiceFromQuote } = await import("@/lib/money/invoices");
    const q = await createQuote(org.dataId, { contact_id: contact, currency: "USD", items: [{ description: "Install new boiler", qty: 1, unit_minor: 250000, tax_rate_bp: 0 }] });
    await sql(`UPDATE quotes SET status = 'accepted', accepted_at = NOW() WHERE id = $1`, [q.id]);
    const draft = await createInvoiceFromQuote(org.dataId, q.id); // what acceptance does

    const from = await api<{ job: Job }>(jobFrom.POST, "/api/jobs/from", { json: { kind: "quote", id: q.id }, expect: 201 });
    expect(from.body.job.contact_id).toBe(contact);
    const done = await complete(from.body.job.id);
    expect(done.invoice?.id).toBe(draft.id);
    expect(done.invoiceNotes.join(" ")).toMatch(new RegExp(`quote ${q.number}`));
    const count = await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM invoices WHERE user_id = $1 AND quote_id = $2`, [org.dataId, q.id]);
    expect(Number(count?.n)).toBe(1);
    const job = await sqlOne<{ status: string; invoice_id: string }>(`SELECT status, invoice_id FROM service_jobs WHERE id = $1`, [from.body.job.id]);
    expect(job).toEqual({ status: "invoiced", invoice_id: draft.id });
    // Again: still the same invoice.
    const again = await api<{ invoice: { id: string } }>(jobInvoice.POST, `/api/jobs/${from.body.job.id}/invoice`, { params: { id: from.body.job.id }, expect: 201 });
    expect(again.body.invoice.id).toBe(draft.id);
  });

  it("labour is billed at the customer rate, not the staff pay rate, with the default tax and parts; voided invoices can be regenerated", async () => {
    // Labour rate setting + default tax rate.
    await api(settings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: 9000 }, expect: 200 });
    const got = await api<{ settings: { labour_rate_minor: number } }>(settings.GET, "/api/jobs/settings", { expect: 200 });
    expect(got.body.settings.labour_rate_minor).toBe(9000);
    const { createTaxRate } = await import("@/lib/money/tax-rates");
    const tax = await createTaxRate(org.dataId, { name: "Sales tax", rate_bp: 1000, kind: "other", is_default: true });

    const made = await api<{ job: Job }>(jobs.POST, "/api/jobs", { json: { title: "Boiler service", contact_id: contact, parts: [{ product_id: productId, qty: 2 }], assigned_staff_ids: [staffId] }, expect: 201 });
    const id = made.body.job.id;
    await sql(`UPDATE service_jobs SET labour_minutes = 90 WHERE id = $1`, [id]);
    const done = await complete(id);
    expect(done.invoice).toBeTruthy();
    const inv = await sqlOne<{ items: string; subtotal_minor: string; tax_minor: string; total_minor: string; contact_id: string }>(`SELECT items, subtotal_minor, tax_minor, total_minor, contact_id FROM invoices WHERE id = $1`, [done.invoice?.id]);
    const items = JSON.parse(inv?.items ?? "[]") as InvoiceItem[];
    expect(items[0]).toMatchObject({ qty: 1.5, unit_minor: 9000 }); // not 6000
    expect(items[0].description).toMatch(/Labour/);
    expect(items[1]).toMatchObject({ qty: 2, unit_minor: 1200, product_id: productId });
    expect(Number(inv?.subtotal_minor)).toBe(13500 + 2400);
    expect(Number(inv?.tax_minor)).toBeGreaterThanOrEqual(1350); // default 10% on the labour line
    expect(inv?.contact_id).toBe(contact);
    void tax;

    // Void it: the job no longer shows it as its invoice, and a new one can be raised.
    const { voidInvoice } = await import("@/lib/money/invoices");
    await voidInvoice(org.dataId, done.invoice?.id as string);
    const after = await api<{ job: Job }>(jobId.GET, `/api/jobs/${id}`, { params: { id }, expect: 200 });
    expect(after.body.job.invoice_id).toBeNull();
    expect(after.body.job.invoice_status).toBe("void");
    expect(after.body.job.voided_invoice_number).toBe(done.invoice?.number);
    const again = await api<{ invoice: { id: string; status: string } }>(jobInvoice.POST, `/api/jobs/${id}/invoice`, { params: { id }, expect: 201 });
    expect(again.body.invoice.id).not.toBe(done.invoice?.id);
    expect(again.body.invoice.status).not.toBe("void");
    const row = await sqlOne<{ invoice_id: string; status: string }>(`SELECT invoice_id, status FROM service_jobs WHERE id = $1`, [id]);
    expect(row).toEqual({ invoice_id: again.body.invoice.id, status: "invoiced" });
    // Idempotent now.
    const third = await api<{ invoice: { id: string } }>(jobInvoice.POST, `/api/jobs/${id}/invoice`, { params: { id }, expect: 201 });
    expect(third.body.invoice.id).toBe(again.body.invoice.id);
  });

  it("with no customer rate and nothing else to bill, the job says why instead of staying silent", async () => {
    await api(settings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: null }, expect: 200 });
    const made = await api<{ job: Job }>(jobs.POST, "/api/jobs", { json: { title: "Quick look", contact_id: contact, assigned_staff_ids: [staffId] }, expect: 201 });
    const id = made.body.job.id;
    await sql(`UPDATE service_jobs SET labour_minutes = 30 WHERE id = $1`, [id]);
    const done = await complete(id);
    expect(done.invoice).toBeNull();
    expect(done.invoiceNotes.join(" ")).toMatch(/labour rate/i);
    const r = await api<{ error: string; detail: string }>(jobInvoice.POST, `/api/jobs/${id}/invoice`, { params: { id }, expect: 422 });
    expect(r.body.error).toBe("nothing_to_invoice");
    expect(r.body.detail).toMatch(/Billing settings/);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM service_jobs WHERE id = $1`, [id]))?.status).toBe("completed");
    // The status route says the same when asked to move the job to invoiced.
    const viaStatus = await api<{ error: string }>(status.POST, `/api/jobs/${id}/status`, { json: { status: "invoiced" }, params: { id }, expect: 422 });
    expect(viaStatus.body.error).toBe("nothing_to_invoice");
  });

  it("the labour rate is a billing setting: viewers cannot change it", async () => {
    setScope(org, { role: "viewer" });
    await api(settings.GET, "/api/jobs/settings", { expect: 200 });
    await api(settings.PUT, "/api/jobs/settings", { method: "PUT", json: { labour_rate_minor: 1 }, expect: 403 });
    setScope(org);
  });

  /* ---------------- bookings, home visits, appointments ---------------- */

  let typeId = "";
  let typeSlug = "";
  let pub: typeof import("@/app/api/book/[org]/[type]/route");
  let slotIso = "";

  it("the owner marks a type as a home visit; the public page asks for an address and validates it", async () => {
    const types = await import("@/app/api/calendar/booking-types/route");
    const made = await api<{ type: { id: string; slug: string } }>(types.POST, "/api/calendar/booking-types", { json: { name: "Deep clean", duration_minutes: 60, price_minor: 12000, currency: "USD", min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 });
    typeId = made.body.type.id;
    typeSlug = made.body.type.slug;
    const flag = await import("@/app/api/bookings/types/[id]/route");
    await api(flag.PATCH, `/api/bookings/types/${typeId}`, { method: "PATCH", json: { home_visit: true }, params: { id: typeId }, expect: 200 });
    const list = await import("@/app/api/bookings/types/route");
    expect((await api<{ home_visit: string[] }>(list.GET, "/api/bookings/types", { expect: 200 })).body.home_visit).toContain(typeId);

    // Open every weekday so a slot exists.
    const cal = await sqlOne<{ id: string }>(`SELECT id FROM calendars WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`, [org.dataId]);
    await sql(`DELETE FROM availability_rules WHERE calendar_id = $1`, [cal?.id]);
    for (let wd = 0; wd < 7; wd++) await sql(`INSERT INTO availability_rules (id, calendar_id, weekday, start_minute, end_minute) VALUES ($1, $2, $3, 0, 1440)`, [`jobs15-rule-${org.slug}-${wd}`, cal?.id, wd]);

    pub = await import("@/app/api/book/[org]/[type]/route");
    const params = { org: org.slug, type: typeSlug };
    const from = new Date(Date.now() + 2 * 86_400_000);
    const info = await api<{ type: { homeVisit: boolean }; slots: string[] }>(pub.GET, `/api/book/${org.slug}/${typeSlug}`, { query: { from: from.toISOString(), to: new Date(from.getTime() + 3 * 86_400_000).toISOString() }, params, expect: 200 });
    expect(info.body.type.homeVisit).toBe(true);
    slotIso = info.body.slots[0];
    expect(slotIso).toBeTruthy();

    const body = { name: "Hal Home", email: `hal-${org.slug}@example.test`, startsAt: slotIso };
    expect((await api<{ error: string }>(pub.POST, `/api/book/${org.slug}/${typeSlug}`, { json: body, params, expect: 400 })).body.error).toBe("address_required");
    expect((await api<{ error: string }>(pub.POST, `/api/book/${org.slug}/${typeSlug}`, { json: { ...body, address: { line1: "12 Elm Street" } }, params, expect: 400 })).body.error).toBe("address_invalid");
  });

  let bookingId = "";

  it("the address goes from the booking to the job as its site address, with the customer", async () => {
    const params = { org: org.slug, type: typeSlug };
    const ok = await api<{ booking: { id: string } }>(pub.POST, `/api/book/${org.slug}/${typeSlug}`, {
      json: { name: "Hal Home", email: `hal-${org.slug}@example.test`, startsAt: slotIso, address: { line1: "12 Elm Street", city: "Springfield", postal_code: "12345", ignored: "x" } },
      params,
      expect: 201,
    });
    bookingId = ok.body.booking.id;
    const stored = await sqlOne<{ site_address: string }>(`SELECT site_address FROM bookings WHERE id = $1`, [bookingId]);
    expect(JSON.parse(stored?.site_address ?? "{}")).toEqual({ line1: "12 Elm Street", city: "Springfield", postal_code: "12345" });

    const j = await api<{ job: Job }>(jobFrom.POST, "/api/jobs/from", { json: { kind: "booking", id: bookingId }, expect: 201 });
    expect(j.body.job.site_address).toMatchObject({ line1: "12 Elm Street", city: "Springfield" });
    expect(j.body.job.address_text).toMatch(/12 Elm Street/);
    expect(j.body.job.contact_id).toBeTruthy();
    // Idempotent per booking.
    const again = await api<{ job: Job }>(jobFrom.POST, "/api/jobs/from", { json: { kind: "booking", id: bookingId }, expect: 201 });
    expect(again.body.job.id).toBe(j.body.job.id);

    // A non-home-visit type never stores an address, even if one is sent.
    const flag = await import("@/app/api/bookings/types/[id]/route");
    await api(flag.PATCH, `/api/bookings/types/${typeId}`, { method: "PATCH", json: { home_visit: false }, params: { id: typeId }, expect: 200 });
    const plain = await api<{ booking: { id: string } }>(pub.POST, `/api/book/${org.slug}/${typeSlug}`, { json: { name: "Pat Plain", email: `pat-${org.slug}@example.test`, startsAt: new Date(new Date(slotIso).getTime() + 3 * 3_600_000).toISOString(), address: { line1: "1 Secret Lane", city: "X" } }, params, expect: 201 });
    expect((await sqlOne<{ site_address: string | null }>(`SELECT site_address FROM bookings WHERE id = $1`, [plain.body.booking.id]))?.site_address).toBeNull();
  });

  it("staff open a booking and move it: a clash is refused, a free time moves it and the customer is emailed", async () => {
    const one = await import("@/app/api/bookings/[id]/route");
    const detail = await api<{ booking: { email: string }; detail: { contact: { full_name: string } | null; address_text: string; job: { number: string } | null; billing: { can_invoice: boolean } | null } }>(one.GET, `/api/bookings/${bookingId}`, { params: { id: bookingId }, expect: 200 });
    expect(detail.body.detail.contact?.full_name).toBe("Hal Home");
    expect(detail.body.detail.address_text).toMatch(/Springfield/);
    expect(detail.body.detail.job?.number).toBeTruthy();
    expect(detail.body.detail.billing?.can_invoice).toBe(true);

    // Book something else to clash with.
    const { createBooking } = await import("@/lib/calendar/booking");
    const target = new Date(new Date(slotIso).getTime() + 24 * 3_600_000);
    await createBooking(org.dataId, { name: "Blocker", email: `blk-${org.slug}@example.test`, startsAt: target, durationMinutes: 60, source: "manual", ignoreRules: true });
    await api(one.PATCH, `/api/bookings/${bookingId}`, { method: "PATCH", json: { action: "reschedule", startsAt: target.toISOString() }, params: { id: bookingId }, expect: 409 });
    const free = new Date(target.getTime() + 5 * 3_600_000);
    const moved = await api<{ booking: { starts_at: string } }>(one.PATCH, `/api/bookings/${bookingId}`, { method: "PATCH", json: { action: "reschedule", startsAt: free.toISOString() }, params: { id: bookingId }, expect: 200 });
    expect(new Date(moved.body.booking.starts_at).toISOString()).toBe(free.toISOString());
    const mail = await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%booking.rescheduled%'`, [org.dataId, `hal-${org.slug}@example.test`]);
    expect(Number(mail?.n)).toBe(1);
    await api(one.PATCH, `/api/bookings/${bookingId}`, { method: "PATCH", json: { action: "reschedule", startsAt: "not a date" }, params: { id: bookingId }, expect: 400 });
    // The view-only role may look but not move.
    setScope(org, { role: "viewer" });
    await api(one.GET, `/api/bookings/${bookingId}`, { params: { id: bookingId }, expect: 200 });
    await api(one.PATCH, `/api/bookings/${bookingId}`, { method: "PATCH", json: { action: "reschedule", startsAt: free.toISOString() }, params: { id: bookingId }, expect: 403 });
    setScope(org);
  });

  it("a finished appointment is invoiced once, with a held deposit credited, and payment is taken", async () => {
    const one = await import("@/app/api/bookings/[id]/route");
    const inv = await import("@/app/api/bookings/[id]/invoice/route");
    const pay = await import("@/app/api/bookings/[id]/invoice/payment/route");
    const params = { id: bookingId };

    // The customer paid a deposit when booking.
    const { requestDeposit, markDepositPaid } = await import("@/lib/payment-plans/deposits");
    const b = await sqlOne<{ contact_id: string }>(`SELECT contact_id FROM bookings WHERE id = $1`, [bookingId]);
    const dep = await requestDeposit(org.dataId, { dedupeKey: `jobs15:${bookingId}`, sourceKind: "booking", sourceId: bookingId, contactId: b?.contact_id, label: "Deep clean deposit", terms: { amount_minor: 3000, currency: "USD", refundable: true, cutoff_hours: 24, hold_minutes: 60 }, notify: false });
    await markDepositPaid(org.dataId, dep.deposit.id, { provider: "manual", providerRef: `jobs15-${bookingId}` });

    // Not invoiced by itself; staff choose.
    const before = await api<{ billing: { can_invoice: boolean; invoice: unknown; price_minor: number; deposit: { held_minor: number } | null } }>(inv.GET, `/api/bookings/${bookingId}/invoice`, { params, expect: 200 });
    expect(before.body.billing).toMatchObject({ can_invoice: true, invoice: null, price_minor: 12000 });
    expect(before.body.billing.deposit?.held_minor).toBe(3000);

    // Marking it done drafts the deposit's own invoice (existing behaviour): that is the appointment's invoice, and no second one is offered.
    await api(one.PATCH, `/api/bookings/${bookingId}`, { method: "PATCH", json: { action: "complete" }, params, expect: 200 });
    const afterDone = await api<{ billing: { invoice: { id: string } | null } }>(inv.GET, `/api/bookings/${bookingId}/invoice`, { params, expect: 200 });
    expect(afterDone.body.billing.invoice).toBeTruthy();
    const first = await api<{ invoice: { id: string }; created: boolean }>(inv.POST, `/api/bookings/${bookingId}/invoice`, { params, expect: [200, 201] });
    expect(first.body.invoice.id).toBe(afterDone.body.billing.invoice?.id);
    expect(first.body.created).toBe(false);
    const second = await api<{ invoice: { id: string } }>(inv.POST, `/api/bookings/${bookingId}/invoice`, { params, expect: [200, 201] });
    expect(second.body.invoice.id).toBe(first.body.invoice.id);
    expect((await sqlOne<{ invoice_id: string }>(`SELECT invoice_id FROM bookings WHERE id = $1`, [bookingId]))?.invoice_id).toBe(first.body.invoice.id);

    // Take payment: the deposit is credited first, then the part paid. Over-paying is refused.
    const part = await api<{ paid_minor: number; deposit_credited_minor: number; invoice: { status: string; outstanding_minor: number; total_minor: number } }>(pay.POST, `/api/bookings/${bookingId}/invoice/payment`, { json: { method: "card", amount_minor: 2000 }, params, expect: 200 });
    expect(part.body.deposit_credited_minor).toBe(3000);
    expect(part.body.paid_minor).toBe(2000);
    expect(part.body.invoice.status).toBe("partially_paid");
    expect(part.body.invoice.outstanding_minor).toBe(part.body.invoice.total_minor - 3000 - 2000);
    await api(pay.POST, `/api/bookings/${bookingId}/invoice/payment`, { json: { method: "cash", amount_minor: 99_999_999 }, params, expect: 400 });
    const rest = await api<{ invoice: { status: string; outstanding_minor: number } }>(pay.POST, `/api/bookings/${bookingId}/invoice/payment`, { json: { method: "cash" }, params, expect: 200 });
    expect(rest.body.invoice.status).toBe("paid");
    expect(rest.body.invoice.outstanding_minor).toBe(0);
  });

  it("an appointment without a deposit gets one prefilled invoice (service, price, customer), and a void one can be replaced", async () => {
    const { createBooking } = await import("@/lib/calendar/booking");
    const when = new Date(Date.now() + 5 * 86_400_000);
    const made = await createBooking(org.dataId, { name: "Dee Direct", email: `dee-${org.slug}@example.test`, startsAt: when, bookingTypeId: typeId, source: "manual", ignoreRules: true });
    const id = made.booking.id;
    const inv = await import("@/app/api/bookings/[id]/invoice/route");
    const params = { id };
    const r = await api<{ invoice: { id: string; total_minor: number; contact_id: string | null; items: InvoiceItem[] }; created: boolean }>(inv.POST, `/api/bookings/${id}/invoice`, { params, expect: 201 });
    expect(r.body.created).toBe(true);
    expect(r.body.invoice.items[0]).toMatchObject({ qty: 1, unit_minor: 12000 });
    expect(r.body.invoice.items[0].description).toMatch(/Deep clean/);
    expect(r.body.invoice.contact_id).toBeTruthy();
    const again = await api<{ invoice: { id: string }; created: boolean }>(inv.POST, `/api/bookings/${id}/invoice`, { params, expect: 200 });
    expect(again.body.invoice.id).toBe(r.body.invoice.id);
    expect(again.body.created).toBe(false);
    // A double click that lands at the same moment still gives one invoice.
    const twin = await createBooking(org.dataId, { name: "Eve Concurrent", email: `eve-${org.slug}@example.test`, startsAt: new Date(when.getTime() + 3 * 86_400_000), bookingTypeId: typeId, source: "manual", ignoreRules: true });
    const twinParams = { id: twin.booking.id };
    const [a, b] = await Promise.all([
      call<{ invoice: { id: string } }>(inv.POST, req(`/api/bookings/${twin.booking.id}/invoice`, { method: "POST", json: {} }), twinParams),
      call<{ invoice: { id: string } }>(inv.POST, req(`/api/bookings/${twin.booking.id}/invoice`, { method: "POST", json: {} }), twinParams),
    ]);
    expect(a.body.invoice.id).toBe(b.body.invoice.id);
    const live = await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM invoices WHERE user_id = $1 AND status <> 'void' AND notes LIKE '%Eve Concurrent%'`, [org.dataId]);
    expect(Number(live?.n)).toBe(1);

    const { voidInvoice } = await import("@/lib/money/invoices");
    await voidInvoice(org.dataId, r.body.invoice.id);
    const view = await api<{ billing: { invoice: unknown; voided_invoice_number: string | null; can_invoice: boolean } }>(inv.GET, `/api/bookings/${id}/invoice`, { params, expect: 200 });
    expect(view.body.billing.invoice).toBeNull();
    expect(view.body.billing.voided_invoice_number).toBeTruthy();
    const replaced = await api<{ invoice: { id: string }; created: boolean }>(inv.POST, `/api/bookings/${id}/invoice`, { params, expect: 201 });
    expect(replaced.body.invoice.id).not.toBe(r.body.invoice.id);

    // Cancelled and unpriced appointments are refused with a reason.
    const cancelled = await createBooking(org.dataId, { name: "Cal Cancelled", email: `cal-${org.slug}@example.test`, startsAt: new Date(when.getTime() + 86_400_000), bookingTypeId: typeId, source: "manual", ignoreRules: true });
    await sql(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [cancelled.booking.id]);
    const no = await api<{ error: string }>(inv.POST, `/api/bookings/${cancelled.booking.id}/invoice`, { params: { id: cancelled.booking.id }, expect: 409 });
    expect(no.body.error).toBe("invalid_state");
    const unpriced = await createBooking(org.dataId, { name: "Una Unpriced", email: `una-${org.slug}@example.test`, startsAt: new Date(when.getTime() + 2 * 86_400_000), durationMinutes: 30, source: "manual", ignoreRules: true });
    expect((await api<{ error: string }>(inv.POST, `/api/bookings/${unpriced.booking.id}/invoice`, { params: { id: unpriced.booking.id }, expect: 422 })).body.error).toBe("no_price");
    // Another workspace's booking is invisible.
    const intruder = await createTestOrg("jobs15-intruder");
    setScope(intruder);
    await api(inv.POST, `/api/bookings/${id}/invoice`, { params, expect: 404 });
    setScope(org);
    await cleanupDataIds([intruder.dataId]);
  });

  it("billing access is needed to invoice an appointment", async () => {
    const inv = await import("@/app/api/bookings/[id]/invoice/route");
    setScope(org, { role: "viewer" });
    await api(inv.POST, `/api/bookings/${bookingId}/invoice`, { params: { id: bookingId }, expect: 403 });
    setScope(null);
    await api(inv.POST, `/api/bookings/${bookingId}/invoice`, { params: { id: bookingId }, expect: 401 });
    setScope(org);
  });
});
