import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { RecruitingError } from "@/lib/recruiting/errors";
import { keyify } from "@/lib/recruiting/types";
import { parseJsonArray, parseJsonObject } from "@/lib/recruiting/postings";
import { isActiveMember, isAdmin, memberNameMap, staffUserMap, type Viewer } from "./access";
import { CYCLE_STATUSES, DEFAULT_REVIEW_QUESTIONS, RATING_SCALES, REVIEW_KINDS, reviewAccess, type CycleDTO, type CycleStatus, type ReviewDTO, type ReviewKind, type ReviewQuestion } from "./types";
import { partialOf } from "@/lib/validation/partial";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Performance reviews: cycles (draft → active → closed) with self, manager
 * and peer forms on a rating scale. Visibility is enforced here (see
 * `reviewAccess`): participants + owners/admins only — never by role alone.
 */

interface CycleRow {
  id: string;
  name: string;
  period_start: string | null;
  period_end: string | null;
  status: string;
  rating_scale: number;
  questions: string;
  include_self: boolean;
  include_peer: boolean;
  due_on: string | null;
  launched_at: string | Date | null;
  closed_at: string | Date | null;
  created_at: string | Date;
}

const CYCLE_COLS = `id, name, period_start::text AS period_start, period_end::text AS period_end, status, rating_scale, questions, include_self, include_peer, due_on::text AS due_on, launched_at, closed_at, created_at`;
const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

function toCycle(r: CycleRow): CycleDTO {
  return {
    id: r.id,
    name: r.name,
    period_start: r.period_start?.slice(0, 10) ?? null,
    period_end: r.period_end?.slice(0, 10) ?? null,
    status: (CYCLE_STATUSES as readonly string[]).includes(r.status) ? (r.status as CycleStatus) : "draft",
    rating_scale: Number(r.rating_scale) || 5,
    questions: parseJsonArray<ReviewQuestion>(r.questions).filter((q) => q && typeof q.key === "string"),
    include_self: Boolean(r.include_self),
    include_peer: Boolean(r.include_peer),
    due_on: r.due_on?.slice(0, 10) ?? null,
    launched_at: iso(r.launched_at),
    closed_at: iso(r.closed_at),
    created_at: iso(r.created_at) as string,
  };
}

export const CycleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    period_start: CalendarDate.nullable().optional(),
    period_end: CalendarDate.nullable().optional(),
    rating_scale: z.number().int().refine((n) => (RATING_SCALES as readonly number[]).includes(n), "rating_scale must be 3, 4, 5 or 10").default(5),
    questions: z.array(z.object({ key: z.string().trim().max(40).optional(), label: z.string().trim().min(1).max(300) }).strict()).max(20).optional(),
    include_self: z.boolean().default(true),
    include_peer: z.boolean().default(false),
    due_on: CalendarDate.nullable().optional(),
  })
  .strict();
export type CycleInput = z.infer<typeof CycleInputSchema>;
export const CyclePatchSchema = partialOf(CycleInputSchema).strict();

function normalizeQuestions(qs: CycleInput["questions"]): ReviewQuestion[] {
  const src = qs?.length ? qs : DEFAULT_REVIEW_QUESTIONS;
  const seen = new Set<string>();
  const out: ReviewQuestion[] = [];
  for (const q of src) {
    const key = q.key && /^[a-z][a-z0-9_]{0,39}$/.test(q.key) ? q.key : keyify(q.label);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label: q.label });
  }
  return out;
}

export async function getCycle(dataId: string, id: string): Promise<CycleDTO | null> {
  const row = await queryOne<CycleRow>(`SELECT ${CYCLE_COLS} FROM review_cycles WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row ? toCycle(row) : null;
}

async function requireCycle(dataId: string, id: string): Promise<CycleDTO> {
  const c = await getCycle(dataId, id);
  if (!c) throw new RecruitingError(404, "Review cycle not found");
  return c;
}

export async function listCycles(dataId: string): Promise<CycleDTO[]> {
  const rows = await query<CycleRow>(`SELECT ${CYCLE_COLS} FROM review_cycles WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [dataId]);
  const list = rows.map(toCycle);
  if (list.length) {
    const counts = await query<{ cycle_id: string; total: string | number; submitted: string | number }>(
      `SELECT cycle_id, COUNT(*) AS total, SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END) AS submitted FROM performance_reviews WHERE user_id = $1 AND cycle_id = ANY($2) GROUP BY cycle_id`,
      [dataId, list.map((c) => c.id)]
    );
    for (const c of list) {
      const n = counts.find((x) => x.cycle_id === c.id);
      c.counts = { total: Number(n?.total ?? 0), submitted: Number(n?.submitted ?? 0) };
    }
  }
  return list;
}

