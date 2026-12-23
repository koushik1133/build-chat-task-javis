import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { LearningError } from "./errors";
import { publicTax } from "@/lib/money/public-tax";
import { priceWithTax, type PublicTax } from "@/lib/money/public-tax.shared";
import { COURSE_COLS, COURSE_FROM, courseSections, toCourseDTO, type CourseDTO, type CourseRow } from "./courses";
import { enroll, listEnrollments, availableViaMembership, type EnrollmentDTO } from "./enrollments";
import { recordConsent } from "@/lib/privacy/consent";
import { notifyEnrolled } from "./notify";
import { parseVideoUrl, type LessonKind, type VideoEmbed } from "./pure";

/** Public catalog (/learn/[org]), course landing pages and free self-enrolment. No auth: only published, non-internal courses. */

export interface LearnOrg {
  id: string;
  name: string;
  slug: string;
  dataId: string;
}

export async function resolveLearnOrg(orgSlug: string): Promise<LearnOrg | null> {
  if (!orgSlug || orgSlug.length > 80 || !/^[a-z0-9-]+$/i.test(orgSlug)) return null;
  const row = await queryOne<{ id: string; name: string; slug: string; owner_user_id: string }>(`SELECT id, name, slug, owner_user_id FROM organizations WHERE slug = $1`, [orgSlug.toLowerCase()]);
  return row ? { id: row.id, name: row.name, slug: row.slug, dataId: row.owner_user_id } : null;
}

export interface PublicCourseCard {
  slug: string;
  title: string;
  summary: string | null;
  level: string | null;
  visibility: "public" | "members";
  price: { amount_minor: number; currency: string } | null;
  /** The price with tax added; null when the price is what the learner pays. */
  price_with_tax_minor: number | null;
  has_cover: boolean;
  lessons: number;
  duration_min: number;
}

function cardFrom(c: CourseDTO, stats: { lessons: number; duration: number }, tax: PublicTax | null): PublicCourseCard {
  return {
    slug: c.slug,
    title: c.title,
    summary: c.summary,
    level: c.level,
    visibility: c.visibility === "members" ? "members" : "public",
    price: c.price,
    price_with_tax_minor: priceWithTax(c.price?.amount_minor, tax),
    has_cover: Boolean(c.cover_attachment_id),
    lessons: stats.lessons,
    duration_min: stats.duration,
  };
}

export async function publicCatalog(dataId: string): Promise<PublicCourseCard[]> {
  const rows = await query<CourseRow>(`SELECT ${COURSE_COLS} FROM ${COURSE_FROM} WHERE c.user_id = $1 AND c.status = 'published' AND c.visibility IN ('public', 'members') ORDER BY c.sort ASC, c.published_at DESC LIMIT 200`, [dataId]);
  if (rows.length === 0) return [];
  const stats = await query<{ course_id: string; n: string; d: string }>(
    `SELECT course_id, COUNT(*)::text AS n, COALESCE(SUM(duration_min), 0)::text AS d FROM lessons WHERE user_id = $1 AND course_id = ANY($2::text[]) GROUP BY course_id`,
    [dataId, rows.map((r) => r.id)]
  );
  const by = new Map(stats.map((s) => [s.course_id, { lessons: Number(s.n), duration: Number(s.d) }]));
  const taxes = new Map<number, PublicTax | null>();
  for (const bp of new Set(rows.filter((r) => r.price_minor).map((r) => Number(r.price_tax_bp ?? 0)))) taxes.set(bp, await publicTax(dataId, { tax_rate_bp: bp }));
  return rows.map((r) => cardFrom(toCourseDTO(r), by.get(r.id) ?? { lessons: 0, duration: 0 }, taxes.get(Number(r.price_tax_bp ?? 0)) ?? null));
}

export interface PublicLesson {
  id: string;
  title: string;
  kind: LessonKind;
  duration_min: number;
  is_preview: boolean;
  /** Only preview lessons carry content. */
  preview: { body_md: string | null; video: VideoEmbed | null } | null;
}

export interface PublicCourse extends PublicCourseCard {
  id: string;
  description_md: string | null;
  certificate: boolean;
  allow_self_enroll: boolean;
  sections: Array<{ title: string; lessons: PublicLesson[] }>;
  /** How to get in: buy on the storefront, join a membership plan, free enrolment, or ask. */
  access: { kind: "buy"; shop_slug: string; product_id: string } | { kind: "membership"; plans: Array<{ slug: string; name: string }> } | { kind: "free" } | { kind: "contact" };
}

