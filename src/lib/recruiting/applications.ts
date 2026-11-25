import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { uploadAttachment, deleteAttachment } from "@/lib/attachments/store";
import { resolveAttachmentType, validateAttachmentMeta } from "@/lib/attachments/types";
import { verifyDeclaredType } from "@/lib/attachments/sniff";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { currentConsent, recordConsent } from "@/lib/privacy/consent";
import { RecruitingError } from "./errors";
import { cleanLinks, touchCandidate, upsertCandidate } from "./candidates";
import { sendCandidateEmail } from "./emails";
import { parseJsonObject, requirePosting } from "./postings";
import {
  APPLICATION_STATUSES,
  checkTransition,
  REJECTED_STAGE,
  REJECTION_REASONS,
  validateAnswers,
  type AiSummary,
  type AnswerValue,
  type CandidateDTO,
  type SubmittedDetails,
  type ApplicationDTO,
  type ApplicationStatus,
  type PostingDTO,
  type RejectionReason,
  type TimelineEntry,
} from "./types";

/** Applications: public apply (dedupe, CV, consent), staff add, pipeline moves, rejection, timeline. */

interface AppRow {
  id: string;
  posting_id: string;
  posting_title: string | null;
  candidate_id: string;
  candidate_name: string;
  candidate_email: string;
  stage: string;
  status: string;
  rejection_reason: string | null;
  rejection_note: string | null;
  answers: string;
  cover_letter: string | null;
  submitted_details: string | null;
  cv_attachment_id: string | null;
  has_cv_text: boolean;
  source: string;
  ai_summary: string | null;
  ai_summary_at: string | Date | null;
  stage_changed_at: string | Date;
  created_at: string | Date;
  updated_at: string | Date;
}

const COLS = `a.id, a.posting_id, p.title AS posting_title, a.candidate_id, c.full_name AS candidate_name, c.email AS candidate_email, a.stage, a.status,
  a.rejection_reason, a.rejection_note, a.answers, a.cover_letter, a.submitted_details, a.cv_attachment_id, (a.cv_text IS NOT NULL AND a.cv_text <> '') AS has_cv_text, a.source,
  a.ai_summary, a.ai_summary_at, a.stage_changed_at, a.created_at, a.updated_at`;
const FROM = `job_applications a JOIN candidates c ON c.id = a.candidate_id AND c.user_id = a.user_id LEFT JOIN job_postings p ON p.id = a.posting_id AND p.user_id = a.user_id`;
const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

function parseSummary(text: string | null): AiSummary | null {
  if (!text) return null;
  const o = parseJsonObject(text);
  if (typeof o.summary !== "string") return null;
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return { summary: o.summary, strengths: arr(o.strengths), concerns: arr(o.concerns), fit_notes: typeof o.fit_notes === "string" ? o.fit_notes : "", unknowns: arr(o.unknowns), draft: true, insufficient: o.insufficient === true };
}

function parseSubmitted(text: string | null): SubmittedDetails | null {
  if (!text) return null;
  const o = parseJsonObject(text);
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  if (!str(o.full_name)) return null;
  return { full_name: str(o.full_name) as string, phone: str(o.phone), location: str(o.location), links: Array.isArray(o.links) ? o.links.filter((x): x is string => typeof x === "string") : [] };
}

/** What a public applicant typed, when it differs from the candidate already on file (else null). */
function differingDetails(c: CandidateDTO, f: Pick<ApplyInput, "full_name" | "phone" | "location" | "links">): SubmittedDetails | null {
  const d: SubmittedDetails = { full_name: f.full_name.trim(), phone: f.phone?.trim() || null, location: f.location?.trim() || null, links: cleanLinks(f.links) };
  const same = d.full_name === c.full_name && (!d.phone || d.phone === c.phone) && (!d.location || d.location === c.location) && d.links.every((l) => c.links.includes(l));
  return same ? null : d;
}

