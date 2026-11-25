/**
 * Property, rentals and stays end to end: portfolio and ownership → public vacancy and application (consent, documents, human decision) →
 * lease with e-sign → deposit and prorated rent → part payment, late fee, arrears, statement → inspections signed by the tenant →
 * repairs from the portal with an approval limit → owner statement, carry forward and payout → notice, renewal, double letting refused →
 * stays (quote, concurrent booking, payment confirms, guest register, cancellation, expiry, late payment, ICS in and out) → hire shared
 * with equipment checkouts → ledger posts every amount once → tenancy and permissions.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, call, cleanupDataIds, createTestOrg, describeDb, expectEvent, req, setScope, sql, sqlOne, waitForRows, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

process.env.ATTACHMENTS_LOCAL_DIR = mkdtempSync(join(tmpdir(), "kh-property-"));

const day = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const hour = (n: number): string => new Date(Date.now() + n * 3_600_000).toISOString();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

interface Id { id: string }
interface Lease extends Id { number: string; status: string; start_date: string; end_date: string | null; contact_id: string; contract_id: string | null }
interface Charge extends Id { kind: string; amount_minor: number; outstanding_minor: number; paid_minor: number; invoice_id: string; due_date: string; period_start: string; status: string }
interface Deposit extends Id { required_minor: number; received_minor: number; held_minor: number; invoice_id: string }
interface LeaseDetail { lease: Lease; charges: Charge[]; deposit: Deposit | null; deposit_entries: Array<{ kind: string; status: string; amount_minor: number }> }
interface Book { code: string; status: string; total_minor: number; pay_url: string; booking_path: string; error?: string }

describeDb("property, rentals and stays", () => {
  let org: TestOrg;
  let other: TestOrg;
  let propertyId: string;
  let unitId: string;
  let unitSlug: string;
  let stayUnitId: string;
  let staySlug: string;
  let ownerA: string;
  let ownerB: string;
  let lease: Lease;
  let portalToken: string;
  const tenantEmail = `tenant-${Date.now()}@example.test`;

  const leaseDetail = async (id: string): Promise<LeaseDetail> => {
    const r = await import("@/app/api/property/leases/[id]/route");
    return (await api<LeaseDetail>(r.GET, `/api/property/leases/${id}`, { params: { id }, expect: 200 })).body;
  };
  const leaseAction = async (id: string, json: Record<string, unknown>, expected: number) => {
    const r = await import("@/app/api/property/leases/[id]/route");
    return api<{ lease: Lease; error?: string }>(r.POST, `/api/property/leases/${id}`, { json, params: { id }, expect: expected });
  };
  const settle = async (invoiceId: string, amount: number, ref: string, provider = "bank") => {
    const { recordPayment } = await import("@/lib/money/invoices");
    return recordPayment({ invoiceId, provider, providerRef: ref, amountMinor: amount, currency: "USD" });
  };
  const ledgerNet = async (key: string): Promise<number> => {
    const r = await sqlOne<{ s: string | null }>(`SELECT SUM(l.debit_minor - l.credit_minor) AS s FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id WHERE l.user_id = $1 AND a.system_key = $2`, [org.dataId, key]);
    return Number(r?.s ?? 0);
  };
  const sweepLedger = async () => {
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await sql(`UPDATE ledger_settings SET last_sweep_at = NOW() - INTERVAL '1 day', start_date = '2000-01-01' WHERE user_id = $1`, [org.dataId]);
    return sweepOrg(org.dataId);
  };

  beforeAll(async () => {
    [org, other] = [await createTestOrg("property"), await createTestOrg("property-other")];
    setScope(org);
    const en = await import("@/app/api/ledger/settings/enable/route");
    await api(en.POST, "/api/ledger/settings/enable", { json: { enabled: true, base_currency: "USD" }, expect: 200 });
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, other.dataId]);
  });

  it("guards staff routes (401, viewer 403) and validates bodies", async () => {
    const r = await import("@/app/api/property/properties/route");
    setScope(null);
    await api(r.GET, "/api/property/properties", { expect: 401 });
    setScope(org, { role: "viewer" });
    await api(r.POST, "/api/property/properties", { json: { name: "x" }, expect: 403 });
    setScope(org);
    await api(r.POST, "/api/property/properties", { json: { name: "x", bogus: 1 }, expect: 400 });
    await api(r.POST, "/api/property/properties", { json: { name: "x", timezone: "Mars/Base" }, expect: 400 });
  });

  it("builds a portfolio with owners and shares; shares cannot pass 100%", async () => {
    const r = await import("@/app/api/property/properties/route");
    propertyId = (await api<{ property: Id }>(r.POST, "/api/property/properties", { json: { name: "Elm House", address: { line1: "1 Secret Street", city: "Leeds", country: "GB" }, currency: "USD", timezone: "UTC", mgmt_fee_bp: 1000, maintenance_limit_minor: 200_00 }, expect: 201 })).body.property.id;
    const u = await import("@/app/api/property/units/route");
    const unit = (await api<{ unit: Id & { slug: string } }>(u.POST, "/api/property/units", { json: { property_id: propertyId, name: "Flat 1", bedrooms: 2, rent_minor: 310_00, deposit_minor: 500_00, listed: true, amenities: ["Balcony"] }, expect: 201 })).body.unit;
    [unitId, unitSlug] = [unit.id, unit.slug];
    const stay = (await api<{ unit: Id & { slug: string } }>(u.POST, "/api/property/units", { json: { property_id: propertyId, name: "Cottage", max_guests: 4, stays_enabled: true, nightly_minor: 100_00, weekend_minor: 100_00, cleaning_minor: 50_00, stay_tax_bp: 1000, guest_levy_minor: 1_00, min_nights: 2, cancellation_policy: "moderate", checkin_instructions: "Key safe 4321" }, expect: 201 })).body.unit;
    [stayUnitId, staySlug] = [stay.id, stay.slug];
    const o = await import("@/app/api/property/owners/route");
    ownerA = (await api<{ owner: Id }>(o.POST, "/api/property/owners", { json: { name: "Ann Owner", email: "ann@example.test" }, expect: 201 })).body.owner.id;
    ownerB = (await api<{ owner: Id }>(o.POST, "/api/property/owners", { json: { name: "Ben Owner" }, expect: 201 })).body.owner.id;
    const shares = await import("@/app/api/property/properties/[id]/owners/route");
    await api(shares.PUT, "x", { json: { owners: [{ owner_id: ownerA, share_bp: 7000 }, { owner_id: ownerB, share_bp: 4000 }] }, params: { id: propertyId }, expect: 400 });
    await api(shares.PUT, "x", { json: { owners: [{ owner_id: ownerA, share_bp: 7500 }, { owner_id: ownerB, share_bp: 2500 }] }, params: { id: propertyId }, expect: 200 });
    setScope(other);
    await api(shares.PUT, "x", { json: { owners: [] }, params: { id: propertyId }, expect: 404 });
    await api(u.POST, "/api/property/units", { json: { property_id: propertyId, name: "Stolen" }, expect: 404 });
    setScope(org);
    expect(await sql(`SELECT id FROM prop_ownerships WHERE user_id = $1`, [org.dataId])).toHaveLength(2);
  });

  it("lists vacancies publicly without the street address or stay secrets", async () => {
    const r = await import("@/app/api/property/public/[org]/route");
    const out = await api<{ homes: Array<{ slug: string; city: string }>; stays: Array<{ slug: string }> }>(r.GET, "x", { params: { org: org.slug }, expect: 200 });
    expect(out.body.homes.map((h) => h.slug)).toEqual([unitSlug]);
    expect(out.body.stays.map((h) => h.slug)).toEqual([staySlug]);
    expect(out.body.homes[0].city).toBe("Leeds");
    expect(JSON.stringify(out.body)).not.toMatch(/Secret Street|Key safe/);
    await api(r.GET, "x", { params: { org: "no-such-org" }, expect: 404 });
  });

  let applicationId: string;
  it("takes an application with consent and documents; nothing decides it automatically", async () => {
    const r = await import("@/app/api/property/public/[org]/[unit]/apply/route");
    const form = (over: Record<string, string> = {}, files: File[] = []) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({ kind: "application", full_name: "Tess Tenant", email: tenantEmail, message: "Hello", household_size: "2", consent: "true", ...over })) f.set(k, v);
      for (const x of files) f.append("documents", x);
      return f;
    };
    const post = async (f: FormData, params: Record<string, string>) => {
      const { NextRequest } = await import("next/server");
      return call<{ ok?: boolean; files_rejected?: number; error?: string }>(r.POST, new NextRequest("http://localhost/x", { method: "POST", body: f, headers: { "x-forwarded-for": `10.1.${Math.floor(Math.random() * 250)}.9` } }), params);
    };
    expect((await post(form({ consent: "" }), { org: org.slug, unit: unitSlug })).status).toBe(400);
    expect((await post(form(), { org: org.slug, unit: staySlug })).status).toBe(404);
    const ok = await post(form({}, [new File([PNG], "id.png", { type: "image/png" }), new File(["<script>"], "evil.png", { type: "image/png" })]), { org: org.slug, unit: unitSlug });
    expect(ok.status).toBe(201);
    expect(ok.body.files_rejected).toBe(1);
    const row = await sqlOne<{ id: string; status: string; consent_text: string; contact_id: string }>(`SELECT id, status, consent_text, contact_id FROM prop_applications WHERE user_id = $1`, [org.dataId]);
    expect(row?.status).toBe("new");
    expect(row?.consent_text).toContain("decided by a person");
    applicationId = row!.id;
    expect(await sql(`SELECT id FROM attachments WHERE user_id = $1 AND entity_kind = 'property_application' AND entity_id = $2 AND visibility = 'internal'`, [org.dataId, applicationId])).toHaveLength(1);
    await expectEvent(org.dataId, "property.application_received", applicationId);
    // The sweep never touches it.
    const { runPropertySweep } = await import("@/lib/property/cron");
    await runPropertySweep();
    expect((await sqlOne<{ status: string }>(`SELECT status FROM prop_applications WHERE id = $1`, [applicationId]))?.status).toBe("new");
    const d = await import("@/app/api/property/applications/[id]/route");
    await api(d.PATCH, "x", { json: { status: "declined" }, params: { id: applicationId }, expect: 400 });
    setScope(other);
    await api(d.PATCH, "x", { json: { status: "approved" }, params: { id: applicationId }, expect: 404 });
    setScope(org);
    const approved = await api<{ application: { status: string; decided_by: string } }>(d.PATCH, "x", { json: { status: "approved" }, params: { id: applicationId }, expect: 200 });
    expect(approved.body.application.decided_by).toBeTruthy();
  });

  it("converts the application to one lease only, sends it for signature and activates it once signed", async () => {
    const r = await import("@/app/api/property/leases/route");
    const body = { unit_id: unitId, application_id: applicationId, start_date: day(-20), end_date: day(345), rent_day: Number(day(-20).slice(8)) > 28 ? 28 : Number(day(-20).slice(8)), late_fee_kind: "fixed", late_fee_minor: 25_00, late_grace_days: 3, notice_days: 30, auto_send: true };
    const race = await Promise.all([api<{ lease: Lease }>(r.POST, "x", { json: body }), api<{ lease: Lease }>(r.POST, "x", { json: body })]);
    expect(race.map((x) => x.status).sort()).toEqual([201, 409]);
    lease = race.find((x) => x.status === 201)!.body.lease;
    const tpl = await import("@/app/api/contracts/templates/route");
    const t = await api<{ template: Id }>(tpl.POST, "/api/contracts/templates", { json: { name: "Tenancy", contract_type: "lease", intro_md: "Lease {{lease.number}} of {{lease.unit}} for {{lease.rent}} from {{lease.start_date}}, deposit {{lease.deposit}}." }, expect: 201 });
    const sent = await leaseAction(lease.id, { action: "send_contract", template_id: t.body.template.id }, 200);
    expect(sent.body.lease.status).toBe("out_for_signature");
    const mail = (await waitForRows<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%document_sign%' ORDER BY created_at DESC`, [org.dataId, tenantEmail]))[0];
    const token = mail.body.match(/\/p\/sign\/([A-Za-z0-9_-]+)/)![1];
    const otp = await import("@/app/api/p/sign/[token]/otp/route");
    await api(otp.POST, "x", { json: { email: tenantEmail }, params: { token }, expect: 200 });
    const code = (await waitForRows<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%document_otp%' ORDER BY created_at DESC`, [org.dataId, tenantEmail]))[0].body.match(/is:\s*(\d{6})/)![1];
    const sign = await import("@/app/api/p/sign/[token]/sign/route");
    await api(sign.POST, "x", { json: { otp: code, email: tenantEmail, signature_text: "Tess Tenant", consent: true }, params: { token }, expect: 200 });
    const { sweepLeases } = await import("@/lib/property/leasing");
    await sweepLeases();
    const d = await leaseDetail(lease.id);
    expect(d.lease.status).toBe("active");
    await expectEvent(org.dataId, "lease.signed", lease.id);
    const body_md = await sqlOne<{ body_md: string }>(`SELECT d.body_md FROM documents d JOIN contracts c ON c.document_id = d.id WHERE c.id = $1`, [d.lease.contract_id]);
    expect(body_md?.body_md).toContain("$310.00");
    expect((await sqlOne<{ listed: boolean }>(`SELECT listed FROM prop_units WHERE id = $1`, [unitId]))?.listed).toBe(false);
  });

  it("refuses to let or block the same unit twice, also under concurrency", async () => {
    const r = await import("@/app/api/property/leases/route");
    const second = (await api<{ lease: Lease }>(r.POST, "x", { json: { unit_id: unitId, contact_id: lease.contact_id, start_date: day(10), rent_minor: 100_00 }, expect: 201 })).body.lease;
    await leaseAction(second.id, { action: "mark_signed", note: "paper copy" }, 409);
    const a = (await api<{ lease: Lease }>(r.POST, "x", { json: { unit_id: stayUnitId, contact_id: lease.contact_id, start_date: day(400), end_date: day(430), rent_minor: 100_00 }, expect: 201 })).body.lease;
    const b = (await api<{ lease: Lease }>(r.POST, "x", { json: { unit_id: stayUnitId, contact_id: lease.contact_id, start_date: day(420), end_date: day(450), rent_minor: 100_00 }, expect: 201 })).body.lease;
    const h = await import("@/app/api/property/leases/[id]/route");
    const both = await Promise.all([a, b].map((x) => api(h.POST, "x", { json: { action: "mark_signed", note: "paper copy" }, params: { id: x.id } })));
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    for (const x of [a, b, second]) await leaseAction(x.id, { action: "cancel" }, x.id === second.id ? 200 : 200);
  });

  it("bills the deposit and rent once, however often it runs", async () => {
    const { runRent } = await import("@/lib/property/rent");
    const { ensureLeaseDeposit } = await import("@/lib/property/deposits");
    await Promise.all([runRent(), runRent(), ensureLeaseDeposit(org.dataId, lease.id), ensureLeaseDeposit(org.dataId, lease.id)]);
    await sql(`UPDATE prop_leases SET billed_through = NULL WHERE id = $1`, [lease.id]);
    await runRent();
    const d = await leaseDetail(lease.id);
    const rent = d.charges.filter((c) => c.kind === "rent");
    expect(new Set(rent.map((c) => c.period_start)).size).toBe(rent.length);
    expect(rent.every((c) => c.status === "invoiced")).toBe(true);
    expect(rent.find((c) => c.period_start === lease.start_date)?.amount_minor).toBe(310_00);
    const invoices = await sql<{ schedule_id: string; n: string }>(`SELECT schedule_id, COUNT(*) AS n FROM invoices WHERE user_id = $1 AND status <> 'void' AND schedule_id LIKE 'prop-%' GROUP BY schedule_id`, [org.dataId]);
    expect(invoices.every((i) => Number(i.n) === 1)).toBe(true);
    expect(d.deposit).toMatchObject({ required_minor: 500_00, held_minor: 0 });
  });

  it("takes part payments, adds one late fee by the rule, and ages the arrears", async () => {
    const first = (await leaseDetail(lease.id)).charges.filter((c) => c.kind === "rent").sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
    const pay = await import("@/app/api/property/payments/route");
    await api(pay.POST, "x", { json: { charge_id: first.id, amount_minor: 999_00, method: "bank", reference: "too-much" }, expect: 409 });
    const p = await api<{ charge: Charge }>(pay.POST, "x", { json: { charge_id: first.id, amount_minor: 110_00, method: "bank", reference: "BACS-1" }, expect: 201 });
    expect(p.body.charge.outstanding_minor).toBe(200_00);
    await api(pay.POST, "x", { json: { charge_id: first.id, amount_minor: 110_00, method: "bank", reference: "BACS-1" }, expect: 201 });
    expect((await leaseDetail(lease.id)).charges.find((c) => c.id === first.id)?.paid_minor).toBe(110_00);
    const { applyLateFees } = await import("@/lib/property/rent");
    await Promise.all([applyLateFees(), applyLateFees()]);
    await applyLateFees();
    const fees = (await leaseDetail(lease.id)).charges.filter((c) => c.kind === "late_fee" && c.status === "invoiced");
    expect(fees).toHaveLength(1);
    expect(fees[0].amount_minor).toBe(25_00);
    const rr = await import("@/app/api/property/rent-roll/route");
    const roll = await api<{ rows: Array<{ unit_id: string; tenant_name: string | null; arrears_minor: number; rent_minor: number }>; arrears: { totals: Array<{ currency: string; total_minor: number; ageing: Record<string, number> }> } }>(rr.GET, "x", { expect: 200 });
    expect(roll.body.rows.find((x) => x.unit_id === unitId)).toMatchObject({ tenant_name: "Tess Tenant", rent_minor: 310_00, arrears_minor: 200_00 });
    expect(roll.body.arrears.totals[0].ageing.d1_30).toBe(200_00);
    const st = await import("@/app/api/property/leases/[id]/statement/route");
    const s = await api<{ statement: { balance_minor: number; lines: Array<{ kind: string }> } }>(st.GET, "x", { params: { id: lease.id }, expect: 200 });
    expect(s.body.statement.balance_minor).toBe((await leaseDetail(lease.id)).charges.reduce((a, c) => a + c.outstanding_minor, 0));
    const { getTool } = await import("@/lib/agents/registry");
    const { ensureToolsLoaded } = await import("@/lib/agents/tools");
    ensureToolsLoaded();
    const tool = getTool("property.rent_roll");
    expect(tool?.scope).toBe("read");
    expect((await tool!.run({ userId: org.dataId } as never, { arrears_only: true } as never)).summary).toContain("1 in arrears");
  });

  it("holds the deposit as a liability; two releases at once can never hand back more than is held", async () => {
    const before = (await leaseDetail(lease.id)).deposit!;
    const rel = await import("@/app/api/property/deposits/[id]/route");
    await api(rel.POST, "x", { json: { kind: "refund", method: "bank", amount_minor: 1, note: "nothing paid yet" }, params: { id: before.id }, expect: 409 });
    await settle(before.invoice_id, 500_00, "DEP-1");
    await sweepLedger();
    expect(await ledgerNet("deposits_held")).toBe(-500_00);
    const race = await Promise.all([1, 2, 3].map((i) => api(rel.POST, "x", { json: { kind: "refund", method: "bank", amount_minor: 200_00, note: `refund ${i}` }, params: { id: before.id } })));
    expect(race.map((x) => x.status).sort()).toEqual([201, 201, 409]);
    // Settle the late fee from what is left.
    const fee = (await leaseDetail(lease.id)).charges.find((c) => c.kind === "late_fee")!;
    await api(rel.POST, "x", { json: { kind: "deduct", invoice_id: fee.invoice_id, amount_minor: 100_00, note: "late fee" }, params: { id: before.id }, expect: 201 });
    const after = await leaseDetail(lease.id);
    expect(after.charges.find((c) => c.id === fee.id)?.outstanding_minor).toBe(0);
    expect(after.deposit?.held_minor).toBe(75_00);
    await sweepLedger();
    await sweepLedger();
    expect(await ledgerNet("deposits_held")).toBe(-75_00);
    const refundPay = await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider = 'security_deposit'`, [fee.invoice_id]);
    const { refundPayment } = await import("@/lib/money/credit-notes");
    await expect(refundPayment(org.dataId, fee.invoice_id, { paymentId: refundPay!.id, amount_minor: 25_00 })).rejects.toThrow(/deposit/);
    setScope(other);
    await api(rel.POST, "x", { json: { kind: "refund", method: "bank", amount_minor: 1_00, note: "steal" }, params: { id: before.id }, expect: 404 });
    setScope(org);
  });

  it("records an inspection with photos; the tenant signs it once from the portal", async () => {
    const r = await import("@/app/api/property/inspections/route");
    const one = await import("@/app/api/property/inspections/[id]/route");
    const n = (await api<{ inspection: Id & { items: Array<{ area: string }> } }>(r.POST, "x", { json: { unit_id: unitId, lease_id: lease.id, kind: "move_in", areas: ["Kitchen", "Hall"] }, expect: 201 })).body.inspection;
    await api(one.PATCH, "x", { json: { complete: true, staff_signature: { name: "Sam Staff", typed_confirm: true } }, params: { id: n.id }, expect: 409 });
    await api(one.PATCH, "x", { json: { items: [{ area: "Kitchen", condition: "good", photo_ids: ["not-mine"] }] }, params: { id: n.id }, expect: 404 });
    await api(one.PATCH, "x", { json: { items: [{ area: "Kitchen", condition: "good" }, { area: "Hall", condition: "fair", note: "scuffs" }], staff_signature: { name: "Sam Staff", typed_confirm: true }, complete: true }, params: { id: n.id }, expect: 200 });
    await api(one.PATCH, "x", { json: { notes: "late edit" }, params: { id: n.id }, expect: 409 });
    const { issueShareToken } = await import("@/lib/share-tokens");
    portalToken = (await issueShareToken(org.dataId, "portal", lease.contact_id, 7)).token;
    const portal = await import("@/app/api/p/portal/[token]/rental/route");
    const race = await Promise.all([1, 2].map(() => api(portal.POST, "x", { json: { action: "sign_inspection", inspection_id: n.id, signature: { name: "Tess Tenant", typed_confirm: true } }, params: { token: portalToken } })));
    expect(race.map((x) => x.status).sort()).toEqual([200, 409]);
    const outsider = await sqlOne<{ id: string }>(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email) VALUES ('c-' || md5(random()::text), $1, 'general', 'Out Sider', 'out@example.test') RETURNING id`, [org.dataId]);
    const t2 = (await issueShareToken(org.dataId, "portal", outsider!.id, 7)).token;
    await api(portal.POST, "x", { json: { action: "sign_inspection", inspection_id: n.id, signature: { name: "x", typed_confirm: true } }, params: { token: t2 }, expect: 404 });
    await api(portal.POST, "x", { json: { action: "report", lease_id: lease.id, title: "Not mine", description: "not mine" }, params: { token: t2 }, expect: 404 });
    expect((await api<{ leases: unknown[] }>(portal.GET, "x", { params: { token: t2 }, expect: 200 })).body.leases).toHaveLength(0);
  });

  it("turns a portal request with photos into a ticket and a job; spending above the limit needs approval; the expense is made once", async () => {
    const portal = await import("@/app/api/p/portal/[token]/rental/route");
    const made = await api<{ id: string }>(portal.POST, "x", { json: { action: "report", lease_id: lease.id, title: "Boiler leaking", description: "Water under the boiler", category: "heating", priority: "urgent" }, params: { token: portalToken }, expect: 201 });
    const id = made.body.id;
    const f = new FormData();
    f.set("request_id", id);
    f.set("photo", new File([PNG], "leak.png", { type: "image/png" }));
    const { NextRequest } = await import("next/server");
    const up = await call(portal.POST, new NextRequest("http://localhost/x", { method: "POST", body: f }), { token: portalToken });
    expect(up.status).toBe(201);
    const view = await api<{ repairs: Array<{ id: string; photos: number; status: string }>; leases: Array<{ balance_minor: number }> }>(portal.GET, "x", { params: { token: portalToken }, expect: 200 });
    expect(view.body.repairs[0]).toMatchObject({ id, photos: 1, status: "new" });
    expect(JSON.stringify(view.body)).not.toMatch(/estimate_minor|approval|bill_to|supplier|"notes_internal"/);
    const m = await import("@/app/api/property/maintenance/[id]/route");
    const act = (json: Record<string, unknown>, expected: number) => api<{ request: { status: string; approval_status: string; job_id: string | null; ticket_id: string | null; expense_id: string | null }; error?: string }>(m.POST, "x", { json, params: { id }, expect: expected });
    expect((await act({ action: "estimate", estimate_minor: 350_00 }, 200)).body.request).toMatchObject({ status: "awaiting_approval", approval_status: "pending" });
    const staff = await sqlOne<{ id: string }>(`INSERT INTO staff_profiles (id, user_id, display_name) VALUES ('s-' || md5(random()::text), $1, 'Fixer') RETURNING id`, [org.dataId]);
    await act({ action: "assign", staff_id: staff!.id }, 409);
    setScope(org, { role: "member" });
    await act({ action: "approve" }, 403);
    setScope(org);
    await act({ action: "approve" }, 200);
    const assigned = await act({ action: "assign", staff_id: staff!.id, scheduled_start: hour(24), scheduled_end: hour(25) }, 200);
    expect(assigned.body.request.job_id).toBeTruthy();
    expect(assigned.body.request.ticket_id).toBeTruthy();
    await act({ action: "complete", cost_minor: 400_00 }, 409); // more than was approved
    await act({ action: "approve" }, 200);
    const race = await Promise.all([1, 2].map(() => api(m.POST, "x", { json: { action: "complete", cost_minor: 400_00 }, params: { id } })));
    expect(race.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await sql(`SELECT id FROM expenses WHERE user_id = $1 AND ref_kind = 'property_repair' AND ref_id = $2`, [org.dataId, id])).toHaveLength(1);
    await expectEvent(org.dataId, "maintenance.completed", id);
    // Billed to the tenant: one extra charge on their account.
    const list = await import("@/app/api/property/maintenance/route");
    const t = (await api<{ request: Id }>(list.POST, "x", { json: { property_id: propertyId, unit_id: unitId, lease_id: lease.id, title: "Lost key", bill_to: "tenant" }, expect: 201 })).body.request;
    await api(m.POST, "x", { json: { action: "complete", cost_minor: 30_00 }, params: { id: t.id }, expect: 200 });
    expect((await leaseDetail(lease.id)).charges.filter((c) => c.kind === "maintenance").map((c) => c.amount_minor)).toEqual([30_00]);
  });

  it("closes an owner month once, splits by share after fee and repairs, carries balances and pays once", async () => {
    const last = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 15));
    const period = last.toISOString().slice(0, 7);
    const prior = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - 1, 15)).toISOString().slice(0, 7);
    // Move what was collected and spent into last month.
    await sql(`UPDATE invoice_payments SET created_at = $2 WHERE invoice_id IN (SELECT invoice_id FROM prop_charges WHERE user_id = $1 AND invoice_id IS NOT NULL)`, [org.dataId, last.toISOString()]);
    await sql(`UPDATE prop_maintenance SET completed_at = $2 WHERE user_id = $1 AND status = 'done'`, [org.dataId, last.toISOString()]);
    const r = await import("@/app/api/property/owner-statements/route");
    await api(r.POST, "x", { json: { property_id: propertyId, period_key: new Date().toISOString().slice(0, 7) }, expect: 409 });
    await api(r.POST, "x", { json: { property_id: propertyId, period_key: prior }, expect: 201 });
    const race = await Promise.all([1, 2].map(() => api<{ statements: Array<{ id: string; owner_id: string; net_minor: number; payable_minor: number; collected_minor: number; fee_minor: number; costs_minor: number }> }>(r.POST, "x", { json: { property_id: propertyId, period_key: period } })));
    expect(race.map((x) => x.status).sort()).toEqual([201, 409]);
    const st = race.find((x) => x.status === 201)!.body.statements;
    // 110 rent + 25 late fee collected; 10% fee; 400 repair billed to the owner.
    const sum = (k: "collected_minor" | "fee_minor" | "costs_minor" | "net_minor") => st.reduce((a, s) => a + s[k], 0);
    expect([sum("collected_minor"), sum("fee_minor"), sum("costs_minor"), sum("net_minor")]).toEqual([135_00, 13_50, 400_00, -278_50]);
    const a = st.find((s) => s.owner_id === ownerA)!;
    expect(a.net_minor).toBe(-208_88 + 0);
    const pay = await import("@/app/api/property/owner-statements/[id]/payout/route");
    await api(pay.POST, "x", { json: { method: "bank", paid_on: day(0) }, params: { id: a.id }, expect: 409 });
    await sweepLedger();
    expect(await ledgerNet("owner_payable")).toBe(278_50);
    // A good month covers it: only the rest is payable, once.
    await sql(`UPDATE prop_owner_statements SET payable_minor = 100_00, net_minor = 100_00 WHERE id = $1`, [a.id]);
    const two = await Promise.all([1, 2].map(() => api(pay.POST, "x", { json: { method: "bank", reference: "FP-1", paid_on: day(0) }, params: { id: a.id } })));
    expect(two.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await sql(`SELECT id FROM prop_payouts WHERE user_id = $1`, [org.dataId])).toHaveLength(1);
    await sweepLedger();
    await sweepLedger();
    expect(await ledgerNet("owner_payable")).toBe(278_50 + 100_00);
    const csv = await import("@/app/api/property/owner-statements/[id]/route");
    const file = await api<string>(csv.GET, "x", { query: { format: "csv" }, params: { id: a.id }, expect: 200 });
    expect(String(file.body)).toContain("Management fee");
  });

  it("enforces notice periods, carries the deposit into a renewal and ends the lease", async () => {
    await leaseAction(lease.id, { action: "give_notice", by: "tenant", given_on: day(0), end_date: day(10) }, 409);
    const renewal = (await leaseAction(lease.id, { action: "renew", end_date: day(700), rent_minor: 330_00 }, 200)).body.lease;
    expect(renewal.start_date).toBe(day(346));
    await leaseAction(lease.id, { action: "renew", end_date: day(800) }, 409);
    await leaseAction(renewal.id, { action: "mark_signed", note: "renewal letter" }, 200);
    await leaseAction(lease.id, { action: "give_notice", by: "tenant", given_on: day(0), end_date: day(40) }, 200);
    await leaseAction(lease.id, { action: "end", ended_on: day(0) }, 200);
    await sql(`UPDATE prop_leases SET start_date = CURRENT_DATE + 1 WHERE id = $1`, [renewal.id]);
    const { sweepLeases } = await import("@/lib/property/leasing");
    await sweepLeases(new Date(Date.now() + 2 * 86_400_000));
    const d = await leaseDetail(renewal.id);
    expect(d.lease.status).toBe("active");
    expect(d.deposit?.held_minor).toBe(75_00);
    await expectEvent(org.dataId, "lease.ended", lease.id);
    await leaseAction(renewal.id, { action: "end", ended_on: day(2) }, 200);
  });

  const pub = (path: string) => `/api/property/public/${org.slug}/${staySlug}/${path}`;
  const guestIp = () => ({ "x-forwarded-for": `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  const quote = async (checkIn: string, checkOut: string, expected = 200) => {
    const r = await import("@/app/api/property/public/[org]/[unit]/availability/route");
    return api<{ taken: string[]; available: boolean; quote: { total_minor: number; tax_minor: number } }>(r.GET, pub("availability"), { query: { check_in: checkIn, check_out: checkOut, guests: "2" }, params: { org: org.slug, unit: staySlug }, headers: guestIp(), expect: expected });
  };
  const book = async (checkIn: string, checkOut: string, total: number, email = `guest-${Math.random().toString(36).slice(2)}@example.test`) => {
    const r = await import("@/app/api/property/public/[org]/[unit]/book/route");
    return api<Book>(r.POST, pub("book"), { json: { check_in: checkIn, check_out: checkOut, guests: 2, name: "Gia Guest", email, expected_total_minor: total, accept_terms: true }, params: { org: org.slug, unit: staySlug }, headers: guestIp() });
  };
  const payStay = async (url: string) => {
    const pay = await import("@/app/api/p/pay/[token]/route");
    const token = url.split("/p/pay/")[1].split("?")[0];
    return api<{ status: string }>(pay.POST, "x", { json: { outcome: "success" }, params: { token }, headers: guestIp(), expect: 200 });
  };
  const guest = async (path: string, json?: Record<string, unknown>, expected = 200) => {
    const r = await import("@/app/api/property/guest/[token]/route");
    const token = path.split("/").pop() as string;
    return api<{ stay: { status: string; instructions: string | null; address: string | null; refund_minor: number; refund_if_cancelled_minor: number; pay_path: string | null; register: unknown[] } }>(json ? r.POST : r.GET, "x", { ...(json ? { json } : {}), params: { token }, headers: guestIp(), expect: expected });
  };
  let booked: Book;
  let arrive: string;
  let leave: string;

  it("prices on the server and lets exactly one of several concurrent guests have overlapping nights", async () => {
    expect((await quote(day(30), day(31), 422)).body).toMatchObject({ error: "min_nights", limit: 2 });
    const q = await quote(day(30), day(33));
    // 3 × 100 + 50 cleaning, 10% tax, levy 1 × 3 nights × 2 guests.
    expect(q.body.quote).toMatchObject({ tax_minor: 35_00, total_minor: 391_00 });
    expect((await book(day(30), day(33), 1)).body.error).toBe("price_changed");
    const race = await Promise.all([book(day(30), day(33), 391_00), book(day(31), day(34), 391_00), book(day(30), day(33), 391_00), book(day(32), day(35), 391_00)]);
    expect(race.map((x) => x.status).sort()).toEqual([201, 409, 409, 409]);
    booked = race.find((x) => x.status === 201)!.body;
    const won = [[30, 33], [31, 34], [30, 33], [32, 35]][race.findIndex((x) => x.status === 201)];
    [arrive, leave] = [day(won[0]), day(won[1])];
    const nights = await sql<{ night: string }>(`SELECT night::text AS night FROM prop_stay_nights WHERE user_id = $1 AND unit_id = $2`, [org.dataId, stayUnitId]);
    expect(nights).toHaveLength(3);
    expect(new Set(nights.map((n) => n.night)).size).toBe(3);
    expect((await sql(`SELECT id FROM prop_stays WHERE user_id = $1 AND status = 'held'`, [org.dataId]))).toHaveLength(1);
  });

  it("shows check-in instructions and the address only after payment; the guest register is saved", async () => {
    const before = await guest(booked.booking_path);
    expect(before.body.stay).toMatchObject({ status: "held", instructions: null, address: null });
    expect(before.body.stay.pay_path).toContain("/p/pay/");
    await guest(booked.booking_path, { action: "register", guests: [{ full_name: "Gia" }] }, 409);
    expect((await payStay(booked.pay_url)).body.status).toBe("paid");
    const after = await guest(booked.booking_path);
    expect(after.body.stay).toMatchObject({ status: "confirmed", instructions: "Key safe 4321" });
    expect(after.body.stay.address).toContain("Secret Street");
    const stay = await sqlOne<{ id: string }>(`SELECT id FROM prop_stays WHERE user_id = $1 AND code = $2`, [org.dataId, booked.code]);
    await expectEvent(org.dataId, "stay.booked", stay!.id);
    await guest(booked.booking_path, { action: "register", guests: [{ full_name: "A" }, { full_name: "B" }, { full_name: "C" }] }, 422);
    await guest(booked.booking_path, { action: "register", guests: [{ full_name: "Gia Guest", document_type: "passport", document_last4: "12345" }] }, 400);
    expect((await guest(booked.booking_path, { action: "register", guests: [{ full_name: "Gia Guest", nationality: "GB", document_type: "passport", document_last4: "1234" }] })).body.stay.register).toHaveLength(1);
    const hk = await import("@/app/api/property/housekeeping/route");
    const tasks = await api<{ tasks: Array<Id & { due_on: string; status: string }> }>(hk.GET, "x", { query: { from: day(30), to: day(40) }, expect: 200 });
    expect(tasks.body.tasks.map((t) => t.due_on)).toEqual([leave]);
    const hk1 = await import("@/app/api/property/housekeeping/[id]/route");
    await api(hk1.PATCH, "x", { json: { status: "done" }, params: { id: tasks.body.tasks[0].id }, expect: 200 });
    await api(hk1.PATCH, "x", { json: { staff_id: "someone-else" }, params: { id: tasks.body.tasks[0].id }, expect: 404 });
    await guest("/stay/x/booking/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", undefined, 404);
  });

  it("a guest cancels once under the policy; the dates open again and the books net to what was kept", async () => {
    // Arrival in 3 days under "moderate" keeps half.
    const q = await quote(day(3), day(5));
    const b = await book(day(3), day(5), q.body.quote.total_minor);
    expect(b.status).toBe(201);
    await payStay(b.body.pay_url);
    const total = b.body.total_minor;
    expect((await guest(b.body.booking_path)).body.stay.refund_if_cancelled_minor).toBe(Math.floor(total / 2));
    const r = await import("@/app/api/property/guest/[token]/route");
    const token = b.body.booking_path.split("/").pop() as string;
    const race = await Promise.all([1, 2, 3].map(() => api(r.POST, "x", { json: { action: "cancel" }, params: { token }, headers: guestIp() })));
    expect(race.filter((x) => x.status === 200)).toHaveLength(1);
    const s = await sqlOne<{ status: string; refund_minor: string; refund_status: string; invoice_id: string }>(`SELECT status, refund_minor, refund_status, invoice_id FROM prop_stays WHERE user_id = $1 AND code = $2`, [org.dataId, b.body.code]);
    expect(s).toMatchObject({ status: "cancelled", refund_status: "refunded" });
    expect(Number(s?.refund_minor)).toBe(Math.floor(total / 2));
    const pays = await sqlOne<{ r: string }>(`SELECT SUM(refunded_minor) AS r FROM invoice_payments WHERE invoice_id = $1`, [s!.invoice_id]);
    expect(Number(pays?.r)).toBe(Math.floor(total / 2));
    const cn = await sql<{ total_minor: string }>(`SELECT total_minor FROM credit_notes WHERE user_id = $1 AND invoice_id = $2`, [org.dataId, s!.invoice_id]);
    expect(cn.map((c) => Number(c.total_minor))).toEqual([Math.floor(total / 2)]);
    expect((await quote(day(3), day(5))).body.available).toBe(true);
    await sweepLedger();
    const ar = await sqlOne<{ s: string | null }>(`SELECT SUM(l.debit_minor - l.credit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id WHERE l.user_id = $1 AND a.system_key = 'ar' AND (e.source_id = $2 OR e.source_id IN (SELECT id FROM invoice_payments WHERE invoice_id = $2) OR e.source_id IN (SELECT id FROM credit_notes WHERE invoice_id = $2))`, [org.dataId, s!.invoice_id]);
    expect(Number(ar?.s)).toBe(0);
  });

  it("expires unpaid holds; money that lands late re-takes free dates and is refunded when they are gone", async () => {
    const q = await quote(day(60), day(62));
    const total = q.body.quote.total_minor;
    const { expireStayHolds } = await import("@/lib/property/stays");
    const hold = async () => {
      const b = await book(day(60), day(62), total);
      expect(b.status).toBe(201);
      await sql(`UPDATE prop_stays SET hold_expires_at = NOW() - INTERVAL '1 minute' WHERE user_id = $1 AND code = $2`, [org.dataId, b.body.code]);
      await Promise.all([expireStayHolds(), expireStayHolds()]);
      expect((await sqlOne<{ status: string }>(`SELECT status FROM prop_stays WHERE user_id = $1 AND code = $2`, [org.dataId, b.body.code]))?.status).toBe("expired");
      return b.body;
    };
    const first = await hold();
    const second = await hold();
    await payStay(first.pay_url);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM prop_stays WHERE user_id = $1 AND code = $2`, [org.dataId, first.code]))?.status).toBe("confirmed");
    await payStay(second.pay_url);
    expect(await sqlOne<{ status: string; refund_status: string; refund_minor: string }>(`SELECT status, refund_status, refund_minor::text AS refund_minor FROM prop_stays WHERE user_id = $1 AND code = $2`, [org.dataId, second.code])).toMatchObject({ status: "expired", refund_status: "refunded", refund_minor: String(total) });
    expect(await sql(`SELECT id FROM prop_stay_nights WHERE user_id = $1 AND unit_id = $2 AND night = $3::date`, [org.dataId, stayUnitId, day(60)])).toHaveLength(1);
  });

  it("imports calendars through the address guard and exports taken dates without names", async () => {
    const feeds = await import("@/app/api/property/feeds/route");
    for (const url of ["http://example.com/a.ics", "https://127.0.0.1/a.ics", "https://localhost/a.ics", "https://169.254.169.254/latest", "https://user:pw@example.com/a.ics", "https://intranet.local/a.ics"]) {
      vi.stubEnv("WEBHOOKS_ALLOW_INSECURE", "");
      await api(feeds.POST, "x", { json: { unit_id: stayUnitId, name: "Bad", url }, expect: 422 });
    }
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", process.env.CREDENTIAL_ENCRYPTION_KEY || Buffer.alloc(32, 7).toString("base64"));
    const { addFeed, syncFeed } = await import("@/lib/property/ics");
    const publicHost = async () => [{ address: "93.184.216.34" }];
    const feed = await addFeed(org.dataId, { unit_id: stayUnitId, name: "Other site", url: "https://calendars.example.com/secret-123.ics" }, { lookup: publicHost });
    expect(JSON.stringify(feed)).not.toContain("secret-123");
    const row = await sqlOne<{ url_enc: string }>(`SELECT url_enc FROM prop_ics_feeds WHERE id = $1`, [feed.id]);
    expect(row?.url_enc).not.toContain("secret-123");
    const compact = (d: string) => d.replace(/-/g, "");
    const text = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:z\r\nDTSTART;VALUE=DATE:${compact(day(90))}\r\nDTEND;VALUE=DATE:${compact(day(93))}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      return new Response(text, { status: 200 });
    }) as typeof fetch;
    expect(await syncFeed(org.dataId, feed.id, { lookup: publicHost, fetchImpl })).toMatchObject({ imported: 1 });
    // The host now resolves to a private address: refused at fetch time, and the blocks already imported stay.
    await expect(syncFeed(org.dataId, feed.id, { lookup: async () => [{ address: "10.0.0.5" }], fetchImpl })).rejects.toThrow(/private/);
    expect((await quote(day(91), day(94))).body.available).toBe(false);
    expect((await book(day(91), day(94), (await quote(day(91), day(94))).body.quote.total_minor)).status).toBe(409);
    expect((await quote(day(93), day(95))).body.available).toBe(true);
    const ics = await import("@/app/api/property/units/[id]/ics/route");
    const url = (await api<{ url: string }>(ics.POST, "x", { params: { id: stayUnitId }, expect: 201 })).body.url;
    const out = await import("@/app/api/property/ics/[token]/route");
    const token = url.split("/").pop() as string;
    const body = String((await api<string>(out.GET, "x", { params: { token }, expect: 200 })).body);
    expect(body).toContain(`DTSTART;VALUE=DATE:${compact(arrive)}`);
    expect(body).not.toContain(compact(day(90)));
    expect(body).not.toMatch(/Gia|Guest|example\.test/);
    await api(out.GET, "x", { params: { token: "A".repeat(32) }, expect: 404 });
    vi.unstubAllEnvs();
  });

  it("hires out equipment without promising a unit twice, shared with equipment checkouts", async () => {
    const products = await import("@/app/api/products/route");
    const p = (await api<{ product: Id }>(products.POST, "/api/products", { json: { name: "Drill", unit_price_minor: 100_00, currency: "USD", track_stock: true, stock_on_hand: 2 }, expect: 201 })).body.product;
    await sql(`UPDATE products SET track_stock = TRUE, stock_on_hand = 2 WHERE id = $1`, [p.id]);
    await sql(`UPDATE stock_levels SET on_hand = 2 WHERE user_id = $1 AND product_id = $2`, [org.dataId, p.id]);
    const items = await import("@/app/api/property/hire/items/route");
    const item = (await api<{ item: Id & { qty: number } }>(items.POST, "x", { json: { kind: "equipment", name: "Drill", product_id: p.id, daily_minor: 40_00, deposit_minor: 100_00, usage_unit: "hours", included_per_day: 8, overage_minor: 5_00, late_hourly_minor: 10_00 }, expect: 201 })).body.item;
    expect(item.qty).toBe(2);
    await api(items.POST, "x", { json: { kind: "equipment", name: "Again", product_id: p.id, daily_minor: 1 }, expect: 409 });
    const bookings = await import("@/app/api/property/hire/bookings/route");
    const reserve = (from: number, to: number) => api<{ booking: Id & { total_minor: number; deposit_id: string } }>(bookings.POST, "x", { json: { item_id: item.id, customer_name: "Hal Hirer", customer_email: "hal@example.test", starts_at: hour(from), ends_at: hour(to) } });
    const race = await Promise.all([reserve(24, 72), reserve(24, 72), reserve(30, 60), reserve(48, 96)]);
    expect(race.map((x) => x.status).sort()).toEqual([201, 201, 409, 409]);
    const [a, b] = race.filter((x) => x.status === 201).map((x) => x.body.booking);
    expect((await reserve(100, 120)).status).toBe(201);
    // Equipment checkout: nothing left until Thursday, but a checkout returned before the hire starts is fine.
    const eq = await import("@/app/api/equipment/route");
    await api(eq.POST, "/api/equipment", { json: { product_id: p.id, qty: 1, due_back_at: hour(50) }, expect: 409 });
    await api(eq.POST, "/api/equipment", { json: { product_id: p.id, qty: 1, due_back_at: hour(50), ref_kind: "hire", ref_id: "made-up" }, expect: 409 });
    expect(Number((await sqlOne<{ r: number }>(`SELECT stock_reserved AS r FROM products WHERE id = $1`, [p.id]))?.r)).toBe(0);
    const co = await api<{ checkout: Id }>(eq.POST, "/api/equipment", { json: { product_id: p.id, qty: 1, due_back_at: hour(3) }, expect: 201 });
    expect((await reserve(1, 2)).status).toBe(201);
    expect((await reserve(1, 2)).status).toBe(409);
    await api(eq.PATCH, "/api/equipment", { query: { id: co.body.checkout.id }, expect: 200 });

    const one = await import("@/app/api/property/hire/bookings/[id]/route");
    const act = (id: string, json: Record<string, unknown>, expected?: number) => api<{ booking: { status: string; extra_minor: number; damage_minor: number; final_invoice_id: string }; deposit: Deposit | null; error?: string }>(one.POST, "x", { json, params: { id }, ...(expected ? { expect: expected } : {}) });
    await act(a.id, { action: "check_out", reading: 10, condition: { notes: "ok" } }, 409); // deposit not paid
    const dep = await sqlOne<{ invoice_id: string }>(`SELECT invoice_id FROM prop_deposits WHERE id = $1`, [a.deposit_id]);
    await settle(dep!.invoice_id, 100_00, "HIRE-DEP");
    const outs = await Promise.all([1, 2].map(() => act(a.id, { action: "check_out", reading: 10, condition: { notes: "ok", signature: { name: "Hal", typed_confirm: true } } })));
    expect(outs.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await sql(`SELECT id FROM equipment_checkouts WHERE user_id = $1 AND ref_kind = 'hire' AND ref_id = $2 AND returned_at IS NULL`, [org.dataId, a.id])).toHaveLength(1);
    await act(a.id, { action: "check_in", reading: 5, condition: {} }, 422);
    const ins = await Promise.all([1, 2].map(() => act(a.id, { action: "check_in", reading: 40, condition: { marks: ["cracked case"] }, damage_minor: 60_00, damage_note: "case" })));
    expect(ins.map((x) => x.status).sort()).toEqual([200, 409]);
    const done = ins.find((x) => x.status === 200)!.body;
    // 30 hours used, 16 included over two days: 14 × 5.
    expect(done.booking).toMatchObject({ status: "returned", extra_minor: 70_00, damage_minor: 60_00 });
    expect(await sql(`SELECT id FROM equipment_checkouts WHERE user_id = $1 AND ref_kind = 'hire' AND ref_id = $2 AND returned_at IS NULL`, [org.dataId, a.id])).toHaveLength(0);
    const rel = await import("@/app/api/property/deposits/[id]/route");
    await api(rel.POST, "x", { json: { kind: "deduct", invoice_id: done.booking.final_invoice_id, amount_minor: 100_00, note: "damage" }, params: { id: a.deposit_id }, expect: 201 });
    expect((await sqlOne<{ paid_minor: string; status: string }>(`SELECT paid_minor, status FROM invoices WHERE id = $1`, [done.booking.final_invoice_id]))).toMatchObject({ status: "partially_paid", paid_minor: "10000" });
    await act(b.id, { action: "cancel" }, 200);
    setScope(other);
    await act(b.id, { action: "cancel" }, 404);
    setScope(org);
  });

  it("refunds a deposit paid online through the provider, once, and the ledger follows", async () => {
    await sweepLedger();
    const held = await ledgerNet("deposits_held");
    const { ensureDeposit, depositFor } = await import("@/lib/property/deposits");
    const d = await ensureDeposit(org.dataId, { refKind: "lease", refId: "online-deposit", contactId: lease.contact_id, currency: "USD", amountMinor: 300_00, dueDate: day(0), label: "Deposit", send: false });
    const { createPayLink } = await import("@/lib/money/invoices");
    await payStay((await createPayLink(org.dataId, d!.invoice_id!)).url);
    expect((await depositFor(org.dataId, "lease", "online-deposit"))?.held_minor).toBe(300_00);
    const rel = await import("@/app/api/property/deposits/[id]/route");
    const race = await Promise.all([1, 2].map(() => api(rel.POST, "x", { json: { kind: "refund", method: "provider", amount_minor: 300_00, note: "move out" }, params: { id: d!.id } })));
    expect(race.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(Number((await sqlOne<{ r: string }>(`SELECT SUM(refunded_minor) AS r FROM invoice_payments WHERE invoice_id = $1`, [d!.invoice_id]))?.r)).toBe(300_00);
    await sweepLedger();
    expect(await ledgerNet("deposits_held")).toBe(held);
    const dup = await sql(`SELECT source_kind, source_id, source_event_id, COUNT(*) FROM journal_entries WHERE user_id = $1 GROUP BY 1, 2, 3 HAVING COUNT(*) > 1`, [org.dataId]);
    expect(dup).toHaveLength(0);
    const bal = await sqlOne<{ d: string }>(`SELECT SUM(debit_minor - credit_minor) AS d FROM journal_lines WHERE user_id = $1`, [org.dataId]);
    expect(Number(bal?.d)).toBe(0);
  });

  it("reports occupancy and revenue per unit, and serves the public API and dataset", async () => {
    const r = await import("@/app/api/property/reports/route");
    const rep = await api<{ report: { units: Array<{ unit_id: string; occupancy_pct: number; let_nights: number; stay_nights: number; revenue_minor: number }> } }>(r.GET, "x", { query: { from: day(-30), to: day(40) }, expect: 200 });
    const flat = rep.body.report.units.find((u) => u.unit_id === unitId)!;
    expect(flat.let_nights).toBeGreaterThanOrEqual(21);
    expect(flat.revenue_minor).toBeGreaterThanOrEqual(310_00);
    const cottage = rep.body.report.units.find((u) => u.unit_id === stayUnitId)!;
    expect(cottage.stay_nights).toBe(3);
    const overview = await import("@/app/api/property/overview/route");
    await call(overview.GET as never, req("/api/property/overview"), {}, 200);
    const { getTool } = await import("@/lib/agents/registry");
    const { ensureToolsLoaded } = await import("@/lib/agents/tools");
    ensureToolsLoaded();
    const t = getTool("property.availability")!;
    const out = await t.run({ userId: org.dataId } as never, { from: arrive, to: leave, include_hire: true } as never);
    expect(out.ok).toBe(true);
    expect(JSON.stringify(out.data)).toContain(`"taken":["${arrive}"`);
  });
});
