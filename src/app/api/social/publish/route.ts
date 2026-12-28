import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { query } from "@/lib/dsql";
import { isPublishingConfigured, PUBLISHING_OFF } from "@/lib/social/upload-post";
import { publishingProfile } from "@/lib/user-integrations";
import { MAX_PER_RUN, publishDueForWorkspace } from "@/lib/social/publish-due";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * POST /api/social/publish
 *
 * Publishes every approved post that is due. Each post is attempted
 * independently: one platform rejection marks that post `failed` with the
 * reason and the rest of the queue still goes out. The background worker does
 * the same on its own; each post is claimed first, so neither sends it twice.
 */
export async function POST() {
  let scope;
  try { scope = await requireScope({ area: "social", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const due = await query<{ id: string }>(
    `SELECT id
     FROM social_posts
     WHERE user_id = $1 AND status = 'scheduled' AND scheduled_at <= NOW()
     ORDER BY scheduled_at ASC
     LIMIT ${MAX_PER_RUN}`,
    [scope.dataId]
  );

  if (due.length === 0) {
    return NextResponse.json({ published: 0, failed: 0, message: "No posts due for publishing." });
  }

  if (!isPublishingConfigured()) {
    return NextResponse.json(
      {
        error: PUBLISHING_OFF,
        due: due.length,
      },
      { status: 503 }
    );
  }

  // Each user publishes through their own upload-post profile.
  const { profile, disputed } = await publishingProfile(scope.dataId).catch(() => ({ profile: null, disputed: false }));
  if (disputed) {
    return NextResponse.json(
      {
        error: "Your publishing profile is also connected to another workspace, so nothing was posted. Ask the team that runs KernelHub to sort it out.",
        due: due.length,
      },
      { status: 409 }
    );
  }
  if (!profile) {
    return NextResponse.json(
      {
        error: "No publishing profile is connected yet. Ask the team that runs KernelHub to connect yours.",
        due: due.length,
      },
      { status: 409 }
    );
  }

  const { published, failed } = await publishDueForWorkspace(scope.dataId, profile, due.map((p) => p.id));

  return NextResponse.json({
    published: published.length,
    failed: failed.length,
    posts: published,
    errors: failed,
    message:
      failed.length === 0
        ? `${published.length} post(s) published.`
        : `${published.length} published, ${failed.length} failed.`,
  });
}

/** GET /api/social/publish — posts currently due. */
export async function GET() {
  let scope;
  try { scope = await requireScope({ area: "social", edit: false }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const pending = await query(
    `SELECT * FROM social_posts
     WHERE user_id = $1 AND status = 'scheduled' AND scheduled_at <= NOW()
     ORDER BY scheduled_at ASC`,
    [scope.dataId]
  );

  return NextResponse.json({ pending, configured: isPublishingConfigured() });
}
