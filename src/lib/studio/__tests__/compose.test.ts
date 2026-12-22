import { describe, expect, it } from "vitest";
import { applyAiDraft, briefForAi, composeSpec } from "../compose";
import { detectArtDirection } from "../art-direction";
import { emptyBusinessData, featureHref, type BusinessData } from "../data-types";
import { SiteSpecSchema, type Section, type SiteSpec } from "../spec";

const service = (name: string) => ({ slug: name.toLowerCase(), name, description: null, priceMinor: 4500, currency: "GBP", durationMinutes: 45, url: `/book/s/${name.toLowerCase()}` });

const salon = (): BusinessData =>
  emptyBusinessData({
    orgSlug: "s", name: "Fern & Co", businessType: "salon", area: "Leeds", currency: "GBP",
    description: "A small hair studio. We have looked after the same streets for years and take our time with every head.",
    services: [service("Cut"), service("Colour")],
    reviews: { average: 4.9, count: 12, items: [{ author: "Sam P.", rating: 5, text: "Lovely." }] },
    team: [{ name: "Robin Ash", role: "Stylist" }],
    links: { booking: "/book/s/cut", reviews: "/reviews/s" },
  });

const sections = (s: SiteSpec) => s.pages.flatMap((p) => p.sections);
const find = (s: SiteSpec, type: Section["type"]) => sections(s).find((x) => x.type === type);

describe("composeSpec (no model)", () => {
  it("builds a valid site from nothing but a name", () => {
    const spec = composeSpec(emptyBusinessData({ name: "Acme" }));
    expect(SiteSpecSchema.safeParse(spec).success).toBe(true);
    expect(sections(spec).map((s) => s.type)).toEqual(["hero", "steps", "contact"]);
  });

  it("uses live data sections and only those with something to show", () => {
    const spec = composeSpec(salon());
    expect(sections(spec).map((s) => s.type)).toEqual(["hero", "services", "about", "reviews", "contact"]);
    expect(find(spec, "services")).toMatchObject({ source: "business", data: "services", variant: "price-list", items: [] });
    expect(spec.nav.cta).toEqual({ kind: "feature", feature: "booking", label: "Book an appointment" });
    expect(spec.brand.artDirection).toBe("salon");
  });

  it("publishes staff only when asked, and never invents figures or reviews", () => {
    expect(find(composeSpec(salon()), "team")).toBeUndefined();
    expect(JSON.stringify(composeSpec(salon()))).not.toContain("Robin");
    expect(find(composeSpec(salon(), { includeTeam: true }), "team")).toMatchObject({ source: "business" });
    expect(find(composeSpec(emptyBusinessData({ name: "A" })), "reviews")).toBeUndefined();
    expect(find(composeSpec(emptyBusinessData({ name: "A" })), "stats")).toBeUndefined();
  });

  it("uses the workspace's own brand colour when it has one", () => {
    const spec = composeSpec(emptyBusinessData({ name: "A", brand: { logoUrl: null, faviconUrl: null, primary: "#0a7d55", accent: null } }));
    expect(spec.brand.palette.primary).toBe("#0a7d55");
  });

  it("picks an art direction from the business, whatever its trade", () => {
    const of = (industry: string, over: Partial<BusinessData> = {}) => detectArtDirection(emptyBusinessData({ name: "X", industry, ...over }));
    expect(of("Plumbing and heating")).toBe("trades");
    expect(of("Primary school")).toBe("education");
    expect(of("Registered charity")).toBe("nonprofit");
    expect(of("Management consulting")).toBe("consultant");
    expect(of("Café")).toBe("restaurant");
    expect(of("Hair salon")).toBe("salon");
    expect(of("Dental clinic")).toBe("health");
    expect(of("Space logistics")).toBe("general");
    expect(of("Anything", { businessType: "fitness" })).toBe("fitness");
    expect(detectArtDirection(emptyBusinessData({ name: "Fern", industry: "Hair salon", description: "Family run, from our garden shed." }))).toBe("salon");
  });

  it("drops a feature button the business cannot honour", () => {
    expect(featureHref(salon(), "give")).toBeNull();
    expect(featureHref(salon(), "booking", "colour")).toBe("/book/s/colour");
    expect(featureHref(salon(), "booking", "gone")).toBe("/book/s/cut");
  });
});

