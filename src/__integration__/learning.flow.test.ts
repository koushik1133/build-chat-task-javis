/**
 * Learning end-to-end: create course → sections / lessons (text, drip, quiz, assignment)
 * → quiz editor → price (storefront product) → publish (validated) → public catalog +
 * landing → buy via storefront + simulated payment → `order.paid` consumer enrols the
 * buyer (idempotent on replay) → enrolment email carries a portal link → portal outline
 * (drip lock) → complete text lesson → quiz: fail, attempt limit, pass → assignment upload
 * → staff grading → course completed → certificate (PDF, number, events) → public
 * verification (+ revoke) → drip notification sweep → staff training as a staff profile →
 * free self-enrol → API v1 → 401/403.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { api, call, cleanupDataIds, createTestOrg, describeDb, expectEvent, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

process.env.ATTACHMENTS_LOCAL_DIR = mkdtempSync(join(tmpdir(), "kh-learning-"));

interface Course { id: string; slug: string; status: string; product_id: string | null; price: { amount_minor: number; currency: string } | null }
interface Lesson { id: string; title: string; kind: string; unlocked: boolean; completed: boolean }
interface Outline { sections: Array<{ lessons: Lesson[] }>; progress: { pct: number; completed: number; total: number; done: boolean }; certificate: { number: string; verification_code: string } | null; enrollment: { status: string } }

function cookieFrom(res: Response): string {
  const m = (res.headers.get("set-cookie") ?? "").match(/(kh_cart_[^=]+=[^;]+)/);
  if (!m) throw new Error("no cart cookie");
  return m[1];
}

describeDb("learning flow", () => {
  let org: TestOrg;
  let course: Course;
  let sectionId: string;
  const lessons: Record<"intro" | "drip" | "quiz" | "assignment", string> = { intro: "", drip: "", quiz: "", assignment: "" };
  let enrollmentId: string;
  let contactId: string;
  let portalToken: string;
  let verificationCode: string;
  const buyer = `learner-${randomUUID().slice(0, 6)}@example.test`;

  beforeAll(async () => {
    org = await createTestOrg("learning");
    setScope(org);
    // Initialise the learning event cursor now so this file's order.paid is processed.
    const { processLearningEvents } = await import("@/lib/learning/cron");
    await processLearningEvents(1000);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("builds a course: sections, lessons (text / drip / quiz / assignment), quiz questions", async () => {
    const courses = await import("@/app/api/learning/courses/route");
    const created = await api<{ course: Course }>(courses.POST, "/api/learning/courses", { json: { title: "Barista Fundamentals", summary: "Pull a great shot.", visibility: "public" }, expect: 201 });
    course = created.body.course;
    expect(course).toMatchObject({ slug: "barista-fundamentals", status: "draft" });
    await api(courses.POST, "/api/learning/courses", { json: { title: "x", bogus: true }, expect: 400 });

    const builder = await import("@/app/api/learning/courses/[id]/builder/route");
    const b = (json: Record<string, unknown>, expectStatus = 200) => api<{ ok: boolean; id?: string }>(builder.POST, `/api/learning/courses/${course.id}/builder`, { json, params: { id: course.id }, expect: expectStatus });
    sectionId = (await b({ op: "add_section", title: "Espresso" })).body.id as string;
    lessons.intro = (await b({ op: "add_lesson", section_id: sectionId, title: "Welcome", kind: "text" })).body.id as string;
    lessons.drip = (await b({ op: "add_lesson", section_id: sectionId, title: "Milk texturing", kind: "video_url" })).body.id as string;
    lessons.quiz = (await b({ op: "add_lesson", section_id: sectionId, title: "Espresso quiz", kind: "quiz" })).body.id as string;
    lessons.assignment = (await b({ op: "add_lesson", section_id: sectionId, title: "Dial in a grinder", kind: "assignment" })).body.id as string;
    await b({ op: "update_lesson", lesson_id: lessons.intro, patch: { body_md: "# Hello\n\nWelcome!", is_preview: true, duration_min: 5 } });
    // Video URL allowlist
    await b({ op: "update_lesson", lesson_id: lessons.drip, patch: { video_url: "https://evil.example/video" } }, 400);
    await b({ op: "update_lesson", lesson_id: lessons.drip, patch: { video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", drip_days: 3 } });
    // Reorder: move the drip lesson up, then back down.
    await b({ op: "move_lesson", lesson_id: lessons.drip, direction: "up" });
    let order = await sql<{ id: string }>(`SELECT id FROM lessons WHERE user_id = $1 AND section_id = $2 ORDER BY sort`, [org.dataId, sectionId]);
    expect(order.map((r) => r.id).slice(0, 2)).toEqual([lessons.drip, lessons.intro]);
    await b({ op: "move_lesson", lesson_id: lessons.drip, direction: "down" });
    order = await sql<{ id: string }>(`SELECT id FROM lessons WHERE user_id = $1 AND section_id = $2 ORDER BY sort`, [org.dataId, sectionId]);
    expect(order.map((r) => r.id)).toEqual([lessons.intro, lessons.drip, lessons.quiz, lessons.assignment]);

    // Publishing is refused while the quiz is empty.
    const one = await import("@/app/api/learning/courses/[id]/route");
    const refused = await api<{ error: string; problems: string[] }>(one.PATCH, `/api/learning/courses/${course.id}`, { method: "PATCH", json: { status: "published" }, params: { id: course.id }, expect: 422 });
    expect(refused.body.problems.join(" ")).toMatch(/no questions/);

    await b({ op: "save_quiz", lesson_id: lessons.quiz, pass_pct: 100, attempts_limit: 3, randomize: true, questions: [{ kind: "single", prompt: "Extraction time?", options: [{ id: "a", text: "5s" }, { id: "b", text: "28s" }], correct: ["a", "b"], points: 1 }] }, 400);
    await b({
      op: "save_quiz", lesson_id: lessons.quiz, pass_pct: 100, attempts_limit: 3, randomize: true,
      questions: [
        { kind: "single", prompt: "Ideal extraction time?", options: [{ id: "a", text: "5 seconds" }, { id: "b", text: "28 seconds" }], correct: ["b"], points: 2 },
        { kind: "true_false", prompt: "Tamping matters.", correct: ["true"], points: 1 },
        { kind: "short", prompt: "Name the brown foam on top.", correct: ["crema"], points: 1, explanation: "It is called crema." },
      ],
    });
    const quizRow = await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM quiz_questions qq JOIN quizzes q ON q.id = qq.quiz_id WHERE q.lesson_id = $1`, [lessons.quiz]);
    expect(Number(quizRow?.n)).toBe(3);
    await b({ op: "update_lesson", lesson_id: lessons.assignment, patch: { body_md: "Upload your recipe card." } });
  });

  it("prices the course (storefront product) and publishes it", async () => {
    const sf = await import("@/app/api/storefront/route");
    await api(sf.PATCH, "/api/storefront", { method: "PATCH", json: { enabled: true, title: "Academy shop" }, expect: 200 });
    const builder = await import("@/app/api/learning/courses/[id]/builder/route");
    const prod = await api<{ id: string }>(builder.POST, `/api/learning/courses/${course.id}/builder`, { json: { op: "create_product", amount_minor: 4900, currency: "USD" }, params: { id: course.id }, expect: 200 });
    const one = await import("@/app/api/learning/courses/[id]/route");
    const pub = await api<{ course: Course }>(one.PATCH, `/api/learning/courses/${course.id}`, { method: "PATCH", json: { status: "published" }, params: { id: course.id }, expect: 200 });
    course = pub.body.course;
    expect(course.product_id).toBe(prod.body.id);
    expect(course.price).toEqual({ amount_minor: 4900, currency: "USD" });
    const p = await sqlOne<{ kind: string; track_stock: boolean }>(`SELECT kind, track_stock FROM products WHERE id = $1`, [course.product_id]);
    expect(p).toMatchObject({ kind: "service", track_stock: false });
  });

  it("public catalog + landing expose published courses only, previews only for preview lessons", async () => {
    const { publicCatalog, getPublicCourse, resolveLearnOrg } = await import("@/lib/learning/public");
    const o = await resolveLearnOrg(org.slug);
    expect(o?.dataId).toBe(org.dataId);
    const cat = await publicCatalog(org.dataId);
    expect(cat.map((c) => c.slug)).toEqual([course.slug]);
    const landing = await getPublicCourse(org.dataId, course.slug);
    expect(landing?.access).toMatchObject({ kind: "buy", product_id: course.product_id });
    const all = landing!.sections.flatMap((s) => s.lessons);
    expect(all.find((l) => l.id === lessons.intro)?.preview?.body_md).toContain("Welcome");
    expect(all.find((l) => l.id === lessons.quiz)?.preview).toBeNull();
    expect(JSON.stringify(landing)).not.toContain("crema");
  });

  it("buying on the storefront enrols the buyer once the order is paid (idempotent)", async () => {
    const sfRow = await sqlOne<{ slug: string }>(`SELECT slug FROM storefronts WHERE user_id = $1`, [org.dataId]);
    const slug = sfRow!.slug;
    const cart = await import("@/app/api/shop/[org]/cart/route");
    const first = await api(cart.GET, `/api/shop/${slug}/cart`, { params: { org: slug }, expect: 200 });
    const cookie = cookieFrom(first.res);
    await api(cart.POST, `/api/shop/${slug}/cart`, { json: { product_id: course.product_id, qty: 1 }, headers: { cookie }, params: { org: slug }, expect: 200 });
    const checkout = await import("@/app/api/shop/[org]/checkout/route");
    const co = await api<{ pay_url: string }>(checkout.POST, `/api/shop/${slug}/checkout`, { json: { name: "Lena Learner", email: buyer }, headers: { cookie }, params: { org: slug }, expect: 201 });
    const payToken = co.body.pay_url.split("/p/pay/")[1].split("?")[0];
    const pay = await import("@/app/api/p/pay/[token]/route");
    await api(pay.POST, `/api/p/pay/${payToken}`, { json: { outcome: "success" }, params: { token: payToken }, expect: 200 });
    const order = await sqlOne<{ id: string; contact_id: string; status: string }>(`SELECT id, contact_id, status FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [org.dataId]);
    expect(order?.status).toBe("paid");
    contactId = order!.contact_id;
    await expectEvent(org.dataId, "order.paid", order!.id);

    const { processLearningEvents } = await import("@/lib/learning/cron");
    for (let i = 0; i < 20; i++) {
      await processLearningEvents(1000);
      if (await sqlOne(`SELECT id FROM course_enrollments WHERE user_id = $1 AND course_id = $2`, [org.dataId, course.id])) break;
    }
    const e = await sqlOne<{ id: string; source: string; source_ref: string; status: string; contact_id: string }>(`SELECT id, source, source_ref, status, contact_id FROM course_enrollments WHERE user_id = $1 AND course_id = $2`, [org.dataId, course.id]);
    expect(e).toMatchObject({ source: "purchase", source_ref: order!.id, status: "active", contact_id: contactId });
    enrollmentId = e!.id;
    await expectEvent(org.dataId, "course.enrolled", enrollmentId);

    // Replays (consumer re-run, direct call) never create a second enrolment.
    const { enrollFromOrder } = await import("@/lib/learning/enrollments");
    expect(await enrollFromOrder(org.dataId, order!.id)).toBe(0);
    const n = await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM course_enrollments WHERE user_id = $1 AND course_id = $2`, [org.dataId, course.id]);
    expect(Number(n?.n)).toBe(1);

    // The enrolment email carries a portal deep link.
    const mail = await sqlOne<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%learning.enrolled%' ORDER BY created_at DESC LIMIT 1`, [org.dataId, buyer]);
    const m = mail?.body.match(/\/p\/c\/([A-Za-z0-9_-]+)\/learn\/([0-9a-f-]+)/);
    expect(m?.[2]).toBe(enrollmentId);
    portalToken = m![1];
  });

  it("portal: outline shows drip locks; completes the text lesson; locked lesson 403", async () => {
    const route = await import("@/app/api/p/portal/[token]/learning/[enrollment]/route");
    const params = { token: portalToken, enrollment: enrollmentId };
    const o = await api<{ outline: Outline }>(route.GET, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { params, expect: 200 });
    const ls = o.body.outline.sections[0].lessons;
    expect(ls.find((l) => l.id === lessons.drip)?.unlocked).toBe(false);
    expect(ls.find((l) => l.id === lessons.intro)?.unlocked).toBe(true);
    const locked = await api<{ error: string; unlock_at: string }>(route.GET, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { query: { lesson: lessons.drip }, params, expect: 403 });
    expect(locked.body.error).toBe("lesson_locked");

    // Another org's portal token cannot open this enrolment; a bad token is 404.
    await api(route.GET, `/api/p/portal/nope/learning/${enrollmentId}`, { params: { token: "nope", enrollment: enrollmentId }, expect: 404 });

    const lesson = await api<{ lesson: { body_md: string; completed: boolean } }>(route.GET, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { query: { lesson: lessons.intro }, params, expect: 200 });
    expect(lesson.body.lesson.body_md).toContain("Welcome");
    const done = await api<{ outline: Outline }>(route.POST, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { json: { action: "complete", lesson_id: lessons.intro }, params, expect: 200 });
    expect(done.body.outline.progress).toMatchObject({ completed: 1, total: 4, pct: 25 });
    await expectEvent(org.dataId, "lesson.completed", enrollmentId);
    // Quiz lessons cannot be "marked" complete.
    await api(route.POST, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { json: { action: "complete", lesson_id: lessons.quiz }, params, expect: 409 });
    // Drip: move the enrolment 4 days back so the video lesson unlocks; complete it.
    await sql(`UPDATE course_enrollments SET enrolled_at = NOW() - INTERVAL '4 days' WHERE id = $1`, [enrollmentId]);
    await api(route.POST, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { json: { action: "complete", lesson_id: lessons.drip }, params, expect: 200 });
  });

  it("quiz: answers hidden, failed attempt, then pass; attempts are limited", async () => {
    const route = await import("@/app/api/p/portal/[token]/learning/[enrollment]/route");
    const params = { token: portalToken, enrollment: enrollmentId };
    const view = await api<{ lesson: { quiz: { questions: Array<{ id: string; kind: string; options: Array<{ id: string }> }>; attempts_remaining: number } } }>(route.GET, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { query: { lesson: lessons.quiz }, params, expect: 200 });
    const qs = view.body.lesson.quiz.questions;
    expect(qs).toHaveLength(3);
    expect(view.body.lesson.quiz.attempts_remaining).toBe(3);
    expect(JSON.stringify(view.body)).not.toContain("crema");
    const by = (kind: string) => qs.find((q) => q.kind === kind)!;
    const fail = await api<{ quiz: { passed: boolean; score_pct: number; attempts_remaining: number } }>(route.POST, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { json: { action: "submit_quiz", lesson_id: lessons.quiz, answers: { [by("single").id]: "a", [by("true_false").id]: true, [by("short").id]: "Crema" } }, params, expect: 200 });
    expect(fail.body.quiz).toMatchObject({ passed: false, score_pct: 50, attempts_remaining: 2 });
    const pass = await api<{ quiz: { passed: boolean; score_pct: number }; outline: Outline }>(route.POST, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { json: { action: "submit_quiz", lesson_id: lessons.quiz, answers: { [by("single").id]: "b", [by("true_false").id]: "true", [by("short").id]: " crema. " } }, params, expect: 200 });
    expect(pass.body.quiz).toMatchObject({ passed: true, score_pct: 100 });
    expect(pass.body.outline.progress.completed).toBe(3);
    const attempts = await sql<{ attempt_no: number; passed: boolean }>(`SELECT attempt_no, passed FROM quiz_attempts WHERE user_id = $1 AND enrollment_id = $2 ORDER BY attempt_no`, [org.dataId, enrollmentId]);
    expect(attempts.map((a) => [a.attempt_no, a.passed])).toEqual([[1, false], [2, true]]);
    // Third attempt allowed (limit 3); the fourth is refused.
    await api(route.POST, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { json: { action: "submit_quiz", lesson_id: lessons.quiz, answers: {} }, params, expect: 200 });
    const out = await api<{ error: string }>(route.POST, `/api/p/portal/${portalToken}/learning/${enrollmentId}`, { json: { action: "submit_quiz", lesson_id: lessons.quiz, answers: {} }, params, expect: 409 });
    expect(out.body.error).toBe("no_attempts_left");
  });

  it("assignment upload → grading queue → approve completes the course and issues a certificate", async () => {
    const sub = await import("@/app/api/p/portal/[token]/learning/[enrollment]/submission/route");
    const form = new FormData();
    form.set("lesson_id", lessons.assignment);
    form.set("body", "My recipe: 18g in, 36g out.");
    form.set("file", new File([Buffer.from("dose,yield\n18,36\n")], "recipe.csv", { type: "text/csv" }));
    const up = await call<{ submission: { id: string } }>(sub.POST, new NextRequest(`http://localhost:3001/api/p/portal/${portalToken}/learning/${enrollmentId}/submission`, { method: "POST", body: form }), { token: portalToken, enrollment: enrollmentId }, 201);
    const submissionId = up.body.submission.id;
    const att = await sqlOne<{ entity_kind: string; entity_id: string }>(`SELECT a.entity_kind, a.entity_id FROM attachments a JOIN assignment_submissions s ON s.attachment_id = a.id WHERE s.id = $1`, [submissionId]);
    expect(att).toEqual({ entity_kind: "course_submission", entity_id: submissionId });

    const queue = await import("@/app/api/learning/grading/route");
    const q = await api<{ submissions: Array<{ id: string; learner_name: string }> }>(queue.GET, "/api/learning/grading", { expect: 200 });
    expect(q.body.submissions.map((s) => s.id)).toContain(submissionId);

    const grade = await import("@/app/api/learning/grading/[id]/route");
    // Viewers cannot grade.
    setScope(org, { role: "viewer" });
    await api(grade.POST, `/api/learning/grading/${submissionId}`, { json: { status: "passed" }, params: { id: submissionId }, expect: 403 });
    setScope(org);
    const g = await api<{ course_completed: boolean }>(grade.POST, `/api/learning/grading/${submissionId}`, { json: { status: "passed", grade_pct: 95, feedback: "Great work" }, params: { id: submissionId }, expect: 200 });
    expect(g.body.course_completed).toBe(true);
    await api(grade.POST, `/api/learning/grading/${submissionId}`, { json: { status: "passed" }, params: { id: submissionId }, expect: 409 });

    const e = await sqlOne<{ status: string; progress_pct: number; completed_at: string | null }>(`SELECT status, progress_pct, completed_at FROM course_enrollments WHERE id = $1`, [enrollmentId]);
    expect(e).toMatchObject({ status: "completed", progress_pct: 100 });
    await expectEvent(org.dataId, "course.completed", enrollmentId);
    const cert = await sqlOne<{ id: string; number: string; verification_code: string; learner_name: string }>(`SELECT id, number, verification_code, learner_name FROM course_certificates WHERE user_id = $1 AND enrollment_id = $2`, [org.dataId, enrollmentId]);
    expect(cert?.number).toMatch(/^CERT-\d{6}$/);
    expect(cert?.learner_name).toBe("Lena Learner");
    verificationCode = cert!.verification_code;
    await expectEvent(org.dataId, "certificate.issued", cert!.id);
    // Issuing again is a no-op.
    const { issueCertificate } = await import("@/lib/learning/certificates");
    const again = await issueCertificate(org.dataId, { id: enrollmentId, course_id: course.id, contact_id: contactId, staff_id: null }, { title: "x", certificate_title: null });
    expect(again.created).toBe(false);

    const pdf = await import("@/app/api/p/portal/[token]/learning/[enrollment]/certificate/route");
    const res = await call<string>(pdf.GET, new NextRequest(`http://localhost:3001/api/p/portal/${portalToken}/learning/${enrollmentId}/certificate`), { token: portalToken, enrollment: enrollmentId }, 200);
    expect(res.res.headers.get("content-type")).toBe("application/pdf");
    expect(res.text.startsWith("%PDF-1.4")).toBe(true);
  });

  it("public verification page data; revoked certificates verify as revoked", async () => {
    const v = await import("@/app/api/learn/verify/[code]/route");
    const ok = await api<{ certificate: { valid: boolean; learner_name: string; course_title: string; issuer: string } }>(v.GET, `/api/learn/verify/${verificationCode}`, { params: { code: verificationCode }, expect: 200 });
    expect(ok.body.certificate).toMatchObject({ valid: true, learner_name: "Lena Learner", course_title: "Barista Fundamentals", issuer: org.name });
    await api(v.GET, `/api/learn/verify/NOTAREALCODE`, { params: { code: "NOTAREALCODE" }, expect: 404 });
    const en = await import("@/app/api/learning/enrollments/[id]/route");
    await api(en.PATCH, `/api/learning/enrollments/${enrollmentId}`, { method: "PATCH", json: { revoke_certificate: true }, params: { id: enrollmentId }, expect: 200 });
    const revoked = await api<{ certificate: { valid: boolean; revoked: boolean } }>(v.GET, `/api/learn/verify/${verificationCode.toLowerCase()}`, { params: { code: verificationCode.toLowerCase() }, expect: 200 });
    expect(revoked.body.certificate).toMatchObject({ valid: false, revoked: true });
  });

  it("analytics: funnel, quiz pass rate, per-lesson completions", async () => {
    const a = await import("@/app/api/learning/courses/[id]/analytics/route");
    const r = await api<{ analytics: { funnel: { enrolled: number; completed: number }; quizzes: Array<{ attempts: number; pass_rate_pct: number }>; lessons: Array<{ completed: number }> } }>(a.GET, `/api/learning/courses/${course.id}/analytics`, { params: { id: course.id }, expect: 200 });
    expect(r.body.analytics.funnel).toMatchObject({ enrolled: 1, completed: 1 });
    expect(r.body.analytics.quizzes[0]).toMatchObject({ attempts: 3, pass_rate_pct: 100 });
    expect(r.body.analytics.lessons.every((l) => l.completed === 1)).toBe(true);
  });

  it("drip notifications: one email per newly unlocked lesson, never twice", async () => {
    const builder = await import("@/app/api/learning/courses/[id]/builder/route");
    const later = await api<{ id: string }>(builder.POST, `/api/learning/courses/${course.id}/builder`, { json: { op: "add_lesson", section_id: sectionId, title: "Latte art", kind: "text" }, params: { id: course.id }, expect: 200 });
    await api(builder.POST, `/api/learning/courses/${course.id}/builder`, { json: { op: "update_lesson", lesson_id: later.body.id, patch: { drip_days: 2 } }, params: { id: course.id }, expect: 200 });
    // A second learner enrolled 2.5 days ago (manual), still active.
    const contact = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Drip Dan', $3, '[]', 'lead')`, [contact, org.dataId, `dan-${contact.slice(0, 6)}@example.test`]);
    const enrol = await import("@/app/api/learning/enrollments/route");
    const r = await api<{ enrollment: { id: string }; created: boolean }>(enrol.POST, "/api/learning/enrollments", { json: { course_id: course.id, contact_id: contact, notify: false }, expect: 201 });
    const again = await api<{ created: boolean }>(enrol.POST, "/api/learning/enrollments", { json: { course_id: course.id, contact_id: contact }, expect: 200 });
    expect(again.body.created).toBe(false);
    await sql(`UPDATE course_enrollments SET enrolled_at = NOW() - INTERVAL '60 hours', drip_checked_at = NOW() - INTERVAL '20 hours' WHERE id = $1`, [r.body.enrollment.id]);
    const { sendDripNotifications } = await import("@/lib/learning/cron");
    await sendDripNotifications(500);
    const notices = await sql<{ lesson_id: string }>(`SELECT lesson_id FROM learning_drip_notices WHERE user_id = $1 AND enrollment_id = $2`, [org.dataId, r.body.enrollment.id]);
    expect(notices.map((n) => n.lesson_id)).toEqual([later.body.id]);
    await sql(`UPDATE course_enrollments SET drip_checked_at = NOW() - INTERVAL '2 hours' WHERE id = $1`, [r.body.enrollment.id]);
    await sendDripNotifications(500);
    const mails = await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND data LIKE '%learning.drip_unlocked%' AND data LIKE $2`, [org.dataId, `%${r.body.enrollment.id}%`]);
    expect(mails).toHaveLength(1);
  });

  it("internal training: a member learns as their staff profile", async () => {
    const one = await import("@/app/api/learning/courses/[id]/route");
    const courses = await import("@/app/api/learning/courses/route");
    const internal = (await api<{ course: Course }>(courses.POST, "/api/learning/courses", { json: { title: "Food safety", visibility: "internal" }, expect: 201 })).body.course;
    const builder = await import("@/app/api/learning/courses/[id]/builder/route");
    const sec = (await api<{ id: string }>(builder.POST, `/api/learning/courses/${internal.id}/builder`, { json: { op: "add_section", title: "Basics" }, params: { id: internal.id }, expect: 200 })).body.id;
    const l = (await api<{ id: string }>(builder.POST, `/api/learning/courses/${internal.id}/builder`, { json: { op: "add_lesson", section_id: sec, title: "Hand washing", kind: "text" }, params: { id: internal.id }, expect: 200 })).body.id;
    await api(one.PATCH, `/api/learning/courses/${internal.id}`, { method: "PATCH", json: { status: "published", certificate_enabled: false }, params: { id: internal.id }, expect: 200 });

    const me = await import("@/app/api/learning/me/route");
    const none = await api<{ staff: null }>(me.GET, "/api/learning/me", { expect: 200 });
    expect(none.body.staff).toBeNull();
    const membership = await sqlOne<{ id: string }>(`SELECT id FROM memberships WHERE org_id = $1 AND user_id = $2`, [org.orgId, org.userId]);
    const staffId = randomUUID();
    await sql(`INSERT INTO staff_profiles (id, user_id, membership_id, display_name, email) VALUES ($1, $2, $3, 'Sam Staff', 'sam@example.test')`, [staffId, org.dataId, membership!.id]);
    const view = await api<{ staff: { id: string }; available: Array<{ id: string }> }>(me.GET, "/api/learning/me", { expect: 200 });
    expect(view.body.staff.id).toBe(staffId);
    expect(view.body.available.map((c) => c.id)).toEqual([internal.id]);
    const joined = await api<{ enrollment: { id: string } }>(me.POST, "/api/learning/me", { json: { course_id: internal.id }, expect: 201 });
    const player = await import("@/app/api/learning/me/[enrollment]/route");
    const p = { enrollment: joined.body.enrollment.id };
    const done = await api<{ outline: Outline }>(player.POST, `/api/learning/me/${p.enrollment}`, { json: { action: "complete", lesson_id: l }, params: p, expect: 200 });
    expect(done.body.outline.enrollment.status).toBe("completed");
    expect(done.body.outline.certificate).toBeNull();
    // A customer cannot be put in an internal course; staff cannot open a customer's enrolment.
    const enrol = await import("@/app/api/learning/enrollments/route");
    await api(enrol.POST, "/api/learning/enrollments", { json: { course_id: internal.id, contact_id: contactId }, expect: 400 });
    await api(player.GET, `/api/learning/me/${enrollmentId}`, { params: { enrollment: enrollmentId }, expect: 404 });
  });

  it("free course: public self-enrolment (no token in the response), API v1 + auth", async () => {
    const courses = await import("@/app/api/learning/courses/route");
    const free = (await api<{ course: Course }>(courses.POST, "/api/learning/courses", { json: { title: "Free taster", visibility: "public", outline: { sections: [{ title: "Start", lessons: [{ title: "Hello", kind: "text" }] }] } }, expect: 201 })).body.course;
    const one = await import("@/app/api/learning/courses/[id]/route");
    await api(one.PATCH, `/api/learning/courses/${free.id}`, { method: "PATCH", json: { status: "published" }, params: { id: free.id }, expect: 200 });
    const enrolRoute = await import("@/app/api/learn/[org]/[course]/enroll/route");
    const email = `taster-${randomUUID().slice(0, 6)}@example.test`;
    const r = await api<Record<string, unknown>>(enrolRoute.POST, `/api/learn/${org.slug}/${free.slug}/enroll`, { json: { name: "Tess Taster", email }, params: { org: org.slug, course: free.slug }, headers: { "x-forwarded-for": `10.9.${Math.floor(Math.random() * 200)}.1` }, expect: 202 });
    expect(JSON.stringify(r.body)).not.toMatch(/\/p\/c\//);
    const e = await sqlOne<{ source: string }>(`SELECT e.source FROM course_enrollments e JOIN crm_contacts c ON c.id = e.contact_id WHERE e.user_id = $1 AND e.course_id = $2 AND c.email = $3`, [org.dataId, free.id, email]);
    expect(e?.source).toBe("self");
    // The paid course cannot be joined for free.
    await api(enrolRoute.POST, `/api/learn/${org.slug}/${course.slug}/enroll`, { json: { name: "Freeloader", email: `x-${email}` }, params: { org: org.slug, course: course.slug }, headers: { "x-forwarded-for": "10.8.0.1" }, expect: 403 });

    const { listCourses } = await import("@/lib/learning/courses");
    expect((await listCourses(org.dataId)).length).toBe(3);
    const { ROUTES } = await import("@/lib/public-api/registry");
    expect(ROUTES.listCourses.scope).toBe("read:knowledge");

    setScope(null);
    await api(courses.GET, "/api/learning/courses", { expect: 401 });
    setScope(org, { role: "viewer" });
    await api(courses.POST, "/api/learning/courses", { json: { title: "Nope" }, expect: 403 });
    const list = await api<{ courses: unknown[] }>(courses.GET, "/api/learning/courses", { expect: 200 });
    expect(list.body.courses).toHaveLength(3);
    setScope(org);
  });
});
