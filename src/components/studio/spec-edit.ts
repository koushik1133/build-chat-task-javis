/**
 * Every change the editor makes to a site, as pure functions from spec to spec. No model is involved: switching a
 * layout, a style or a colour is instant.
 */
import { ART_DIRECTIONS, detectArtDirection } from "@/lib/studio/art-direction";
import { composeSpec } from "@/lib/studio/compose";
import type { BusinessData } from "@/lib/studio/data-types";
import {
  ART_DIRECTION_IDS, LIMITS, SECTION_CATALOG, SECTION_TYPES, SiteSpecSchema,
  type ArtDirectionId, type DataKey, type Item, type Link, type Page, type Section, type SectionType, type SiteSpec,
} from "@/lib/studio/spec";
import { safeImageSrc } from "@/lib/studio/safety";
import { kindWords } from "@/lib/studio/wording";
import { derivePalette, type Mode } from "@/lib/studio/theme";

const mapSections = (spec: SiteSpec, fn: (s: Section) => Section): SiteSpec => ({
  ...spec,
  pages: spec.pages.map((p) => ({ ...p, sections: p.sections.map(fn) })),
});

export function findSection(spec: SiteSpec, id: string): { page: Page; section: Section; index: number } | null {
  for (const page of spec.pages) {
    const index = page.sections.findIndex((s) => s.id === id);
    if (index >= 0) return { page, section: page.sections[index], index };
  }
  return null;
}

export function updateSection(spec: SiteSpec, id: string, patch: Partial<Omit<Section, "id" | "type">>): SiteSpec {
  return mapSections(spec, (s) => {
    if (s.id !== id) return s;
    const next: Section = { ...s, ...patch };
    // An emptied optional field is removed, not stored as "".
    for (const key of ["eyebrow", "heading", "body", "image", "limit", "data"] as const) {
      if (next[key] === "" || next[key] === undefined) delete next[key];
    }
    return next;
  });
}

/** Move a section up (-1) or down (1) within its page. */
export function moveSection(spec: SiteSpec, id: string, by: -1 | 1): SiteSpec {
  const hit = findSection(spec, id);
  if (!hit) return spec;
  return reorderSection(spec, hit.page.id, hit.index, hit.index + by);
}

export function reorderSection(spec: SiteSpec, pageId: string, from: number, to: number): SiteSpec {
  return {
    ...spec,
    pages: spec.pages.map((p) => {
      if (p.id !== pageId || from === to || from < 0 || to < 0 || from >= p.sections.length || to >= p.sections.length) return p;
      const sections = [...p.sections];
      const [moved] = sections.splice(from, 1);
      sections.splice(to, 0, moved);
      return { ...p, sections };
    }),
  };
}

/** Drop buttons that point at a section or page that no longer exists. */
function pruneLinks(spec: SiteSpec): SiteSpec {
  const sections = new Set(spec.pages.flatMap((p) => p.sections.map((s) => s.id)));
  const pages = new Set(spec.pages.map((p) => p.id));
  const live = (l: Link) => (l.kind === "section" ? sections.has(l.section) : l.kind === "page" ? pages.has(l.page) : true);
  return {
    ...spec,
    nav: spec.nav.cta && live(spec.nav.cta) ? spec.nav : {},
    pages: spec.pages.map((p) => ({
      ...p,
      sections: p.sections.map((s) => ({
        ...s,
        actions: s.actions.filter(live),
        items: s.items.map((i) => {
          if (!i.link || live(i.link)) return i;
          const rest = { ...i };
          delete rest.link;
          return rest;
        }),
      })),
    })),
  };
}

/** Remove a section. A page is never left empty. */
export function removeSection(spec: SiteSpec, id: string): SiteSpec {
  const hit = findSection(spec, id);
  if (!hit || hit.page.sections.length <= 1) return spec;
  return pruneLinks({
    ...spec,
    pages: spec.pages.map((p) => (p.id === hit.page.id ? { ...p, sections: p.sections.filter((s) => s.id !== id) } : p)),
  });
}

function freshId(spec: SiteSpec, wanted: string): string {
  const used = new Set(spec.pages.flatMap((p) => p.sections.map((s) => s.id)));
  let id = wanted;
  for (let n = 2; used.has(id); n++) id = `${wanted.slice(0, 36)}-${n}`;
  return id;
}

export function hasList(data: BusinessData, key: DataKey): boolean {
  if (key === "reviews") return data.reviews.items.length > 0;
  if (key === "hours") return data.hours.length > 0 || data.contact.addresses.length > 0;
  return data[key].length > 0;
}

