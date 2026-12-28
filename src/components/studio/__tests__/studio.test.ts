import { afterEach, describe, expect, it, vi } from "vitest";
import { composeSpec } from "@/lib/studio/compose";
import { emptyBusinessData } from "@/lib/studio/data-types";
import { renderSite } from "@/lib/studio/render";
import { ART_DIRECTION_IDS, SECTION_TYPES, SiteSpecSchema, type SiteSpec } from "@/lib/studio/spec";
import { ART_DIRECTIONS } from "@/lib/studio/art-direction";
import { readSite } from "../api";
import { push, redo, startHistory, undo } from "../history";
import { requestJson } from "../request";
import {
  addOptions, addSection, applyDirection, cleanSpec, findSection, foundSummary, moveSection, pickDirections,
  recolour, removeSection, reorderSection, specProblems, updateSection,
} from "../spec-edit";

const data = emptyBusinessData({
  name: "Northside Studio",
  orgSlug: "northside",
  description: "Haircuts and colour in the old town. We have been here since the market opened.",
  services: [{ name: "Cut", description: null, priceMinor: 2500, currency: "USD", slug: "cut", durationMinutes: 30, url: "/book/northside/cut" }],
  links: { booking: "/book/northside" },
});
const base = composeSpec(data);
const ids = (s: SiteSpec) => s.pages[0].sections.map((x) => x.id);
const valid = (s: SiteSpec) => SiteSpecSchema.safeParse(cleanSpec(s)).success;
const render = (s: SiteSpec) => renderSite(s, data, { appOrigin: "https://app.example", siteId: "s1", mode: "preview" });

describe("section editing", () => {
  it("moves and reorders without losing anything", () => {
    const second = ids(base)[1];
    const up = moveSection(base, second, -1);
    expect(ids(up)[0]).toBe(second);
    expect([...ids(up)].sort()).toEqual([...ids(base)].sort());
    expect(moveSection(base, ids(base)[0], -1)).toEqual(base);
    expect(ids(reorderSection(base, "home", 0, 2))[2]).toBe(ids(base)[0]);
    expect(valid(up)).toBe(true);
  });

  it("removes an emptied optional field instead of storing an empty string", () => {
    const next = updateSection(base, "hero", { heading: "" });
    expect(findSection(next, "hero")!.section).not.toHaveProperty("heading");
    expect(valid(next)).toBe(true);
  });

  it("drops buttons that pointed at a removed section, and keeps the last section", () => {
    const withLink = updateSection(base, "hero", { actions: [{ kind: "section", section: "contact", label: "Write" }] });
    const next = removeSection(withLink, "contact");
    expect(findSection(next, "contact")).toBeNull();
    expect(findSection(next, "hero")!.section.actions).toEqual([]);
    expect(valid(next)).toBe(true);
    const single = { ...base, pages: [{ ...base.pages[0], sections: [base.pages[0].sections[0]] }] };
    expect(removeSection(single, single.pages[0].sections[0].id)).toBe(single);
  });

  it("adds every offered section type as a valid, uniquely named section", () => {
    for (const option of addOptions(data)) {
      const added = addSection(base, data, "home", option.type);
      expect(Boolean(added), option.type).toBe(option.available);
      if (!added) continue;
      expect(valid(added.spec), option.type).toBe(true);
      expect(render(added.spec)).toContain("<!DOCTYPE html>");
    }
    expect(addOptions(data).find((o) => o.type === "menu")).toMatchObject({ available: false, needs: { href: "/restaurant" } });
    expect(addOptions(data)).toHaveLength(SECTION_TYPES.length - 1);
  });

  it("puts a new section above the contact form", () => {
    const added = addSection(base, data, "home", "faq")!;
    expect(ids(added.spec).indexOf(added.id)).toBeLessThan(ids(added.spec).indexOf("contact"));
  });
});