export async function createCycle(dataId: string, input: CycleInput, actorId: string | null): Promise<CycleDTO> {
  const id = randomUUID();
  await query(
    `INSERT INTO review_cycles (id, user_id, name, period_start, period_end, status, rating_scale, questions, include_self, include_peer, due_on, created_by)
     VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7, $8, $9, $10, $11)`,
    [id, dataId, input.name, input.period_start ?? null, input.period_end ?? null, input.rating_scale, JSON.stringify(normalizeQuestions(input.questions)), input.include_self, input.include_peer, input.due_on ?? null, actorId]
  );
  void recordAudit({ dataId, userId: actorId }, { action: "review_cycle.created", entity: "review_cycle", entityId: id, after: { name: input.name } });
  return requireCycle(dataId, id);
}

export async function updateCycle(dataId: string, id: string, patch: z.infer<typeof CyclePatchSchema>): Promise<CycleDTO> {
  const c = await requireCycle(dataId, id);
  if (c.status !== "draft" && (patch.questions || patch.rating_scale !== undefined)) throw new RecruitingError(409, "Questions and the rating scale are fixed once a cycle is launched");
  const next = { ...c, ...patch, questions: patch.questions ? normalizeQuestions(patch.questions) : c.questions };
  await query(
    `UPDATE review_cycles SET name = $3, period_start = $4, period_end = $5, rating_scale = $6, questions = $7, include_self = $8, include_peer = $9, due_on = $10, updated_at = NOW() WHERE user_id = $1 AND id = $2`,
    [dataId, id, next.name, next.period_start ?? null, next.period_end ?? null, next.rating_scale, JSON.stringify(next.questions), next.include_self, next.include_peer, next.due_on ?? null]
  );
  return requireCycle(dataId, id);
}

async function insertReview(dataId: string, cycleId: string, subjectStaffId: string, subjectUserId: string | null, reviewerUserId: string, kind: ReviewKind): Promise<boolean> {
  try {
    await query(
      `INSERT INTO performance_reviews (id, user_id, cycle_id, subject_staff_id, subject_user_id, reviewer_user_id, kind, status) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')`,
      [randomUUID(), dataId, cycleId, subjectStaffId, subjectUserId, reviewerUserId, kind]
    );
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return false;
    throw err;
  }
}

/**
 * Launch: create the review forms. Self reviews need a linked login; manager
 * reviews go to the manager's login, or to the person launching when the
 * manager has none. Re-launching only adds missing forms.
 */
export async function launchCycle(dataId: string, cycleId: string, opts: { staff_ids?: string[] }, actorId: string): Promise<{ cycle: CycleDTO; created: number }> {
  const c = await requireCycle(dataId, cycleId);
  if (c.status === "closed") throw new RecruitingError(409, "This cycle is closed");
  const staff = await query<{ id: string; display_name: string; manager_id: string | null }>(`SELECT id, display_name, manager_id FROM staff_profiles WHERE user_id = $1 AND active = TRUE ORDER BY display_name ASC LIMIT 2000`, [dataId]);
  const targets = opts.staff_ids?.length ? staff.filter((s) => opts.staff_ids?.includes(s.id)) : staff;
  if (!targets.length) throw new RecruitingError(400, "No active staff to review");
  const users = await staffUserMap(dataId);
  let created = 0;
  const notify = new Set<string>();
  for (const s of targets) {
    const subjectUser = users.get(s.id) ?? null;
    if (c.include_self && subjectUser && (await insertReview(dataId, cycleId, s.id, subjectUser, subjectUser, "self"))) {
      created++;
      notify.add(subjectUser);
    }
    const managerUser = (s.manager_id ? users.get(s.manager_id) : null) ?? actorId;
    if (managerUser !== subjectUser && (await insertReview(dataId, cycleId, s.id, subjectUser, managerUser, "manager"))) {
      created++;
      notify.add(managerUser);
    }
  }
  await query(`UPDATE review_cycles SET status = 'active', launched_at = COALESCE(launched_at, NOW()), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, cycleId]);
  for (const u of notify) {
    await enqueueNotification(dataId, { channel: "in_app", recipient: u, subject: `Reviews open: ${c.name}`, body: `You have review forms to complete${c.due_on ? ` by ${c.due_on}` : ""}.`, data: { kind: "review_cycle", cycle_id: cycleId, href: "/people?tab=reviews" } }).catch(() => undefined);
  }
  void recordAudit({ dataId, userId: actorId }, { action: "review_cycle.launched", entity: "review_cycle", entityId: cycleId, after: { forms: created } });
  return { cycle: await requireCycle(dataId, cycleId), created };
}

export async function addPeerReviewer(dataId: string, cycleId: string, subjectStaffId: string, reviewerUserId: string): Promise<boolean> {
  const c = await requireCycle(dataId, cycleId);
  if (c.status === "closed") throw new RecruitingError(409, "This cycle is closed");
  if (!c.include_peer) throw new RecruitingError(400, "Peer reviews are not enabled for this cycle");
  if (!(await isActiveMember(dataId, reviewerUserId))) throw new RecruitingError(404, "Reviewer is not a member of this workspace");
  const subject = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, subjectStaffId]);
  if (!subject) throw new RecruitingError(404, "Staff profile not found");
  const subjectUser = (await staffUserMap(dataId)).get(subjectStaffId) ?? null;
  if (subjectUser === reviewerUserId) throw new RecruitingError(400, "A person cannot peer-review themselves");
  return insertReview(dataId, cycleId, subjectStaffId, subjectUser, reviewerUserId, "peer");
}

export async function closeCycle(dataId: string, cycleId: string, actorId: string | null): Promise<CycleDTO> {
  await requireCycle(dataId, cycleId);
  await query(`UPDATE review_cycles SET status = 'closed', closed_at = COALESCE(closed_at, NOW()), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, cycleId]);
  void recordAudit({ dataId, userId: actorId }, { action: "review_cycle.closed", entity: "review_cycle", entityId: cycleId });
  return requireCycle(dataId, cycleId);
}