/** Where the owner fills a list the site can show. */
export const DATA_SOURCES: Record<DataKey, { label: string; href: string }> = {
  services: { label: "services you can book", href: "/calendar" },
  menus: { label: "a menu", href: "/restaurant" },
  products: { label: "products", href: "/orders" },
  plans: { label: "membership plans", href: "/memberships" },
  classes: { label: "classes", href: "/calendar/classes" },
  events: { label: "published events", href: "/events" },
  courses: { label: "published courses", href: "/learning" },
  campaigns: { label: "public appeals", href: "/fundraising" },
  stays: { label: "places to stay", href: "/property" },
  homes: { label: "homes to rent", href: "/property" },
  jobs: { label: "open job postings", href: "/recruiting" },
  reviews: { label: "published reviews", href: "/reputation" },
  team: { label: "team members", href: "/people" },
  hours: { label: "opening or booking hours", href: "/calendar" },
};

/** Section types that only make sense with a live list behind them. */
const NEEDS_DATA: readonly SectionType[] = ["menu", "products", "plans", "classes", "events", "courses", "causes", "stays", "jobs", "reviews", "team", "visit"];

export interface AddOption {
  type: SectionType;
  label: string;
  available: boolean;
  /** Why it cannot be added yet, and where to fix that. */
  needs?: { label: string; href: string };
}

export function addOptions(data: BusinessData): AddOption[] {
  return SECTION_TYPES.filter((t) => t !== "hero").map((type) => {
    const lists = SECTION_CATALOG[type].data as readonly DataKey[];
    const available = !NEEDS_DATA.includes(type) || lists.some((k) => hasList(data, k));
    return { type, label: SECTION_CATALOG[type].label, available, ...(available ? {} : { needs: DATA_SOURCES[lists[0]] }) };
  });
}

/** Words that are true of any business, so a new section is never published with made-up facts. */
const STARTERS: Partial<Record<SectionType, Partial<Section>>> = {
  features: { items: [{ title: "Clear answers", text: "Tell us what you need and we will tell you what we can do.", icon: "check" }] },
  steps: { items: [{ title: "Get in touch", text: "Send us a message with what you need." }, { title: "Agree the details", text: "We reply to confirm what happens next." }] },
  faq: { items: [{ title: "How do I get in touch?", text: "Use the contact form on this page and we will reply." }] },
  text: { body: "Write your text here." },
  about: { body: "Tell visitors who you are and what you do." },
  services: { items: [{ title: "Your first service", text: "Describe it in a sentence or two." }] },
};

/** A new section of `type`, filled from the business where possible. Null when there is nothing to show. */
export function buildSection(spec: SiteSpec, data: BusinessData, type: SectionType): Section | null {
  const direction = ART_DIRECTIONS[spec.brand.artDirection];
  const composed = composeSpec(data, { artDirection: direction.id, includeTeam: true }).pages[0].sections.find((s) => s.type === type);
  const lists = SECTION_CATALOG[type].data as readonly DataKey[];
  const key = lists.find((k) => hasList(data, k));
  if (NEEDS_DATA.includes(type) && !key) return null;
  const base: Section = composed ?? {
    id: type,
    type,
    variant: direction.variants[type] ?? Object.keys(SECTION_CATALOG[type].variants)[0],
    tone: direction.tones[type] ?? "default",
    heading: direction.headings[type] ?? SECTION_CATALOG[type].label,
    source: key ? "business" : "custom",
    ...(key ? { data: key } : {}),
    items: [],
    actions: [],
    hidden: false,
    ...(key ? {} : STARTERS[type]),
  };
  return { ...base, id: freshId(spec, type), hidden: false };
}

/** Add a section to a page, above the contact form when there is one. */
export function addSection(spec: SiteSpec, data: BusinessData, pageId: string, type: SectionType): { spec: SiteSpec; id: string } | null {
  const page = spec.pages.find((p) => p.id === pageId);
  if (!page || page.sections.length >= LIMITS.sections) return null;
  const section = buildSection(spec, data, type);
  if (!section) return null;
  const contact = page.sections.findIndex((s) => s.type === "contact");
  const at = contact >= 0 && type !== "contact" ? contact : page.sections.length;
  const sections = [...page.sections.slice(0, at), section, ...page.sections.slice(at)];
  return { spec: { ...spec, pages: spec.pages.map((p) => (p.id === pageId ? { ...p, sections } : p)) }, id: section.id };
}

/**
 * Restyle the whole site: colours, type, shape, spacing, ornament, section layouts and tones.
 * Words, images, order and hidden sections stay as they are.
 */
