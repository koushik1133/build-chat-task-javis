import { query, queryOne } from "@/lib/dsql";
import { LearningError } from "./errors";
import { enroll, listEnrollments, type EnrollmentDTO } from "./enrollments";
import type { Learner } from "./learner";

/**
 * Internal training: a signed-in team member learns as their workforce staff
 * profile (staff_profiles.membership_id → memberships.user_id). Members without a
 * profile see a prompt to ask an admin to add them in Workforce.
 */

export async function staffProfileFor(scope: { dataId: string; userId: string; orgId: string }): Promise<{ id: string; display_name: string } | null> {
  return queryOne<{ id: string; display_name: string }>(
    `SELECT sp.id, sp.display_name FROM staff_profiles sp JOIN memberships m ON m.id = sp.membership_id
      WHERE sp.user_id = $1 AND sp.active = TRUE AND m.user_id = $2 AND m.org_id = $3 AND m.status = 'active' LIMIT 1`,
    [scope.dataId, scope.userId, scope.orgId]
  ).catch(() => null);
}

export async function staffLearner(scope: { dataId: string; userId: string; orgId: string }): Promise<Learner> {
  const p = await staffProfileFor(scope);
  if (!p) throw new LearningError(404, "no_staff_profile", "You do not have a staff profile in this workspace yet. Ask an admin to add you in Workforce.");
  return { dataId: scope.dataId, staffId: p.id };
}

export interface TrainingView {
  staff: { id: string; display_name: string } | null;
  enrollments: EnrollmentDTO[];
  /** Published internal courses the staff member is not enrolled in yet. */
  available: Array<{ id: string; title: string; summary: string | null }>;
}

export async function myTraining(scope: { dataId: string; userId: string; orgId: string }): Promise<TrainingView> {
  const staff = await staffProfileFor(scope);
  if (!staff) return { staff: null, enrollments: [], available: [] };
  const [enrollments, courses] = await Promise.all([
    listEnrollments(scope.dataId, { staffId: staff.id, limit: 200 }),
    query<{ id: string; title: string; summary: string | null }>(
      `SELECT c.id, c.title, c.summary FROM courses c WHERE c.user_id = $1 AND c.status = 'published' AND c.visibility = 'internal'
         AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.user_id = c.user_id AND e.course_id = c.id AND e.learner_key = $2) ORDER BY c.sort ASC, c.title ASC LIMIT 100`,
      [scope.dataId, `staff:${staff.id}`]
    ),
  ]);
  return { staff, enrollments: enrollments.filter((e) => e.status !== "revoked"), available: courses };
}

/** Self-enrol in a published internal course. */
export async function joinInternalCourse(scope: { dataId: string; userId: string; orgId: string }, courseId: string): Promise<EnrollmentDTO> {
  const learner = await staffLearner(scope);
  const c = await queryOne<{ id: string }>(`SELECT id FROM courses WHERE user_id = $1 AND id = $2 AND status = 'published' AND visibility = 'internal'`, [scope.dataId, courseId]);
  if (!c) throw new LearningError(404, "not_found", "Course not found");
  return (await enroll(scope.dataId, { courseId, staffId: learner.staffId, source: "self", notify: false })).enrollment;
}
