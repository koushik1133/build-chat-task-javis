import { randomUUID } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { getAttachment, openAttachment, uploadAttachment } from "@/lib/attachments/store";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments/types";
import { orgTimezone } from "@/lib/pdf/documents";
import { LearningError } from "./errors";
import { learningErrorResponse, NO_STORE } from "./http";
import { assertCanSubmit, learnerEnrollment, learnerLesson, learnerLessonFile, learnerOutline, LearnerActionSchema, runLearnerAction, submitAssignment, SubmissionTextSchema, type Learner } from "./learner";
import { certificatePdfResponse, getCertificateForEnrollment, renderCertificatePdf } from "./certificates";

/**
 * Shared request handlers for the learner surfaces. The portal (token → contact)
 * and the in-app training view (session → staff profile) resolve a `Learner`
 * and delegate here, so both behave identically.
 */

export async function learnerGet(req: NextRequest, learner: Learner, enrollmentId: string, log: string): Promise<NextResponse> {
  try {
    const lessonId = new URL(req.url).searchParams.get("lesson");
    if (lessonId) {
      if (lessonId.length > 100) return NextResponse.json({ error: "invalid_query" }, { status: 400 });
      return NextResponse.json({ lesson: await learnerLesson(learner, enrollmentId, lessonId) }, { headers: NO_STORE });
    }
    return NextResponse.json({ outline: await learnerOutline(learner, enrollmentId) }, { headers: NO_STORE });
  } catch (err) {
    return learningErrorResponse(err, log);
  }
}

export async function learnerPost(req: NextRequest, learner: Learner, enrollmentId: string, log: string): Promise<NextResponse> {
  try {
    const body = await parseBody(req, LearnerActionSchema, 64_000);
    if (!body.ok) return body.res;
    const r = await runLearnerAction(learner, enrollmentId, body.data);
    return NextResponse.json({ ...r, outline: await learnerOutline(learner, enrollmentId) }, { headers: NO_STORE });
  } catch (err) {
    return learningErrorResponse(err, log);
  }
}

/** multipart: lesson_id, body (text, optional), file (optional). */
export async function learnerSubmit(req: NextRequest, learner: Learner, enrollmentId: string, log: string): Promise<NextResponse> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_ATTACHMENT_BYTES + 64 * 1024) return NextResponse.json({ error: "payload_too_large", detail: "File must be 20 MB or smaller" }, { status: 413 });
  let tooLarge = false;
  const form = await cappedRequest(req, MAX_ATTACHMENT_BYTES + 64 * 1024)
    .formData()
    .catch((err: unknown) => {
      tooLarge = isBodyTooLarge(err);
      return null;
    });
  if (tooLarge) return NextResponse.json({ error: "payload_too_large", detail: "File must be 20 MB or smaller" }, { status: 413 });
  if (!form) return NextResponse.json({ error: "invalid_body", detail: "multipart/form-data expected" }, { status: 400 });
  const lessonId = form.get("lesson_id");
  const text = form.get("body");
  const file = form.get("file");
  if (typeof lessonId !== "string" || !lessonId || lessonId.length > 100) return NextResponse.json({ error: "invalid_body", detail: "lesson_id is required" }, { status: 400 });
  const parsedText = SubmissionTextSchema.nullable().safeParse(typeof text === "string" ? text : null);
  if (!parsedText.success) return NextResponse.json({ error: "invalid_body", detail: "Text is too long" }, { status: 400 });
  try {
    await assertCanSubmit(learner, enrollmentId, lessonId);
    const id = randomUUID();
    let attachmentId: string | null = null;
    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_ATTACHMENT_BYTES) return NextResponse.json({ error: "payload_too_large", detail: "File must be 20 MB or smaller" }, { status: 413 });
      const a = await uploadAttachment(learner.dataId, { entityKind: "course_submission", entityId: id, fileName: file.name, declaredType: file.type || null, bytes: Buffer.from(await file.arrayBuffer()), visibility: "internal", uploadedBy: null });
      attachmentId = a.id;
    }
    const s = await submitAssignment(learner, enrollmentId, lessonId, { id, body_md: parsedText.data, attachmentId });
    return NextResponse.json({ submission: s, lesson: await learnerLesson(learner, enrollmentId, lessonId) }, { status: 201, headers: NO_STORE });
  } catch (err) {
    return learningErrorResponse(err, log);
  }
}

/** Stream (or redirect to) a file lesson's attachment after access + drip checks. */
export async function learnerFile(req: NextRequest, learner: Learner, enrollmentId: string, log: string): Promise<Response> {
  try {
    const lessonId = new URL(req.url).searchParams.get("lesson");
    if (!lessonId || lessonId.length > 100) return NextResponse.json({ error: "invalid_query" }, { status: 400 });
    const attachmentId = await learnerLessonFile(learner, enrollmentId, lessonId);
    const a = await getAttachment(learner.dataId, attachmentId);
    const opened = a ? await openAttachment(learner.dataId, attachmentId) : null;
    if (!a || !opened) throw new LearningError(404, "not_found", "File not found");
    if (opened.url) return NextResponse.redirect(opened.url, { status: 302, headers: { "Cache-Control": "private, no-store" } });
    const safe = a.file_name.replace(/[^A-Za-z0-9._-]/g, "_");
    return new Response(new Uint8Array(opened.bytes ?? Buffer.alloc(0)), {
      status: 200,
      headers: { "Content-Type": a.content_type, "Content-Disposition": `attachment; filename="${safe}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (err) {
    return learningErrorResponse(err, log);
  }
}

export async function learnerCertificate(learner: Learner, enrollmentId: string, log: string): Promise<Response> {
  try {
    const e = await learnerEnrollment(learner, enrollmentId);
    const cert = await getCertificateForEnrollment(learner.dataId, e.id);
    if (!cert) throw new LearningError(404, "not_found", "No certificate yet — complete the course first");
    const tz = await orgTimezone(learner.dataId).catch(() => "UTC");
    return certificatePdfResponse(await renderCertificatePdf(learner.dataId, cert, tz));
  } catch (err) {
    return learningErrorResponse(err, log);
  }
}
