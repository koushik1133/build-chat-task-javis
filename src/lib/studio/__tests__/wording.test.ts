import { describe, expect, it } from "vitest";
import { composeSpec } from "../compose";
import { emptyBusinessData, type BusinessData } from "../data-types";
import { renderSite } from "../render";
import { businessLine } from "../wording";

const options = { appOrigin: "https://app.test", siteId: "3f8b7c1e-0000-4000-8000-000000000001", mode: "hosted" } as const;
const page = (data: BusinessData, over: Parameters<typeof composeSpec>[1] = {}) => renderSite(composeSpec(data, over), data, options);
const hero = (data: BusinessData) => composeSpec(data).pages[0].sections.find((s) => s.type === "hero")!;

describe("saved details read as written", () => {
  it.each([
    [{ industry: "salon", businessType: null, area: "United States" }, "Hair and beauty"],
    [{ industry: null, businessType: "restaurant", area: "Leeds" }, "Food and drink in Leeds"],
    [{ industry: "hair salon", businessType: "salon", area: null }, "Hair salon"],
    [{ industry: "other", businessType: null, area: "Leeds" }, "Based in Leeds"],
    [{ industry: "startup", businessType: null, area: "Other" }, null],
    [{ industry: null, businessType: null, area: null }, null],
  ])("%j", (data, line) => {
    expect(businessLine(data)).toBe(line);
  });

  it("opens a site with a phrase, never the stored codes", () => {
    const data = emptyBusinessData({ name: "Willow", industry: "salon", area: "United States" });
    expect(hero(data).eyebrow).toBe("Hair and beauty");
    expect(composeSpec(data).meta.tagline).toBe("Hair and beauty");
    expect(composeSpec(data).meta.description).toBe("Willow");
    const html = page(data);
    expect(html).not.toContain("salon ·");
    expect(html).not.toContain("United States");
  });

  it("opens with a score only when it is good and enough people gave one", () => {
    const data = (average: number, count: number) => emptyBusinessData({ name: "Willow", reviews: { average, count, items: [{ author: "Sam", rating: 5, text: "Lovely." }] } });
    const proof = (average: number, count: number) => page(data(average, count)).includes('class="proof"');
    expect(proof(5, 1)).toBe(false);
    expect(proof(4.8, 4)).toBe(false);
    expect(proof(3.4, 40)).toBe(false);
    expect(proof(4.6, 5)).toBe(true);
    expect(page(data(3.4, 2))).toContain("Lovely.");
  });

  it("never asks a visitor to call when there is no number", () => {
    const data = emptyBusinessData({ name: "Osteria", businessType: "restaurant", contact: { email: "hi@osteria.test", addresses: [{ name: "Osteria", address: "1 High Street" }] } });
    const spec = composeSpec(data);
    spec.pages[0].sections.find((s) => s.type === "visit")!.variant = "cards";
    const html = renderSite(spec, data, options);
    expect(html).toContain("Write to us");
    expect(html).not.toMatch(/>[^<]*\bcall\b[^<]*</i);
    spec.contact.phone = "+44 113 496 0000";
    expect(renderSite(spec, data, options)).toContain("Call or write");
  });
});