/* ---------- reviews (visibility-filtered) ---------- */

interface ReviewRow {
  id: string;
  cycle_id: string;
  subject_staff_id: string;
  subject_name: string | null;
  subject_user_id: string | null;
  reviewer_user_id: string;
  kind: string;
  status: string;
  answers: string;
  rating: number | null;
  submitted_at: string | Date | null;
  cycle_status: string;
}

const REVIEW_COLS = `r.id, r.cycle_id, r.subject_staff_id, s.display_name AS subject_name, r.subject_user_id, r.reviewer_user_id, r.kind, r.status, r.answers, r.rating, r.submitted_at, c.status AS cycle_status`;
const REVIEW_FROM = `performance_reviews r JOIN review_cycles c ON c.id = r.cycle_id AND c.user_id = r.user_id LEFT JOIN staff_profiles s ON s.id = r.subject_staff_id AND s.user_id = r.user_id`;

function filterForViewer(rows: ReviewRow[], viewer: Viewer, names: Map<string, string>): ReviewDTO[] {
  const admin = isAdmin(viewer);
  const managesByCycle = new Map<string, Set<string>>();
  for (const r of rows) {
    if (r.kind === "manager" && r.reviewer_user_id === viewer.userId) {
      const set = managesByCycle.get(r.cycle_id) ?? new Set<string>();
      set.add(r.subject_staff_id);
      managesByCycle.set(r.cycle_id, set);
    }
  }
  const out: ReviewDTO[] = [];
  for (const r of rows) {
    const kind = (REVIEW_KINDS as readonly string[]).includes(r.kind) ? (r.kind as ReviewKind) : "manager";
    const status = r.status === "submitted" ? "submitted" : "pending";
    const access = reviewAccess(
      { kind, status, subject_staff_id: r.subject_staff_id, subject_user_id: r.subject_user_id, reviewer_user_id: r.reviewer_user_id },
      { viewerUserId: viewer.userId, viewerIsAdmin: admin, cycleStatus: (CYCLE_STATUSES as readonly string[]).includes(r.cycle_status) ? (r.cycle_status as CycleStatus) : "draft", managesSubjects: managesByCycle.get(r.cycle_id) ?? new Set() }
    );
    if (access === "none") continue;
    const answers = Object.fromEntries(Object.entries(parseJsonObject(r.answers)).filter((e): e is [string, string] => typeof e[1] === "string"));
    out.push({
      id: r.id,
      cycle_id: r.cycle_id,
      subject_staff_id: r.subject_staff_id,
      subject_name: r.subject_name,
      subject_user_id: r.subject_user_id,
      reviewer_user_id: access === "anonymous" ? null : r.reviewer_user_id,
      reviewer_name: access === "anonymous" ? null : names.get(r.reviewer_user_id) ?? null,
      kind,
      status,
      answers,
      rating: r.rating === null ? null : Number(r.rating),
      submitted_at: iso(r.submitted_at),
    });
  }
  return out;
}

/**
 * Reviews this viewer may read. Non-admins only ever load rows they take
 * part in (reviewer, subject, or manager-reviewer of the subject) before the
 * pure rule filters further.
 */
