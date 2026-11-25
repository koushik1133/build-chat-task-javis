import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { draftReplyText } from "@/lib/reputation/replies";
import { getReview, listReviews, reputationSummary } from "@/lib/reputation/reviews";

/** Reputation tools: read the rating summary and draft a reply. Neither publishes anything; a person approves replies in the app. */

const fail = (error: string): ToolResult => ({ ok: false, summary: error, error });
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const SummaryInput = z.object({ limit: z.number().int().min(1).max(20).optional(), max_rating: z.number().int().min(1).max(5).optional() });
registerTool<z.infer<typeof SummaryInput>>({
  name: "reputation.summary",
  module: "reputation",
  description: "Read the review summary: average rating, last 30 days, monthly trend, rating spread, how many reviews wait for a reply, and the latest reviews (optionally only those at or below max_rating).",
  input: SummaryInput,
  parameters: {
    type: "object",
    properties: { limit: { type: "integer", description: "How many recent reviews to include (default 5)" }, max_rating: { type: "integer", description: "Only reviews with this rating or lower" } },
  },
  scope: "read",
  untrustedOutput: true,
  preview: () => "Read the review summary",
  async run(ctx, input) {
    try {
      const [s, recent] = await Promise.all([reputationSummary(ctx.userId), listReviews(ctx.userId, { maxRating: input.max_rating ?? null, limit: input.limit ?? 5 })]);
      return {
        ok: true,
        summary: s.total === 0 ? "No reviews yet" : `${s.total} reviews, average ${s.average ?? "n/a"}; last 30 days ${s.last_30_days.count} at ${s.last_30_days.average ?? "n/a"}; ${s.unreplied} waiting for a reply`,
        data: { summary: s, reviews: recent.map((r) => ({ id: r.id, rating: r.rating, author: r.author_name, body: r.body?.slice(0, 500) ?? null, reviewed_at: r.reviewed_at, source: r.source_name ?? r.source_kind, answered: r.reply_status === "posted" })) },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

const DraftInput = z.object({ review_id: z.string().min(1).max(100) });
registerTool<z.infer<typeof DraftInput>>({
  name: "reputation.draft_reply",
  module: "reputation",
  description: "Draft a public reply to one review. Returns text only: nothing is saved or published. A person has to approve a reply in the app.",
  input: DraftInput,
  parameters: { type: "object", properties: { review_id: { type: "string", description: "Review id from reputation.summary" } }, required: ["review_id"] },
  scope: "read",
  untrustedOutput: true,
  preview: (i) => `Draft a reply to review ${i.review_id}`,
  async run(ctx, input) {
    try {
      const review = await getReview(ctx.userId, input.review_id);
      if (!review) return fail("Review not found");
      const d = await draftReplyText(ctx.userId, review.id);
      return { ok: true, summary: "Draft ready. It is not published.", data: { review_id: review.id, rating: review.rating, draft: d.text, published: false } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