export function toApplicationDTO(r: AppRow): ApplicationDTO {
  const answers = parseJsonObject(r.answers);
  return {
    id: r.id,
    posting_id: r.posting_id,
    posting_title: r.posting_title,
    candidate_id: r.candidate_id,
    candidate_name: r.candidate_name,
    candidate_email: r.candidate_email,
    stage: r.stage,
    status: (APPLICATION_STATUSES as readonly string[]).includes(r.status) ? (r.status as ApplicationStatus) : "active",
    rejection_reason: (REJECTION_REASONS as readonly string[]).includes(String(r.rejection_reason)) ? (r.rejection_reason as RejectionReason) : null,
    rejection_note: r.rejection_note,
    answers: Object.fromEntries(Object.entries(answers).filter((e): e is [string, AnswerValue] => ["string", "number", "boolean"].includes(typeof e[1]))),
    cover_letter: r.cover_letter,
    submitted_details: parseSubmitted(r.submitted_details),
    cv_attachment_id: r.cv_attachment_id,
    has_cv_text: Boolean(r.has_cv_text),
    source: r.source,
    ai_summary: parseSummary(r.ai_summary),
    ai_summary_at: iso(r.ai_summary_at),
    stage_changed_at: iso(r.stage_changed_at) as string,
    created_at: iso(r.created_at) as string,
    updated_at: iso(r.updated_at) as string,
  };
}

export async function getApplication(dataId: string, id: string): Promise<ApplicationDTO | null> {
  const row = await queryOne<AppRow>(`SELECT ${COLS} FROM ${FROM} WHERE a.user_id = $1 AND a.id = $2`, [dataId, id]);
  return row ? toApplicationDTO(row) : null;
}

export async function requireApplication(dataId: string, id: string): Promise<ApplicationDTO> {
  const a = await getApplication(dataId, id);
  if (!a) throw new RecruitingError(404, "Application not found");
  return a;
}

export interface ListApplicationsOptions {
  posting_id?: string | null;
  candidate_id?: string | null;
  stage?: string | null;
  status?: ApplicationStatus | null;
  limit?: number;
  /** Keyset cursor (created_at desc, id desc) of the last row returned. */
  cursor?: Cursor | null;
}

export async function listApplications(dataId: string, opts: ListApplicationsOptions = {}): Promise<ApplicationDTO[]> {
  const params: unknown[] = [dataId];
  const where = ["a.user_id = $1"];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace("?", `$${params.length}`));
  };
  if (opts.posting_id) add("a.posting_id = ?", opts.posting_id);
  if (opts.candidate_id) add("a.candidate_id = ?", opts.candidate_id);
  if (opts.stage) add("a.stage = ?", opts.stage);
  if (opts.status) add("a.status = ?", opts.status);
  const keyset = keysetClause(opts.cursor ?? null, params, { alias: "a." });
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 501));
  const rows = await query<AppRow>(`SELECT ${COLS} FROM ${FROM} WHERE ${where.join(" AND ")}${keyset} ORDER BY ${keysetOrder("a.")} LIMIT $${params.length}`, params);
  return rows.map(toApplicationDTO);
}

/* ---------- timeline ---------- */

export async function logTimeline(dataId: string, applicationId: string, kind: string, actorId: string | null, data: Record<string, unknown> = {}): Promise<void> {
  await query(`INSERT INTO application_events (id, user_id, application_id, kind, actor_id, data) VALUES ($1, $2, $3, $4, $5, $6)`, [randomUUID(), dataId, applicationId, kind, actorId, JSON.stringify(data)]).catch((err) =>
    console.error("[recruiting] timeline write failed", err)
  );
}

