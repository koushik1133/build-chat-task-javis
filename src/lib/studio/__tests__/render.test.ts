import { describe, expect, it } from "vitest";
import { composeSpec } from "../compose";
import { emptyBusinessData, type BusinessData } from "../data-types";
import { renderSite, type RenderOptions } from "../render";
import { ART_DIRECTION_IDS, SECTION_CATALOG, SECTION_TYPES, SiteSpecSchema, variantsOf, type Section, type SiteSpec } from "../spec";

const EVIL = `<script>alert(1)</script>"'><img src=x onerror=alert(2)>`;
const SITE = "3f8b7c1e-0000-4000-8000-000000000001";
const options: RenderOptions = { appOrigin: "https://app.test", siteId: SITE, mode: "hosted" };

const day = new Date(Date.UTC(2027, 1, 3, 18)).toISOString();
const priced = { description: EVIL, priceMinor: 900, currency: "GBP" };

/** Every list filled, with hostile text and addresses in each field a person or a model could write. */
const hostile = (): BusinessData =>
  emptyBusinessData({
    orgSlug: "o", name: EVIL, description: EVIL, industry: EVIL, area: EVIL, currency: "GBP",
    brand: { logoUrl: "javascript:alert(3)", faviconUrl: null, primary: null, accent: null },
    contact: { email: "a@b.test", addresses: [{ name: EVIL, address: EVIL }] },
    hours: [{ weekday: 1, from: "09:00", to: "17:00" }],
    services: [{ ...priced, name: EVIL, slug: "s", durationMinutes: 30, url: "javascript:alert(4)" }],
    classes: [{ name: EVIL, startsAt: day, endsAt: day, priceMinor: 900, currency: "GBP", url: "javascript:alert(5)" }],
    menus: [{ name: EVIL, sections: [{ name: EVIL, items: [{ ...priced, name: EVIL, dietary: [EVIL], allergens: [EVIL] }] }] }],
    products: [{ ...priced, name: EVIL, imageUrl: "javascript:alert(6)", url: "/shop/o", inStock: false }],
    plans: [{ ...priced, name: EVIL, slug: "p", interval: "month", intervalCount: 1, benefits: [EVIL], url: "/join/o/p" }],
    events: [{ slug: "e", title: EVIL, summary: EVIL, startsAt: day, timezone: "UTC", venue: EVIL, address: EVIL, imageUrl: 'https://x.test/a.png"><script>', url: "data:text/html,x" }],
    courses: [{ slug: "c", title: EVIL, summary: EVIL, url: "/learn/o/c" }],
    campaigns: [{ slug: "g", title: EVIL, summary: EVIL, goalMinor: 100, raisedMinor: 50, currency: "GBP", imageUrl: null, url: "/give/o/g" }],
    charity: { legalName: EVIL, registrationNumber: EVIL },
    stays: [{ ...priced, name: EVIL, city: EVIL, imageUrl: null, url: "/stay/o/x" }],
    jobs: [{ slug: "j", title: EVIL, department: EVIL, location: EVIL, url: "/careers/o/j" }],
    reviews: { average: 5, count: 1, items: [{ author: EVIL, rating: 5, text: EVIL }] },
    team: [{ name: EVIL, role: EVIL }],
    links: { booking: "javascript:alert(7)", reviews: "/reviews/o" },
  });

function everyVariant(data: BusinessData, index: number): SiteSpec {
  const base = composeSpec(emptyBusinessData({ name: "Base" }), { artDirection: ART_DIRECTION_IDS[index % ART_DIRECTION_IDS.length] });
  const sections = SECTION_TYPES.map((type) => {
    const variants = variantsOf(type);
    const list = SECTION_CATALOG[type].data.length > 0;
    return {
      id: type, type, variant: variants[Math.min(index, variants.length - 1)], tone: "default",
      eyebrow: "<b>eyebrow</b>", heading: EVIL.slice(0, 140), body: EVIL, source: list ? "business" : "custom",
      items: list ? [] : [{ title: EVIL.slice(0, 120), text: EVIL }],
      actions: [{ kind: "feature", feature: "booking", label: "<i>Go</i>" }], hidden: false,
    } as Section;
  });
  const half = Math.ceil(sections.length / 2);
  return SiteSpecSchema.parse({
    ...base,
    meta: { ...base.meta, name: EVIL.slice(0, 80), tagline: EVIL.slice(0, 160), description: EVIL },
    form: { ...base.form, submitLabel: "<u>Send</u>" },
    footer: { note: EVIL },
    pages: [
      { id: "home", title: "Home", sections: sections.slice(0, half) },
      { id: "more", title: EVIL.slice(0, 80), navLabel: "<b>More</b>", sections: sections.slice(half) },
    ],
  });
}

