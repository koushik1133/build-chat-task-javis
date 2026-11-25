import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { enroll, getEnrollment, listEnrollments } from "@/lib/learning/enrollments";
import { getCourse, listCourses } from "@/lib/learning/courses";
import { draftCourseOutline, DraftInputSchema } from "@/lib/learning/draft";
import { ENROLLMENT_STATUSES } from "@/lib/learning/pure";

/** Learning tools: enrol a learner (approval-gated), read progress, draft a course outline (draft only). Scoped to ctx.userId (org data id). */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/* ---------- learning.enroll ---------- */
const EnrollInput = z
  .object({
    course_id: z.string().min(1).max(100),
    contact_id: z.string().min(1).max(100).optional(),
    staff_id: z.string().min(1).max(100).optional(),
    notify: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.contact_id) !== Boolean(v.staff_id), { message: "Give exactly one of contact_id or staff_id" });
registerTool<z.infer<typeof EnrollInput>>({
  name: "learning.enroll",
  module: "learning",
  description: "Enrol a customer (contact_id) or staff member (staff_id) in a course. Idempotent: an existing enrolment is returned unchanged. Emails the learner their access link unless notify=false. Always needs approval.",
  input: EnrollInput,
  parameters: {
    type: "object",
    properties: {
      course_id: { type: "string", description: "Course id (see learning.progress with no arguments for the course list)" },
      contact_id: { type: "string", description: "CRM contact to enrol (customer courses)" },
      staff_id: { type: "string", description: "Staff profile to enrol (internal training)" },
      notify: { type: "boolean", description: "Email the learner (default true)" },
    },
    required: ["course_id"],
  },
  scope: "write",
  risk: "medium",
  requiresApproval: true,
  preview: (i) => `Enrol ${i.contact_id ? `contact ${i.contact_id}` : `staff ${i.staff_id}`} in course ${i.course_id}`,
  async run(ctx, input) {
    try {
      const r = await enroll(ctx.userId, { courseId: input.course_id, contactId: input.contact_id ?? null, staffId: input.staff_id ?? null, source: "manual", sourceRef: "agent", notify: input.notify });
      const e = r.enrollment;
      return { ok: true, summary: r.created ? `Enrolled ${e.learner_name ?? "learner"} in ${e.course_title}` : `${e.learner_name ?? "Learner"} was already enrolled in ${e.course_title} (${e.status})`, data: { enrollment_id: e.id, status: e.status, created: r.created } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- learning.progress ---------- */
const ProgressInput = z.object({
  enrollment_id: z.string().max(100).optional(),
  course_id: z.string().max(100).optional(),
  contact_id: z.string().max(100).optional(),
  staff_id: z.string().max(100).optional(),
  status: z.enum(ENROLLMENT_STATUSES).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
registerTool<z.infer<typeof ProgressInput>>({
  name: "learning.progress",
  module: "learning",
  description: "Course progress. One enrolment by enrollment_id, or enrolments filtered by course_id / contact_id / staff_id / status (active, completed, revoked). With no filters, lists courses with learner and completion counts.",
  input: ProgressInput,
  parameters: {
    type: "object",
    properties: {
      enrollment_id: { type: "string" },
      course_id: { type: "string" },
      contact_id: { type: "string" },
      staff_id: { type: "string" },
      status: { type: "string", enum: [...ENROLLMENT_STATUSES] },
      limit: { type: "integer", description: "Max rows (default 20)" },
    },
  },
  scope: "read",
  untrustedOutput: true,
  preview: (i) => (i.enrollment_id ? `Read enrolment ${i.enrollment_id}` : "List course progress"),
  async run(ctx, input) {
    try {
      if (input.enrollment_id) {
        const e = await getEnrollment(ctx.userId, input.enrollment_id);
        if (!e) return fail("Enrolment not found");
        return { ok: true, summary: `${e.learner_name ?? "Learner"}: ${e.progress_pct}% of ${e.course_title} (${e.status})`, data: { enrollment: e } };
      }
      if (!input.course_id && !input.contact_id && !input.staff_id && !input.status) {
        const courses = await listCourses(ctx.userId, { limit: input.limit ?? 20 });
        return {
          ok: true,
          summary: `${courses.length} course${courses.length === 1 ? "" : "s"}`,
          data: { courses: courses.map((c) => ({ id: c.id, title: c.title, status: c.status, visibility: c.visibility, lessons: c.lessons, enrolled: c.enrolled, completed: c.completed })) },
        };
      }
      if (input.course_id && !(await getCourse(ctx.userId, input.course_id))) return fail("Course not found");
      const rows = await listEnrollments(ctx.userId, { courseId: input.course_id ?? null, contactId: input.contact_id ?? null, staffId: input.staff_id ?? null, status: input.status ?? null, limit: input.limit ?? 20 });
      const done = rows.filter((r) => r.status === "completed").length;
      return {
        ok: true,
        summary: `${rows.length} enrolment${rows.length === 1 ? "" : "s"}, ${done} completed`,
        data: { enrollments: rows.map((r) => ({ id: r.id, course: r.course_title, learner: r.learner_name, status: r.status, progress_pct: r.progress_pct, last_activity_at: r.last_activity_at, certificate: r.certificate?.number ?? null })) },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- learning.draft_course ---------- */
registerTool<z.infer<typeof DraftInputSchema>>({
  name: "learning.draft_course",
  module: "learning",
  description: "Draft a course outline (sections and lessons) from a topic using AI. Returns the draft only — nothing is created; a person creates the course from it in Learning. Uses AI credits.",
  input: DraftInputSchema,
  parameters: {
    type: "object",
    properties: {
      topic: { type: "string", description: "What the course teaches" },
      audience: { type: "string", description: "Who it is for" },
      level: { type: "string", enum: ["beginner", "intermediate", "advanced"] },
      sections: { type: "integer", description: "Number of sections (1-10, default 4)" },
      include_quizzes: { type: "boolean", description: "End sections with a quiz (default true)" },
    },
    required: ["topic"],
  },
  scope: "read",
  risk: "low",
  preview: (i) => `Draft a course outline: ${i.topic.slice(0, 80)}`,
  async run(ctx, input) {
    try {
      const outline = await draftCourseOutline(ctx.userId, input);
      const lessons = outline.sections.reduce((s, x) => s + x.lessons.length, 0);
      return { ok: true, summary: `Drafted "${outline.title}": ${outline.sections.length} sections, ${lessons} lessons (not saved)`, data: { outline } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