/** `blind`: hide scorecard recommendations (blind feedback) from readers who cannot see every scorecard. */
export async function listTimeline(dataId: string, applicationId: string, opts: { blind?: boolean } = {}): Promise<TimelineEntry[]> {
  const rows = await query<{ id: string; kind: string; actor_id: string | null; data: string; created_at: string | Date }>(
    `SELECT id, kind, actor_id, data, created_at FROM application_events WHERE user_id = $1 AND application_id = $2 ORDER BY created_at DESC, id DESC LIMIT 300`,
    [dataId, applicationId]
  );
  return rows.map((r) => {
    const data = parseJsonObject(r.data);
    if (opts.blind && r.kind === "scorecard") delete data.recommendation;
    return { id: r.id, kind: r.kind, actor_id: r.actor_id, data, created_at: new Date(r.created_at).toISOString() };
  });
}

/* ---------- CV text ---------- */

export const MAX_CV_TEXT = 20_000;

/** Best-effort plain text from a CV (PDF or TXT). Never throws; DOC/DOCX/images yield null. */
export async function extractCvText(bytes: Buffer, contentType: string): Promise<string | null> {
  try {
    if (contentType === "text/plain") return bytes.toString("utf8").slice(0, MAX_CV_TEXT) || null;
    if (contentType === "application/pdf") {
      const { pdfText } = await import("@/lib/pdf-text");
      const text = (await pdfText(bytes, { maxPages: 30, maxChars: MAX_CV_TEXT * 4, timeoutMs: 8_000 })).replace(/\s+\n/g, "\n").trim();
      return text ? text.slice(0, MAX_CV_TEXT) : null;
    }
  } catch (err) {
    console.warn("[recruiting] CV text extraction failed:", err instanceof Error ? err.message : err);
  }
  return null;
}

/* ---------- apply ---------- */

export const ApplyFieldsSchema = z
  .object({
    full_name: z.string().trim().min(1).max(160),
    email: z.string().trim().email().max(320),
    phone: z.string().trim().max(40).nullable().optional(),
    location: z.string().trim().max(120).nullable().optional(),
    links: z.array(z.string().trim().max(500)).max(5).default([]),
    cover_letter: z.string().trim().max(10_000).nullable().optional(),
    answers: z.record(z.string().max(40), z.union([z.string().max(5000), z.number(), z.boolean(), z.null()])).default({}),
    consent: z.literal(true, { errorMap: () => ({ message: "Consent to processing your application is required" }) }),
  })
  .strict();
export type ApplyFields = z.infer<typeof ApplyFieldsSchema>;
/** Lib input: careers applicants always consent; staff-added candidates are recorded without a consent row. */
export type ApplyInput = Omit<ApplyFields, "consent"> & { consent: boolean };

export const StaffAddSchema = ApplyFieldsSchema.omit({ consent: true })
  .extend({ posting_id: z.string().trim().min(1).max(100), source: z.enum(["manual", "referral"]).default("manual"), notify: z.boolean().default(false) })
  .strict();

export interface CvUpload {
  fileName: string;
  declaredType: string | null;
  bytes: Buffer;
}

export interface ApplyContext {
  source: "careers" | "manual" | "referral" | "api";
  ip?: string | null;
  userAgent?: string | null;
  actorId?: string | null;
  /** Staff-added candidates may skip the confirmation email. */
  notify?: boolean;
}

export const CONSENT_TEXT_VERSION = "careers-apply-v1";

/**
 * Apply to a posting. Candidate deduped by email; a second application to the
 * same posting is a 409. The CV goes through the attachments lib (size cap,
 * allowed types, magic-byte sniffing) before the application row exists, so a
 * rejected file never leaves a half-created application behind.
 */