/** Nothing a person typed may become markup, and no address may carry a script. */
function expectInert(html: string) {
  expect(html).not.toMatch(/<script/i);
  // Attribute names only: the escaped text inside quoted values is harmless.
  const tags = (html.match(/<[a-z][^<>]*>/gi) ?? []).map((tag) => tag.replace(/"[^"]*"/g, '""'));
  expect(tags.filter((tag) => /\son[a-z]+\s*=/i.test(tag))).toEqual([]);
  // The one data: address is our own empty favicon.
  expect(html.replace('<link rel="icon" href="data:,">', "").match(/(?:href|src|action)="\s*(?:javascript|data):[^"]{0,120}/gi)).toBeNull();
  expect(html).not.toContain("<b>eyebrow</b>");
  expect(html).not.toContain("<i>Go</i>");
}

describe("renderSite", () => {
  const most = Math.max(...SECTION_TYPES.map((t) => variantsOf(t).length));

  it.each([...Array(most).keys()])("keeps hostile text inert in layout set %i", (i) => {
    const data = hostile();
    const html = renderSite(everyVariant(data, i), data, options);
    expect(html).toContain("&lt;script&gt;");
    expectInert(html);
  });

  it("posts the form to this site's lead route, with a honeypot, and runs no script", () => {
    const data = emptyBusinessData({ name: "Acme" });
    const html = renderSite(composeSpec(data), data, options);
    expect(html).toContain(`action="https://app.test/api/leads/${SITE}"`);
    expect(html).toMatch(/<form[^>]*method="post"/i);
    expect(html).toContain('name="website"');
    expect(html).not.toMatch(/<script/i);
  });

  it("links a feature only when the workspace has it", () => {
    const without = emptyBusinessData({ name: "Acme" });
    expect(renderSite(composeSpec(without), without, options)).not.toContain("/book/acme");
    const withIt = emptyBusinessData({ name: "Acme", links: { booking: "/book/acme" } });
    expect(renderSite(composeSpec(withIt), withIt, options)).toContain('href="https://app.test/book/acme"');
  });

  it("adds the frame-local base only in the preview", () => {
    const data = emptyBusinessData({ name: "Acme" });
    const spec = composeSpec(data);
    expect(renderSite(spec, data, { ...options, mode: "preview" })).toContain('<base href="about:srcdoc">');
    expect(renderSite(spec, data, options)).not.toContain("<base");
  });

  it("carries the basics search engines read", () => {
    const data = emptyBusinessData({ name: "Acme", area: "Leeds", description: "We mend clocks." });
    const html = renderSite(composeSpec(data), data, options);
    expect(html).toMatch(/<title>[^<]*Acme/);
    expect(html).toMatch(/<meta name="description" content="We mend clocks\."/);
    expect(html).toContain('property="og:title"');
    expect(html).toContain("schema.org/");
    expect(html).toMatch(/<h1[ >]/);
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
  });

  it("leaves hidden sections and empty lists off the page", () => {
    const data = emptyBusinessData({ name: "Acme" });
    const spec = composeSpec(data);
    spec.pages[0].sections.push({ id: "reviews", type: "reviews", variant: variantsOf("reviews")[0], tone: "default", heading: "Raves", source: "business", data: "reviews", items: [], actions: [], hidden: false });
    spec.pages[0].sections.find((s) => s.type === "steps")!.hidden = true;
    const html = renderSite(spec, data, options);
    expect(html).not.toContain("Raves");
    expect(html).not.toContain("How it works");
  });
});

describe("prices with tax on a published site", () => {
  it("says what a price comes to only when tax is added on top", () => {
    const data = emptyBusinessData({
      name: "Acme", currency: "USD",
      services: [{ name: "Tune up", description: null, priceMinor: 9000, priceWithTaxMinor: 10800, currency: "USD", slug: "tune", durationMinutes: 60, url: "/book/acme/tune" }],
      products: [{ name: "Oil", description: null, priceMinor: 1200, currency: "USD", imageUrl: null, url: "/shop/acme", inStock: true }],
      links: { booking: "/book/acme/tune", shop: "/shop/acme" },
    });
    const html = renderSite(composeSpec(data), data, options);
    expect(html).toContain("$90 ($108 with tax)");
    expect(html).toContain("$12");
    expect(html).not.toMatch(/\$12[^<]*with tax/);
  });
});
