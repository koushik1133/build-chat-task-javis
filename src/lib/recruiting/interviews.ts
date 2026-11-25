import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { availableSlots, describeInstant, getBookingType, orgTimezone } from "@/lib/calendar/booking";
import { appOrigin } from "@/lib/share-tokens";
import { likeContains } from "@/lib/like";
import { RecruitingError } from "./errors";
import { logTimeline, requireApplication } from "./applications";
import { sendCandidateEmail } from "./emails";
import { parseJsonArray, requirePosting } from "./postings";
import { INTERVIEW_MODES, INTERVIEW_STATUSES, type InterviewDTO, type InterviewMode, type InterviewStatus } from "./types";

/**
 * Interview scheduling on top of the existing booking engine:
 *  - self_schedule: email the candidate the public booking link for a booking
 *    type; the booking they make is matched back by email (syncSelfScheduled)
 *  - proposed: offer N open slots from that booking type's availability
 *  - fixed: a time agreed elsewhere
 */

interface InterviewRow {
  id: string;
  application_id: string;
  title: string;
  mode: string;
  booking_type_id: string | null;
  booking_id: string | null;
  proposed_slots: string;
  scheduled_at: string | Date | null;
  duration_minutes: number;
  location: string | null;
  interviewer_ids: string;
  status: string;
  invited_at: string | Date | null;
  created_at: string | Date;
}

const COLS = `id, application_id, title, mode, booking_type_id, booking_id, proposed_slots, scheduled_at, duration_minutes, location, interviewer_ids, status, invited_at, created_at`;
const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

function toDto(r: InterviewRow): InterviewDTO {
  return {
    id: r.id,
    application_id: r.application_id,
    title: r.title,
    mode: (INTERVIEW_MODES as readonly string[]).includes(r.mode) ? (r.mode as InterviewMode) : "fixed",
    booking_type_id: r.booking_type_id,
    booking_id: r.booking_id,
    proposed_slots: parseJsonArray<string>(r.proposed_slots).filter((s): s is string => typeof s === "string"),
    scheduled_at: iso(r.scheduled_at),
    duration_minutes: Number(r.duration_minutes) || 45,
    location: r.location,
    interviewer_ids: parseJsonArray<string>(r.interviewer_ids).filter((s): s is string => typeof s === "string"),
    status: (INTERVIEW_STATUSES as readonly string[]).includes(r.status) ? (r.status as InterviewStatus) : "invited",
    invited_at: iso(r.invited_at),
    created_at: iso(r.created_at) as string,
  };
}

export const InterviewCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(160).default("Interview"),
    mode: z.enum(INTERVIEW_MODES),
    booking_type_id: z.string().trim().max(100).nullable().optional(),
    scheduled_at: z.string().datetime({ offset: true }).nullable().optional(),
    proposed_slots: z.array(z.string().datetime({ offset: true })).max(6).optional(),
    slot_count: z.number().int().min(1).max(6).default(3),
    duration_minutes: z.number().int().min(10).max(480).default(45),
    location: z.string().trim().max(300).nullable().optional(),
    interviewer_ids: z.array(z.string().trim().min(1).max(100)).max(10).default([]),
    message: z.string().trim().max(2000).nullable().optional(),
    notify: z.boolean().default(true),
  })
  .strict();
export type InterviewCreate = z.infer<typeof InterviewCreateSchema>;

export const InterviewPatchSchema = z
  .object({
    scheduled_at: z.string().datetime({ offset: true }).nullable().optional(),
    status: z.enum(INTERVIEW_STATUSES).optional(),
    location: z.string().trim().max(300).nullable().optional(),
    interviewer_ids: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
  })
  .strict();
export type InterviewPatch = z.infer<typeof InterviewPatchSchema>;

