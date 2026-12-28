import { describe, expect, it } from "vitest";
import { checkSpec, ideasFor } from "../advice";
import { composeSpec } from "../compose";
import { emptyBusinessData, type BusinessData } from "../data-types";
import { applyInstruction } from "../edit";
import { toneColors } from "../render/tones";
import type { SectionType, SiteSpec } from "../spec";
import { keepWidget, needsScripts } from "../store";
import { luminance } from "../theme";

const data = (): BusinessData =>
  emptyBusinessData({
    name: "Fern", businessType: "salon", description: "A small studio. We take our time.",
    services: [{ slug: "cut", name: "Cut", description: null, priceMinor: 4500, currency: "GBP", durationMinutes: 45, url: "/book/f/cut" }],
    hours: [{ weekday: 2, from: "09:00", to: "17:00" }],
    contact: { email: "hi@fern.test", addresses: [{ name: "Studio", address: "1 Ash Road" }] },
    reviews: { average: 5, count: 2, items: [{ author: "Sam", rating: 5, text: "Lovely." }] },
    links: { booking: "/book/f" },
  });

const sections = (s: SiteSpec) => s.pages.flatMap((p) => p.sections);
const find = (s: SiteSpec, type: SectionType) => sections(s).find((x) => x.type === type);
const without = (type: SectionType) => {
  const spec = composeSpec(data());
  spec.pages[0].sections = spec.pages[0].sections.filter((s) => s.type !== type);
  return spec;
};

describe("applyInstruction", () => {
  it("makes the hero darker and leaves the rest alone", () => {
    const base = composeSpec(data());
    const r = applyInstruction(base, "Make the hero darker", data());
    expect(r).toMatchObject({ changed: true, understood: true });
    const lum = (s: SiteSpec) => luminance(toneColors(s.brand.palette, find(s, "hero")!.tone).background);
    expect(lum(r.spec)).toBeLessThan(lum(base));
    expect(r.spec.brand).toEqual(base.brand);
    expect(sections(r.spec).slice(1)).toEqual(sections(base).slice(1));
    expect(applyInstruction(r.spec, "make the hero darker", data())).toMatchObject({ changed: false, understood: true });
  });

  it("darkens the whole site when no section is named", () => {
    const r = applyInstruction(composeSpec(data()), "make it darker", data());
    expect(r.spec.brand.mode).toBe("dark");
    expect(applyInstruction(r.spec, "make it lighter", data()).spec.brand.mode).toBe("light");
  });

  it("adds opening hours from the saved hours, above the contact form", () => {
    const r = applyInstruction(without("visit"), "add opening hours", data());
    const types = sections(r.spec).map((s) => s.type);
    expect(types.indexOf("visit")).toBe(types.indexOf("contact") - 1);
    expect(r.changed).toBe(true);
  });

  it("says so instead of inventing what the workspace does not have", () => {
    const bare = emptyBusinessData({ name: "Acme" });
    const r = applyInstruction(composeSpec(bare), "add reviews and opening hours", bare);
    expect(r).toMatchObject({ changed: false, understood: true });
    expect(r.notes.join(" ")).toContain("no published reviews");
    expect(r.notes.join(" ")).toContain("no opening hours");
  });

  it("writes FAQ answers only from saved facts", () => {
    const r = applyInstruction(composeSpec(data()), 'Add a "FAQ" section. It should look darker.', data());
    expect(find(r.spec, "faq")!.items.map((i) => i.title)).toContain("Where are you?");
    expect(r.spec.brand.mode).toBe("light");
  });

  it("hides, restores and moves sections", () => {
    const hidden = applyInstruction(composeSpec(data()), "remove the reviews", data());
    expect(find(hidden.spec, "reviews")!.hidden).toBe(true);
    expect(find(applyInstruction(hidden.spec, "show the reviews", data()).spec, "reviews")!.hidden).toBe(false);
    const moved = applyInstruction(composeSpec(data()), "move reviews to the top", data());
    expect(sections(moved.spec)[1].type).toBe("reviews");
  });

  it("changes look and words as asked", () => {
    const base = composeSpec(data());
    expect(applyInstruction(base, "use a green colour", data()).spec.brand.palette.primary).not.toBe(base.brand.palette.primary);
    expect(applyInstruction(base, "make it more compact", data()).spec.brand.spacing).not.toBe(base.brand.spacing);
    expect(applyInstruction(base, "different font", data()).spec.brand.fonts).not.toBe(base.brand.fonts);
    expect(find(applyInstruction(base, "change the headline to Cuts, colour and calm", data()).spec, "hero")!.heading).toBe("Cuts, colour and calm");
    expect(applyInstruction(base, "our phone number is 0113 496 0000", data()).spec.contact.phone).toBe("0113 496 0000");
  });

  it("leaves what it does not understand for the writer", () => {
    const base = composeSpec(data());
    expect(applyInstruction(base, "make the wording warmer", data())).toMatchObject({ changed: false, understood: false });
    expect(applyInstruction(base, "write a poem about our dog", data())).toMatchObject({ changed: false, understood: false });
  });
});

describe("ideas and checks", () => {
  it("suggests only what exists and is not already shown", () => {
    const titles = ideasFor(without("reviews"), data()).map((i) => i.title);
    expect(titles).toContain("Reviews");
    expect(titles).not.toContain("Menu");
    expect(titles).not.toContain("Services");
    for (const idea of ideasFor(without("reviews"), data())) {
      expect(applyInstruction(without("reviews"), `Add a "${idea.title}" section. ${idea.why}`, data()).changed).toBe(true);
    }
  });

  it("reports a page nobody can get in touch from", () => {
    const spec = composeSpec(emptyBusinessData({ name: "Acme" }));
    spec.form.enabled = false;
    expect(checkSpec(spec, emptyBusinessData())[0]).toMatchObject({ severity: "high" });
  });
});

describe("stored pages", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const widget = `<script async src="https://app.test/api/widget.js" data-site="${id}"></script>`;

  it("keeps the chat widget through a re-render, once", () => {
    const next = keepWidget(`<html><body>${widget}</body></html>`, "<html><body><p>new</p></body></html>", id);
    expect(next.match(/api\/widget\.js/g)).toHaveLength(1);
    expect(next.indexOf("widget.js")).toBeLessThan(next.indexOf("</body>"));
    expect(keepWidget(next, next, id)).toBe(next);
    expect(keepWidget("<html></html>", "<html><body></body></html>", id)).not.toContain("widget.js");
  });

  it("knows which pages need script", () => {
    expect(needsScripts("<p>hello</p>")).toBe(false);
    expect(needsScripts(widget)).toBe(true);
    expect(needsScripts('<button onclick="go()">x</button>')).toBe(true);
    expect(needsScripts("<p>turn it on = fine</p>")).toBe(false);
  });
});
