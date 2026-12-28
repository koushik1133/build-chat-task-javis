import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PostCard, type SocialPost } from "@/components/social/post-card";

it("names every status, including a post on its way out", () => {
  const post = { id: "p1", platform: "x", content_type: "post", caption: "Hi", image_url: null, hashtags: null, scheduled_at: null, published_at: null, notes: null };
  const html = (status: SocialPost["status"]) => renderToStaticMarkup(React.createElement(PostCard, { post: { ...post, status } }));
  expect(html("publishing")).toContain("Publishing");
  expect(html("publishing")).not.toContain("Draft");
  expect(html("published")).toContain("Published");
});
