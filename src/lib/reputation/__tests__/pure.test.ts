import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/dsql", () => ({ query: vi.fn(), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn(), transaction: vi.fn() }));

import { createReviewState, verifyReviewState } from "../oauth";
import { contentKey, csvToReviews, parseRating, ratingTrend, safeHttpsUrl, templateReply } from "../pure";
import { cleanDraft } from "../replies";

describe("ratings", () => {
  it("reads common shapes", () => {
    expect(["4", "4.6", "4,4", "8/10", "★★★", "FIVE", "0", "6", "x", ""].map(parseRating)).toEqual([4, 5, 4, 4, 3, 5, null, null, null, null]);
  });
  it("buckets by month with empty months", () => {
    const t = ratingTrend([{ rating: 5, reviewed_at: "2026-03-02T00:00:00Z" }, { rating: 2, reviewed_at: "2026-03-20T00:00:00Z" }], 3, new Date("2026-04-10T00:00:00Z"));
    expect(t).toEqual([{ month: "2026-02", count: 0, average: null }, { month: "2026-03", count: 2, average: 3.5 }, { month: "2026-04", count: 0, average: null }]);
  });
});

describe("csv", () => {
  it("maps columns by name and reports bad rows", () => {
    const r = csvToReviews(["Date", "Reviewer", "Stars", "Comment"], [["2026-01-05", "Ana", "5", "Great"], ["2026-01-06", "Ben", "nope", ""], ["not a date", "Cy", "3", ""]], new Date("2026-02-01T00:00:00Z"));
    expect(r.reviews).toEqual([{ author: "Ana", rating: 5, body: "Great", reviewed_at: "2026-01-05T00:00:00.000Z" }]);
    expect(r.errors.map((e) => e.row)).toEqual([3, 4]);
  });
  it("needs a rating column", () => {
    expect(csvToReviews(["name"], [["Ana"]], new Date()).errors).toHaveLength(1);
  });
  it("the same review has the same key whatever its spacing", () => {
    const base = { sourceId: "s", author: "Ana B", rating: 5, body: "So good", reviewedAt: "2026-01-05T09:00:00Z" };
    expect(contentKey(base)).toBe(contentKey({ ...base, author: " ana  b ", body: "so  GOOD", reviewedAt: "2026-01-05T18:00:00Z" }));
    expect(contentKey(base)).not.toBe(contentKey({ ...base, rating: 4 }));
  });
});

describe("safety", () => {
  it("only https links are shown", () => {
    expect(safeHttpsUrl("https://example.test/r")).toBe("https://example.test/r");
    expect(safeHttpsUrl("http://example.test")).toBeNull();
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpsUrl("https://a:b@example.test")).toBeNull();
  });
  it("drafts with links or markers are refused", () => {
    expect(cleanDraft("Visit https://evil.test now")).toBe("");
    expect(cleanDraft("<<<UNTRUSTED:x")).toBe("");
    expect(cleanDraft('"Thank you, Ana."')).toBe("Thank you, Ana.");
  });
  it("the fallback reply apologises for a low rating and offers nothing", () => {
    const t = templateReply({ rating: 1, author: "Ben K", body: "bad" }, "Acme", null);
    expect(t).toMatch(/sorry/);
    expect(t).not.toMatch(/refund|discount/i);
  });
  it("oauth state is bound to the org, the cookie and ten minutes", () => {
    const s = createReviewState("org-a", 1_000_000);
    expect(verifyReviewState(s, s, "org-a", 1_000_500)).toBe(true);
    expect(verifyReviewState(s, s, "org-b", 1_000_500)).toBe(false);
    expect(verifyReviewState(s, `${s}x`, "org-a", 1_000_500)).toBe(false);
    expect(verifyReviewState(s, s, "org-a", 1_000_000 + 11 * 60_000)).toBe(false);
  });
});
