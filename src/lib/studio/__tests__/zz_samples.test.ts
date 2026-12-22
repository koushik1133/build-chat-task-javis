import { mkdirSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { composeSpec } from "../compose";
import { emptyBusinessData, type BusinessData } from "../data-types";
import { renderSite } from "../render";
import { SiteSpecSchema, SECTION_TYPES, variantsOf, type SiteSpec } from "../spec";

const OUT = "/private/tmp/claude-501/s/939266862097/scratchpad/studio-review/samples";
const soon = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const p = { priceMinor: 4500, currency: "GBP" };
const salon = emptyBusinessData({
  orgSlug: "n", name: "Northside Studio", industry: "Hair salon", area: "Old Town", currency: "GBP",
  description: "Haircuts and colour in the old town. We take time with every client and never double book.",
  contact: { email: "hello@northside.example", addresses: [{ name: "Shop", address: "12 Castle Street, Old Town, YO1 7AB" }] },
  hours: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, from: "09:00", to: "18:00" })),
  services: ["Cut and finish", "Full colour", "Balayage", "Children's cut"].map((name, i) => ({ ...p, name, slug: `s${i}`, description: "Includes a wash and consultation.", durationMinutes: 45, url: "/book/n/s" })),
  reviews: { average: 4.9, count: 31, items: [1, 2, 3].map((i) => ({ author: `Priya ${i}`, rating: 5, text: "Best cut I have had in years, they listened to what I wanted." })) },
  team: [{ name: "Alex Morgan", role: "Senior stylist" }, { name: "Sam Lee", role: "Colourist" }],
  links: { booking: "/book/n/s", reviews: "/reviews/n" },
});
const long = "Supercalifragilisticexpialidociousandthensomemoreletterswithoutanyspaces";
const stress = emptyBusinessData({
  name: long, description: `${long} ${long}.`, industry: long, area: long, contact: { email: `${"a".repeat(60)}@${"b".repeat(60)}.example`, addresses: [{ name: long, address: long + long }] },
  services: [{ ...p, name: long, slug: "x", description: long, durationMinutes: 600, url: "/book/n/s" }],
  products: [{ ...p, priceMinor: 123456789012, name: long, description: null, imageUrl: null, url: "/shop/x", inStock: false }],
  plans: [{ ...p, name: long, slug: "p", description: long, interval: "month", intervalCount: 3, benefits: [long], url: "/join/x" }],
  events: [{ slug: "e", title: long, summary: long, startsAt: soon(3), timezone: "UTC", venue: long, address: long, imageUrl: null, url: "/events/x" }],
  classes: [{ name: long, startsAt: soon(2), endsAt: soon(2), ...p, url: "/book/x" }],
  links: { booking: "/book/x", shop: "/shop/x", join: "/join/x", events: "/events/x", classes: "/book/x" },
});
const rtl = emptyBusinessData({ name: "صالون الشمال", description: "قص وصبغ الشعر في المدينة القديمة. نأخذ وقتنا مع كل زبون.", locale: "ar", contact: { email: "a@b.example", addresses: [{ name: "x", address: "شارع القلعة ١٢" }] }, hours: salon.hours, services: salon.services, links: salon.links });

const everything = (i: number): SiteSpec => {
  const base = composeSpec(stress, { includeTeam: true });
  const sections = SECTION_TYPES.filter((t) => t !== "hero").map((type) => {
    const v = variantsOf(type);
    const listed = ["menu", "products", "plans", "classes", "events", "courses", "causes", "stays", "jobs", "reviews", "team", "visit"].includes(type) || type === "services";
    return { id: type, type, variant: v[Math.min(i, v.length - 1)], tone: "default", heading: long, body: long, source: listed ? "business" : "custom", items: listed ? [] : [{ title: long, text: long }, { title: long, text: long }, { title: "Short" }], actions: [{ kind: "section", section: "contact", label: long.slice(0, 40) }], hidden: false };
  });
  return SiteSpecSchema.parse({ ...base, pages: [{ id: "home", title: "Home", sections: [base.pages[0].sections[0], ...sections.slice(0, 19)] }] });
};

it("samples", () => {
  mkdirSync(OUT, { recursive: true });
  const write = (name: string, spec: SiteSpec, data: BusinessData) => writeFileSync(`${OUT}/${name}.html`, renderSite(spec, data, { appOrigin: "http://localhost:3001", siteId: "3f8b7c1e-0000-4000-8000-000000000001", mode: "hosted" }));
  write("salon", composeSpec(salon, { includeTeam: true }), salon);
  write("trades", composeSpec(salon, { artDirection: "trades" }), salon);
  write("events-dark", composeSpec(salon, { artDirection: "events" }), salon);
  write("stress", composeSpec(stress), stress);
  write("stress-all-0", everything(0), stress);
  write("stress-all-1", everything(1), stress);
  write("stress-all-2", everything(2), stress);
  write("rtl", composeSpec(rtl), rtl);
  write("bare", composeSpec(emptyBusinessData({ name: "Jo" })), emptyBusinessData({ name: "Jo" }));
});