export async function getPublicCourse(dataId: string, slug: string): Promise<PublicCourse | null> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const r = await queryOne<CourseRow>(`SELECT ${COURSE_COLS} FROM ${COURSE_FROM} WHERE c.user_id = $1 AND c.slug = $2 AND c.status = 'published' AND c.visibility IN ('public', 'members')`, [dataId, slug]);
  if (!r) return null;
  const c = toCourseDTO(r);
  const sections = await courseSections(dataId, c.id);
  const lessons = sections.flatMap((s) => s.lessons);
  let access: PublicCourse["access"] = { kind: "contact" };
  if (c.product_id && c.price) {
    const sf = await queryOne<{ slug: string; enabled: boolean }>(`SELECT slug, enabled FROM storefronts WHERE user_id = $1`, [dataId]).catch(() => null);
    const visible = await queryOne<{ visible: boolean }>(`SELECT visible FROM storefront_products WHERE user_id = $1 AND product_id = $2`, [dataId, c.product_id]).catch(() => null);
    if (sf?.enabled && visible?.visible) access = { kind: "buy", shop_slug: sf.slug, product_id: c.product_id };
  } else if (c.membership_plan_ids.length > 0) {
    const plans = await query<{ slug: string; name: string }>(`SELECT slug, name FROM membership_plans WHERE user_id = $1 AND id = ANY($2::text[]) AND active = TRUE AND visibility = 'public' ORDER BY sort ASC`, [dataId, c.membership_plan_ids]).catch(() => []);
    access = { kind: "membership", plans };
  } else if (c.visibility === "public" && c.allow_self_enroll) {
    access = { kind: "free" };
  }
  return {
    ...cardFrom(c, { lessons: lessons.length, duration: lessons.reduce((s, l) => s + l.duration_min, 0) }, c.price ? await publicTax(dataId, { tax_rate_bp: Number(r.price_tax_bp ?? 0) }) : null),
    id: c.id,
    description_md: c.description_md,
    certificate: c.certificate_enabled,
    allow_self_enroll: c.allow_self_enroll,
    sections: sections.map((s) => ({
      title: s.title,
      lessons: s.lessons.map((l) => ({
        id: l.id,
        title: l.title,
        kind: l.kind,
        duration_min: l.duration_min,
        is_preview: l.is_preview,
        preview: l.is_preview && (l.kind === "text" || l.kind === "video_url") ? { body_md: l.body_md, video: l.kind === "video_url" ? parseVideoUrl(l.video_url) : null } : null,
      })),
    })),
    access,
  };
}

export const SelfEnrollSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().toLowerCase().email().max(200),
    consent: z.object({ marketing: z.boolean().optional() }).strict().optional(),
  })
  .strict();

async function matchOrCreateContact(dataId: string, name: string, email: string): Promise<{ id: string; created: boolean }> {
  const existing = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, email]);
  if (existing) return { id: existing.id, created: false };
  const id = randomUUID();
  await query(
    `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact) VALUES ($1, $2, 'general', $3, $4, NULL, '["learning"]', 'lead', NULL, NOW())`,
    [id, dataId, name.slice(0, 200), email]
  );
  void emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "learning" } });
  return { id, created: true };
}

/**
 * Free self-enrolment from the landing page. The access link is only ever emailed
 * to the address on the contact record — never returned — so entering someone
 * else's email cannot open their portal.
 */
export async function selfEnroll(dataId: string, courseSlug: string, input: z.infer<typeof SelfEnrollSchema>): Promise<{ created: boolean }> {
  const course = await getPublicCourse(dataId, courseSlug);
  if (!course) throw new LearningError(404, "not_found", "Course not found");
  if (course.access.kind !== "free") throw new LearningError(403, "not_free", "This course cannot be joined for free");
  const contact = await matchOrCreateContact(dataId, input.name, input.email);
  if (contact.created && input.consent?.marketing !== undefined) {
    void recordConsent(dataId, { kind: "contact", id: contact.id }, "marketing_email", input.consent.marketing ? "granted" : "withdrawn", "form", { text: "Course enrolment" }).catch(() => undefined);
  }
  const r = await enroll(dataId, { courseId: course.id, contactId: contact.id, source: "self" });
  if (!r.created && !r.reactivated) {
    // Already enrolled: resend the access link so the learner can get back in.
    await notifyEnrolled(dataId, { id: course.id, title: course.title }, r.enrollment);
  }
  return { created: r.created };
}

/** The portal "Courses" tab: this contact's enrolments plus courses a held membership unlocks. */
export async function portalLearning(dataId: string, contactId: string): Promise<{ enrollments: EnrollmentDTO[]; available: Array<{ id: string; title: string; summary: string | null }> }> {
  const [enrollments, available] = await Promise.all([listEnrollments(dataId, { contactId, limit: 100 }), availableViaMembership(dataId, contactId)]);
  return { enrollments: enrollments.filter((e) => e.status !== "revoked"), available: available.map((c) => ({ id: c.id, title: c.title, summary: c.summary })) };
}

/** Portal: join a course the contact's membership unlocks. */
export async function portalJoinViaMembership(dataId: string, contactId: string, courseId: string): Promise<EnrollmentDTO> {
  const options = await availableViaMembership(dataId, contactId);
  if (!options.some((c) => c.id === courseId)) throw new LearningError(403, "membership_required", "Your membership does not include this course");
  return (await enroll(dataId, { courseId, contactId, source: "membership", notify: false })).enrollment;
}

/** Cover image of a published course (public landing pages). */
export async function publicCoverAttachment(dataId: string, slug: string): Promise<string | null> {
  const r = await queryOne<{ id: string; cover_attachment_id: string | null }>(`SELECT id, cover_attachment_id FROM courses WHERE user_id = $1 AND slug = $2 AND status = 'published' AND visibility IN ('public', 'members')`, [dataId, slug]);
  return r?.cover_attachment_id ?? null;
}
