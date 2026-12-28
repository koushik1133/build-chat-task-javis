/**
 * Employee spend end-to-end: policy + line manager → crew link (staff) snaps a
 * receipt and files lines from the phone → policy flags → submit (claim.submitted)
 * → manager approves partially (rejects the receipt-less line) → finance approves
 * (claim.approved) → finance expenses created, billable line attached to an
 * invoice → reimbursement batch → payout CSV → paid (claim.paid). Plus duplicate
 * detection across staff, corporate-card CSV matching, cron reminders/escalation.
 */
import { randomUUID } from "crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { BASE, api, call, cleanupDataIds, createTestOrg, describeDb, expectEvent, setScope, sql, sqlOne, type TestOrg } from "./setup";

process.env.ATTACHMENTS_LOCAL_DIR = mkdtempSync(join(tmpdir(), "kh-spend-"));

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Violation { code: string; severity: string }
interface Item { id: string; kind: string; amount_minor: number; status: string; violations: Violation[]; expense_id: string | null; paid_by: string; receipt_attachment_id: string | null }
interface Claim { id: string; status: string; total_minor: number; approved_minor: number; reimbursable_minor: number; flag_count: number; approval_stage: string | null; approver_user_ids: string[]; staff_id: string | null; items: Item[]; can_decide: boolean }

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const DAY = "2026-11-04"; // a Wednesday

