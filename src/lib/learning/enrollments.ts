import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { emitEvent } from "@/lib/events/bus";
import { ACCESS_STATUSES } from "@/lib/memberships/pure";
import { LearningError, notFound } from "./errors";
import { getCourse, mustGetCourse, type CourseDTO } from "./courses";
import { notifyEnrolled } from "./notify";
import { ENROLLMENT_SOURCES, ENROLLMENT_STATUSES, pick, type EnrollmentSource, type EnrollmentStatus } from "./pure";

/** Enrolments: one row per (course, learner). Learners are CRM contacts (customers) or staff profiles (internal training). */

export interface EnrollmentRow {
  id: string;
  user_id: string;
  course_id: string;
  contact_id: string | null;
  staff_id: string | null;
  learner_key: string;
  source: string;
  source_ref: string | null;
  cohort_id: string | null;
  status: string;
  progress_pct: number;
  enrolled_at: string | Date;
  started_at: string | Date | null;
  completed_at: string | Date | null;
  last_activity_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export const ENROLLMENT_COLS =
  "id, user_id, course_id, contact_id, staff_id, learner_key, source, source_ref, cohort_id, status, progress_pct, enrolled_at, started_at, completed_at, last_activity_at, created_at, updated_at";

export interface EnrollmentDTO {
  id: string;
  course_id: string;
  course_title: string | null;
  contact_id: string | null;
  staff_id: string | null;
  learner_name: string | null;
  learner_email: string | null;
  source: EnrollmentSource;
  source_ref: string | null;
  cohort_id: string | null;
  status: EnrollmentStatus;
  progress_pct: number;
  enrolled_at: string;
  started_at: string | null;
  completed_at: string | null;
  last_activity_at: string | null;
  created_at: string;
  certificate: { id: string; number: string; verification_code: string; issued_at: string; revoked: boolean } | null;
}

type JoinedRow = EnrollmentRow & {
  course_title: string | null;
  contact_name: string | null;
  contact_email: string | null;
  staff_name: string | null;
  staff_email: string | null;
  cert_id: string | null;
  cert_number: string | null;
  cert_code: string | null;
  cert_issued_at: string | Date | null;
  cert_revoked_at: string | Date | null;
};

const iso = (v: string | Date | null): string | null => (v === null || v === undefined ? null : new Date(v).toISOString());

const JOINED = `SELECT ${ENROLLMENT_COLS.split(", ").map((c) => `e.${c}`).join(", ")}, co.title AS course_title,
    ct.full_name AS contact_name, ct.email AS contact_email, sp.display_name AS staff_name, sp.email AS staff_email,
    cc.id AS cert_id, cc.number AS cert_number, cc.verification_code AS cert_code, cc.issued_at AS cert_issued_at, cc.revoked_at AS cert_revoked_at
  FROM course_enrollments e
  LEFT JOIN courses co ON co.id = e.course_id AND co.user_id = e.user_id
  LEFT JOIN crm_contacts ct ON ct.id = e.contact_id AND ct.user_id = e.user_id
  LEFT JOIN staff_profiles sp ON sp.id = e.staff_id AND sp.user_id = e.user_id
  LEFT JOIN course_certificates cc ON cc.enrollment_id = e.id AND cc.user_id = e.user_id`;

export function toEnrollmentDTO(r: JoinedRow): EnrollmentDTO {
  return {
    id: r.id,
    course_id: r.course_id,
    course_title: r.course_title,
    contact_id: r.contact_id,
    staff_id: r.staff_id,
    learner_name: r.contact_name ?? r.staff_name ?? null,
    learner_email: r.contact_email ?? r.staff_email ?? null,
    source: pick(ENROLLMENT_SOURCES, r.source, "manual"),
    source_ref: r.source_ref,
    cohort_id: r.cohort_id,
    status: pick(ENROLLMENT_STATUSES, r.status, "active"),
    progress_pct: Number(r.progress_pct) || 0,
    enrolled_at: new Date(r.enrolled_at).toISOString(),
    started_at: iso(r.started_at),
    completed_at: iso(r.completed_at),
    last_activity_at: iso(r.last_activity_at),
    created_at: new Date(r.created_at).toISOString(),
    certificate: r.cert_id && r.cert_number && r.cert_code ? { id: r.cert_id, number: r.cert_number, verification_code: r.cert_code, issued_at: new Date(r.cert_issued_at ?? r.created_at).toISOString(), revoked: Boolean(r.cert_revoked_at) } : null,
  };
}

export async function getEnrollmentRow(dataId: string, id: string): Promise<EnrollmentRow | null> {
  return queryOne<EnrollmentRow>(`SELECT ${ENROLLMENT_COLS} FROM course_enrollments WHERE user_id = $1 AND id = $2`, [dataId, id]);
}

export async function getEnrollment(dataId: string, id: string): Promise<EnrollmentDTO | null> {
  const r = await queryOne<JoinedRow>(`${JOINED} WHERE e.user_id = $1 AND e.id = $2`, [dataId, id]);
  return r ? toEnrollmentDTO(r) : null;
}

export interface ListEnrollmentsOpts {
  courseId?: string | null;
  contactId?: string | null;
  staffId?: string | null;
  status?: EnrollmentStatus | null;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listEnrollments(dataId: string, opts: ListEnrollmentsOpts = {}): Promise<EnrollmentDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${JOINED} WHERE e.user_id = $1`;
  const add = (col: string, v: unknown) => {
    params.push(v);
    sql += ` AND ${col} = $${params.length}`;
  };
  if (opts.courseId) add("e.course_id", opts.courseId);
  if (opts.contactId) add("e.contact_id", opts.contactId);
  if (opts.staffId) add("e.staff_id", opts.staffId);
  if (opts.status) add("e.status", opts.status);
  sql += keysetClause(opts.cursor, params, { alias: "e." });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 500));
  sql += ` ORDER BY ${keysetOrder("e.")} LIMIT $${params.length}`;
  return (await query<JoinedRow>(sql, params)).map(toEnrollmentDTO);
}

export const ManualEnrollSchema = z
  .object({
    course_id: z.string().min(1).max(100),
    contact_id: z.string().min(1).max(100).optional(),
    staff_id: z.string().min(1).max(100).optional(),
    cohort_id: z.string().min(1).max(100).nullable().optional(),
    notify: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.contact_id) !== Boolean(v.staff_id), { message: "Give exactly one of contact_id or staff_id" });

export interface EnrollInput {
  courseId: string;
  contactId?: string | null;
  staffId?: string | null;
  source: EnrollmentSource;
  sourceRef?: string | null;
  cohortId?: string | null;
  /** Email the learner their access link (default true). */
  notify?: boolean;
}

export interface EnrollResult {
  enrollment: EnrollmentDTO;
  created: boolean;
  reactivated: boolean;
}

/**
 * Idempotent: the unique (course, learner) index means a replayed order event, a
 * double click or a membership renewal never creates a second enrolment. A revoked
 * enrolment is reactivated by a new purchase / membership / manual grant.
 */
export async function enroll(dataId: string, input: EnrollInput): Promise<EnrollResult> {
  const course = await mustGetCourse(dataId, input.courseId);
  if (course.status === "archived") throw new LearningError(409, "course_archived", "This course is archived");
  if (Boolean(input.contactId) === Boolean(input.staffId)) throw new LearningError(400, "invalid_learner", "Give exactly one learner");
  if (input.contactId) {
    if (course.visibility === "internal") throw new LearningError(400, "internal_course", "Internal courses are for staff only");
    const c = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, input.contactId]);
    if (!c) throw notFound("Contact");
  } else {
    const s = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, input.staffId]);
    if (!s) throw notFound("Staff profile");
  }
  if (input.cohortId) {
    const co = await queryOne<{ id: string }>(`SELECT id FROM course_cohorts WHERE user_id = $1 AND course_id = $2 AND id = $3`, [dataId, course.id, input.cohortId]);
    if (!co) throw notFound("Cohort");
  }
  const key = input.contactId ? `contact:${input.contactId}` : `staff:${input.staffId}`;
  const id = randomUUID();
  const inserted = await query<{ id: string }>(
    `INSERT INTO course_enrollments (id, user_id, course_id, contact_id, staff_id, learner_key, source, source_ref, cohort_id, status, progress_pct)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', 0)
     ON CONFLICT (user_id, course_id, learner_key) DO NOTHING RETURNING id`,
    [id, dataId, course.id, input.contactId ?? null, input.staffId ?? null, key, input.source, input.sourceRef ?? null, input.cohortId ?? null]
  );
  const created = inserted.length > 0;
  let reactivated = false;
  let enrollmentId: string = id;
  if (!created) {
    const existing = await queryOne<{ id: string; status: string }>(`SELECT id, status FROM course_enrollments WHERE user_id = $1 AND course_id = $2 AND learner_key = $3`, [dataId, course.id, key]);
    if (!existing) throw new Error("enrolment conflict without a row");
    enrollmentId = existing.id;
    if (existing.status === "revoked" && input.source !== "self" && input.source !== "invite") {
      const back = await query<{ id: string }>(
        `UPDATE course_enrollments SET status = CASE WHEN completed_at IS NULL THEN 'active' ELSE 'completed' END, source = $3, source_ref = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'revoked' RETURNING id`,
        [dataId, existing.id, input.source, input.sourceRef ?? null]
      );
      reactivated = back.length > 0;
    } else if (input.source === "purchase" || input.source === "manual") {
      // Bought (or granted) while holding it through a membership: access must outlive the membership from now on.
      await query(`UPDATE course_enrollments SET source = $3, source_ref = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND source = 'membership' AND status <> 'revoked'`, [dataId, existing.id, input.source, input.sourceRef ?? null]);
    }
  }
  const dto = await getEnrollment(dataId, enrollmentId);
  if (!dto) throw new Error("enrolment vanished");
  if (created || reactivated) {
    await emitEvent(dataId, {
      type: "course.enrolled",
      entity: "course_enrollment",
      entityId: dto.id,
      data: { course_id: course.id, course_title: course.title, contact_id: dto.contact_id, staff_id: dto.staff_id, source: input.source, source_ref: input.sourceRef ?? null, reactivated },
    });
    if (input.notify !== false) await notifyEnrolled(dataId, course, dto);
  }
  return { enrollment: dto, created, reactivated };
}

export const EnrollmentPatchSchema = z
  .object({
    status: z.enum(["active", "revoked"]).optional(),
    cohort_id: z.string().min(1).max(100).nullable().optional(),
    revoke_certificate: z.boolean().optional(),
  })
  .strict();

export async function updateEnrollment(dataId: string, id: string, patch: z.infer<typeof EnrollmentPatchSchema>): Promise<EnrollmentDTO> {
  const row = await getEnrollmentRow(dataId, id);
  if (!row) throw notFound("Enrolment");
  if (patch.cohort_id) {
    const co = await queryOne<{ id: string }>(`SELECT id FROM course_cohorts WHERE user_id = $1 AND course_id = $2 AND id = $3`, [dataId, row.course_id, patch.cohort_id]);
    if (!co) throw notFound("Cohort");
  }
  if (patch.status === "revoked") await query(`UPDATE course_enrollments SET status = 'revoked', updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (patch.status === "active" && row.status === "revoked") await query(`UPDATE course_enrollments SET status = CASE WHEN completed_at IS NULL THEN 'active' ELSE 'completed' END, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (patch.cohort_id !== undefined) await query(`UPDATE course_enrollments SET cohort_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, patch.cohort_id]);
  if (patch.revoke_certificate) await query(`UPDATE course_certificates SET revoked_at = NOW() WHERE user_id = $1 AND enrollment_id = $2 AND revoked_at IS NULL`, [dataId, id]);
  const dto = await getEnrollment(dataId, id);
  if (!dto) throw notFound("Enrolment");
  return dto;
}

