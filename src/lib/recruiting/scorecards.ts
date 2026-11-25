import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { memberNameMap } from "@/lib/people/access";
import { RecruitingError } from "./errors";
import { logTimeline, requireApplication } from "./applications";
import { parseJsonArray, requirePosting } from "./postings";
import { blindScorecards, RECOMMENDATIONS, type Recommendation, type ScorecardDTO, type ScorecardRating, type ScorecardView } from "./types";

/**
 * Structured interview feedback. Blind until submitted: an interviewer cannot
 * read colleagues' scorecards for an application until their own is
 * submitted, and a submitted scorecard is immutable.
 */

interface CardRow {
  id: string;
  application_id: string;
  interview_key: string;
  interviewer_id: string;
  ratings: string;
  recommendation: string | null;
  notes: string | null;
  status: string;
  submitted_at: string | Date | null;
  updated_at: string | Date;
}

const COLS = `id, application_id, interview_key, interviewer_id, ratings, recommendation, notes, status, submitted_at, updated_at`;

function toDto(r: CardRow, names: Map<string, string>): ScorecardDTO {
  return {
    id: r.id,
    application_id: r.application_id,
    interview_key: r.interview_key,
    interviewer_id: r.interviewer_id,
    interviewer_name: names.get(r.interviewer_id) ?? null,
    ratings: parseJsonArray<ScorecardRating>(r.ratings).filter((x) => x && typeof x.key === "string"),
    recommendation: (RECOMMENDATIONS as readonly string[]).includes(String(r.recommendation)) ? (r.recommendation as Recommendation) : null,
    notes: r.notes,
    status: r.status === "submitted" ? "submitted" : "draft",
    submitted_at: r.submitted_at ? new Date(r.submitted_at).toISOString() : null,
    updated_at: new Date(r.updated_at).toISOString(),
  };
}

export const ScorecardInputSchema = z
  .object({
    interview_id: z.string().trim().max(100).nullable().optional(),
    ratings: z.array(z.object({ key: z.string().trim().min(1).max(40), rating: z.number().int().min(1).max(5).nullable(), note: z.string().trim().max(1000).nullable().optional() }).strict()).max(12).default([]),
    recommendation: z.enum(RECOMMENDATIONS).nullable().optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
    submit: z.boolean().default(false),
  })
  .strict();
export type ScorecardInput = z.infer<typeof ScorecardInputSchema>;

/** Is the user on this application's panel (interviewer on any interview, the posting's default panel, or the hiring manager)? */
export async function isOnPanel(dataId: string, applicationId: string, postingId: string, userId: string): Promise<boolean> {
  const posting = await requirePosting(dataId, postingId);
  if (posting.hiring_manager_id === userId || posting.interviewer_ids.includes(userId)) return true;
  const rows = await query<{ interviewer_ids: string }>(`SELECT interviewer_ids FROM interviews WHERE user_id = $1 AND application_id = $2 AND status <> 'cancelled' LIMIT 50`, [dataId, applicationId]);
  return rows.some((r) => parseJsonArray<string>(r.interviewer_ids).includes(userId));
}

export async function listScorecardView(dataId: string, applicationId: string, viewer: { userId: string; seeAll: boolean }): Promise<ScorecardView> {
  const [rows, names] = await Promise.all([
    query<CardRow>(`SELECT ${COLS} FROM scorecards WHERE user_id = $1 AND application_id = $2 ORDER BY COALESCE(submitted_at, updated_at) ASC LIMIT 100`, [dataId, applicationId]),
    memberNameMap(dataId),
  ]);
  return blindScorecards(rows.map((r) => toDto(r, names)), viewer);
}

/**
 * Save (or submit) the caller's scorecard. Admins/team editors may score any
 * application; everyone else must be on its panel. A submitted card cannot
 * change (409), so the blind phase can't be gamed by editing after reading.
 */
export async function saveScorecard(dataId: string, applicationId: string, viewer: { userId: string; canManage: boolean }, input: ScorecardInput): Promise<ScorecardDTO> {
  const app = await requireApplication(dataId, applicationId);
  if (!viewer.canManage && !(await isOnPanel(dataId, applicationId, app.posting_id, viewer.userId))) throw new RecruitingError(403, "You are not on the interview panel for this candidate");
  const posting = await requirePosting(dataId, app.posting_id);
  let interviewKey = "general";
  if (input.interview_id) {
    const iv = await queryOne<{ id: string }>(`SELECT id FROM interviews WHERE user_id = $1 AND id = $2 AND application_id = $3`, [dataId, input.interview_id, applicationId]);
    if (!iv) throw new RecruitingError(404, "Interview not found for this application");
    interviewKey = iv.id;
  }
  const byKey = new Map(input.ratings.map((r) => [r.key, r]));
  const ratings: ScorecardRating[] = posting.scorecard_criteria.map((c) => ({ key: c.key, label: c.label, rating: byKey.get(c.key)?.rating ?? null, note: byKey.get(c.key)?.note ?? null }));
  if (input.submit && !input.recommendation) throw new RecruitingError(400, "Pick an overall recommendation before submitting");
  if (input.submit && ratings.every((r) => r.rating === null)) throw new RecruitingError(400, "Rate at least one criterion before submitting");

  const existing = await queryOne<{ id: string; status: string }>(
    `SELECT id, status FROM scorecards WHERE user_id = $1 AND application_id = $2 AND interview_key = $3 AND interviewer_id = $4`,
    [dataId, applicationId, interviewKey, viewer.userId]
  );
  if (existing?.status === "submitted") throw new RecruitingError(409, "This scorecard was already submitted and can no longer change");
  const status = input.submit ? "submitted" : "draft";
  if (existing) {
    const updated = await withRetry(() =>
      query<{ id: string }>(
        `UPDATE scorecards SET ratings = $3, recommendation = $4, notes = $5, status = $6, submitted_at = CASE WHEN $6 = 'submitted' THEN NOW() ELSE NULL END, updated_at = NOW()
          WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`,
        [dataId, existing.id, JSON.stringify(ratings), input.recommendation ?? null, input.notes ?? null, status]
      )
    );
    if (!updated.length) throw new RecruitingError(409, "This scorecard was already submitted and can no longer change");
  } else {
    try {
      await query(
        `INSERT INTO scorecards (id, user_id, application_id, interview_key, interviewer_id, ratings, recommendation, notes, status, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9 = 'submitted' THEN NOW() ELSE NULL END)`,
        [randomUUID(), dataId, applicationId, interviewKey, viewer.userId, JSON.stringify(ratings), input.recommendation ?? null, input.notes ?? null, status]
      );
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new RecruitingError(409, "Your scorecard changed in another tab — reload and try again");
      throw err;
    }
  }
  if (input.submit) await logTimeline(dataId, applicationId, "scorecard", viewer.userId, { interview_key: interviewKey, recommendation: input.recommendation });
  const view = await listScorecardView(dataId, applicationId, { userId: viewer.userId, seeAll: false });
  const mine = view.visible.find((c) => c.interviewer_id === viewer.userId && c.interview_key === interviewKey);
  if (!mine) throw new RecruitingError(500, "scorecard vanished");
  return mine;
}
