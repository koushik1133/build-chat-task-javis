import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { publishingProfile } from "@/lib/user-integrations";
import { isPublishingConfigured, PUBLISHING_UNFINISHED, publishPost } from "./upload-post";

/**
 * Publishing of approved posts whose time has come, shared by the Publish button and the background worker.
 *
 * A post is claimed (`scheduled` → `publishing`) before anything is sent, so two callers can never send it twice.
 * A claim that was never finished is not sent again: nobody can tell whether the network took it, so it is marked
 * failed and a person decides.
 */

/** Guard rail so one run can't sit in the publish loop indefinitely. */
export const MAX_PER_RUN = 25;
/** The worker leaves older posts for a person: news from last week should not go out by surprise. */
const WORKER_MAX_AGE_HOURS = 48;
const CLAIM_STALE_MINUTES = 10;

interface ClaimedPost {
  id: string;
  platform: string;
  caption: string;
  image_url: string | null;
}

export interface PublishDueResult {
  published: string[];
  failed: { id: string; error: string }[];
}

/** Publish these posts through the workspace's own profile. One rejection marks that post failed and the rest still go. */
async function publishPosts(dataId: string, profile: string, ids: string[], until: number, out: PublishDueResult): Promise<void> {
  for (const id of ids) {
    if (Date.now() >= until) return;
    const post = await withRetry(() =>
      queryOne<ClaimedPost>(
        `UPDATE social_posts SET status = 'publishing', updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND status = 'scheduled' AND scheduled_at <= NOW()
          RETURNING id, platform, caption, image_url`,
        [id, dataId]
      )
    );
    if (!post) continue; // another run took it, or it was changed meanwhile
    const result = await publishPost({ profile, platforms: [post.platform], caption: post.caption, imageUrl: post.image_url });

    if (result.ok) {
      await query(
        `UPDATE social_posts
         SET status = 'published', published_at = NOW(), platform_post_id = $2,
             publish_error = NULL, updated_at = NOW()
         WHERE id = $1 AND user_id = $3`,
        [post.id, result.postId ?? null, dataId]
      );
      out.published.push(post.id);
      void emitEvent(dataId, { type: "social.post.published", entity: "social_post", entityId: post.id, data: { platform: post.platform, platformPostId: result.postId ?? null } });
    } else {
      const message = result.error ?? "Unknown publishing error";
      await query(
        `UPDATE social_posts
         SET status = 'failed', publish_error = $2, updated_at = NOW()
         WHERE id = $1 AND user_id = $3`,
        [post.id, message.slice(0, 500), dataId]
      );
      out.failed.push({ id: post.id, error: message });
      void emitEvent(dataId, { type: "social.post.failed", entity: "social_post", entityId: post.id, data: { platform: post.platform, error: message.slice(0, 500) } });
    }
  }
}

/** Everything due in one workspace (the Publish button). What does not fit in one request is left for the worker. */
export async function publishDueForWorkspace(dataId: string, profile: string, ids: string[]): Promise<PublishDueResult> {
  const out: PublishDueResult = { published: [], failed: [] };
  await publishPosts(dataId, profile, ids, Date.now() + 28_000, out);
  return out;
}

/** Background worker: due posts of every workspace that has a publishing profile. Starts no new post after `until`. */
export async function publishDuePosts(until: number): Promise<PublishDueResult> {
  const out: PublishDueResult = { published: [], failed: [] };
  await query(
    `UPDATE social_posts SET status = 'failed', publish_error = $1, updated_at = NOW()
      WHERE status = 'publishing' AND updated_at < NOW() - INTERVAL '${CLAIM_STALE_MINUTES} minutes'`,
    [PUBLISHING_UNFINISHED]
  );
  if (!isPublishingConfigured()) return out;
  // One post from each workspace in turn, so a long queue in one does not hold up the others.
  const due = await query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM (
       SELECT p.id, p.user_id, p.scheduled_at,
              ROW_NUMBER() OVER (PARTITION BY p.user_id ORDER BY p.scheduled_at, p.id) AS turn
         FROM social_posts p JOIN user_integrations i ON i.user_id = p.user_id
        WHERE p.status = 'scheduled' AND p.scheduled_at <= NOW() AND p.scheduled_at > NOW() - INTERVAL '${WORKER_MAX_AGE_HOURS} hours'
          AND TRIM(COALESCE(i.upload_post_profile, '')) <> ''
     ) q ORDER BY turn, scheduled_at LIMIT ${MAX_PER_RUN}`
  );
  for (const post of due) {
    if (Date.now() >= until) break;
    try {
      const { profile, disputed } = await publishingProfile(post.user_id);
      if (!profile || disputed) continue; // stays scheduled; the Publish button explains why
      await publishPosts(post.user_id, profile, [post.id], until, out);
    } catch (err) {
      console.error(`[social] publishing ${post.id} failed:`, err);
    }
  }
  return out;
}