export function applyDirection(spec: SiteSpec, data: BusinessData, id: ArtDirectionId): SiteSpec {
  const direction = ART_DIRECTIONS[id];
  const own = data.brand.primary;
  return mapSections(
    {
      ...spec,
      brand: {
        artDirection: id,
        mode: direction.mode,
        palette: derivePalette({
          primary: own ?? direction.seed.primary,
          accent: own ? data.brand.accent : direction.seed.accent,
          background: own ? null : direction.seed.background,
          mode: direction.mode,
        }),
        fonts: direction.fonts,
        shape: direction.shape,
        spacing: direction.spacing,
        ornament: direction.ornament,
      },
    },
    (s) => ({ ...s, variant: direction.variants[s.type] ?? Object.keys(SECTION_CATALOG[s.type].variants)[0], tone: direction.tones[s.type] ?? "default" }),
  );
}

/** Change the brand colours or light/dark. The palette is rebuilt so text stays readable. */
export function recolour(spec: SiteSpec, change: { primary?: string; accent?: string; background?: string; mode?: Mode }): SiteSpec {
  const mode = change.mode ?? spec.brand.mode;
  const palette = derivePalette({
    primary: change.primary ?? spec.brand.palette.primary,
    accent: change.accent ?? spec.brand.palette.accent,
    background: change.background ?? (mode === spec.brand.mode ? spec.brand.palette.background : null),
    mode,
  });
  return { ...spec, brand: { ...spec.brand, mode, palette } };
}

/**
 * Three styles that look clearly different: the one that fits the business, then two that differ from it (and from
 * each other) in opening layout, type and, where possible, light versus dark.
 */
export function pickDirections(data: BusinessData, count = 3): ArtDirectionId[] {
  const first = detectArtDirection(data);
  const picked: ArtDirectionId[] = [first];
  const pool: ArtDirectionId[] = ["general", "consultant", "events", "salon", "creative", "education", "retail", "restaurant", "trades", "health", "stays", "nonprofit", "fitness"]
    .filter((id): id is ArtDirectionId => (ART_DIRECTION_IDS as readonly string[]).includes(id));
  const score = (id: ArtDirectionId) =>
    picked.reduce((total, other) => {
      const a = ART_DIRECTIONS[id];
      const b = ART_DIRECTIONS[other];
      return total + (a.mode !== b.mode ? 3 : 0) + (a.variants.hero !== b.variants.hero ? 4 : 0) + (a.fonts !== b.fonts ? 2 : 0) + (a.shape !== b.shape ? 1 : 0) + (a.ornament !== b.ornament ? 1 : 0);
    }, 0);
  while (picked.length < count) {
    const rest = pool.filter((id) => !picked.includes(id));
    if (!rest.length) break;
    picked.push(rest.reduce((best, id) => (score(id) > score(best) ? id : best), rest[0]));
  }
  return picked;
}

const OPTIONAL_TEXT_PARENTS = ["meta", "contact", "footer"] as const;

/** Tidy half-typed values: trim, drop emptied optional fields and blank list items. */
export function cleanSpec(spec: SiteSpec): SiteSpec {
  const text = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);
  const prune = <T extends object>(o: T, keys: ReadonlyArray<keyof T>): T => {
    const next = { ...o };
    for (const k of keys) {
      const v = next[k];
      if (typeof v === "string") {
        const t = text(v);
        if (t === undefined) delete next[k];
        else next[k] = t as T[keyof T];
      } else if (v === undefined) delete next[k];
    }
    return next;
  };
  const cleanItem = (i: Item): Item => prune(i, ["text", "price", "meta", "image", "icon"]);
  const out: SiteSpec = {
    ...spec,
    meta: prune(spec.meta, ["tagline", "description", "logo", "favicon"]),
    contact: prune(spec.contact, ["phone", "email", "address", "mapUrl"]),
    footer: prune(spec.footer, ["note"]),
    pages: spec.pages.map((p) => ({
      ...prune(p, ["navLabel", "description"]),
      sections: p.sections.map((s) => ({
        ...prune(s, ["eyebrow", "heading", "body", "image"]),
        items: s.items.filter((i) => i.title.trim()).map(cleanItem),
      })),
    })),
  };
  out.contact.social = out.contact.social.filter((s) => s.url.trim());
  return out;
}

export interface Problem {
  /** Section id, or the panel that holds the field. */
  where: string;
  message: string;
}

const FIELD_LABELS: Record<string, string> = {
  heading: "Heading", body: "Text", eyebrow: "Small line above the heading", image: "Image address", title: "Title", text: "Description",
  price: "Price", meta: "Note", label: "Button label", url: "Web address", phone: "Phone", email: "Email", address: "Address",
  mapUrl: "Map link", name: "Business name", tagline: "Tagline", description: "Description", logo: "Logo address",
  favicon: "Icon address", submitLabel: "Send button label", successMessage: "Thank-you message", fields: "Form fields", note: "Footer note",
};

