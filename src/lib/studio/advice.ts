/** Ideas and checks for a built site, worked out from the spec and the business data. No model, no cost. Pure. */
import { hasData, seedSection } from "./compose";
import { ART_DIRECTIONS } from "./art-direction";
import { featureHref, type BusinessData } from "./data-types";
import type { SectionType, SiteSpec } from "./spec";

export interface Idea {
  title: string;
  why: string;
}

export interface Finding {
  severity: "low" | "medium" | "high";
  title: string;
  explain: string;
  fix: string;
}

const IDEAS: Array<[SectionType, string, string]> = [
  ["reviews", "Reviews", "You have published reviews that visitors cannot see here yet."],
  ["visit", "Opening hours", "People check when and where to find you before they get in touch."],
  ["faq", "FAQ", "Answers the questions people would otherwise email you about."],
  ["team", "Team", "Shows visitors who they will be dealing with."],
  ["services", "Services", "Your services and prices are set up but not on the page."],
  ["menu", "Menu", "Your menu is published but not on the page."],
  ["products", "Products", "You have products on sale that the page does not show."],
  ["plans", "Memberships", "You sell memberships that the page does not offer."],
  ["classes", "Timetable", "You have classes coming up that visitors could book."],
  ["events", "Events", "You have upcoming events to promote."],
  ["causes", "Appeals", "You have an appeal running that people could give to."],
  ["courses", "Courses", "You have courses people could join."],
  ["jobs", "Jobs", "You are hiring, and this is an easy place to say so."],
  ["steps", "How it works", "Tells a new customer what happens after they get in touch."],
];

export function ideasFor(spec: SiteSpec, data: BusinessData): Idea[] {
  const shown = new Set(spec.pages.flatMap((p) => p.sections.filter((s) => !s.hidden).map((s) => s.type)));
  const direction = ART_DIRECTIONS[spec.brand.artDirection];
  return IDEAS.flatMap(([type, title, why]) => {
    if (shown.has(type)) return [];
    if (type === "faq") return data.contact.addresses.length || data.services.length || spec.contact.email ? [{ title, why }] : [];
    return seedSection(type, direction, data, true) ? [{ title, why }] : [];
  }).slice(0, 5);
}

export function checkSpec(spec: SiteSpec, data: BusinessData): Finding[] {
  const found: Finding[] = [];
  const sections = spec.pages.flatMap((p) => p.sections.filter((s) => !s.hidden));
  const form = spec.form.enabled && sections.some((s) => s.type === "contact");
  if (!form && !spec.contact.phone && !spec.contact.email) {
    found.push({ severity: "high", title: "Visitors cannot reach you", explain: "There is no contact form, phone number or email on the page.", fix: "Add contact form" });
  }
  if (!spec.contact.phone && !spec.contact.email) {
    found.push({ severity: "medium", title: "No phone number or email", explain: "Some people will not use a form.", fix: "Add them under Details." });
  }
  if (!spec.contact.address && data.contact.addresses.length === 0 && ["salon", "restaurant", "fitness", "retail"].includes(spec.brand.artDirection)) {
    found.push({ severity: "low", title: "No address", explain: "Customers may want to know where you are before they book.", fix: "Add it under Details." });
  }
  const empty = sections.filter((s) => s.source === "business" && s.data && !hasData(data, s.data));
  if (empty.length) {
    found.push({ severity: "low", title: "Some sections have nothing to show", explain: `Left off the public page until there is something in them: ${empty.map((s) => s.heading ?? s.type).join(", ")}.`, fix: "Add the items in your workspace, or hide the section." });
  }
  const dead = sections.flatMap((s) => s.actions).filter((a) => a.kind === "feature" && !featureHref(data, a.feature, a.slug));
  if (dead.length) {
    found.push({ severity: "medium", title: "A button has nowhere to go", explain: `"${dead[0].label}" points at something your workspace does not offer yet, so it is left off.`, fix: "Change the button under Sections." });
  }
  if (!spec.meta.description) {
    found.push({ severity: "low", title: "No search description", explain: "Search results would show whatever text they find first.", fix: "Add one under Details." });
  }
  return found;
}
