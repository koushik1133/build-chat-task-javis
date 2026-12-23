import { describe, expect, it } from "vitest";
import { countPosts } from "../stats";

describe("social results", () => {
  it("reports only what can be counted, with no views or reactions", () => {
    const out = countPosts([
      { platform: "instagram", status: "published" },
      { platform: "instagram", status: "draft" },
      { platform: "x", status: "scheduled" },
      { platform: "x", status: "failed" },
    ]);
    expect(out.summary).toEqual({ total_posts: 4, published: 1, scheduled: 1, failed: 1 });
    expect(out.by_platform).toEqual([{ platform: "instagram", posts: 2, published: 1 }, { platform: "x", posts: 2, published: 0 }]);
    expect(JSON.stringify(out)).not.toMatch(/impression|engagement|click|share|rate/);
  });

  it("is empty when there are no posts", () => {
    expect(countPosts([])).toEqual({ summary: { total_posts: 0, published: 0, scheduled: 0, failed: 0 }, by_platform: [] });
  });
});