export async function applyToPosting(dataId: string, posting: PostingDTO, fields: ApplyInput, cv: CvUpload | null, ctx: ApplyContext): Promise<ApplicationDTO> {
  if (posting.status !== "open" && ctx.source === "careers") throw new RecruitingError(404, "This job is not accepting applications");
  const checked = validateAnswers(posting.form_fields, fields.answers);
  // Staff-added candidates may skip the posting's required questions; applicants may not.
  if (!checked.ok && ctx.source === "careers") throw new RecruitingError(400, "Please complete the required fields", { fieldErrors: checked.errors });
  if (cv) {
    const bad = validateAttachmentMeta({ name: cv.fileName, size: cv.bytes.length, type: cv.declaredType });
    if (bad) throw new RecruitingError(cv.bytes.length > 20 * 1024 * 1024 ? 413 : 415, bad);
    // Sniff before any row is written so a disguised file never leaves a candidate behind (the upload re-checks).
    const resolved = resolveAttachmentType(cv.declaredType, cv.fileName);
    const mismatch = resolved && !resolved.mime.startsWith("image/") ? verifyDeclaredType(resolved.mime, cv.bytes) : null;
    if (mismatch) throw new RecruitingError(415, mismatch);
  }

  const unverified = ctx.source === "careers" || ctx.source === "api";
  const { candidate, created } = await upsertCandidate(dataId, {
    full_name: fields.full_name,
    email: fields.email,
    phone: fields.phone ?? null,
    location: fields.location ?? null,
    links: cleanLinks(fields.links),
    source: ctx.source === "careers" ? "careers" : ctx.source,
    consent: fields.consent,
  }, { keepExisting: unverified });
  // The stored candidate is never changed by the form; what was typed stays on this application for staff to compare.
  const submitted = unverified && !created ? differingDetails(candidate, fields) : null;
  const dup = await queryOne<{ id: string }>(`SELECT id FROM job_applications WHERE user_id = $1 AND posting_id = $2 AND candidate_id = $3`, [dataId, posting.id, candidate.id]);
  if (dup) throw new RecruitingError(409, "You have already applied for this job", { application_id: ctx.source === "careers" ? undefined : dup.id });

  let cvId: string | null = null;
  let cvText: string | null = null;
  if (cv) {
    const att = await uploadAttachment(dataId, { entityKind: "candidate", entityId: candidate.id, fileName: cv.fileName, declaredType: cv.declaredType, bytes: cv.bytes, visibility: "internal", uploadedBy: ctx.actorId ?? null });
    cvId = att.id;
    cvText = await extractCvText(cv.bytes, att.content_type);
  }

  const id = randomUUID();
  try {
    await query(
      `INSERT INTO job_applications (id, user_id, posting_id, candidate_id, stage, status, answers, cover_letter, cv_attachment_id, cv_text, source, submitted_details)
       VALUES ($1, $2, $3, $4, 'applied', 'active', $5, $6, $7, $8, $9, $10)`,
      [id, dataId, posting.id, candidate.id, JSON.stringify(checked.answers), fields.cover_letter ?? null, cvId, cvText, ctx.source, submitted ? JSON.stringify(submitted) : null]
    );
  } catch (err) {
    if (cvId) await deleteAttachment(dataId, cvId, null).catch(() => undefined);
    if ((err as { code?: string }).code === "23505") throw new RecruitingError(409, "You have already applied for this job");
    throw err;
  }

  // An unverified form never flips an existing candidate's choice back to granted.
  const withdrawn = unverified && !created && (await currentConsent(dataId, { kind: "candidate", id: candidate.id }).catch(() => null))?.recruiting?.status === "withdrawn";
  if (fields.consent && !withdrawn) {
    await recordConsent(dataId, { kind: "candidate", id: candidate.id }, "recruiting", "granted", ctx.source === "careers" ? "form" : "manual", {
      ip: ctx.ip ?? null,
      ua: ctx.userAgent ?? null,
      text_version: CONSENT_TEXT_VERSION,
    }).catch((err) => console.error("[recruiting] consent write failed", err));
  }
  await logTimeline(dataId, id, "applied", ctx.actorId ?? null, { source: ctx.source, posting_id: posting.id, cv: Boolean(cvId) });
  void emitEvent(dataId, { type: "application.received", entity: "job_application", entityId: id, data: { posting_id: posting.id, posting_title: posting.title, candidate_id: candidate.id, source: ctx.source } });
  if (ctx.notify !== false) await sendCandidateEmail(dataId, "application_received", { email: candidate.email, name: candidate.full_name }, { job: posting.title, applicationId: id });
  return requireApplication(dataId, id);
}