describeDb("spend flow", () => {
  let org: TestOrg;
  let benId: string;
  let miaId: string;
  const miaUser = `itest-user-mia-${randomUUID()}`;
  const randyUser = `itest-user-randy-${randomUUID()}`;
  let projectId: string;
  let token: string;
  let claimId: string;
  let receiptId: string;
  let bistroItem: Item;
  let shopItem: Item;
  let ownerClaimId: string;
  let batchId: string;

  beforeAll(async () => {
    org = await createTestOrg("spend");
    setScope(org);
    for (const [user, role] of [[miaUser, "member"], [randyUser, "member"]] as const) {
      await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, accepted_at) VALUES ($1, $2, $3, $4, 'active', NOW())`, [randomUUID(), org.orgId, user, role]);
    }
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("401 without a session", async () => {
    setScope(null);
    const claims = await import("@/app/api/spend/claims/route");
    await api(claims.GET, "/api/spend/claims", { expect: 401 });
    setScope(org);
  });

  it("sets up staff, line manager, project and the expense policy", async () => {
    const staff = await import("@/app/api/workforce/staff/route");
    const mgrMembership = await sqlOne<{ id: string }>(`SELECT id FROM memberships WHERE org_id = $1 AND user_id = $2`, [org.orgId, miaUser]);
    const mia = await api<{ staff: { id: string } }>(staff.POST, "/api/workforce/staff", { json: { display_name: "Mia Manager", membership_id: mgrMembership?.id }, expect: 201 });
    const ben = await api<{ staff: { id: string } }>(staff.POST, "/api/workforce/staff", { json: { display_name: "Ben Field", email: `ben-${org.slug}@example.test` }, expect: 201 });
    miaId = mia.body.staff.id;
    benId = ben.body.staff.id;

    const managers = await import("@/app/api/spend/managers/route");
    await api(managers.PUT, "/api/spend/managers", { method: "PUT", json: { staff_id: benId, manager_id: benId }, expect: 400 });
    await api(managers.PUT, "/api/spend/managers", { method: "PUT", json: { staff_id: benId, manager_id: miaId }, expect: 200 });
    expect((await sqlOne<{ manager_id: string }>(`SELECT manager_id FROM staff_profiles WHERE id = $1`, [benId]))?.manager_id).toBe(miaId);

    const projects = await import("@/app/api/projects/route");
    projectId = (await api<{ project: { id: string } }>(projects.POST, "/api/projects", { json: { name: "Kitchen refit" }, expect: 201 })).body.project.id;

    const policy = await import("@/app/api/spend/policy/route");
    const cfg = {
      currency: "USD",
      categories: [
        { key: "meals", label: "Meals", per_day_limit_minor: 5000 },
        { key: "materials", label: "Materials" },
        { key: "other", label: "Other" },
        { key: "mileage", label: "Mileage" },
        { key: "per_diem", label: "Per diem" },
      ],
      receipt_required_above_minor: 2500,
      mileage: { unit: "km", rates: { car: 30 } },
      approval: { finance_approval: true },
    };
    await api(policy.PUT, "/api/spend/policy", { method: "PUT", json: { config: { ...cfg, categories: [cfg.categories[0], cfg.categories[0]] } }, expect: 400 });
    setScope(org, { role: "member", userId: randyUser });
    await api(policy.PUT, "/api/spend/policy", { method: "PUT", json: { config: cfg }, expect: 403 });
    setScope(org);
    const saved = await api<{ policy: { config: { approval: { finance_approval: boolean; escalate_after_days: number } } } }>(policy.PUT, "/api/spend/policy", { method: "PUT", json: { config: cfg }, expect: 200 });
    expect(saved.body.policy.config.approval).toMatchObject({ finance_approval: true, escalate_after_days: 3 });
  });

  it("crew link (staff) snaps a receipt and files lines from the phone, with policy flags", async () => {
    const links = await import("@/app/api/team/crew-links/route");
    const c = await api<{ url: string }>(links.POST, "/api/team/crew-links", { json: { label: "Ben's phone", staff_id: benId, expiresDays: 7 }, expect: 201 });
    token = c.body.url.split("/m/")[1];
    setScope(null);
    const crew = await import("@/app/api/m/[token]/expenses/route");
    const first = await api<{ enabled: boolean; draft: unknown; categories: Array<{ key: string }> }>(crew.GET, `/api/m/${token}/expenses`, { params: { token }, expect: 200 });
    expect(first.body.enabled).toBe(true);
    expect(first.body.draft).toBeNull();
    expect(first.body.categories.map((x) => x.key)).not.toContain("mileage");
    await api(crew.GET, `/api/m/bogus/expenses`, { params: { token: "bogus" }, expect: 404 });

    // Receipt upload (multipart). A file that is not an image/PDF is refused.
    const upload = async (bytes: Buffer, name: string, type: string, wanted: number) => {
      const fd = new FormData();
      fd.set("file", new File([new Uint8Array(bytes)], name, { type }));
      return call<{ claim_id: string; attachment_id: string; suggestion: { source: string; needs_confirmation: boolean } }>(crew.POST, new NextRequest(new URL(`/api/m/${token}/expenses`, BASE), { method: "POST", body: fd }), { token }, wanted);
    };
    await upload(Buffer.from("not a receipt"), "notes.txt", "text/plain", 415);
    const up = await upload(PNG, "bistro.png", "image/png", 201);
    claimId = up.body.claim_id;
    receiptId = up.body.attachment_id;
    expect(up.body.suggestion).toMatchObject({ source: "manual", needs_confirmation: true });
    expect(await sqlOne(`SELECT entity_kind, content_type FROM attachments WHERE id = $1`, [receiptId])).toMatchObject({ entity_kind: "expense_claim", content_type: "image/png" });

    const add = (item: Record<string, unknown>, wanted = 201) => api<{ claim: Claim }>(crew.POST, `/api/m/${token}/expenses`, { json: { action: "add_item", item }, params: { token }, expect: wanted });
    await add({ kind: "expense", spent_on: DAY, merchant: "Casino", category: "gambling", amount_minor: 1000 }); // disallowed → blocks submit later
    await add({ kind: "expense", spent_on: "2026-02-30", merchant: "X", category: "meals", amount_minor: 100 }, 400);
    await add({ kind: "expense", spent_on: DAY, merchant: "Corner Bistro", category: "meals", amount_minor: 6200, tax_minor: 620, receipt_attachment_id: receiptId, billable: true, project_id: projectId });
    await add({ kind: "expense", spent_on: DAY, merchant: "Corner Shop", category: "materials", amount_minor: 3000 });
    const last = await add({ kind: "mileage", spent_on: DAY, mileage_from: "Depot", mileage_to: "Site", distance: 42, vehicle: "car" });
    const claim = last.body.claim;
    expect(claim.items).toHaveLength(4);
    bistroItem = claim.items.find((i) => i.amount_minor === 6200) as Item;
    shopItem = claim.items.find((i) => i.amount_minor === 3000) as Item;
    const mileage = claim.items.find((i) => i.kind === "mileage") as Item;
    expect(mileage.amount_minor).toBe(1260);
    expect(bistroItem.violations.map((v) => v.code)).toEqual(["over_limit_day"]);
    expect(shopItem.violations.map((v) => v.code)).toEqual(["missing_receipt"]);
    expect(claim.flag_count).toBe(3);

    // Blocking finding stops submission; remove the line and submit.
    await api(crew.POST, `/api/m/${token}/expenses`, { json: { action: "submit", claim_id: claimId }, params: { token }, expect: 400 });
    const casino = claim.items.find((i) => i.violations.some((v) => v.code === "disallowed_category")) as Item;
    await api(crew.POST, `/api/m/${token}/expenses`, { json: { action: "delete_item", claim_id: claimId, item_id: casino.id }, params: { token }, expect: 200 });
    const sub = await api<{ claim: Claim }>(crew.POST, `/api/m/${token}/expenses`, { json: { action: "submit", claim_id: claimId }, params: { token }, expect: 200 });
    expect(sub.body.claim).toMatchObject({ status: "submitted", approval_stage: "manager", total_minor: 6200 + 3000 + 1260, flag_count: 2 });
    expect((await sqlOne<{ approver_user_ids: string; source: string }>(`SELECT approver_user_ids, source FROM expense_claims WHERE id = $1`, [claimId]))).toMatchObject({ approver_user_ids: JSON.stringify([miaUser]), source: "crew" });
    const evt = await expectEvent(org.dataId, "claim.submitted", claimId);
    expect(evt.entity).toBe("expense_claim");
  });

  it("flags a duplicate filed by someone else (same merchant + amount + date)", async () => {
    setScope(org);
    const claims = await import("@/app/api/spend/claims/route");
    const items = await import("@/app/api/spend/claims/[id]/items/route");
    ownerClaimId = (await api<{ claim: { id: string } }>(claims.POST, "/api/spend/claims", { json: { title: "Owner lunch" }, expect: 201 })).body.claim.id;
    const r = await api<{ claim: Claim }>(items.POST, `/api/spend/claims/${ownerClaimId}/items`, { json: { kind: "expense", spent_on: DAY, merchant: "CORNER BISTRO", category: "meals", amount_minor: 6200 }, params: { id: ownerClaimId }, expect: 201 });
    expect(r.body.claim.items[0].violations.map((v) => v.code)).toEqual(expect.arrayContaining(["duplicate", "over_limit_day", "missing_receipt"]));
    // Receipt ids from another claim are refused.
    await api(items.POST, `/api/spend/claims/${ownerClaimId}/items`, { json: { kind: "expense", spent_on: DAY, merchant: "Y", category: "meals", amount_minor: 100, receipt_attachment_id: receiptId }, params: { id: ownerClaimId }, expect: 400 });
  });

  it("manager approves partially; others cannot see or decide", async () => {
    const claims = await import("@/app/api/spend/claims/route");
    const decide = await import("@/app/api/spend/claims/[id]/decide/route");
    const one = await import("@/app/api/spend/claims/[id]/route");

    setScope(org, { role: "member", userId: randyUser });
    expect((await api<{ claims: Claim[] }>(claims.GET, "/api/spend/claims", { query: { view: "team" }, expect: 200 })).body.claims).toHaveLength(0);
    await api(one.GET, `/api/spend/claims/${claimId}`, { params: { id: claimId }, expect: 404 });
    await api(decide.POST, `/api/spend/claims/${claimId}/decide`, { json: { decision: "approve" }, params: { id: claimId }, expect: 404 });
    setScope(org, { role: "viewer", userId: randyUser });
    await api(decide.POST, `/api/spend/claims/${claimId}/decide`, { json: { decision: "approve" }, params: { id: claimId }, expect: 403 });

    setScope(org, { role: "member", userId: miaUser });
    const queue = await api<{ claims: Claim[] }>(claims.GET, "/api/spend/claims", { query: { view: "team" }, expect: 200 });
    expect(queue.body.claims.map((c) => c.id)).toEqual([claimId]);
    const detail = await api<{ claim: Claim }>(one.GET, `/api/spend/claims/${claimId}`, { params: { id: claimId }, expect: 200 });
    expect(detail.body.claim.can_decide).toBe(true);
    await api(decide.POST, `/api/spend/claims/${claimId}/decide`, { json: { decision: "approve", rejected_items: [{ id: "nope", reason: "x" }] }, params: { id: claimId }, expect: 400 });
    const r = await api<{ result: string; claim: Claim }>(decide.POST, `/api/spend/claims/${claimId}/decide`, { json: { decision: "approve", comment: "Corner shop has no receipt", rejected_items: [{ id: shopItem.id, reason: "No receipt" }] }, params: { id: claimId }, expect: 200 });
    expect(r.body.result).toBe("advanced");
    expect(r.body.claim).toMatchObject({ status: "submitted", approval_stage: "finance", total_minor: 6200 + 1260, approved_minor: 6200 + 1260, reimbursable_minor: 6200 + 1260, can_decide: false });
    expect(r.body.claim.items.find((i) => i.id === shopItem.id)).toMatchObject({ status: "rejected" });
    // Finance step is not Mia's (member, no billing edit) and a second decision on the old step conflicts.
    await api(decide.POST, `/api/spend/claims/${claimId}/decide`, { json: { decision: "approve" }, params: { id: claimId }, expect: 403 });
    const trail = await sql<{ decision: string; rejected_item_ids: string }>(`SELECT decision, rejected_item_ids FROM expense_claim_approvals WHERE claim_id = $1 ORDER BY created_at ASC`, [claimId]);
    expect(trail.map((t) => t.decision)).toEqual(["submitted", "partial"]);
    expect(JSON.parse(trail[1].rejected_item_ids)).toEqual([shopItem.id]);
  });

  it("finance approves → expense rows (billable line to an invoice) + claim.approved", async () => {
    setScope(org);
    const decide = await import("@/app/api/spend/claims/[id]/decide/route");
    const r = await api<{ result: string; expenses_created: number; claim: Claim }>(decide.POST, `/api/spend/claims/${claimId}/decide`, { json: { decision: "approve" }, params: { id: claimId }, expect: 200 });
    expect(r.body).toMatchObject({ result: "approved", expenses_created: 2 });
    expect(r.body.claim).toMatchObject({ status: "approved", approved_minor: 7460, reimbursable_minor: 7460 });
    await expectEvent(org.dataId, "claim.approved", claimId);
    await api(decide.POST, `/api/spend/claims/${claimId}/decide`, { json: { decision: "approve" }, params: { id: claimId }, expect: 409 });

    const expenses = await sql<{ id: string; vendor: string; amount_minor: string; tax_minor: string; billable: boolean; ref_kind: string; ref_id: string; category: string }>(
      `SELECT id, vendor, amount_minor, tax_minor, billable, ref_kind, ref_id, category FROM expenses WHERE user_id = $1 AND id IN (SELECT expense_id FROM expense_claim_items WHERE claim_id = $2) ORDER BY amount_minor DESC`,
      [org.dataId, claimId]
    );
    expect(expenses).toHaveLength(2);
    expect(expenses[0]).toMatchObject({ vendor: "Corner Bistro", amount_minor: "5580", tax_minor: "620", billable: true, ref_kind: "project", ref_id: projectId, category: "meals" });
    expect(expenses[1]).toMatchObject({ vendor: "Mileage", amount_minor: "1260", billable: false, ref_kind: "expense_claim", ref_id: claimId, category: "mileage" });
    await expectEvent(org.dataId, "expense.created", expenses[0].id);
    expect((await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM expense_claim_items WHERE id = $1 AND expense_id IS NULL`, [shopItem.id]))?.n).toBe("1");

    // The billable line flows to an invoice through the existing billables path.
    const contacts = await import("@/app/api/crm/contacts/route");
    const contact = (await api<{ contact: { id: string } }>(contacts.POST, "/api/crm/contacts", { json: { full_name: "Refit Client", email: `client-${org.slug}@example.test` }, expect: 201 })).body.contact;
    const invoices = await import("@/app/api/invoices/route");
    const inv = (await api<{ invoice: { id: string } }>(invoices.POST, "/api/invoices", { json: { contact_id: contact.id, currency: "USD", items: [{ description: "Labour", qty: 1, unit_minor: 10000, tax_rate_bp: 0 }] }, expect: 201 })).body.invoice;
    const billables = await import("@/app/api/invoices/[id]/billables/route");
    const att = await api<{ invoice: { items: Array<{ description: string; unit_minor: number }> }; attached: { expenses: number } }>(billables.POST, `/api/invoices/${inv.id}/billables`, { json: { expenseIds: [expenses[0].id] }, params: { id: inv.id }, expect: 200 });
    expect(att.body.attached.expenses).toBe(1);
    expect(att.body.invoice.items.find((i) => i.description.includes("Corner Bistro"))?.unit_minor).toBe(6200);
  });

  it("reimbursement batch → payout CSV → paid (claim.paid)", async () => {
    const reimb = await import("@/app/api/spend/reimbursements/route");
    const one = await import("@/app/api/spend/reimbursements/[id]/route");
    const claims = await import("@/app/api/spend/claims/route");
    const queue = await api<{ claims: Claim[] }>(claims.GET, "/api/spend/claims", { query: { view: "finance", status: "approved", reimbursable: "1" }, expect: 200 });
    expect(queue.body.claims.map((c) => c.id)).toEqual([claimId]);
    setScope(org, { role: "member", userId: miaUser });
    await api(reimb.POST, "/api/spend/reimbursements", { json: { claim_ids: [claimId], method: "bank_transfer" }, expect: 403 });
    setScope(org);
    const b = await api<{ batch: { id: string; total_minor: number; claim_count: number; status: string } }>(reimb.POST, "/api/spend/reimbursements", { json: { claim_ids: [claimId, ownerClaimId], method: "bank_transfer", reference: "NOV-PAYOUT" }, expect: 201 });
    batchId = b.body.batch.id;
    expect(b.body.batch).toMatchObject({ total_minor: 7460, claim_count: 1, status: "scheduled" });
    await api(reimb.POST, "/api/spend/reimbursements", { json: { claim_ids: [claimId], method: "cash" }, expect: 409 });

    const csv = await api<string>(one.GET, `/api/spend/reimbursements/${batchId}`, { query: { format: "csv" }, params: { id: batchId }, expect: 200 });
    expect(csv.res.headers.get("content-type")).toContain("text/csv");
    const text = String(csv.body);
    expect(text).toContain("Payee,Email,Staff ID,Amount,Currency,Claims,Reference,Method");
    expect(text).toContain(`Ben Field,ben-${org.slug}@example.test,${benId},74.60,USD,${claimId},NOV-PAYOUT,bank_transfer`);

    const paid = await api<{ batch: { status: string; claims: Claim[] } }>(one.POST, `/api/spend/reimbursements/${batchId}`, { json: { action: "mark_paid" }, params: { id: batchId }, expect: 200 });
    expect(paid.body.batch.status).toBe("paid");
    expect(paid.body.batch.claims[0]).toMatchObject({ id: claimId, status: "paid" });
    await expectEvent(org.dataId, "claim.paid", claimId);
    await api(one.POST, `/api/spend/reimbursements/${batchId}`, { json: { action: "mark_paid" }, params: { id: batchId }, expect: 409 });

    // Crew sees the outcome; payroll export carries no payroll-method reimbursement for Ben.
    setScope(null);
    const crew = await import("@/app/api/m/[token]/expenses/route");
    const view = await api<{ recent: Claim[]; draft: unknown }>(crew.GET, `/api/m/${token}/expenses`, { params: { token }, expect: 200 });
    expect(view.body.recent.find((c) => c.id === claimId)?.status).toBe("paid");
    expect(view.body.draft).toBeNull();
    setScope(org);
  });

  it("payroll reimbursements: a payroll-method batch shows up in the payroll export", async () => {
    const { payrollReimbursements } = await import("@/lib/spend/reimburse");
    // Re-point the paid batch to payroll to exercise the payroll hook without a second claim.
    await sql(`UPDATE expense_reimbursements SET method = 'payroll' WHERE id = $1`, [batchId]);
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    expect((await payrollReimbursements(org.dataId, from, to)).get(benId)).toBe(7460);
    const payroll = await import("@/app/api/workforce/payroll/route");
    const today = new Date().toISOString().slice(0, 10);
    const csv = await api<string>(payroll.GET, "/api/workforce/payroll", { query: { from: today, to: today, format: "csv" }, expect: 200 });
    expect(String(csv.body)).toContain("Expense reimbursements");
    expect(String(csv.body)).toContain("74.60");
  });

  it("corporate card CSV import matches the owner's receipt line (re-import is a no-op)", async () => {
    const cards = await import("@/app/api/spend/cards/route");
    const csv = `Date,Description,Amount,Card\n${DAY},CORNER BISTRO LONDON,62.00,**** 4242\n2026-11-05,REFUND,-5.00,4242\n2026-11-06,UNKNOWN VENDOR,9.99,4242\n`;
    const r = await api<{ result: { inserted: number; matched: number; skipped: number; duplicates: number } }>(cards.POST, "/api/spend/cards", { json: { csv, currency: "USD" }, expect: 201 });
    expect(r.body.result).toMatchObject({ inserted: 2, matched: 1, skipped: 1, duplicates: 0 });
    const again = await api<{ result: { inserted: number; duplicates: number } }>(cards.POST, "/api/spend/cards", { json: { csv, currency: "USD" }, expect: 201 });
    expect(again.body.result).toMatchObject({ inserted: 0, duplicates: 2 });
    const item = await sqlOne<{ paid_by: string; card_txn_id: string | null }>(`SELECT paid_by, card_txn_id FROM expense_claim_items WHERE claim_id = $1`, [ownerClaimId]);
    expect(item).toMatchObject({ paid_by: "company_card" });
    expect((await sqlOne<{ reimbursable_minor: string }>(`SELECT reimbursable_minor FROM expense_claims WHERE id = $1`, [ownerClaimId]))?.reimbursable_minor).toBe("0");
    const list = await api<{ transactions: Array<{ status: string; merchant: string }> }>(cards.GET, "/api/spend/cards", { query: { status: "unmatched" }, expect: 200 });
    expect(list.body.transactions.map((t) => t.merchant)).toEqual(["UNKNOWN VENDOR"]);
  });

  it("cron: stale draft reminder (once) and pending-approval escalation", async () => {
    const { remindStaleDrafts, escalateStaleApprovals } = await import("@/lib/spend/cron");
    const later = new Date(Date.now() + 30 * 86_400_000);
    await remindStaleDrafts(later);
    const reminded = await sqlOne<{ last_reminded_at: string | null }>(`SELECT last_reminded_at FROM expense_claims WHERE id = $1`, [ownerClaimId]);
    expect(reminded?.last_reminded_at).not.toBeNull();
    await remindStaleDrafts(later);
    expect((await sqlOne<{ last_reminded_at: string | null }>(`SELECT last_reminded_at FROM expense_claims WHERE id = $1`, [ownerClaimId]))?.last_reminded_at).toEqual(reminded?.last_reminded_at);

    const submit = await import("@/app/api/spend/claims/[id]/submit/route");
    const s = await api<{ claim: Claim }>(submit.POST, `/api/spend/claims/${ownerClaimId}/submit`, { params: { id: ownerClaimId }, expect: 200 });
    expect(s.body.claim).toMatchObject({ status: "submitted", approval_stage: "manager", approver_user_ids: [] });
    await escalateStaleApprovals(new Date(Date.now() + 2 * 86_400_000));
    expect((await sqlOne<{ escalated_at: string | null }>(`SELECT escalated_at FROM expense_claims WHERE id = $1`, [ownerClaimId]))?.escalated_at).toBeNull();
    await escalateStaleApprovals(new Date(Date.now() + 10 * 86_400_000));
    expect((await sqlOne<{ escalated_at: string | null }>(`SELECT escalated_at FROM expense_claims WHERE id = $1`, [ownerClaimId]))?.escalated_at).not.toBeNull();
    expect((await sql(`SELECT 1 FROM expense_claim_approvals WHERE claim_id = $1 AND decision = 'escalated'`, [ownerClaimId])).length).toBe(1);
    // The claimant (owner) cannot approve their own claim even as owner.
    const decide = await import("@/app/api/spend/claims/[id]/decide/route");
    await api(decide.POST, `/api/spend/claims/${ownerClaimId}/decide`, { json: { decision: "approve" }, params: { id: ownerClaimId }, expect: 403 });
  });

  it("analytics by category / person / project", async () => {
    const analytics = await import("@/app/api/spend/analytics/route");
    const r = await api<{ analytics: { by_category: Array<{ key: string; total_minor: number }>; by_staff: Array<{ label: string; total_minor: number }>; by_project: Array<{ key: string; total_minor: number }> } }>(analytics.GET, "/api/spend/analytics", { query: { from: "2026-11-01", to: "2026-11-30" }, expect: 200 });
    expect(r.body.analytics.by_category).toEqual(expect.arrayContaining([expect.objectContaining({ key: "meals", total_minor: 6200 }), expect.objectContaining({ key: "mileage", total_minor: 1260 })]));
    expect(r.body.analytics.by_staff[0]).toMatchObject({ label: "Ben Field", total_minor: 7460 });
    expect(r.body.analytics.by_project[0]).toMatchObject({ key: projectId, total_minor: 6200 });
  });
});