describe("style changes without a model", () => {
  it("restyles to every direction, keeping words and hidden sections", () => {
    const edited = updateSection(updateSection(base, "hero", { heading: "My own words" }), "contact", { hidden: true });
    for (const id of ART_DIRECTION_IDS) {
      const next = applyDirection(edited, data, id);
      expect(valid(next), id).toBe(true);
      expect(findSection(next, "hero")!.section.heading).toBe("My own words");
      expect(findSection(next, "contact")!.section.hidden).toBe(true);
      expect(ids(next)).toEqual(ids(base));
    }
  });

  it("keeps any chosen colour readable", () => {
    for (const primary of ["#ffffff", "#000000", "#ffff00", "#888888"]) {
      for (const mode of ["light", "dark"] as const) expect(valid(recolour(base, { primary, mode }))).toBe(true);
    }
  });

  it("offers three styles that open differently", () => {
    const picked = pickDirections(data);
    expect(new Set(picked).size).toBe(3);
    expect(new Set(picked.map((id) => ART_DIRECTIONS[id].variants.hero)).size).toBe(3);
    const pages = picked.map((id) => render(composeSpec(data, { artDirection: id })));
    expect(new Set(pages).size).toBe(3);
  });
});

describe("before saving", () => {
  it("names the section with a problem", () => {
    const bad = updateSection(base, "hero", { image: "http://insecure.example/a.png" });
    const [problem] = specProblems(bad);
    expect(problem.where).toBe("hero");
    expect(problem.message).toContain("https");
  });

  it("leaves out blank items and half-typed optional values", () => {
    const next = updateSection({ ...base, contact: { ...base.contact, phone: "  " } }, "hero", { items: [{ title: " " }], eyebrow: "   " });
    const clean = cleanSpec(next);
    expect(clean.contact).not.toHaveProperty("phone");
    expect(findSection(clean, "hero")!.section.items).toEqual([]);
    expect(specProblems(next)).toEqual([]);
  });

  it("reports a missing name in plain words", () => {
    const [problem] = specProblems({ ...base, meta: { ...base.meta, name: "" } });
    expect(problem.message).toBe("Business name cannot be empty");
  });
});

describe("what the start screen shows", () => {
  it("lists only what exists and says what is missing", () => {
    const { found, missing } = foundSummary(data);
    expect(found.map((f) => f.label)).toContain("Services");
    expect(found.map((f) => f.label)).not.toContain("Menu");
    expect(missing.map((m) => m.label)).toContain("A contact email");
    expect(foundSummary(emptyBusinessData()).missing.length).toBeGreaterThan(2);
  });
});

describe("undo and redo", () => {
  it("steps back and forward, collapsing quick typing in one field", () => {
    let h = startHistory("a");
    h = push(h, "ab", "name", 0);
    h = push(h, "abc", "name", 100);
    h = push(h, "abcd", "name", 5000);
    expect(h.past).toEqual(["a", "abc"]);
    h = undo(h);
    expect(h.present).toBe("abc");
    h = redo(h);
    expect(h.present).toBe("abcd");
    h = push(undo(h), "new", "", 6000);
    expect(h.future).toEqual([]);
    expect(undo(startHistory(1)).present).toBe(1);
  });
});

describe("talking to the server", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (status: number, body: string) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));

  it("shows the server's message and never a raw page", async () => {
    reply(503, JSON.stringify({ error: "AI is not set up.", code: "llm_not_configured" }));
    await expect(requestJson("/x")).rejects.toMatchObject({ message: "AI is not set up.", code: "llm_not_configured" });
    reply(500, "<html>stack trace</html>");
    await expect(requestJson("/x")).rejects.toMatchObject({ message: "Something went wrong (500). Try again." });
  });

  it("reads a stored site, with or without a spec", () => {
    const row = { id: "1", title: "T", html: "<!doctype html>", spec: JSON.stringify(base), published_slug: "t", updated_at: "2026-01-01T00:00:00Z" };
    expect(readSite(row)).toMatchObject({ publishedSlug: "t", spec: { version: 1 } });
    expect(readSite({ ...row, spec: null }).spec).toBeNull();
    expect(readSite({ ...row, spec: "{broken" }).spec).toBeNull();
    expect(readSite({ ...row, spec: base }).spec).not.toBeNull();
  });
});