/* ─── Access ──────────────────────────────────────────────────────────── */

/** Does a contact currently hold a membership on any of these plans (trialing / active / past-due grace)? */
export async function hasPlanAccess(dataId: string, contactId: string, planIds: readonly string[]): Promise<boolean> {
  if (planIds.length === 0) return false;
  try {
    const r = await queryOne<{ ok: number }>(
      `SELECT 1 AS ok FROM customer_subscriptions WHERE user_id = $1 AND contact_id = $2 AND plan_id = ANY($3::text[]) AND status = ANY($4::text[]) LIMIT 1`,
      [dataId, contactId, [...planIds], [...ACCESS_STATUSES]]
    );
    return Boolean(r);
  } catch {
    return false;
  }
}

/**
 * Can this enrolment open lessons right now? Revoked → no. A membership-sourced
 * enrolment needs the membership to still grant access (lapsed members keep their
 * progress and certificate but cannot open new lessons).
 */
export async function enrollmentAccess(dataId: string, e: Pick<EnrollmentRow, "status" | "source" | "contact_id">, course: Pick<CourseDTO, "membership_plan_ids" | "status">): Promise<{ ok: boolean; reason: string | null }> {
  if (e.status === "revoked") return { ok: false, reason: "revoked" };
  if (course.status === "archived") return { ok: false, reason: "archived" };
  if (e.source === "membership" && e.contact_id && course.membership_plan_ids.length > 0) {
    if (!(await hasPlanAccess(dataId, e.contact_id, course.membership_plan_ids))) return { ok: false, reason: "membership_inactive" };
  }
  return { ok: true, reason: null };
}