/** What stops a spec from being saved, in plain words. Empty when it can be saved. */
export function specProblems(spec: SiteSpec): Problem[] {
  const result = SiteSpecSchema.safeParse(cleanSpec(spec));
  if (result.success) return [];
  return result.error.issues.slice(0, 8).map((issue) => {
    const path = issue.path;
    let where: string = String(path[0] ?? "site");
    if (path[0] === "pages" && path[2] === "sections") {
      where = spec.pages[Number(path[1])]?.sections[Number(path[3])]?.id ?? "pages";
    } else if (!OPTIONAL_TEXT_PARENTS.includes(where as (typeof OPTIONAL_TEXT_PARENTS)[number]) && where !== "form" && where !== "brand" && where !== "nav") {
      where = "site";
    }
    const last = [...path].reverse().find((p) => typeof p === "string" && p in FIELD_LABELS) as string | undefined;
    const reason =
      issue.code === "too_small" ? "cannot be empty" : issue.code === "too_big" ? "is too long" : issue.code === "invalid_format" || issue.code === "custom" ? issue.message : "is not valid";
    const custom = issue.code === "custom" || (issue.code === "invalid_format" && !issue.message.startsWith("Invalid"));
    return { where, message: custom ? issue.message : `${last ? FIELD_LABELS[last] : "A field"} ${issue.code === "invalid_format" ? "is not in the right format" : reason}` };
  });
}

/** An image address the site will accept, or an explanation. */
export function imageProblem(value: string): string | null {
  if (!value.trim()) return null;
  return safeImageSrc(value.trim()) ? null : "Use a full https:// address of an image.";
}

/** Pictures the business already has, to pick from instead of pasting an address. */
export function ownImages(data: BusinessData): Array<{ label: string; src: string }> {
  const out: Array<{ label: string; src: string }> = [];
  const push = (label: string, src: string | null) => {
    if (src && safeImageSrc(src) && !out.some((x) => x.src === src)) out.push({ label, src });
  };
  push("Logo", data.brand.logoUrl);
  data.products.forEach((p) => push(p.name, p.imageUrl));
  data.events.forEach((e) => push(e.title, e.imageUrl));
  data.campaigns.forEach((c) => push(c.title, c.imageUrl));
  data.stays.forEach((s) => push(s.name, s.imageUrl));
  data.homes.forEach((h) => push(h.name, h.imageUrl));
  return out.slice(0, 40);
}

export interface Finding {
  label: string;
  value: string;
}

/** What the guided start shows the owner it found. */
export function foundSummary(data: BusinessData): { found: Finding[]; missing: Array<{ label: string; href?: string }> } {
  const found: Finding[] = [];
  const add = (label: string, value: string | null | undefined) => value && found.push({ label, value });
  const names = (xs: Array<{ name?: string; title?: string }>) => {
    if (!xs.length) return null;
    const shown = xs.slice(0, 3).map((x) => x.name ?? x.title).join(", ");
    return xs.length > 3 ? `${shown} and ${xs.length - 3} more` : shown;
  };
  add("Name", data.name);
  add("Kind of business", kindWords(data));
  add("About", data.description ? (data.description.length > 180 ? `${data.description.slice(0, 179).trim()}…` : data.description) : null);
  add("Area", data.area);
  add("Contact email", data.contact.email);
  add("Address", data.contact.addresses[0]?.address);
  add("Hours", data.hours.length ? `Bookable on ${new Set(data.hours.map((h) => h.weekday)).size} days a week` : null);
  add("Services", names(data.services));
  add("Menu", names(data.menus.flatMap((m) => m.sections)));
  add("Products", names(data.products));
  add("Membership plans", names(data.plans));
  add("Classes", data.classes.length ? `${data.classes.length} upcoming` : null);
  add("Events", names(data.events));
  add("Courses", names(data.courses));
  add("Appeals", names(data.campaigns));
  add("Places", names([...data.stays, ...data.homes]));
  add("Open roles", names(data.jobs));
  add("Reviews", data.reviews.items.length ? `${data.reviews.items.length} published` : null);
  add("Brand colour", data.brand.primary);
  add("Logo", data.brand.logoUrl ? "Yes" : null);

  const missing: Array<{ label: string; href?: string }> = [];
  if (!data.description) missing.push({ label: "A short description of your business", href: "/settings/business" });
  if (!data.contact.email) missing.push({ label: "A contact email", href: "/settings/branding" });
  if (!data.brand.logoUrl) missing.push({ label: "Your logo", href: "/settings/branding" });
  if (!data.services.length && !data.menus.length && !data.products.length && !data.courses.length && !data.events.length && !data.plans.length) {
    missing.push({ label: "Something you offer (services, products, a menu or events)", href: "/calendar" });
  }
  return { found, missing };
}