describe("applyAiDraft", () => {
  const base = composeSpec(salon());
  const draft = (list: unknown[], extra: Record<string, unknown> = {}) => ({ ...extra, pages: [{ sections: list }] });

  it("takes wording, layout and colour from the model", () => {
    const { spec, changed } = applyAiDraft(base, draft(
      [{ type: "hero", variant: "editorial", heading: "Hair, unhurried" }, { type: "services", variant: "cards", tone: "contrast" }, { type: "faq", items: [{ title: "Do you take walk-ins?", text: "Ask us." }] }],
      { brand: { primary: "#336699", shape: "sharp" }, meta: { tagline: "Slow hair" } },
    ), salon());
    expect(changed).toBe(true);
    expect(SiteSpecSchema.safeParse(spec).success).toBe(true);
    expect(find(spec, "hero")).toMatchObject({ variant: "editorial", heading: "Hair, unhurried", actions: find(base, "hero")!.actions });
    expect(find(spec, "services")).toMatchObject({ variant: "cards", tone: "contrast", source: "business" });
    expect(find(spec, "faq")!.items).toHaveLength(1);
    expect(find(spec, "contact")).toBeDefined();
    expect(spec.brand).toMatchObject({ shape: "sharp", artDirection: "salon" });
    expect(spec.meta.tagline).toBe("Slow hair");
  });

  it("never lets the model set reviews, figures, prices, contacts, images or addresses", () => {
    const { spec } = applyAiDraft(base, draft(
      [
        { type: "hero", image: "https://evil.test/x.png", actions: [{ kind: "url", url: "https://evil.test", label: "Go" }, { kind: "feature", feature: "give", label: "Give" }] },
        { type: "reviews", source: "custom", items: [{ title: "Best ever", text: "Invented" }] },
        { type: "stats", items: [{ title: "10,000 clients" }] },
        { type: "services", source: "custom", items: [{ title: "Cut", price: "£1" }] },
        { type: "team", items: [{ title: "Made Up" }] },
      ],
      { contact: { phone: "+1 555 000 0000", email: "evil@evil.test" }, form: { enabled: false }, meta: { logo: "https://evil.test/l.png" } },
    ), salon());
    const json = JSON.stringify(spec);
    for (const bad of ["evil", "Invented", "10,000", "£1", "Made Up", "555"]) expect(json).not.toContain(bad);
    expect(spec.form).toEqual(base.form);
    expect(find(spec, "hero")!.actions).toEqual(find(base, "hero")!.actions);
    expect(find(spec, "services")!.source).toBe("business");
  });

  it("keeps what the owner typed when the model rewrites a site", () => {
    const owned = structuredClone(base);
    owned.contact.phone = "+44 113 496 0000";
    owned.pages[0].sections.push({ id: "extras", type: "features", variant: "checklist", tone: "default", source: "custom", items: [{ title: "Parking", price: "Free" }], actions: [], hidden: false });
    owned.pages[0].sections.push({ id: "note", type: "text", variant: "prose", tone: "default", source: "custom", body: "Closed in May", items: [], actions: [], hidden: true });
    const { spec } = applyAiDraft(owned, draft([{ id: "extras", type: "features", items: [{ title: "Parking", text: "Behind the shop" }] }]), salon());
    expect(spec.contact.phone).toBe("+44 113 496 0000");
    expect(find(spec, "features")!.items[0]).toEqual({ title: "Parking", price: "Free", text: "Behind the shop" });
    expect(sections(spec).map((s) => s.type)).toEqual(["hero", "features", "contact", "text"]);
    expect(find(spec, "text")!.hidden).toBe(true);
  });

  it("survives any shape of reply without breaking the site", () => {
    for (const reply of [null, 7, "nonsense", [], {}, { pages: "x" }, { pages: [null, { sections: [1, { type: "nope" }] }] }, { brand: { primary: "blue", fonts: "comic" } }]) {
      const out = applyAiDraft(base, reply, salon());
      expect(out.changed).toBe(false);
      expect(out.spec).toEqual(base);
    }
    const long = applyAiDraft(base, draft([{ type: "hero", heading: "h".repeat(5000), body: "b".repeat(9000) }]), salon());
    expect(long.changed).toBe(true);
    expect(SiteSpecSchema.safeParse(long.spec).success).toBe(true);
  });

  it("gives the model facts without reviews' text or staff names", () => {
    const brief = briefForAi(salon());
    expect(brief).toContain("Fern & Co");
    expect(brief).toContain("Cut; Colour");
    expect(brief).not.toMatch(/Lovely|Robin|Sam P/);
  });
});