export async function listReviewsForViewer(dataId: string, viewer: Viewer, opts: { cycle_id?: string | null } = {}): Promise<ReviewDTO[]> {
  const params: unknown[] = [dataId];
  const where = ["r.user_id = $1"];
  if (opts.cycle_id) {
    params.push(opts.cycle_id);
    where.push(`r.cycle_id = $${params.length}`);
  }
  if (!isAdmin(viewer)) {
    params.push(viewer.userId);
    const u = `$${params.length}`;
    where.push(`(r.reviewer_user_id = ${u} OR r.subject_user_id = ${u} OR r.subject_staff_id IN (SELECT m.subject_staff_id FROM performance_reviews m WHERE m.user_id = r.user_id AND m.cycle_id = r.cycle_id AND m.kind = 'manager' AND m.reviewer_user_id = ${u}))`);
  }
  const [rows, names] = await Promise.all([query<ReviewRow>(`SELECT ${REVIEW_COLS} FROM ${REVIEW_FROM} WHERE ${where.join(" AND ")} ORDER BY s.display_name ASC, r.kind ASC LIMIT 2000`, params), memberNameMap(dataId)]);
  // The manager-of-subject rule needs the viewer's own manager rows even when filtering by subject.
  return filterForViewer(rows, viewer, names);
}

export async function getReviewForViewer(dataId: string, id: string, viewer: Viewer): Promise<ReviewDTO> {
  const row = await queryOne<ReviewRow>(`SELECT ${REVIEW_COLS} FROM ${REVIEW_FROM} WHERE r.user_id = $1 AND r.id = $2`, [dataId, id]);
  if (!row) throw new RecruitingError(404, "Review not found");
  const managerRows = await query<ReviewRow>(`SELECT ${REVIEW_COLS} FROM ${REVIEW_FROM} WHERE r.user_id = $1 AND r.cycle_id = $2 AND r.kind = 'manager' AND r.reviewer_user_id = $3`, [dataId, row.cycle_id, viewer.userId]);
  const visible = filterForViewer([row, ...managerRows.filter((m) => m.id !== row.id)], viewer, await memberNameMap(dataId)).find((r) => r.id === id);
  // Not visible ⇒ 404, never 403: existence of someone else's review is itself private.
  if (!visible) throw new RecruitingError(404, "Review not found");
  return visible;
}

export const ReviewSubmitSchema = z
  .object({
    answers: z.record(z.string().max(40), z.string().max(5000)).default({}),
    rating: z.number().int().min(1).max(10).nullable().optional(),
    submit: z.boolean().default(false),
  })
  .strict();
export type ReviewSubmit = z.infer<typeof ReviewSubmitSchema>;

/** Only the assigned reviewer writes a review; submitted reviews are immutable. */
export async function saveReview(dataId: string, id: string, viewer: Viewer, input: ReviewSubmit): Promise<ReviewDTO> {
  const row = await queryOne<{ reviewer_user_id: string; status: string; cycle_id: string; subject_staff_id: string; kind: string }>(
    `SELECT reviewer_user_id, status, cycle_id, subject_staff_id, kind FROM performance_reviews WHERE user_id = $1 AND id = $2`,
    [dataId, id]
  );
  if (!row || row.reviewer_user_id !== viewer.userId) throw new RecruitingError(404, "Review not found");
  if (row.status === "submitted") throw new RecruitingError(409, "This review was already submitted");
  const cycle = await requireCycle(dataId, row.cycle_id);
  if (cycle.status !== "active") throw new RecruitingError(409, `The review cycle is ${cycle.status}`);
  if (input.rating != null && input.rating > cycle.rating_scale) throw new RecruitingError(400, `Rating must be between 1 and ${cycle.rating_scale}`);
  const keys = new Set(cycle.questions.map((q) => q.key));
  const answers = Object.fromEntries(Object.entries(input.answers).filter(([k]) => keys.has(k)));
  if (input.submit && input.rating == null) throw new RecruitingError(400, "Give an overall rating before submitting");
  const updated = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE performance_reviews SET answers = $3, rating = $4, status = $5, submitted_at = CASE WHEN $5 = 'submitted' THEN NOW() ELSE NULL END, updated_at = NOW()
        WHERE user_id = $1 AND id = $2 AND status = 'pending' RETURNING id`,
      [dataId, id, JSON.stringify(answers), input.rating ?? null, input.submit ? "submitted" : "pending"]
    )
  );
  if (!updated.length) throw new RecruitingError(409, "This review was already submitted");
  if (input.submit) {
    void emitEvent(dataId, { type: "review.submitted", entity: "performance_review", entityId: id, data: { cycle_id: row.cycle_id, subject_staff_id: row.subject_staff_id, kind: row.kind } });
  }
  return getReviewForViewer(dataId, id, viewer);
}