async function orgSlug(dataId: string): Promise<string | null> {
  const row = await queryOne<{ slug: string | null }>(`SELECT slug FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [dataId]).catch(() => null);
  return row?.slug ?? null;
}

/** Evenly pick `n` slots from an availability list (first, spread, last). Pure. */
export function pickSlots(slots: readonly string[], n: number): string[] {
  if (slots.length <= n) return [...slots];
  const out: string[] = [];
  const step = (slots.length - 1) / Math.max(1, n - 1);
  for (let i = 0; i < n; i++) out.push(slots[Math.round(i * step)]);
  return [...new Set(out)];
}

export async function getInterview(dataId: string, id: string): Promise<InterviewDTO | null> {
  const row = await queryOne<InterviewRow>(`SELECT ${COLS} FROM interviews WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row ? toDto(row) : null;
}

export async function listInterviews(dataId: string, applicationId: string): Promise<InterviewDTO[]> {
  const rows = await query<InterviewRow>(`SELECT ${COLS} FROM interviews WHERE user_id = $1 AND application_id = $2 ORDER BY created_at DESC LIMIT 50`, [dataId, applicationId]);
  return rows.map(toDto);
}

/** Interviews the user sits on (for their own scorecards). */
export async function listInterviewsForInterviewer(dataId: string, userId: string, limit = 50): Promise<InterviewDTO[]> {
  const rows = await query<InterviewRow>(
    `SELECT ${COLS} FROM interviews WHERE user_id = $1 AND status IN ('invited', 'scheduled', 'completed') AND interviewer_ids LIKE $2 ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT $3`,
    [dataId, likeContains(JSON.stringify(userId)), Math.min(Math.max(limit, 1), 200)]
  );
  return rows.map(toDto).filter((i) => i.interviewer_ids.includes(userId));
}

export async function createInterview(dataId: string, applicationId: string, input: InterviewCreate, actorId: string | null): Promise<{ interview: InterviewDTO; link: string | null }> {
  const app = await requireApplication(dataId, applicationId);
  if (app.status !== "active") throw new RecruitingError(400, `The application is ${app.status}`);
  const posting = await requirePosting(dataId, app.posting_id);
  const typeId = input.booking_type_id ?? posting.booking_type_id;
  const type = typeId ? await getBookingType(dataId, typeId) : null;
  if (typeId && !type) throw new RecruitingError(404, "Booking type not found");
  const tz = await orgTimezone(dataId).catch(() => "UTC");

  let link: string | null = null;
  let slots: string[] = [];
  let scheduledAt: string | null = null;
  let status: InterviewStatus = "invited";
  if (input.mode === "self_schedule") {
    if (!type || !type.active) throw new RecruitingError(400, "Self-scheduling needs an active booking type (set one on the posting or pass booking_type_id)");
    const slug = await orgSlug(dataId);
    if (!slug) throw new RecruitingError(400, "This workspace has no public booking address yet");
    link = `${appOrigin()}/book/${encodeURIComponent(slug)}/${encodeURIComponent(type.slug)}`;
  } else if (input.mode === "proposed") {
    if (input.proposed_slots?.length) slots = [...new Set(input.proposed_slots.map((s) => new Date(s).toISOString()))].filter((s) => Date.parse(s) > Date.now());
    else if (type) {
      const now = new Date();
      const open = await availableSlots(type, now, new Date(now.getTime() + 14 * 86_400_000), now).catch(() => ({ timezone: tz, slots: [] as string[] }));
      slots = pickSlots(open.slots, input.slot_count);
    }
    if (!slots.length) throw new RecruitingError(400, "No slots to propose: pass proposed_slots or pick a booking type with open availability");
  } else {
    if (!input.scheduled_at) throw new RecruitingError(400, "scheduled_at is required for a fixed interview");
    scheduledAt = new Date(input.scheduled_at).toISOString();
    status = "scheduled";
  }

  const id = randomUUID();
  await query(
    `INSERT INTO interviews (id, user_id, application_id, title, mode, booking_type_id, proposed_slots, scheduled_at, duration_minutes, location, interviewer_ids, status, invited_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), $13)`,
    [id, dataId, applicationId, input.title, input.mode, type?.id ?? null, JSON.stringify(slots), scheduledAt, type?.duration_minutes ?? input.duration_minutes, input.location ?? null, JSON.stringify(input.interviewer_ids.length ? input.interviewer_ids : posting.interviewer_ids), status, actorId]
  );
  await logTimeline(dataId, applicationId, "interview", actorId, { interview_id: id, mode: input.mode, scheduled_at: scheduledAt, slots: slots.length });
  if (input.notify) {
    const sent = await sendCandidateEmail(dataId, "interview_invite", { email: app.candidate_email, name: app.candidate_name }, {
      job: posting.title,
      applicationId,
      link,
      slots: slots.map((s) => describeInstant(s, tz)),
      when: scheduledAt ? describeInstant(scheduledAt, tz) : null,
      message: input.message ?? null,
    });
    if (sent) await logTimeline(dataId, applicationId, "email", actorId, { template: "interview_invite", interview_id: id });
  }
  const interview = await getInterview(dataId, id);
  if (!interview) throw new RecruitingError(500, "interview insert vanished");
  return { interview, link };
}

export async function updateInterview(dataId: string, id: string, patch: InterviewPatch, actorId: string | null): Promise<InterviewDTO> {
  const existing = await getInterview(dataId, id);
  if (!existing) throw new RecruitingError(404, "Interview not found");
  const scheduledAt = patch.scheduled_at === undefined ? existing.scheduled_at : patch.scheduled_at ? new Date(patch.scheduled_at).toISOString() : null;
  const status: InterviewStatus = patch.status ?? (scheduledAt && existing.status === "invited" ? "scheduled" : existing.status);
  if (status === "scheduled" && !scheduledAt) throw new RecruitingError(400, "A scheduled interview needs scheduled_at");
  await query(
    `UPDATE interviews SET scheduled_at = $3, status = $4, location = $5, interviewer_ids = $6, updated_at = NOW() WHERE user_id = $1 AND id = $2`,
    [dataId, id, scheduledAt, status, patch.location === undefined ? existing.location : patch.location, JSON.stringify(patch.interviewer_ids ?? existing.interviewer_ids)]
  );
  if (status !== existing.status || scheduledAt !== existing.scheduled_at) await logTimeline(dataId, existing.application_id, "interview", actorId, { interview_id: id, status, scheduled_at: scheduledAt });
  return (await getInterview(dataId, id)) ?? existing;
}

/**
 * Match self-schedule invites to the bookings candidates made through the
 * public page (same booking type, same email, made after the invite).
 */
export async function syncSelfScheduled(dataId: string, applicationId?: string): Promise<number> {
  const params: unknown[] = [dataId];
  let extra = "";
  if (applicationId) {
    params.push(applicationId);
    extra = " AND i.application_id = $2";
  }
  const rows = await query<{ id: string; application_id: string; booking_type_id: string; invited_at: string | Date; email: string }>(
    `SELECT i.id, i.application_id, i.booking_type_id, i.invited_at, c.email FROM interviews i
       JOIN job_applications a ON a.id = i.application_id AND a.user_id = i.user_id
       JOIN candidates c ON c.id = a.candidate_id AND c.user_id = a.user_id
      WHERE i.user_id = $1 AND i.mode = 'self_schedule' AND i.status = 'invited' AND i.booking_type_id IS NOT NULL${extra} LIMIT 200`,
    params
  ).catch(() => []);
  let n = 0;
  for (const r of rows) {
    const b = await queryOne<{ id: string; starts_at: string | Date }>(
      `SELECT id, starts_at FROM bookings WHERE user_id = $1 AND booking_type_id = $2 AND lower(email) = $3 AND status = 'confirmed' AND created_at >= $4
        AND id NOT IN (SELECT booking_id FROM interviews WHERE user_id = $1 AND booking_id IS NOT NULL) ORDER BY created_at ASC LIMIT 1`,
      [dataId, r.booking_type_id, r.email.toLowerCase(), new Date(r.invited_at).toISOString()]
    ).catch(() => null);
    if (!b) continue;
    const claimed = await query<{ id: string }>(
      `UPDATE interviews SET booking_id = $3, scheduled_at = $4, status = 'scheduled', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'invited' RETURNING id`,
      [dataId, r.id, b.id, new Date(b.starts_at).toISOString()]
    );
    if (claimed.length) {
      n++;
      await logTimeline(dataId, r.application_id, "interview", null, { interview_id: r.id, status: "scheduled", booking_id: b.id, scheduled_at: new Date(b.starts_at).toISOString(), via: "self_schedule" });
    }
  }
  return n;
}

/** Cron hook: sweep self-schedule invites across orgs. */
export async function syncInterviewBookings(limit = 200): Promise<{ matched: number }> {
  const orgs = await query<{ user_id: string }>(`SELECT DISTINCT user_id FROM interviews WHERE mode = 'self_schedule' AND status = 'invited' LIMIT $1`, [Math.min(Math.max(limit, 1), 1000)]).catch(() => []);
  let matched = 0;
  for (const o of orgs) matched += await syncSelfScheduled(o.user_id).catch(() => 0);
  return { matched };
}
