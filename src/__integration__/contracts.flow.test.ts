/**
 * Contracts end-to-end: clause library → contract template with merge fields →
 * contract draft (document assembled) → two-step approval chain (send blocked
 * until approved, wrong approver 403, rejection needs a comment) → send for
 * e-sign → counterparty OTP + sign → contract signed + active (`contract.signed`)
 * with system key dates → recurring billing schedule linked + invoice → sweep
 * fires the notice reminder once (task, in-app, `contract.renewal_due`) →
 * renew (new term, version, regenerated key dates) → portal lists the signed
 * contract → repository filters, renewals window, saved views, API scopes.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, expectEvent, setScope, sql, sqlOne, type TestOrg } from "./setup";
import type { ApprovalStepDTO, ContractDTO, ContractTemplateDTO, ClauseDTO, ObligationDTO } from "@/lib/contracts/types";
import type { ContractDetail } from "@/lib/contracts/lifecycle";
import { addMonths, renewalTerm, termEndDate, todayIso } from "@/lib/contracts/pure";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const localDir = mkdtempSync(join(tmpdir(), "kh-contracts-"));
process.env.ATTACHMENTS_LOCAL_DIR = localDir;

async function latestMail(dataId: string, recipient: string, marker: string): Promise<{ body: string }> {
  const mail = await sqlOne<{ body: string }>(
    `SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE $3 ORDER BY created_at DESC, id DESC LIMIT 1`,
    [dataId, recipient, `%${marker}%`]
  );
  if (!mail) throw new Error(`no ${marker} message for ${recipient}`);
  return mail;
}

describeDb("contracts flow", () => {
  let org: TestOrg;
  let approver2: string;
  let contactId: string;
  const clauses: ClauseDTO[] = [];
  let template: ContractTemplateDTO;
  let contract: ContractDTO;
  let scheduleId: string;
  const signerEmail = `client-${randomUUID().slice(0, 6)}@example.test`;
  const today = todayIso();
  const start = addMonths(today, -11);
  const end = termEndDate(start, 12);

  beforeAll(async () => {
    org = await createTestOrg("contracts");
    approver2 = `itest-user-${randomUUID()}`;
    await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, invited_email, accepted_at) VALUES ($1,$2,$3,'manager','active',$4,NOW())`, [randomUUID(), org.orgId, approver2, "legal@example.test"]);
    setScope(org);
  });

  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
    rmSync(localDir, { recursive: true, force: true });
  });

  it("guards the routes (401 / viewer 403)", async () => {
    const route = await import("@/app/api/contracts/route");
    setScope(null);
    await api(route.GET, "/api/contracts", { expect: 401 });
    setScope(org, { role: "viewer" });
    await api(route.GET, "/api/contracts", { expect: 200 });
    await api(route.POST, "/api/contracts", { json: { title: "x", counterparty_kind: "partner", counterparty_name: "P" }, expect: 403 });
    setScope(org);
  });

  it("builds a clause library and a template with merge fields", async () => {
    const contacts = await import("@/app/api/crm/contacts/route");
    const c = await api<{ contact: { id: string } }>(contacts.POST, "/api/crm/contacts", { json: { full_name: "Grace Client", email: signerEmail, company: "Client Co" }, expect: 201 });
    contactId = c.body.contact.id;

    const route = await import("@/app/api/contracts/clauses/route");
    for (const [title, category, body] of [
      ["Payment terms", "commercial", "Fees of {{contract.value}} are payable within {{payment_days}} days of invoice."],
      ["Limitation of liability", "risk", "Liability is capped at the fees paid in the prior 12 months."],
      ["Governing law", "legal", "This agreement is governed by the laws of {{contract.governing_law}}."],
    ] as const) {
      const r = await api<{ clause: ClauseDTO }>(route.POST, "/api/contracts/clauses", { json: { title, category, body_md: body, approved: true, fallback_positions: ["Capped at 2x fees"] }, expect: 201 });
      clauses.push(r.body.clause);
    }
    setScope(org, { role: "member", userId: approver2 });
    await api(route.POST, "/api/contracts/clauses", { json: { title: "x", body_md: "y", approved: true }, expect: 403 });
    setScope(org);

    const tpl = await import("@/app/api/contracts/templates/route");
    const t = await api<{ template: ContractTemplateDTO }>(tpl.POST, "/api/contracts/templates", {
      json: {
        name: "Services MSA",
        contract_type: "msa",
        intro_md: "This agreement is made between {{org.name}} and {{counterparty.name}} ({{contract.number}}).",
        clause_ids: clauses.map((x) => x.id),
        fields: [{ key: "payment_days", label: "Payment days", source: "custom", required: true }],
      },
      expect: 201,
    });
    template = t.body.template;
    expect(template.clause_ids).toHaveLength(3);
    const one = await import("@/app/api/contracts/templates/[id]/route");
    const p = await api<{ preview: { body_md: string; clause_titles: string[] } }>(one.GET, `/api/contracts/templates/${template.id}`, { params: { id: template.id }, expect: 200 });
    expect(p.body.preview.clause_titles).toEqual(["Payment terms", "Limitation of liability", "Governing law"]);
    expect(p.body.preview.body_md).toContain("## 2. Limitation of liability");
  });

  it("creates the contract, assembles its document and records version 1", async () => {
    const route = await import("@/app/api/contracts/route");
    const r = await api<{ contract: ContractDTO }>(route.POST, "/api/contracts", {
      json: { title: "Managed services", counterparty_kind: "customer", counterparty_id: contactId, contract_type: "msa", value_minor: 1_200_000, currency: "usd", start_date: start, term_months: 12, notice_period_days: 30, renewal_term_months: 12, governing_law: "England and Wales", tags: ["Key Account"] },
      expect: 201,
    });
    contract = r.body.contract;
    expect(contract.number).toMatch(/^CTR-\d{6}$/);
    expect(contract).toMatchObject({ status: "draft", counterparty_name: "Grace Client", counterparty_email: signerEmail, end_date: end, currency: "USD", tags: ["key-account"] });

    const actions = await import("@/app/api/contracts/[id]/actions/route");
    const missing = await api<{ error: string }>(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "generate_document", template_id: template.id }, params: { id: contract.id }, expect: 422 });
    expect(missing.body.error).toBe("missing_fields");
    const g = await api<{ contract: ContractDTO; document_id: string }>(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "generate_document", template_id: template.id, merge_data: { payment_days: "30" } }, params: { id: contract.id }, expect: 200 });
    contract = g.body.contract;
    expect(contract.document_id).toBe(g.body.document_id);
    expect(contract.current_version).toBe(1);
    const doc = await sqlOne<{ body_md: string; status: string; contact_id: string }>(`SELECT body_md, status, contact_id FROM documents WHERE id = $1 AND user_id = $2`, [contract.document_id, org.dataId]);
    expect(doc?.status).toBe("draft");
    expect(doc?.contact_id).toBe(contactId);
    expect(doc?.body_md).toContain("Grace Client");
    expect(doc?.body_md).toContain(contract.number);
    expect(doc?.body_md).toContain("payable within 30 days");
    expect(doc?.body_md).toContain("England and Wales");
    const signers = await sql<{ email: string }>(`SELECT email FROM document_signers WHERE document_id = $1`, [contract.document_id]);
    expect(signers.map((s) => s.email)).toEqual([signerEmail]);
  });

  it("routes through a two-step approval chain and blocks send until approved", async () => {
    const rules = await import("@/app/api/contracts/rules/route");
    setScope(org, { role: "manager", userId: approver2 });
    await api(rules.POST, "/api/contracts/rules", { json: { name: "x", approver_user_ids: [org.userId] }, expect: 403 });
    setScope(org);
    await api(rules.POST, "/api/contracts/rules", { json: { name: "Small", priority: 10, max_value_minor: 99_999, approver_user_ids: [org.userId] }, expect: 201 });
    await api(rules.POST, "/api/contracts/rules", { json: { name: "Bad approver", approver_user_ids: ["someone-else"] }, expect: 400 });
    await api(rules.POST, "/api/contracts/rules", { json: { name: "MSA over 10k", priority: 20, contract_types: ["msa"], min_value_minor: 1_000_000, approver_user_ids: [org.userId, approver2] }, expect: 201 });

    const actions = await import("@/app/api/contracts/[id]/actions/route");
    const blocked = await api<{ error: string }>(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "send" }, params: { id: contract.id }, expect: 409 });
    expect(blocked.body.error).toBe("approval_required");

    const sub = await api<{ contract: ContractDTO; rule: { name: string }; steps: ApprovalStepDTO[]; auto_approved: boolean }>(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "submit" }, params: { id: contract.id }, expect: 200 });
    expect(sub.body.auto_approved).toBe(false);
    expect(sub.body.rule.name).toBe("MSA over 10k");
    expect(sub.body.contract.status).toBe("in_review");
    expect(sub.body.steps.map((s) => s.status)).toEqual(["pending", "waiting"]);
    await expect(latestMail(org.dataId, org.userId, "contract_approval")).resolves.toBeTruthy();
    await api(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "send" }, params: { id: contract.id }, expect: 409 });

    const decide = await import("@/app/api/contracts/[id]/approvals/route");
    setScope(org, { role: "manager", userId: approver2 });
    await api(decide.POST, `/api/contracts/${contract.id}/approvals`, { json: { decision: "approved" }, params: { id: contract.id }, expect: 403 });
    setScope(org);
    const s1 = await api<{ completed: boolean; contract: ContractDTO }>(decide.POST, `/api/contracts/${contract.id}/approvals`, { json: { decision: "approved", comment: "Commercials fine" }, params: { id: contract.id }, expect: 200 });
    expect(s1.body.completed).toBe(false);
    expect(s1.body.contract.status).toBe("in_review");
    await expect(latestMail(org.dataId, "legal@example.test", "contract_approval")).resolves.toBeTruthy();

    setScope(org, { role: "manager", userId: approver2 });
    const queue = await import("@/app/api/contracts/approvals/route");
    const q = await api<{ queue: Array<{ contract: { id: string } }> }>(queue.GET, "/api/contracts/approvals", { expect: 200 });
    expect(q.body.queue.map((x) => x.contract.id)).toContain(contract.id);
    const noComment = await api<{ error: string }>(decide.POST, `/api/contracts/${contract.id}/approvals`, { json: { decision: "rejected" }, params: { id: contract.id }, expect: 422 });
    expect(noComment.body.error).toBe("comment_required");
    const s2 = await api<{ completed: boolean; contract: ContractDTO }>(decide.POST, `/api/contracts/${contract.id}/approvals`, { json: { decision: "approved", comment: "Liability cap OK" }, params: { id: contract.id }, expect: 200 });
    expect(s2.body.completed).toBe(true);
    expect(s2.body.contract).toMatchObject({ status: "approved", approval_status: "approved" });
    await api(decide.POST, `/api/contracts/${contract.id}/approvals`, { json: { decision: "approved" }, params: { id: contract.id }, expect: 409 });
    setScope(org);
    await expectEvent(org.dataId, "contract.approved", contract.id);
  });

  it("sends for e-signature, the counterparty signs, and the contract becomes active", async () => {
    const actions = await import("@/app/api/contracts/[id]/actions/route");
    const s = await api<{ contract: ContractDTO; notified: Array<{ email: string }> }>(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "send", message: "Please sign" }, params: { id: contract.id }, expect: 200 });
    expect(s.body.contract.status).toBe("sent");
    expect(s.body.notified.map((n) => n.email)).toEqual([signerEmail]);
    expect(s.body.contract.current_version).toBe(2);

    const link = (await latestMail(org.dataId, signerEmail, "document_sign")).body.match(/\/p\/sign\/([A-Za-z0-9_-]+)/);
    expect(link).not.toBeNull();
    const token = link![1];
    const otp = await import("@/app/api/p/sign/[token]/otp/route");
    await api(otp.POST, `/api/p/sign/${token}/otp`, { json: { email: signerEmail }, params: { token }, expect: 200 });
    const code = (await latestMail(org.dataId, signerEmail, "document_otp")).body.match(/is:\s*(\d{6})/)![1];
    const sign = await import("@/app/api/p/sign/[token]/sign/route");
    const signed = await api<{ completed: boolean }>(sign.POST, `/api/p/sign/${token}/sign`, { json: { otp: code, email: signerEmail, signature_text: "Grace Client", consent: true }, params: { token }, expect: 200 });
    expect(signed.body.completed).toBe(true);

    const one = await import("@/app/api/contracts/[id]/route");
    const d = await api<ContractDetail>(one.GET, `/api/contracts/${contract.id}`, { params: { id: contract.id }, expect: 200 });
    contract = d.body.contract;
    expect(contract.status).toBe("active");
    expect(contract.signed_at).not.toBeNull();
    expect(d.body.document?.status).toBe("signed");
    expect(d.body.document?.signed_pdf_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(d.body.approvals.filter((a) => a.status === "approved")).toHaveLength(2);
    expect(d.body.versions.map((v) => v.change_kind)).toEqual(["sent", "draft"]);
    const sys = d.body.obligations.filter((o) => o.source === "system" && o.status === "open");
    expect(sys.map((o) => o.kind).sort()).toEqual(["expiry", "notice"]);
    expect(sys.find((o) => o.kind === "notice")?.due_date).toBe(contract.notice_deadline);
    expect(d.body.activity.map((a) => a.action)).toEqual(expect.arrayContaining(["contract.created", "contract.signed"]));
    await expectEvent(org.dataId, "contract.signed", contract.id);

    // Terms are frozen once signed.
    await api(one.PATCH, `/api/contracts/${contract.id}`, { json: { value_minor: 1 }, params: { id: contract.id }, expect: 409 });
    await api(one.PATCH, `/api/contracts/${contract.id}`, { json: { notes: "Signed copy filed." }, params: { id: contract.id }, expect: 200 });
  });

  it("links recurring billing and shows the invoices it raises", async () => {
    const actions = await import("@/app/api/contracts/[id]/actions/route");
    setScope(org, { role: "member" });
    await api(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "create_schedule", amount_minor: 100_000 }, params: { id: contract.id }, expect: 403 });
    setScope(org);
    const r = await api<{ contract: ContractDTO }>(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "create_schedule", amount_minor: 100_000, interval: "monthly" }, params: { id: contract.id }, expect: 201 });
    expect(r.body.contract.billing_kind).toBe("schedule");
    scheduleId = r.body.contract.billing_ref_id!;
    const sched = await sqlOne<{ contact_id: string; currency: string; end_at: Date; status: string }>(`SELECT contact_id, currency, end_at, status FROM invoice_schedules WHERE id = $1 AND user_id = $2`, [scheduleId, org.dataId]);
    expect(sched).toMatchObject({ contact_id: contactId, currency: "USD", status: "active" });
    expect(new Date(sched!.end_at).toISOString().slice(0, 10)).toBe(end);

    const { runSchedule } = await import("@/lib/money/recurring");
    const run = await runSchedule(org.dataId, scheduleId, { force: true });
    expect(run.invoice_id).toBeTruthy();
    const one = await import("@/app/api/contracts/[id]/route");
    const d = await api<ContractDetail>(one.GET, `/api/contracts/${contract.id}`, { params: { id: contract.id }, expect: 200 });
    expect(d.body.invoices.map((i) => i.id)).toContain(run.invoice_id);
    await api(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "create_schedule", amount_minor: 1 }, params: { id: contract.id }, expect: 409 });
  });

  it("the sweep fires the notice-deadline reminder exactly once", async () => {
    const { runContractSweep } = await import("@/lib/contracts/sweep");
    await runContractSweep(1000);
    const notice = await sqlOne<{ id: string; reminded_at: Date | null; task_id: string | null }>(
      `SELECT id, reminded_at, task_id FROM contract_obligations WHERE user_id = $1 AND contract_id = $2 AND kind = 'notice' AND status = 'open'`,
      [org.dataId, contract.id]
    );
    expect(notice?.reminded_at).not.toBeNull();
    expect(notice?.task_id).toBeTruthy();
    const task = await sqlOne<{ title: string; priority: string }>(`SELECT title, priority FROM tasks WHERE user_id = $1 AND id::text = $2`, [org.dataId, notice!.task_id]);
    expect(task?.title).toContain(contract.number);
    expect(task?.priority).toBe("high");
    const inApp = await sql<{ id: string }>(`SELECT id FROM notification_outbox WHERE user_id = $1 AND channel = 'in_app' AND data LIKE $2`, [org.dataId, `%${notice!.id}%`]);
    expect(inApp).toHaveLength(1);
    await expectEvent(org.dataId, "contract.renewal_due", contract.id);

    await runContractSweep(1000);
    const again = await sql<{ id: string }>(`SELECT id FROM notification_outbox WHERE user_id = $1 AND channel = 'in_app' AND data LIKE $2`, [org.dataId, `%${notice!.id}%`]);
    expect(again).toHaveLength(1);
    const events = await sql<{ id: string }>(`SELECT id FROM events WHERE user_id = $1 AND type = 'contract.renewal_due' AND entity_id = $2 AND data LIKE $3`, [org.dataId, contract.id, `%${notice!.id}%`]);
    expect(events).toHaveLength(1);
  });

  it("lists the contract in the renewals window, filters and saved views", async () => {
    const ren = await import("@/app/api/contracts/renewals/route");
    const r = await api<{ renewals: Array<ContractDTO & { days_to_end: number }> }>(ren.GET, "/api/contracts/renewals", { query: { days: 90 }, expect: 200 });
    const mine = r.body.renewals.find((x) => x.id === contract.id);
    expect(mine?.days_to_end).toBeGreaterThanOrEqual(0);
    const list = await import("@/app/api/contracts/route");
    const f = await api<{ contracts: ContractDTO[] }>(list.GET, "/api/contracts", { query: { status: "active", type: "msa", tag: "key-account", q: "managed" }, expect: 200 });
    expect(f.body.contracts.map((c) => c.id)).toEqual([contract.id]);
    const none = await api<{ contracts: ContractDTO[] }>(list.GET, "/api/contracts", { query: { counterparty_kind: "supplier" }, expect: 200 });
    expect(none.body.contracts).toHaveLength(0);
    await api(list.GET, "/api/contracts", { query: { status: "bogus" }, expect: 400 });
    const views = await import("@/app/api/contracts/views/route");
    await api(views.POST, "/api/contracts/views", { json: { name: "Ending soon", filters: { ending_within_days: 90 } }, expect: 201 });
    const v = await api<{ views: Array<{ name: string }> }>(views.GET, "/api/contracts/views", { expect: 200 });
    expect(v.body.views.map((x) => x.name)).toEqual(["Ending soon"]);
  });

  it("renews into the next term with a new version and fresh key dates", async () => {
    const actions = await import("@/app/api/contracts/[id]/actions/route");
    const before = contract.end_date!;
    const r = await api<{ contract: ContractDTO }>(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "renew", term_months: 12, value_minor: 1_300_000 }, params: { id: contract.id }, expect: 200 });
    const next = renewalTerm(before, 12);
    expect(r.body.contract).toMatchObject({ status: "renewed", start_date: next.start_date, end_date: next.end_date, value_minor: 1_300_000, renewal_count: 1, current_version: 3 });
    const v = await sqlOne<{ change_kind: string; redline_summary: string }>(`SELECT change_kind, redline_summary FROM contract_versions WHERE contract_id = $1 AND version = 3`, [contract.id]);
    expect(v?.change_kind).toBe("renewal");
    expect(v?.redline_summary).toContain(`→ ${next.start_date} – ${next.end_date}`);
    const obligations = await import("@/app/api/contracts/[id]/obligations/route");
    const o = await api<{ obligations: ObligationDTO[] }>(obligations.GET, `/api/contracts/${contract.id}/obligations`, { params: { id: contract.id }, expect: 200 });
    const open = o.body.obligations.filter((x) => x.source === "system" && x.status === "open");
    expect(open.map((x) => x.due_date).sort()).toEqual([r.body.contract.notice_deadline, next.end_date].sort());
    expect(open.every((x) => x.reminded_at === null)).toBe(true);
    const sched = await sqlOne<{ end_at: Date }>(`SELECT end_at FROM invoice_schedules WHERE id = $1`, [scheduleId]);
    expect(new Date(sched!.end_at).toISOString().slice(0, 10)).toBe(next.end_date);
    // A renewed contract cannot be renewed again until its new term is running.
    await api(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "renew" }, params: { id: contract.id }, expect: 409 });
    contract = r.body.contract;
  });

  it("shows the signed contract and its signed copy in the customer portal", async () => {
    const { issueShareToken } = await import("@/lib/share-tokens");
    const token = (await issueShareToken(org.dataId, "portal", contactId, 1)).token;
    const portal = await import("@/app/api/p/portal/[token]/contracts/route");
    const r = await api<{ contracts: Array<{ id: string; status: string; signed_file_id: string | null; signed_pdf_hash: string | null }> }>(portal.GET, `/api/p/portal/${token}/contracts`, { params: { token }, expect: 200 });
    const mine = r.body.contracts.find((c) => c.id === contract.id);
    expect(mine?.status).toBe("renewed");
    expect(mine?.signed_file_id).toBeTruthy();
    expect(mine?.signed_pdf_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(r.body)).not.toContain("value_minor");
    const files = await import("@/app/api/p/portal/[token]/attachments/route");
    const f = await api<{ attachments: Array<{ id: string }> }>(files.GET, `/api/p/portal/${token}/attachments`, { params: { token }, expect: 200 });
    expect(f.body.attachments.map((a) => a.id)).toContain(mine!.signed_file_id);
  });

  it("terminates with a reason and pauses billing", async () => {
    const actions = await import("@/app/api/contracts/[id]/actions/route");
    await api(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "terminate", reason: "" }, params: { id: contract.id }, expect: 400 });
    const t = await api<{ contract: ContractDTO }>(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "terminate", reason: "Customer acquired" }, params: { id: contract.id }, expect: 200 });
    expect(t.body.contract).toMatchObject({ status: "terminated", termination_reason: "Customer acquired", auto_renew: false });
    const sched = await sqlOne<{ status: string }>(`SELECT status FROM invoice_schedules WHERE id = $1`, [scheduleId]);
    expect(sched?.status).toBe("paused");
    const open = await sql<{ id: string }>(`SELECT id FROM contract_obligations WHERE contract_id = $1 AND status = 'open'`, [contract.id]);
    expect(open).toHaveLength(0);
    await api(actions.POST, `/api/contracts/${contract.id}/actions`, { json: { action: "renew" }, params: { id: contract.id }, expect: 409 });
    const one = await import("@/app/api/contracts/[id]/route");
    await api(one.DELETE, `/api/contracts/${contract.id}`, { params: { id: contract.id }, expect: 409 });
  });
});