/* ---------- pipeline ---------- */

export const MoveStageSchema = z
  .object({
    stage: z.string().trim().min(1).max(40),
    reason: z.enum(REJECTION_REASONS).nullable().optional(),
    note: z.string().trim().max(2000).nullable().optional(),
    /** Rejections only: queue the polite rejection email. */
    notify: z.boolean().default(false),
  })
  .strict();
export type MoveStageInput = z.infer<typeof MoveStageSchema>;

/**
 * Move an application through its posting's pipeline. The write is a
 * conditional UPDATE on the stage/status we validated against, so two
 * concurrent moves cannot both apply (the loser gets 409).
 */
export async function moveStage(dataId: string, id: string, input: MoveStageInput, actorId: string | null): Promise<ApplicationDTO> {
  const app = await requireApplication(dataId, id);
  const posting = await requirePosting(dataId, app.posting_id);
  const check = checkTransition(posting.stages, app, input.stage, { reason: input.reason ?? null });
  if (!check.ok) throw new RecruitingError(400, check.reason);
  const rejecting = input.stage === REJECTED_STAGE;
  const nextStatus: ApplicationStatus = rejecting ? "rejected" : "active";
  const updated = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE job_applications SET stage = $5, status = $6, rejection_reason = $7, rejection_note = $8, stage_changed_at = NOW(), updated_at = NOW()
        WHERE user_id = $1 AND id = $2 AND stage = $3 AND status = $4 RETURNING id`,
      [dataId, id, app.stage, app.status, input.stage, nextStatus, rejecting ? input.reason ?? null : null, rejecting ? input.note ?? null : null]
    )
  );
  if (updated.length === 0) throw new RecruitingError(409, "The application changed while you were moving it — reload and try again");
  await logTimeline(dataId, id, rejecting ? "rejected" : "stage", actorId, { from: app.stage, to: input.stage, reason: rejecting ? input.reason : undefined, reopened: check.reopen || undefined });
  await touchCandidate(dataId, app.candidate_id);
  void recordAudit({ dataId, userId: actorId }, { action: "job_application.stage_changed", entity: "job_application", entityId: id, before: { stage: app.stage, status: app.status }, after: { stage: input.stage, status: nextStatus } });
  void emitEvent(dataId, { type: "application.stage_changed", entity: "job_application", entityId: id, data: { posting_id: app.posting_id, candidate_id: app.candidate_id, from: app.stage, to: input.stage, status: nextStatus, reason: rejecting ? input.reason : null } });
  if (rejecting && input.notify) {
    const outbox = await sendCandidateEmail(dataId, "rejection", { email: app.candidate_email, name: app.candidate_name }, { job: posting.title, applicationId: id });
    if (outbox) await logTimeline(dataId, id, "email", actorId, { template: "rejection" });
  }
  return requireApplication(dataId, id);
}

export async function addNote(dataId: string, id: string, text: string, actorId: string | null): Promise<void> {
  await requireApplication(dataId, id);
  await logTimeline(dataId, id, "note", actorId, { text: text.slice(0, 4000) });
}

/** Stage counts for a posting (kanban headers). */
export async function stageCounts(dataId: string, postingId: string): Promise<Record<string, number>> {
  const rows = await query<{ stage: string; n: string | number }>(`SELECT stage, COUNT(*) AS n FROM job_applications WHERE user_id = $1 AND posting_id = $2 GROUP BY stage`, [dataId, postingId]);
  return Object.fromEntries(rows.map((r) => [r.stage, Number(r.n)]));
}

/** Raw CV text for the AI summary (untrusted — callers must wrap it). */
export async function cvTextFor(dataId: string, id: string): Promise<string | null> {
  const row = await queryOne<{ cv_text: string | null }>(`SELECT cv_text FROM job_applications WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row?.cv_text ?? null;
}
