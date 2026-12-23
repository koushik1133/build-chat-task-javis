/** What can truthfully be said about a workspace's posts: how many there are, by state and by network. Pure. */

export interface PostRow {
  platform: string;
  status: string;
}

export interface PostCounts {
  summary: { total_posts: number; published: number; scheduled: number; failed: number };
  by_platform: Array<{ platform: string; posts: number; published: number }>;
}

export function countPosts(posts: ReadonlyArray<PostRow>): PostCounts {
  const count = (status: string) => posts.filter((p) => p.status === status).length;
  const platforms = new Map<string, { platform: string; posts: number; published: number }>();
  for (const p of posts) {
    const row = platforms.get(p.platform) ?? { platform: p.platform, posts: 0, published: 0 };
    row.posts++;
    if (p.status === "published") row.published++;
    platforms.set(p.platform, row);
  }
  return {
    summary: { total_posts: posts.length, published: count("published"), scheduled: count("scheduled"), failed: count("failed") },
    by_platform: [...platforms.values()],
  };
}
