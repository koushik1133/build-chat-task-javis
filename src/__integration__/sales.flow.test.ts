/**
 * Sales end-to-end: forms (auth, strict bodies, foreign ids, publish) → public submit (new contact, consent, follow-up,
 * UTM) → same address again never changes the contact → trap field, bad answers, file sniffing, replay and race →
 * conversion + CSV → lead score, qualified once under concurrent runs, round robin skips people on leave → deals
 * (board, version race, lost reason, history) → quote from deal (double click) → customer accepts → deal won once →
 * forecast → paid invoice earns commission once under concurrent accrual → approval race → paid race → books post
 * both once → refund clawback once → missed call: one text per caller per 12 hours, opt outs, hours, signature →
 * agent tools need approval → erasure → v1 lists 401 → tenant isolation.
 */
import { randomUUID } from "crypto";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { api, BASE, call, cleanupDataIds, createTestOrg, describeDb, eventsFor, expectEvent, req, setScope, sql, sqlOne, waitForRows, type TestOrg } from "./setup";
import type { DealDTO, DealDetail, StatementDTO } from "@/lib/sales/types";
import type { FormDTO, FormField, SubmissionDTO } from "@/lib/forms/types";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const localDir = mkdtempSync(join(tmpdir(), "sales-flow-"));
process.env.ATTACHMENTS_LOCAL_DIR = localDir;

let ipSeq = 1;
const ip = () => `10.14.${Math.floor(ipSeq / 200)}.${ipSeq++ % 200}`;
const field = (p: Partial<FormField> & Pick<FormField, "key" | "type" | "label">): FormField => ({ help: "", required: false, options: [], min: null, max: null, purpose: null, param: null, contact_role: null, show_if: null, ...p });
const DEF = {
  title: "Get a quote",
  intro: "",
  submit_label: "",
  steps: [
    { title: "You", fields: [field({ key: "full_name", type: "text", label: "Name", required: true, contact_role: "full_name" }), field({ key: "email", type: "email", label: "Email", required: true }), field({ key: "phone", type: "phone", label: "Phone" }), field({ key: "company", type: "text", label: "Company", contact_role: "company" })] },
    { title: "Job", fields: [field({ key: "kind", type: "choice", label: "Kind", required: true, options: ["Repair", "New"] }), field({ key: "model", type: "text", label: "Model", required: true, show_if: { field: "kind", op: "is", value: "Repair" } }), field({ key: "photo", type: "file", label: "Photo" }), field({ key: "news", type: "consent", label: "Email me news", purpose: "marketing_email" }), field({ key: "ref", type: "hidden", label: "Ref", param: "ref" })] },
  ],
};