/* ─── Automatic enrolment (order paid / membership active) ───────────── */

/** Enrol the buyer in every published course linked to a product on a paid order. Returns enrolments created. */
export async function enrollFromOrder(dataId: string, orderId: string): Promise<number> {
  const order = await queryOne<{ id: string; status: string; contact_id: string | null; items: string | null }>(`SELECT id, status, contact_id, items FROM orders WHERE user_id = $1 AND id = $2`, [dataId, orderId]);
  if (!order || !order.contact_id || !["paid", "fulfilled"].includes(order.status)) return 0;
  let productIds: string[] = [];
  try {
    const items = JSON.parse(order.items ?? "[]") as Array<{ product_id?: unknown }>;
    productIds = [...new Set(items.map((i) => (typeof i.product_id === "string" ? i.product_id : "")).filter(Boolean))];
  } catch {
    return 0;
  }
  if (productIds.length === 0) return 0;
  const courses = await query<{ id: string }>(`SELECT id FROM courses WHERE user_id = $1 AND status = 'published' AND visibility <> 'internal' AND product_id = ANY($2::text[])`, [dataId, productIds]);
  let n = 0;
  for (const c of courses) {
    const r = await enroll(dataId, { courseId: c.id, contactId: order.contact_id, source: "purchase", sourceRef: order.id });
    if (r.created || r.reactivated) n++;
  }
  return n;
}

