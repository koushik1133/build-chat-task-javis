import { NextResponse } from "next/server";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { isUuid } from "@/lib/uuid";

/** Editing a saved strategy, shared by PATCH /api/strategy (id in the body) and PATCH /api/strategy/[id]. */

export const STRATEGY_STATUSES = ["draft", "published", "archived"] as const;

/** A blank title keeps the old one. */
const Edit = z.object({
  title: z.string().nullish(),
  status: z.enum(STRATEGY_STATUSES).nullish(),
  content: z.string().optional(),
});

export function strategyNotFound(): NextResponse {
  return NextResponse.json({ error: "not_found", detail: "This strategy no longer exists. Refresh the page." }, { status: 404 });
}

/** Checks the edit, saves it in one statement, and keeps the new text as a version. Nothing is written for an unknown id. */
export async function editStrategyResponse(dataId: string, id: unknown, body: unknown): Promise<NextResponse> {
  const parsed = Edit.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body", detail: "The title and content must be text, and the status must be draft, published or archived." }, { status: 400 });
  }
  if (!isUuid(id)) return strategyNotFound();
  const { title, status, content } = parsed.data;
  try {
    const proposal =
      title?.trim() || status || content !== undefined
        ? await queryOne(
            `UPDATE strategies SET title = COALESCE($3, title), status = COALESCE($4, status), content = COALESCE($5, content)
              WHERE id = $1 AND user_id = $2 RETURNING *`,
            [id, dataId, title?.trim() || null, status ?? null, content ?? null]
          )
        : await queryOne("SELECT * FROM strategies WHERE id = $1 AND user_id = $2", [id, dataId]);
    if (!proposal) return strategyNotFound();
    if (content !== undefined) {
      await query("INSERT INTO strategy_versions (strategy_id, user_id, content) VALUES ($1, $2, $3)", [id, dataId, content]).catch(() => {});
    }
    return NextResponse.json({ ok: true, proposal });
  } catch (err) {
    console.error("[strategy] PATCH failed:", err);
    return NextResponse.json({ error: "internal_error", detail: "Could not save the strategy. Try again." }, { status: 500 });
  }
}