describeDb("sales flow", () => {
  let A: TestOrg;
  let B: TestOrg;
  let form: FormDTO;
  let sequenceId = "";
  let dealId = "";
  let invoiceId = "";
  const rep = `itest-rep-${randomUUID()}`;
  const rep2 = `itest-rep2-${randomUUID()}`;
  const member = async (org: TestOrg, userId: string, role = "member") => {
    const id = randomUUID();
    await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, invited_email) VALUES ($1, $2, $3, $4, 'active', $5)`, [id, org.orgId, userId, role, `${userId}@example.test`]);
    return id;
  };
  const submit = async (slug: string, answers: Record<string, unknown>, extra: Record<string, string | File> = {}, status = 201, from = ip()) => {
    const r = await import("@/app/api/f/[org]/[slug]/route");
    const data = new FormData();
    data.set("answers", JSON.stringify(answers));
    data.set("submit_key", randomUUID());
    for (const [k, v] of Object.entries(extra)) data.set(k, v);
    const request = new NextRequest(new URL(`/api/f/${A.slug}/${slug}`, BASE), { method: "POST", body: data, headers: { "x-forwarded-for": from } });
    return call<{ ok: boolean; booking_url: string | null; redirect_url: string | null; field_errors?: Record<string, string>; error?: string }>(r.POST, request, { org: A.slug, slug }, status);
  };
  const person = (email: string, more: Record<string, unknown> = {}) => ({ full_name: "Ada Lead", email, kind: "New", ...more });
  const subs = () => sql<{ id: string; contact_id: string | null; contact_created: boolean; actions_status: string; result: string; utm: string; answers: string }>(`SELECT id, contact_id, contact_created, actions_status, result, utm, answers FROM form_submissions WHERE form_id = $1 ORDER BY created_at ASC, id ASC`, [form.id]);

  beforeAll(async () => {
    process.env.TWILIO_SKIP_SIGNATURE_VERIFICATION = "true";
    A = await createTestOrg("salesA");
    B = await createTestOrg("salesB");
    await member(A, rep);
    await member(A, rep2);
    setScope(A);
    sequenceId = randomUUID();
    await sql(`INSERT INTO sequences (id, user_id, name, trigger, steps, status) VALUES ($1, $2, 'Welcome', 'manual', $3, 'active')`, [sequenceId, A.dataId, JSON.stringify([{ delay_hours: 1, channel: "email", subject: "Hi", body_md: "Hello" }])]);
  });
  afterAll(async () => {
    delete process.env.TWILIO_SKIP_SIGNATURE_VERIFICATION;
    rmSync(localDir, { recursive: true, force: true });
    await cleanupDataIds([A.dataId, B.dataId]);
  });

  /* ---------- forms ---------- */

  it("staff: form routes enforce auth, strict bodies and ids from this org only", async () => {
    const r = await import("@/app/api/forms/route");
    setScope(null);
    await api(r.GET, "/api/forms", { expect: 401 });
    setScope(A, { role: "viewer" });
    await api(r.POST, "/api/forms", { json: { name: "x", definition: DEF }, expect: 403 });
    setScope(A);
    await api(r.POST, "/api/forms", { json: { name: "x", definition: DEF, nope: 1 }, expect: 400 });
    await api(r.POST, "/api/forms", { json: { name: "x", definition: DEF, settings: { redirect_url: "javascript:alert(1)" } }, expect: 400 });
    const foreign = randomUUID();
    await sql(`INSERT INTO sequences (id, user_id, name, trigger, steps, status) VALUES ($1, $2, 'Foreign', 'manual', '[]', 'active')`, [foreign, B.dataId]);
    await api(r.POST, "/api/forms", { json: { name: "x", definition: DEF, settings: { actions: { sequence_id: foreign } } }, expect: 400 });
    await api(r.POST, "/api/forms", { json: { name: "x", definition: DEF, settings: { actions: { task: { assignee_id: B.dataId } } } }, expect: 400 });
    const made = await api<{ form: FormDTO }>(r.POST, "/api/forms", {
      json: { name: "Quote form", definition: DEF, settings: { tags: ["web"], actions: { ticket: { priority: "high" }, task: { due_days: 1, assignee_id: rep }, sequence_id: sequenceId, deal: {} } } },
      expect: 201,
    });
    form = made.body.form;
    expect(form).toMatchObject({ slug: "quote-form", status: "draft" });
    await api(r.POST, "/api/forms", { json: { name: "x", slug: "quote-form", definition: DEF }, expect: 409 });
    await submit(form.slug, person("early@example.test"), {}, 404);
    const one = await import("@/app/api/forms/[id]/route");
    await api(one.PATCH, `/api/forms/${form.id}`, { method: "PATCH", json: { status: "published" }, params: { id: form.id }, expect: 200 });
    setScope(B);
    await api(one.GET, `/api/forms/${form.id}`, { params: { id: form.id }, expect: 404 });
    await api(one.PATCH, `/api/forms/${form.id}`, { method: "PATCH", json: { name: "stolen" }, params: { id: form.id }, expect: 404 });
    setScope(A);
  });

  it("a submission creates the contact, records consent, emits the event and runs the follow-up once", async () => {
    await submit(form.slug, person("new@example.test", { company: "Acme", phone: "+1 415 555 0100", news: true, model: "hidden" }), { params: JSON.stringify({ utm_source: "ads", ref: "p1", junk: "x" }) });
    const [s] = await subs();
    expect(s).toMatchObject({ contact_created: true, actions_status: "done" });
    expect(JSON.parse(s.utm)).toEqual({ utm_source: "ads", ref: "p1" });
    expect(JSON.parse(s.answers)).not.toHaveProperty("model");
    const c = await sqlOne<{ full_name: string; email: string; phone: string; company: string; tags: string }>(`SELECT full_name, email, phone, company, tags FROM crm_contacts WHERE id = $1 AND user_id = $2`, [s.contact_id, A.dataId]);
    expect(c).toMatchObject({ full_name: "Ada Lead", email: "new@example.test", phone: "+14155550100", company: "Acme" });
    expect(JSON.parse(c?.tags ?? "[]")).toEqual(["form", "web"]);
    const consent = await sqlOne<{ subject_kind: string; status: string; evidence: string }>(`SELECT subject_kind, status, evidence FROM consent_records WHERE user_id = $1 AND subject_id = $2 AND purpose = 'marketing_email'`, [A.dataId, s.contact_id]);
    expect(consent).toMatchObject({ subject_kind: "contact", status: "granted" });
    expect(JSON.parse(consent?.evidence ?? "{}").text).toBe("Email me news");
    const result = JSON.parse(s.result) as Record<string, { state: string; id?: string }>;
    for (const k of ["consent", "notify", "ticket", "task", "deal", "sequence"]) expect(result[k]?.state, k).toBe("done");
    expect(await sqlOne(`SELECT id FROM sales_deals WHERE id = $1 AND user_id = $2 AND contact_id = $3 AND source = 'form'`, [result.deal.id, A.dataId, s.contact_id])).toBeTruthy();
    expect(await sqlOne(`SELECT id FROM tickets WHERE id = $1 AND priority = 'high'`, [result.ticket.id])).toBeTruthy();
    expect(await sqlOne(`SELECT id FROM sequence_enrollments WHERE id = $1 AND contact_id = $2`, [result.sequence.id, s.contact_id])).toBeTruthy();
    expect(await sqlOne(`SELECT id FROM tasks WHERE id::text = $1 AND assignee_id = $2`, [result.task.id, rep])).toBeTruthy();
    await expectEvent(A.dataId, "form.submitted", s.id);
    // Running it again does nothing.
    const { runSubmissionActions } = await import("@/lib/forms/submit");
    expect(await runSubmissionActions(A.dataId, s.id)).toBe(false);
  });

  it("an unverified address never changes a contact that already exists, and its consent stays with the submission", async () => {
    const id = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, full_name, email, phone, company, language) VALUES ($1, $2, 'Real Person', 'Known@Example.test', NULL, NULL, NULL)`, [id, A.dataId]);
    await submit(form.slug, person("known@example.test", { full_name: "Attacker", phone: "+442079460000", company: "Evil", news: true }), { language: "fr" });
    const s = (await subs()).find((x) => x.contact_id === id);
    expect(s?.contact_created).toBe(false);
    expect(await sqlOne(`SELECT full_name, phone, company, language, tags FROM crm_contacts WHERE id = $1`, [id])).toMatchObject({ full_name: "Real Person", phone: null, company: null, language: null, tags: "[]" });
    expect(await sqlOne(`SELECT id FROM consent_records WHERE user_id = $1 AND subject_kind = 'contact' AND subject_id = $2`, [A.dataId, id])).toBeNull();
    expect(await sqlOne(`SELECT id FROM consent_records WHERE user_id = $1 AND subject_kind = 'form_submission' AND subject_id = $2`, [A.dataId, s?.id])).toBeTruthy();
    const { canSendMarketing } = await import("@/lib/privacy/consent");
    expect(await canSendMarketing(A.dataId, id, "email")).toMatchObject({ allowed: false });
  });

  it("trap field, bad answers, disguised files and replays are handled", async () => {
    const before = (await subs()).length;
    expect((await submit(form.slug, person("bot@example.test"), { website: "http://spam" })).body.ok).toBe(true);
    expect((await subs()).length).toBe(before);
    const bad = await submit(form.slug, { full_name: "x", email: "nope", kind: "Repair" }, {}, 400);
    expect(bad.body.field_errors).toEqual({ email: "email", model: "required" });
    await submit(form.slug, person("file@example.test"), { "file:photo": new File([new TextEncoder().encode("<script>not a pdf</script>")], "a.pdf", { type: "application/pdf" }) }, 415);
    expect((await subs()).length).toBe(before);
    await submit(form.slug, person("file@example.test"), { "file:photo": new File([new TextEncoder().encode("notes")], "a.txt", { type: "text/plain" }) });
    const withFile = (await subs()).at(-1);
    const att = JSON.parse(withFile?.answers ?? "{}").photo as { attachment_id: string };
    expect(await sqlOne(`SELECT entity_kind, visibility FROM attachments WHERE id = $1 AND user_id = $2 AND entity_id = $3`, [att.attachment_id, A.dataId, withFile?.id])).toEqual({ entity_kind: "form_submission", visibility: "internal" });
    const key = randomUUID();
    await Promise.all([1, 2, 3].map(() => submit(form.slug, person("replay@example.test"), { submit_key: key })));
    expect((await sql(`SELECT id FROM form_submissions WHERE form_id = $1 AND submit_key = $2`, [form.id, key])).length).toBe(1);
  });

  it("race: several submissions with one new address make one contact", async () => {
    await Promise.all(Array.from({ length: 6 }, () => submit(form.slug, person("race@example.test"))));
    const contacts = await sql<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND email = 'race@example.test'`, [A.dataId]);
    expect(contacts.length).toBe(1);
    const mine = (await subs()).filter((s) => s.contact_id === contacts[0].id);
    expect(mine.length).toBe(6);
    expect(mine.filter((s) => s.contact_created).length).toBe(1);
  });

  it("rate limits one caller, counts conversion and exports safe CSV", async () => {
    const from = ip();
    for (let i = 0; i < 8; i++) await submit(form.slug, { email: "x" }, {}, 400, from);
    await submit(form.slug, { email: "x" }, {}, 429, from);
    const ev = await import("@/app/api/f/[org]/[slug]/event/route");
    const viewer = ip();
    for (let i = 0; i < 3; i++) await api(ev.POST, `/api/f/${A.slug}/${form.slug}/event`, { json: { type: "view" }, params: { org: A.slug, slug: form.slug }, headers: { "x-forwarded-for": viewer }, expect: 200 });
    await api(ev.POST, `/api/f/${A.slug}/${form.slug}/event`, { json: { type: "other" }, params: { org: A.slug, slug: form.slug }, headers: { "x-forwarded-for": viewer }, expect: 400 });
    await submit(form.slug, person("csv@example.test", { company: "=HYPERLINK(1)" }));
    const one = await import("@/app/api/forms/[id]/route");
    const got = await api<{ form: FormDTO }>(one.GET, `/api/forms/${form.id}`, { params: { id: form.id }, expect: 200 });
    expect(got.body.form.stats.views).toBe(1);
    expect(got.body.form.stats.submissions).toBe((await subs()).length);
    const list = await import("@/app/api/forms/[id]/submissions/route");
    const csv = await call(list.GET, req(`/api/forms/${form.id}/submissions`, { query: { format: "csv" } }), { id: form.id }, 200);
    expect(csv.text).toContain("'=HYPERLINK(1)");
    expect(csv.text).toContain("Received");
    const page = await api<{ submissions: SubmissionDTO[]; next_cursor: string | null }>(list.GET, `/api/forms/${form.id}/submissions`, { query: { limit: 2 }, params: { id: form.id }, expect: 200 });
    expect(page.body.submissions.length).toBe(2);
    expect(page.body.next_cursor).toBeTruthy();
    setScope(B);
    await call(list.GET, req(`/api/forms/${form.id}/submissions`), { id: form.id }, 404);
    setScope(A);
  });

  it("the retry job finishes an interrupted follow-up without doing anything twice", async () => {
    const id = randomUUID();
    const contact = (await subs())[0].contact_id;
    await sql(`INSERT INTO form_submissions (id, user_id, form_id, submit_key, contact_id, contact_created, answers, result, created_at) VALUES ($1, $2, $3, $4, $5, FALSE, '{"full_name":"Late","email":"new@example.test"}', '{"ticket":{"state":"started"}}', NOW() - INTERVAL '1 hour')`, [id, A.dataId, form.id, randomUUID(), contact]);
    const { retrySubmissionActions } = await import("@/lib/forms/submit");
    await Promise.all([retrySubmissionActions(200), retrySubmissionActions(200)]);
    const row = await sqlOne<{ actions_status: string; result: string }>(`SELECT actions_status, result FROM form_submissions WHERE id = $1`, [id]);
    expect(row?.actions_status).toBe("done");
    const r = JSON.parse(row?.result ?? "{}") as Record<string, { state: string }>;
    expect(r.ticket.state).toBe("started");
    expect(r.task.state).toBe("done");
    expect((await sql(`SELECT id FROM tasks WHERE user_id = $1 AND title LIKE 'Follow up: Late%'`, [A.dataId])).length).toBe(1);
  });

  /* ---------- scoring ---------- */

  it("scores explain themselves; crossing the line emits once under concurrent runs and goes to whoever is available", async () => {
    const r = await import("@/app/api/sales/scoring/route");
    await api(r.PUT, "/api/sales/scoring", { method: "PUT", json: { enabled: true, warm_at: 70, qualified_at: 60, auto_assign: false, pool: [] }, expect: 400 });
    await api(r.PUT, "/api/sales/scoring", { method: "PUT", json: { enabled: true, warm_at: 20, qualified_at: 40, auto_assign: true, pool: [B.dataId] }, expect: 400 });
    // rep is on leave today, so rep2 is next.
    const m = await sqlOne<{ id: string }>(`SELECT id FROM memberships WHERE org_id = $1 AND user_id = $2`, [A.orgId, rep]);
    const staff = randomUUID();
    await sql(`INSERT INTO staff_profiles (id, user_id, membership_id, display_name) VALUES ($1, $2, $3, 'Rep One')`, [staff, A.dataId, m?.id]);
    await sql(`INSERT INTO leave_requests (id, user_id, staff_id, starts_on, ends_on, status) VALUES ($1, $2, $3, CURRENT_DATE - 1, CURRENT_DATE + 1, 'approved')`, [randomUUID(), A.dataId, staff]);
    const contact = (await subs())[0].contact_id as string;
    const { saveScoringSettings } = await import("@/lib/sales/settings");
    await saveScoringSettings(A.dataId, { enabled: true, warm_at: 20, qualified_at: 40, auto_assign: true, pool: [rep, rep2] });
    const { scoreContacts } = await import("@/lib/sales/scoring");
    await Promise.all([1, 2, 3, 4].map(() => scoreContacts(A.dataId, [contact])));
    await sql(`SELECT 1`);
    const events = await waitForRows(`SELECT id FROM events WHERE user_id = $1 AND type = 'lead.qualified' AND entity_id = $2`, [A.dataId, contact]);
    expect(events.length).toBe(1);
    const lead = await api<{ lead: { score: number; band: string; owner_user_id: string; breakdown: Array<{ label: string; points: number }> } }>((await import("@/app/api/sales/scoring/leads/[id]/route")).GET, `/api/sales/scoring/leads/${contact}`, { params: { id: contact }, expect: 200 });
    expect(lead.body.lead).toMatchObject({ band: "qualified", owner_user_id: rep2 });
    expect(lead.body.lead.breakdown.map((p) => p.label)).toEqual(expect.arrayContaining(["Has a phone number", "Company is known", "Sent a form"]));
    expect(await sqlOne(`SELECT id FROM sales_deals WHERE user_id = $1 AND contact_id = $2 AND owner_user_id = $3`, [A.dataId, contact, rep2])).toBeTruthy();
    setScope(B);
    await api((await import("@/app/api/sales/scoring/leads/[id]/route")).GET, `/api/sales/scoring/leads/${contact}`, { params: { id: contact }, expect: 404 });
    setScope(A);
  });

  it("race: round robin gives simultaneous leads to different people", async () => {
    const { takeTurn } = await import("@/lib/sales/assign");
    await sql(`DELETE FROM lead_rotation WHERE user_id = $1`, [A.dataId]);
    const got = await Promise.all([1, 2, 3, 4].map(() => takeTurn(A.dataId, [rep, rep2])));
    expect(got.filter((g) => g === rep).length).toBe(2);
    expect(got.filter((g) => g === rep2).length).toBe(2);
  });

  it("decay lets a lead cool and qualify again", async () => {
    const contact = (await subs())[0].contact_id as string;
    const { scoreContacts } = await import("@/lib/sales/scoring");
    await sql(`UPDATE lead_score_rules SET active = FALSE WHERE user_id = $1`, [A.dataId]);
    await scoreContacts(A.dataId, [contact]);
    expect(await sqlOne(`SELECT score, qualified_at, owner_user_id FROM lead_scores WHERE user_id = $1 AND contact_id = $2`, [A.dataId, contact])).toEqual({ score: 0, qualified_at: null, owner_user_id: rep2 });
    await sql(`UPDATE lead_score_rules SET active = TRUE WHERE user_id = $1`, [A.dataId]);
    await scoreContacts(A.dataId, [contact]);
    const { sleep } = await import("./setup");
    await sleep(200);
    expect((await eventsFor(A.dataId, "lead.qualified", contact)).length).toBe(2);
  });

  /* ---------- deals ---------- */

  it("deals: foreign ids refused, version race has one winner, lost needs a reason, history is kept", async () => {
    const r = await import("@/app/api/sales/deals/route");
    const foreign = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, full_name) VALUES ($1, $2, 'Foreign')`, [foreign, B.dataId]);
    await api(r.POST, "/api/sales/deals", { json: { title: "x", contact_id: foreign }, expect: 400 });
    await api(r.POST, "/api/sales/deals", { json: { title: "x", owner_user_id: B.dataId }, expect: 400 });
    await api(r.POST, "/api/sales/deals", { json: { title: "x", stage_id: "won" }, expect: 400 });
    const contact = (await subs())[0].contact_id;
    const made = await api<{ deal: DealDTO }>(r.POST, "/api/sales/deals", { json: { title: "Big job", contact_id: contact, value_minor: 100_000, currency: "USD", expected_close: "2099-01-15", owner_user_id: rep }, expect: 201 });
    dealId = made.body.deal.id;
    expect(made.body.deal).toMatchObject({ stage_id: "new", probability: 10, weighted_minor: 10_000, version: 1 });
    const mv = await import("@/app/api/sales/deals/[id]/move/route");
    const move = (stage: string, more: Record<string, unknown> = {}) => call<{ deal: DealDTO }>(mv.POST, req(`/api/sales/deals/${dealId}/move`, { json: { stage_id: stage, ...more } }), { id: dealId });
    const raced = await Promise.all(["qualified", "proposal", "negotiation"].map((s) => move(s, { version: 1 })));
    expect(raced.map((x) => x.status).sort()).toEqual([200, 409, 409]);
    expect((await move("lost")).status).toBe(400);
    expect((await move("lost", { lost_reason: "price" })).body.deal).toMatchObject({ status: "lost", lost_reason: "price", probability: 0 });
    expect((await move("proposal")).body.deal).toMatchObject({ status: "open", lost_reason: null, closed_at: null, probability: 50 });
    const one = await import("@/app/api/sales/deals/[id]/route");
    const detail = await api<{ deal: DealDetail }>(one.GET, `/api/sales/deals/${dealId}`, { params: { id: dealId }, expect: 200 });
    expect(detail.body.deal.history.length).toBe(4);
    await expectEvent(A.dataId, "deal.lost", dealId);
    await api(one.PATCH, `/api/sales/deals/${dealId}`, { method: "PATCH", json: { title: "Old", version: 1 }, params: { id: dealId }, expect: 409 });
    const act = await import("@/app/api/sales/deals/[id]/activities/route");
    const withAct = await api<{ deal: DealDetail }>(act.POST, `/api/sales/deals/${dealId}/activities`, { json: { kind: "todo", title: "Call back" }, params: { id: dealId }, expect: 201 });
    const done = await api<{ deal: DealDetail }>(act.PATCH, `/api/sales/deals/${dealId}/activities`, { method: "PATCH", json: { activity_id: withAct.body.deal.activities[0].id, done: true }, params: { id: dealId }, expect: 200 });
    expect(done.body.deal.activities[0].done_at).toBeTruthy();
    setScope(B);
    await api(one.GET, `/api/sales/deals/${dealId}`, { params: { id: dealId }, expect: 404 });
    expect((await move("new")).status).toBe(404);
    setScope(A, { role: "viewer" });
    expect((await move("new")).status).toBe(403);
    setScope(A);
  });

  it("pipelines: one starter pipeline under concurrent first visits; a stage with deals cannot be removed", async () => {
    const { listPipelines } = await import("@/lib/sales/pipelines");
    await Promise.all([1, 2, 3].map(() => listPipelines(B.dataId)));
    expect((await listPipelines(B.dataId)).length).toBe(1);
    const p = (await listPipelines(A.dataId))[0];
    const r = await import("@/app/api/sales/pipelines/[id]/route");
    await api(r.PATCH, `/api/sales/pipelines/${p.id}`, { method: "PATCH", json: { stages: p.stages.filter((s) => s.id !== "proposal") }, params: { id: p.id }, expect: 409 });
    await api(r.PATCH, `/api/sales/pipelines/${p.id}`, { method: "PATCH", json: { stages: p.stages.map((s) => (s.id === "proposal" ? { ...s, probability: 60 } : s)) }, params: { id: p.id }, expect: 200 });
    await api(r.DELETE, `/api/sales/pipelines/${p.id}`, { method: "DELETE", params: { id: p.id }, expect: 409 });
    setScope(B);
    await api(r.PATCH, `/api/sales/pipelines/${p.id}`, { method: "PATCH", json: { name: "Mine" }, params: { id: p.id }, expect: 404 });
    setScope(A);
  });

  it("forecast is weighted per month, owner and currency", async () => {
    const r = await import("@/app/api/sales/forecast/route");
    const out = await api<{ cells: Array<{ month: string; owner_user_id: string | null; total_minor: number; weighted_minor: number }>; stats: { win_rate_pct: number | null } }>(r.GET, "/api/sales/forecast", { expect: 200 });
    expect(out.body.cells.find((c) => c.month === "2099-01")).toMatchObject({ owner_user_id: rep, total_minor: 100_000, weighted_minor: 60_000 });
    expect(out.body.cells.some((c) => c.month === "undated")).toBe(true);
  });

  it("quote from a deal (a double click makes one); acceptance wins the deal once at the quoted value", async () => {
    const r = await import("@/app/api/sales/deals/[id]/quote/route");
    setScope(A, { role: "member", userId: rep });
    await api(r.POST, `/api/sales/deals/${dealId}/quote`, { json: {}, params: { id: dealId }, expect: 403 });
    setScope(A);
    const two = await Promise.all([1, 2].map(() => call<{ quote_id: string }>(r.POST, req(`/api/sales/deals/${dealId}/quote`, { json: { items: [{ description: "Work", qty: 1, unit_minor: 120_000, tax_rate_bp: 1000 }] } }), { id: dealId })));
    expect(two.map((t) => t.status).sort()).toEqual([201, 409]);
    const quoteId = two.find((t) => t.status === 201)?.body.quote_id as string;
    const { sendQuote } = await import("@/lib/money/quotes");
    await sendQuote(A.dataId, quoteId);
    const { requestAcceptanceOtp, acceptQuote } = await import("@/lib/money/acceptance");
    await requestAcceptanceOtp(quoteId, "new@example.test");
    const mail = await sqlOne<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = 'new@example.test' AND data LIKE '%quote_otp%' ORDER BY created_at DESC LIMIT 1`, [A.dataId]);
    const otp = /is:\s*(\d{6})/.exec(mail?.body ?? "")?.[1] ?? "";
    const accepted = await acceptQuote(quoteId, { otp, name: "Ada Lead", email: "new@example.test", ip: null, userAgent: null });
    invoiceId = accepted.invoiceId as string;
    expect(invoiceId).toBeTruthy();
    const { getDeal, onQuoteAccepted, reconcileAcceptedQuotes } = await import("@/lib/sales/deals");
    expect(await getDeal(A.dataId, dealId)).toMatchObject({ status: "won", stage_id: "won", value_minor: 120_000, probability: 100 });
    expect(await onQuoteAccepted(A.dataId, quoteId)).toBe(false);
    await reconcileAcceptedQuotes(200);
    const { sleep } = await import("./setup");
    await sleep(150);
    expect((await eventsFor(A.dataId, "deal.won", dealId)).length).toBe(1);
    // A reopened deal stays reopened.
    const { moveDeal } = await import("@/lib/sales/deals");
    await moveDeal(A.dataId, dealId, { stage_id: "negotiation" }, A.userId);
    await reconcileAcceptedQuotes(200);
    expect((await getDeal(A.dataId, dealId))?.status).toBe("open");
    await moveDeal(A.dataId, dealId, { stage_id: "won" }, A.userId);
    // An accepted quote cannot be linked to a second deal.
    const links = await import("@/app/api/sales/deals/[id]/links/route");
    const other = (await sqlOne<{ id: string }>(`SELECT id FROM sales_deals WHERE user_id = $1 AND source = 'form' LIMIT 1`, [A.dataId]))?.id as string;
    await api(links.POST, `/api/sales/deals/${other}/links`, { json: { kind: "quote", ref_id: quoteId }, params: { id: other }, expect: 409 });
    expect(await sqlOne(`SELECT deal_value FROM crm_contacts WHERE id = $1`, [(await subs())[0].contact_id])).toMatchObject({ deal_value: expect.anything() });
  });

  /* ---------- commissions ---------- */

  it("race: a paid invoice earns commission once, for the person credited, whatever happens to the owner later", async () => {
    const plans = await import("@/app/api/sales/commissions/plans/route");
    setScope(A, { role: "member", userId: rep });
    await api(plans.POST, "/api/sales/commissions/plans", { json: { name: "x", kind: "percent", rate_bp: 500 }, expect: 403 });
    setScope(A);
    const plan = await api<{ plan: { id: string } }>(plans.POST, "/api/sales/commissions/plans", { json: { name: "Five", kind: "percent", rate_bp: 500 }, expect: 201 });
    const people = await import("@/app/api/sales/commissions/plans/[id]/members/route");
    const add = (m: string, expectStatus: number) => api(people.POST, `/api/sales/commissions/plans/${plan.body.plan.id}/members`, { json: { member_user_id: m, starts_on: "2020-01-01" }, params: { id: plan.body.plan.id }, expect: expectStatus });
    await add(B.dataId, 400);
    await add(rep, 201);
    await add(rep2, 201);
    const { sendInvoice, recordPayment, getInvoice } = await import("@/lib/money/invoices");
    await sendInvoice(A.dataId, invoiceId);
    const inv = await getInvoice(A.dataId, invoiceId);
    await recordPayment({ invoiceId, provider: "manual", providerRef: `m-${randomUUID()}`, amountMinor: inv?.total_minor ?? 0, currency: "USD" });
    const { accrueOrg } = await import("@/lib/sales/commissions");
    await Promise.all([1, 2, 3, 4].map(() => accrueOrg(A.dataId)));
    await sql(`UPDATE sales_deals SET owner_user_id = $2 WHERE id = $1`, [dealId, rep2]);
    await accrueOrg(A.dataId);
    const entries = await sql<{ member_user_id: string; base_minor: string; kind: string }>(`SELECT member_user_id, base_minor, kind FROM sales_commission_entries WHERE user_id = $1`, [A.dataId]);
    expect(entries).toEqual([{ member_user_id: rep, base_minor: "120000", kind: "earn" }]);
    // Terms are fixed once earned on.
    const one = await import("@/app/api/sales/commissions/plans/[id]/route");
    await api(one.PATCH, `/api/sales/commissions/plans/${plan.body.plan.id}`, { method: "PATCH", json: { terms: { name: "Ten", kind: "percent", rate_bp: 1000 } }, params: { id: plan.body.plan.id }, expect: 409 });
  });

  it("race: a statement is approved once and paid once; people see only their own; the books post both once", async () => {
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(A.dataId, { enabled: true, start_date: "2020-01-01" } as Parameters<typeof setBookkeeping>[1]);
    const period = new Date().toISOString().slice(0, 7);
    const r = await import("@/app/api/sales/commissions/statements/route");
    setScope(A, { role: "member", userId: rep2 });
    expect((await api<{ open: StatementDTO[] }>(r.GET, "/api/sales/commissions/statements", { query: { period }, expect: 200 })).body.open).toEqual([]);
    const openRoute = await import("@/app/api/sales/commissions/statements/open/route");
    expect((await api<{ statement: StatementDTO }>(openRoute.GET, "/api/sales/commissions/statements/open", { query: { member: rep, period, currency: "USD" }, expect: 200 })).body.statement.entry_count).toBe(0);
    await api(r.POST, "/api/sales/commissions/statements", { json: { member_user_id: rep, period_key: period, currency: "USD", expected_total_minor: 6000 }, expect: 403 });
    setScope(A, { role: "manager", userId: rep });
    await api(r.POST, "/api/sales/commissions/statements", { json: { member_user_id: rep, period_key: period, currency: "USD", expected_total_minor: 6000 }, expect: 403 });
    setScope(A);
    const list = await api<{ open: StatementDTO[] }>(r.GET, "/api/sales/commissions/statements", { query: { period }, expect: 200 });
    expect(list.body.open).toMatchObject([{ member_user_id: rep, currency: "USD", total_minor: 6000, entry_count: 1 }]);
    const body = { member_user_id: rep, period_key: period, currency: "USD", expected_total_minor: 6000 };
    await api(r.POST, "/api/sales/commissions/statements", { json: { ...body, expected_total_minor: 5999 }, expect: 409 });
    const tries = await Promise.all([1, 2, 3].map(() => call<{ statement: StatementDTO }>(r.POST, req("/api/sales/commissions/statements", { json: body }))));
    expect(tries.map((t) => t.status).sort()).toEqual([201, 409, 409]);
    const id = tries.find((t) => t.status === 201)?.body.statement.id as string;
    expect(await sql(`SELECT amount_minor::int AS a, statement_id FROM sales_commission_entries WHERE user_id = $1`, [A.dataId])).toEqual([{ a: 6000, statement_id: id }]);
    const st = await import("@/app/api/sales/commissions/statements/[id]/route");
    const paid = await Promise.all([1, 2, 3].map(() => call(st.POST, req(`/api/sales/commissions/statements/${id}`, { json: { payment_ref: "bank 1" } }), { id })));
    expect(paid.map((p) => p.status).sort()).toEqual([200, 409, 409]);
    setScope(A, { role: "member", userId: rep2 });
    await api(st.GET, `/api/sales/commissions/statements/${id}`, { params: { id }, expect: 404 });
    setScope(B);
    await api(st.GET, `/api/sales/commissions/statements/${id}`, { params: { id }, expect: 404 });
    setScope(A);
    const { syncCommission, sweepOrg } = await import("@/lib/ledger/posting");
    const { getLedgerSettings } = await import("@/lib/ledger/accounts");
    const ctx = { settings: await getLedgerSettings(A.dataId), from: "2020-01-01" };
    await Promise.all([syncCommission(A.dataId, id, ctx), syncCommission(A.dataId, id, ctx)]);
    await sweepOrg(A.dataId);
    await syncCommission(A.dataId, id, ctx);
    const entries = await sql<{ source_kind: string; d: string; c: string }>(`SELECT e.source_kind, SUM(l.debit_minor) AS d, SUM(l.credit_minor) AS c FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id WHERE e.user_id = $1 AND e.source_id = $2 GROUP BY e.id, e.source_kind ORDER BY e.source_kind`, [A.dataId, id]);
    expect(entries).toEqual([{ source_kind: "commission", d: "6000", c: "6000" }, { source_kind: "commission_payment", d: "6000", c: "6000" }]);
    await expectEvent(A.dataId, "commission.approved", id);
    await expectEvent(A.dataId, "commission.paid", id);
  });

  it("race: a refund takes back its share once, after it has settled, and a negative balance waits", async () => {
    const pay = await sqlOne<{ id: string; amount_minor: string }>(`SELECT id, amount_minor FROM invoice_payments WHERE invoice_id = $1`, [invoiceId]);
    await sql(`UPDATE invoice_payments SET refunded_minor = $2, refunded_at = NOW() WHERE id = $1`, [pay?.id, Number(pay?.amount_minor) / 2]);
    const { accrueOrg } = await import("@/lib/sales/commissions");
    expect((await accrueOrg(A.dataId)).clawed).toBe(0);
    await sql(`UPDATE invoice_payments SET refunded_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [pay?.id]);
    await Promise.all([1, 2, 3, 4].map(() => accrueOrg(A.dataId)));
    expect(await sql(`SELECT base_minor::int AS b FROM sales_commission_entries WHERE user_id = $1 AND kind = 'clawback'`, [A.dataId])).toEqual([{ b: -60_000 }]);
    const next = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 7);
    const { listStatements, approveStatement } = await import("@/lib/sales/commissions");
    expect((await listStatements(A.dataId, { period: next })).open).toMatchObject([{ member_user_id: rep, total_minor: -3000 }]);
    await expect(approveStatement(A.dataId, { member_user_id: rep, period_key: new Date().toISOString().slice(0, 7), currency: "USD", expected_total_minor: -3000 }, { userId: A.userId, isOwner: true })).rejects.toThrow(/carries/);
  });

  /* ---------- missed calls ---------- */

  const TO = `+1555${String(Date.now()).slice(-7)}`;
  const status = async (over: Record<string, string> = {}, expectStatus = 204) => {
    const r = await import("@/app/api/integrations/voice/status/route");
    const p = new URLSearchParams({ CallSid: `CA${randomUUID()}`, From: "+14155550123", To: TO, CallStatus: "completed", Direction: "inbound", ...over });
    const res = await r.POST(req("/api/integrations/voice/status", { method: "POST", text: p.toString(), headers: { "content-type": "application/x-www-form-urlencoded" } }));
    expect(res.status).toBe(expectStatus);
    return p.get("CallSid") as string;
  };
  const outcome = async (sid: string) => (await sqlOne<{ outcome: string | null }>(`SELECT outcome FROM missed_calls WHERE call_sid = $1`, [sid]))?.outcome;

  it("texts a caller nobody helped, once per 12 hours even when calls end together, and keeps it in the conversation", async () => {
    await sql(`INSERT INTO user_integrations (user_id, twilio_from_number) VALUES ($1, $2)`, [A.dataId, TO]);
    const off = await status();
    expect(await outcome(off)).toBe("skipped:off");
    const r = await import("@/app/api/sales/missed-calls/route");
    await api(r.PUT, "/api/sales/missed-calls", { method: "PUT", json: { enabled: true, open_message: "Open {business}", closed_message: "Closed {business}", hours: Array.from({ length: 7 }, (_, i) => ({ weekday: i, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    expect(await outcome(await status({ CallStatus: "in-progress" }))).toBeNull();
    const sids = await Promise.all([status(), status(), status({ CallStatus: "no-answer" })]);
    const outs = await Promise.all(sids.map(outcome));
    expect(outs.filter((o) => o === "simulated").length).toBe(1);
    expect(outs.filter((o) => o === "skipped:recent").length).toBe(2);
    const conv = await sqlOne<{ messages: string }>(`SELECT messages FROM messaging_conversations WHERE user_id = $1 AND from_number = '+14155550123' AND channel = 'sms'`, [A.dataId]);
    const turns = JSON.parse(conv?.messages ?? "[]") as Array<{ role: string; content: string }>;
    expect(turns.length).toBe(1);
    expect(turns[0]).toMatchObject({ role: "assistant", content: expect.stringMatching(/^Open /) });
    // A repeated callback for one call changes nothing; after 12 hours the caller can be texted again.
    const first = sids[outs.indexOf("simulated")];
    await status({ CallSid: first });
    await sql(`UPDATE missed_call_windows SET last_text_at = NOW() - INTERVAL '13 hours' WHERE user_id = $1`, [A.dataId]);
    await api(r.PUT, "/api/sales/missed-calls", { method: "PUT", json: { enabled: true, open_message: "Open {business}", closed_message: "Closed {business}", hours: [{ weekday: (new Date().getUTCDay() + 3) % 7, start_minute: 0, end_minute: 1 }] }, expect: 200 });
    expect(await outcome(await status())).toBe("simulated");
    const after = JSON.parse((await sqlOne<{ messages: string }>(`SELECT messages FROM messaging_conversations WHERE user_id = $1 AND from_number = '+14155550123'`, [A.dataId]))?.messages ?? "[]") as Array<{ content: string }>;
    expect(after.length).toBe(2);
    expect(after[1].content).toMatch(/^Closed /);
  });

  it("never texts helped, opted out, withheld or unknown callers, and refuses unsigned requests", async () => {
    const { noteInboundCall, markCallHelped } = await import("@/lib/sales/missed-call");
    const helped = `CA${randomUUID()}`;
    await noteInboundCall(A.dataId, { sid: helped, from: "+14155550199", to: TO });
    await markCallHelped(A.dataId, helped);
    await status({ CallSid: helped, From: "+14155550199" });
    expect(await outcome(helped)).toBe("helped");
    await sql(`INSERT INTO contact_optouts (id, user_id, phone, channel) VALUES ($1, $2, '+14155550177', 'sms')`, [randomUUID(), A.dataId]);
    expect(await outcome(await status({ From: "+14155550177" }))).toBe("skipped:opted_out");
    await sql(`INSERT INTO messaging_conversations (user_id, channel, from_number, messages) VALUES ($1, 'sms', '+14155550188', $2)`, [A.dataId, JSON.stringify([{ role: "user", content: "STOP", ts: new Date().toISOString() }])]);
    expect(await outcome(await status({ From: "+14155550188" }))).toBe("skipped:opted_out");
    expect(await outcome(await status({ From: "anonymous" }))).toBe("skipped:number");
    expect(await outcome(await status({ From: "+14155550166", DialCallStatus: "completed" }))).toBe("helped");
    expect(await outcome(await status({ To: "+15550000000" }))).toBeUndefined();
    delete process.env.TWILIO_SKIP_SIGNATURE_VERIFICATION;
    await status({ From: "+14155550155" }, 403);
    process.env.TWILIO_SKIP_SIGNATURE_VERIFICATION = "true";
  });

  it("the voice webhooks remember the call and only a real answer counts as help", async () => {
    const r = await import("@/app/api/integrations/voice/webhook/route");
    const sid = `CA${randomUUID()}`;
    const res = await r.POST(req("/api/integrations/voice/webhook", { method: "POST", text: new URLSearchParams({ CallSid: sid, From: "+14155550144", To: TO }).toString() }));
    expect(res.status).toBe(200);
    expect(await sqlOne(`SELECT helped, outcome FROM missed_calls WHERE call_sid = $1 AND user_id = $2`, [sid, A.dataId])).toEqual({ helped: false, outcome: null });
    await status({ CallSid: sid, From: "+14155550144" });
    expect(await outcome(sid)).toBe("simulated");
  });

  /* ---------- agents, privacy, API ---------- */

  it("agent tools: reads run, writes always wait for a person", async () => {
    await import("@/lib/agents/tools/sales");
    const { getTool, needsApproval } = await import("@/lib/agents/registry");
    const ctx = { userId: A.dataId, runId: "t", agentId: null, autonomy: "auto" as const };
    const pipeline = getTool("sales.pipeline");
    const out = await pipeline?.run(ctx, {});
    expect(out?.ok).toBe(true);
    expect((await getTool("sales.forecast")?.run(ctx, {}))?.ok).toBe(true);
    for (const n of ["sales.create_deal", "sales.move_deal"]) {
      const t = getTool(n);
      expect(t && needsApproval(t, {}, { ...ctx, autonomy: "approve" }), n).toBe(true);
      // Reading the pipeline brings in text strangers typed, so even a fully autonomous run stops here.
      expect(t && needsApproval(t, {}, { ...ctx, tainted: true }), n).toBe(true);
    }
    const other = await getTool("sales.move_deal")?.run({ ...ctx, userId: B.dataId }, { deal_id: dealId, stage_id: "new" });
    expect(other?.ok).toBe(false);
  });

  it("report datasets run for this org only, and an API key with the CRM scope reads the lists", async () => {
    const run = await import("@/app/api/reports/run/route");
    for (const [dataset, date, dim] of [["sales_deals", "created_at", "status"], ["form_submissions", "created_at", "form"], ["lead_scores", "computed_at", "band"], ["commission_statements", "approved_at", "status"]]) {
      const r = await api<{ result: { rows: unknown[] } }>(run.POST, "/api/reports/run", { json: { dataset, filters: [], group_by: [{ field: date, bucket: "month" }, { field: dim }], measures: [{ field: dim === "form" ? "id" : dim, agg: "count" }] }, expect: 200 });
      expect(r.body.result.rows.length, dataset).toBeGreaterThan(0);
    }
    const keys = await import("@/app/api/api-keys/route");
    const made = await api<{ key: string }>(keys.POST, "/api/api-keys", { json: { name: "sales", scopes: ["read:crm"] }, expect: 201 });
    const token = made.body.key;
    const deals = await import("@/app/api/v1/deals/route");
    const list = await call<{ data: DealDTO[] }>(deals.GET as Parameters<typeof call>[0], req("/api/v1/deals", { query: { status: "won" }, headers: { authorization: `Bearer ${token}` } }), {}, 200);
    expect(list.body.data.map((d) => d.id)).toEqual([dealId]);
    const forms = await import("@/app/api/v1/forms/[id]/route");
    const one = await call<{ data: Record<string, unknown> }>(forms.GET as Parameters<typeof call>[0], req(`/api/v1/forms/${form.id}`, { headers: { authorization: `Bearer ${token}` } }), { id: form.id }, 200);
    expect(one.body.data).not.toHaveProperty("settings");
  });

  it("v1 lists need a key; erasure removes answers, files, scores and names", async () => {
    const lists = [await import("@/app/api/v1/deals/route"), await import("@/app/api/v1/pipelines/route"), await import("@/app/api/v1/forms/route"), await import("@/app/api/v1/form-submissions/route"), await import("@/app/api/v1/lead-scores/route")];
    for (const r of lists) await call(r.GET as Parameters<typeof call>[0], req("/api/v1/deals"), {}, 401);
    const contact = (await subs())[0].contact_id as string;
    const { buildSubjectExport, eraseSubject } = await import("@/lib/privacy/dsr");
    const bundle = await buildSubjectExport(A.dataId, { kind: "contact", id: contact });
    expect((bundle.sales?.form_submissions as unknown[]).length).toBeGreaterThan(0);
    await eraseSubject(A.dataId, { kind: "contact", id: contact }, { mode: "anonymize" });
    expect(await sql(`SELECT id FROM form_submissions WHERE user_id = $1 AND (contact_id = $2 OR email = 'new@example.test')`, [A.dataId, contact])).toEqual([]);
    expect(await sqlOne(`SELECT id FROM lead_scores WHERE user_id = $1 AND contact_id = $2`, [A.dataId, contact])).toBeNull();
    expect(await sqlOne(`SELECT title, contact_id, value_minor::int AS v FROM sales_deals WHERE id = $1`, [dealId])).toEqual({ title: "Erased", contact_id: null, v: 120_000 });
  });

  it("background jobs run and nothing leaked into the other org", async () => {
    const { runSalesTick, runSalesScoring, runSalesPrune } = await import("@/lib/sales/cron");
    const t = await runSalesTick();
    expect(Object.values(t)).not.toContain("failed");
    await runSalesScoring();
    await runSalesPrune();
    for (const table of ["sales_deals", "forms", "form_submissions", "lead_scores", "sales_commission_entries", "missed_calls"]) expect(await sql(`SELECT 1 FROM ${table} WHERE user_id = $1`, [B.dataId]), table).toEqual([]);
  });
});
