import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TestimonialDTO } from "@/lib/engagement/reviews";
import { TestimonialList } from "../testimonials";

const item = (over: Partial<TestimonialDTO>): TestimonialDTO => ({ id: "t1", response_id: "r1", quote: "Lovely", author_name: "Ana P.", rating: 5, featured: false, published: true, created_at: "2026-01-01T00:00:00.000Z", ...over });
const html = (items: TestimonialDTO[]) => renderToStaticMarkup(createElement(TestimonialList, { items, error: null, onRetry: () => undefined, onChanged: () => undefined }));

describe("testimonials", () => {
  it("a published one can be edited and taken down", () => {
    expect(html([item({})])).toMatch(/Edit<.*Unpublish</);
  });
  it("one taken down can be published again", () => {
    const out = html([item({ published: false })]);
    expect(out).toContain("Not published");
    expect(out).toContain(">Publish<");
  });
});