/** Enrol a member in every published course their plan unlocks (subscription must grant access now). */
export async function enrollFromSubscription(dataId: string, subscriptionId: string): Promise<number> {
  const sub = await queryOne<{ plan_id: string; contact_id: string; status: string }>(`SELECT plan_id, contact_id, status FROM customer_subscriptions WHERE user_id = $1 AND id = $2`, [dataId, subscriptionId]).catch(() => null);
  if (!sub || !(ACCESS_STATUSES as readonly string[]).includes(sub.status)) return 0;
  const courses = await query<{ id: string; membership_plan_ids: string | null }>(`SELECT id, membership_plan_ids FROM courses WHERE user_id = $1 AND status = 'published' AND visibility <> 'internal' AND membership_plan_ids LIKE $2`, [dataId, `%"${sub.plan_id.replace(/[\\%_"]/g, "")}"%`]);
  let n = 0;
  for (const c of courses) {
    const plans = (() => {
      try {
        const v = JSON.parse(c.membership_plan_ids ?? "[]") as unknown;
        return Array.isArray(v) ? v : [];
      } catch {
        return [];
      }
    })();
    if (!plans.includes(sub.plan_id)) continue;
    const r = await enroll(dataId, { courseId: c.id, contactId: sub.contact_id, source: "membership", sourceRef: subscriptionId });
    if (r.created || r.reactivated) n++;
  }
  return n;
}

/** Courses a contact could join through a membership they hold but is not yet enrolled in (portal "available" list). */
export async function availableViaMembership(dataId: string, contactId: string): Promise<CourseDTO[]> {
  const subs = await query<{ plan_id: string }>(`SELECT plan_id FROM customer_subscriptions WHERE user_id = $1 AND contact_id = $2 AND status = ANY($3::text[])`, [dataId, contactId, [...ACCESS_STATUSES]]).catch(() => []);
  if (subs.length === 0) return [];
  const plans = new Set(subs.map((s) => s.plan_id));
  const rows = await query<{ id: string; membership_plan_ids: string | null }>(
    `SELECT c.id, c.membership_plan_ids FROM courses c WHERE c.user_id = $1 AND c.status = 'published' AND c.visibility <> 'internal'
       AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.user_id = c.user_id AND e.course_id = c.id AND e.learner_key = $2 AND e.status <> 'revoked') LIMIT 100`,
    [dataId, `contact:${contactId}`]
  );
  const out: CourseDTO[] = [];
  for (const r of rows) {
    let ids: string[] = [];
    try {
      const v = JSON.parse(r.membership_plan_ids ?? "[]") as unknown;
      ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      ids = [];
    }
    if (!ids.some((id) => plans.has(id))) continue;
    const c = await getCourse(dataId, r.id);
    if (c) out.push(c);
  }
  return out;
}
