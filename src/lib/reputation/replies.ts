import { query, queryOne } from "@/lib/dsql";
import { UNTRUSTED_PREAMBLE, wrapUntrusted } from "@/lib/ai/untrusted";
import { emitEvent } from "@/lib/events/bus";
import { meteredComplete } from "@/lib/llm/metering";
import { logger } from "@/lib/log/logger";
import { businessName } from "@/lib/money/quotes";
import { ReputationError } from "./errors";
import { templateReply } from "./pure";
import { getReview, getReviewRow, type ReviewDTO } from "./reviews";
import { getSettings } from "./settings";
import { reviewProvider, sendReply } from "./sources";

/**
 * Replies. A draft may be written by the model, but the review text is untrusted data and nothing is published
 * until a person approves the exact text: `approveReply` is the only path to the source and needs a signed-in actor.
 */

export const MAX_REPLY = 2000;

const TONES = { warm: "warm and personal", neutral: "plain and friendly", formal: "formal and polite" } as const;

/** Text for a reply. Saves nothing. Falls back to a short template when no model is available. */
export async function draftReplyText(dataId: string, reviewId: string): Promise<{ text: string; ai: boolean }> {
  const r = await getReview(dataId, reviewId);
  if (!r) throw new ReputationError("not_found", "Review not found", 404);
  const [org, settings] = await Promise.all([businessName(dataId), getSettings(dataId)]);
  const fallback = templateReply({ rating: r.rating, author: r.author_name, body: r.body }, org, settings.reply_signature);
  try {
    const raw = await meteredComplete(
      dataId,
      "generate",
      [
        {
          role: "system",
          content:
            `You draft public replies to customer reviews for ${org}. Tone: ${TONES[settings.reply_tone]}. Two to four sentences, in the language of the review. ` +
            `Thank the reviewer. For a low rating, apologise once without excuses and invite them to get in touch. Never offer refunds, discounts or anything of value, never ask for the review to be changed or removed, ` +
            `never argue, never add facts about the visit, never mention personal details beyond the first name, no links, no phone numbers. Output only the reply text.\n\n${UNTRUSTED_PREAMBLE}`,
        },
        { role: "user", content: `Rating: ${r.rating} of 5\n${wrapUntrusted("reviewer_name", r.author_name, { maxChars: 120 })}\n${wrapUntrusted("review_text", r.body ?? "(no text)", { maxChars: 3000 })}` },
      ],
      { temperature: 0.4, maxTokens: 300, tier: "fast" }
    );
    const text = cleanDraft(raw);
    if (!text) return { text: fallback, ai: false };
    return { text: settings.reply_signature ? `${text}\n\n${settings.reply_signature}` : text, ai: true };
  } catch (err) {
    logger.info("review draft used the template", { err: err instanceof Error ? err.message : String(err) });
    return { text: fallback, ai: false };
  }
}

/** Keep model output to plain text: no links, no leftover markers, bounded length. Empty when it is unusable. */
export function cleanDraft(raw: string): string {
  const t = raw.trim().replace(/^```[a-z]*\s*|\s*```$/g, "").replace(/^["“]|["”]$/g, "").trim();
  if (!t || /UNTRUSTED|https?:\/\/|www\./i.test(t)) return "";
  return t.slice(0, 1500);
}

/** Draft and keep it on the review for a person to read. A posted reply is left alone. */
export async function saveAiDraft(dataId: string, reviewId: string): Promise<ReviewDTO> {
  const d = await draftReplyText(dataId, reviewId);
  const r = await query<{ id: string }>(
    `UPDATE reputation_reviews SET reply_draft = $3, reply_by_ai = $4, reply_status = CASE WHEN reply_status IN ('none', 'failed') THEN 'draft' ELSE reply_status END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND reply_status IN ('none', 'draft', 'failed') RETURNING id`,
    [reviewId, dataId, d.text, d.ai]
  );
  if (r.length === 0) throw new ReputationError("already_replied", "This review already has a reply", 409);
  return (await getReview(dataId, reviewId)) as ReviewDTO;
}

export async function saveDraft(dataId: string, reviewId: string, text: string): Promise<ReviewDTO> {
  const clean = text.trim().slice(0, MAX_REPLY);
  const r = await query<{ id: string }>(
    `UPDATE reputation_reviews SET reply_draft = $3, reply_by_ai = FALSE, reply_status = CASE WHEN $3 = '' THEN 'none' ELSE 'draft' END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND reply_status IN ('none', 'draft', 'failed') RETURNING id`,
    [reviewId, dataId, clean]
  );
  if (r.length === 0) throw new ReputationError("already_replied", "This review already has a reply", 409);
  return (await getReview(dataId, reviewId)) as ReviewDTO;
}

/**
 * A person approves the exact text. Connected sources get it posted (claimed first, so two people cannot post twice);
 * manual and imported reviews just record what was answered elsewhere.
 */
export async function approveReply(dataId: string, reviewId: string, text: string, actor: string): Promise<ReviewDTO> {
  const clean = text.trim();
  if (clean.length < 2) throw new ReputationError("empty", "Write a reply first");
  if (clean.length > MAX_REPLY) throw new ReputationError("too_long", `Keep the reply under ${MAX_REPLY} characters`);
  if (!actor) throw new ReputationError("actor_required", "A person has to approve replies", 403);
  const cur = await getReviewRow(dataId, reviewId);
  if (!cur) throw new ReputationError("not_found", "Review not found", 404);
  const claimed = await queryOne<{ id: string; source_id: string; source_kind: string; external_id: string | null }>(
    `UPDATE reputation_reviews SET reply_status = 'posting', reply_text = $3, reply_approved_by = $4, reply_claimed_at = NOW(), reply_error = NULL, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND (reply_status IN ('none', 'draft', 'failed') OR (reply_status = 'posting' AND reply_claimed_at < NOW() - INTERVAL '10 minutes')) RETURNING id, source_id, source_kind, external_id`,
    [reviewId, dataId, clean, actor]
  );
  if (!claimed) throw new ReputationError("already_replied", "This review already has a reply", 409);
  try {
    if (reviewProvider(claimed.source_kind) && claimed.external_id) await sendReply(dataId, claimed.source_id, claimed.external_id, clean);
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 300) : "failed";
    await query(`UPDATE reputation_reviews SET reply_status = 'failed', reply_draft = reply_text, reply_text = NULL, reply_error = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND reply_status = 'posting'`, [reviewId, dataId, msg]);
    throw new ReputationError("post_failed", msg, 502);
  }
  await query(`UPDATE reputation_reviews SET reply_status = 'posted', reply_posted_at = NOW(), reply_draft = NULL, state = CASE WHEN state = 'new' THEN 'seen' ELSE state END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND reply_status = 'posting'`, [reviewId, dataId]);
  await emitEvent(dataId, { type: "review.reply_posted", entity: "review", entityId: reviewId, data: { rating: Number(cur.rating), approved_by: actor, source_kind: cur.source_kind } });
  return (await getReview(dataId, reviewId)) as ReviewDTO;
}
