/**
 * Two ways to get a spec. Pure and client-safe.
 *
 *  - `composeSpec`: a complete site from the business's own data, with no model at all.
 *  - `applyAiDraft`: lay a model's loose JSON over an existing spec. The model chooses design and wording only.
 *    It can never set prices, reviews, figures, contact details, images, web addresses or form targets.
 */
import { ART_DIRECTIONS, detectArtDirection, type ArtDirection } from "./art-direction";
import { featureHref, type BusinessData } from "./data-types";
import {
  ART_DIRECTION_IDS, ContactSchema, FEATURE_IDS, ICONS, LIMITS, PHONE_RE, SECTION_CATALOG, SECTION_TYPES, SPEC_VERSION, SiteSpecSchema, SLUG_RE, TONES,
  type ArtDirectionId, type DataKey, type FeatureId, type Item, type Link, type Page, type Section, type SectionType, type SiteSpec,
} from "./spec";
import { safeImageSrc } from "./safety";
import { splitSentences } from "./text";
import { derivePalette, FONT_PAIRING_IDS, normaliseHex, ORNAMENTS, SHAPES, SPACINGS } from "./theme";
import { businessLine, kindWords, placeName } from "./wording";

const clip = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const t = value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim();
  if (!t) return undefined;
  return t.length <= max ? t : `${t.slice(0, max - 1).trim()}…`;
};

export function hasData(data: BusinessData, key: DataKey): boolean {
  if (key === "reviews") return data.reviews.items.length > 0;
  if (key === "hours") return data.hours.length > 0 || data.contact.addresses.length > 0;
  return data[key].length > 0;
}

/** The first of a section's lists that has something in it. */
function dataFor(type: SectionType, data: BusinessData): DataKey | undefined {
  return (SECTION_CATALOG[type].data as readonly DataKey[]).find((k) => hasData(data, k));
}

function firstSentence(text: string | null, max: number): string | undefined {
  return text ? clip(splitSentences(text)[0], max) : undefined;
}

/** A short first line about the business makes a better headline than its name, which the header already shows. */
function headlineFrom(data: BusinessData): string | null {
  const lead = firstSentence(data.description, 240);
  const line = lead && lead.length <= 80 ? lead.replace(/[.。]$/, "") : "";
  // Punctuation on its own is not a headline.
  return /[\p{L}\p{N}]/u.test(line) ? line : null;
}

const DEFAULT_HEADINGS: Partial<Record<SectionType, string>> = {
  about: "About us", services: "Services", menu: "Menu", products: "Products", plans: "Memberships", classes: "Timetable",
  events: "Events", courses: "Courses", causes: "Appeals", stays: "Places", jobs: "Open roles", reviews: "Reviews",
  team: "Our team", gallery: "Gallery", features: "Why choose us", steps: "How it works", faq: "Common questions",
  cta: "Ready when you are", contact: "Contact us", visit: "Visit us",
};

function section(type: SectionType, direction: ArtDirection, over: Partial<Section> = {}): Section {
  const variant = direction.variants[type] ?? Object.keys(SECTION_CATALOG[type].variants)[0];
  const heading = direction.headings[type] ?? DEFAULT_HEADINGS[type];
  return { id: type, type, variant, tone: direction.tones[type] ?? "default", heading, source: "custom", items: [], actions: [], hidden: false, ...over };
}

function mainButton(direction: ArtDirection, data: BusinessData): Link {
  const hit = direction.ctas.find(([feature]) => data.links[feature]);
  return hit ? { kind: "feature", feature: hit[0], label: hit[1] } : { kind: "section", section: "contact", label: direction.contactLabel };
}

/** A new section for `type`, or null when there is nothing truthful to put in it. */
export function seedSection(type: SectionType, direction: ArtDirection, data: BusinessData, includeTeam: boolean): Section | null {
  if (type === "hero") {
    const cta = mainButton(direction, data);
    const actions: Link[] = cta.kind === "section" ? [cta] : [cta, { kind: "section", section: "contact", label: direction.contactLabel }];
    const lead = firstSentence(data.description, 240);
    const headline = headlineFrom(data);
    return section("hero", direction, {
      eyebrow: clip(headline ? data.name : businessLine(data), 60),
      heading: headline ?? clip(data.name, LIMITS.heading),
      body: headline ? undefined : lead,
      actions,
    });
  }
  if (type === "about") {
    const full = clip(data.description, LIMITS.body);
    // What the opening already says is not said again.
    const lead = firstSentence(data.description, 240);
    const said = headlineFrom(data) ? lead : undefined;
    const body = said && full?.startsWith(said) ? clip(full.slice(said.length), LIMITS.body) : full;
    return body && body !== lead ? section("about", direction, { body }) : null;
  }
  if (type === "team") return includeTeam && data.team.length ? section("team", direction, { source: "business", data: "team" }) : null;
  if (type === "steps") {
    return section("steps", direction, {
      items: [
        { title: "Get in touch", text: "Send us a message with what you need." },
        { title: "Agree the details", text: "We reply to confirm what happens, when and what it costs." },
        { title: "We take it from there", text: "You know who to contact from start to finish." },
      ],
    });
  }
  if (type === "cta") return section("cta", direction, { actions: [mainButton(direction, data)] });
  if (type === "contact") return section("contact", direction);
  if (type === "gallery") {
    const images = [...data.products, ...data.stays, ...data.homes, ...data.events].flatMap((x) => {
      const image = safeImageSrc(x.imageUrl);
      return image ? [{ title: clip("name" in x ? x.name : x.title, 120) ?? "Photo", image }] : [];
    });
    return images.length >= 3 ? section("gallery", direction, { items: images.slice(0, 12) }) : null;
  }
  const key = dataFor(type, data);
  return key ? section(type, direction, { source: "business", data: key }) : null;
}

export interface ComposeOptions {
  artDirection?: ArtDirectionId;
  /** Staff names are only published when the owner asks. */
  includeTeam?: boolean;
}

export function composeSpec(data: BusinessData, opts: ComposeOptions = {}): SiteSpec {
  const direction = ART_DIRECTIONS[opts.artDirection ?? detectArtDirection(data)];
  const own = data.brand.primary;
  const sections = direction.order.flatMap((type) => seedSection(type, direction, data, Boolean(opts.includeTeam)) ?? []);
  const place = placeName(data.area);
  const description = firstSentence(data.description, 300) ?? clip(place ? `${data.name} in ${place}.` : data.name, 300);
  const language = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(data.locale) ? data.locale : "en";

  return SiteSpecSchema.parse({
    version: SPEC_VERSION,
    meta: {
      name: clip(data.name, 80) ?? "My business",
      tagline: clip(businessLine(data), 160),
      description,
      language,
      currency: /^[A-Z]{3}$/.test(data.currency) ? data.currency : "USD",
      timezone: /^[A-Za-z0-9_+/-]+$/.test(data.timezone) ? data.timezone : "UTC",
      logo: safeImageSrc(data.brand.logoUrl) ?? undefined,
      favicon: safeImageSrc(data.brand.faviconUrl) ?? undefined,
    },
    brand: {
      artDirection: direction.id,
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
    contact: {
      // Settings accept some addresses the site does not (such as two dots in a row); leave those off rather than fail.
      email: data.contact.email && ContactSchema.shape.email.safeParse(data.contact.email).success ? data.contact.email : undefined,
      address: clip(data.contact.addresses[0]?.address, 300),
      social: [],
    },
    form: { enabled: true, fields: ["name", "email", "phone", "message"], submitLabel: "Send message", successMessage: "Thank you. We have your message and will reply soon." },
    nav: { cta: mainButton(direction, data) },
    footer: data.charity?.registrationNumber ? { note: clip(`Registered charity ${data.charity.registrationNumber}`, 300) } : {},
    pages: [{ id: "home", title: clip(data.name, 80) ?? "Home", navLabel: "Home", sections }],
  });
}

/* ---------- the model's draft ---------- */

/** Shown to the model as the reply format. Everything is optional; omitted parts stay as they are. */
export const AI_DRAFT_SHAPE = `{"artDirection":"${ART_DIRECTION_IDS.join("|")}","brand":{"primary":"#rrggbb","accent":"#rrggbb","background":"#rrggbb","mode":"light|dark","fonts":"${FONT_PAIRING_IDS.join("|")}","shape":"${SHAPES.join("|")}","spacing":"${SPACINGS.join("|")}","ornament":"${ORNAMENTS.join("|")}"},"meta":{"tagline":string,"description":string},"pages":[{"id":string,"title":string,"navLabel":string,"sections":[{"id":string,"type":"${SECTION_TYPES.join("|")}","variant":string,"tone":"${TONES.join("|")}","eyebrow":string,"heading":string,"body":string,"items":[{"title":string,"text":string}],"actions":[{"kind":"feature|section|page","feature":"${FEATURE_IDS.join("|")}","section":string,"page":string,"label":string}]}]}]}`;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => (allowed.includes(v as T) ? (v as T) : undefined);

/** Section types whose items the model may write. Figures, reviews, people and photos are never invented. */
const AI_WRITES_ITEMS: readonly SectionType[] = ["about", "features", "steps", "faq", "services", "text"];

function draftItems(raw: unknown, existing: Item[]): Item[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw.slice(0, LIMITS.items).flatMap((r) => {
    const o = obj(r);
    const title = clip(o.title, 120);
    if (!title) return [];
    // Price, image and link survive only from what was already there.
    const kept = existing.find((i) => i.title.toLowerCase() === title.toLowerCase());
    const item: Item = { ...kept, title };
    const body = clip(o.text, LIMITS.itemText);
    const icon = oneOf(o.icon, ICONS);
    if (body) item.text = body;
    if (icon) item.icon = icon;
    return [item];
  });
  return items.length ? items : undefined;
}

function draftActions(raw: unknown, data: BusinessData, contact: SiteSpec["contact"]): Link[] | undefined {
  const links = list(raw).flatMap((r): Link[] => {
    const o = obj(r);
    const label = clip(o.label, LIMITS.label);
    if (!label) return [];
    const feature = oneOf<FeatureId>(o.feature, FEATURE_IDS);
    if (o.kind === "feature" && feature && featureHref(data, feature)) return [{ kind: "feature", feature, label }];
    if (o.kind === "section" && typeof o.section === "string" && SLUG_RE.test(o.section)) return [{ kind: "section", section: o.section, label }];
    if (o.kind === "page" && typeof o.page === "string" && SLUG_RE.test(o.page)) return [{ kind: "page", page: o.page, label }];
    if (o.kind === "phone" && contact.phone && PHONE_RE.test(contact.phone)) return [{ kind: "phone", label }];
    if (o.kind === "email" && contact.email) return [{ kind: "email", label }];
    return [];
  });
  return links.length ? links.slice(0, 2) : undefined;
}

const slugify = (v: unknown): string => (typeof v === "string" ? v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") : "");

function uniqueId(wanted: string, used: Set<string>): string {
  let id = wanted;
  for (let n = 2; used.has(id); n++) id = `${wanted.slice(0, 36)}-${n}`;
  used.add(id);
  return id;
}

function draftPages(rawPages: unknown[], base: SiteSpec, direction: ArtDirection, data: BusinessData): Page[] | null {
  const unused = base.pages.flatMap((p) => p.sections);
  const take = (type: SectionType, id: unknown): Section | undefined => {
    let at = unused.findIndex((s) => s.type === type && s.id === id);
    if (at < 0) at = unused.findIndex((s) => s.type === type);
    return at < 0 ? undefined : unused.splice(at, 1)[0];
  };
  const sectionIds = new Set<string>();
  const pageIds = new Set<string>();

  const pages: Page[] = [];
  for (const rawPage of rawPages.slice(0, LIMITS.pages)) {
    const p = obj(rawPage);
    const sections: Section[] = [];
    for (const rawSection of list(p.sections).slice(0, LIMITS.sections)) {
      const r = obj(rawSection);
      const type = oneOf(r.type, SECTION_TYPES);
      // A page has one main headline, so a site has one opening.
      if (!type || (type === "hero" && [...pages.flatMap((x) => x.sections), ...sections].some((x) => x.type === "hero"))) continue;
      const before = take(type, r.id);
      let next = before;
      if (!next) {
        if (type === "stats" || type === "team" || type === "gallery") continue;
        next = seedSection(type, direction, data, false) ?? undefined;
        // A list the workspace does not keep yet: services may be typed in (without prices), the rest may not.
        if (!next && (SECTION_CATALOG[type].data.length === 0 || type === "services")) next = section(type, direction);
        if (!next) continue;
      }
      const s: Section = { ...next };
      const variant = typeof r.variant === "string" && Object.hasOwn(SECTION_CATALOG[type].variants, r.variant) ? r.variant : undefined;
      if (variant) s.variant = variant;
      s.tone = oneOf(r.tone, TONES) ?? s.tone;
      s.eyebrow = clip(r.eyebrow, 60) ?? s.eyebrow;
      s.heading = clip(r.heading, LIMITS.heading) ?? s.heading;
      s.body = clip(r.body, LIMITS.body) ?? s.body;
      if (AI_WRITES_ITEMS.includes(type) && s.source === "custom") s.items = draftItems(r.items, s.items) ?? s.items;
      s.actions = draftActions(r.actions, data, base.contact) ?? s.actions;
      // An invented section with nothing in it would render as a bare heading.
      if (!before && s.source === "custom" && !s.body && !s.items.length && !s.actions.length && type !== "contact" && type !== "hero") continue;
      s.id = uniqueId(before ? before.id : slugify(r.id) || type, sectionIds);
      sections.push(s);
    }
    if (!sections.length) continue;
    const title = clip(p.title, 80) ?? base.pages[pages.length]?.title ?? base.meta.name;
    const id = uniqueId(pages.length === 0 ? base.pages[0].id : slugify(p.id ?? title) || "page", pageIds);
    pages.push({ id, title, navLabel: clip(p.navLabel, LIMITS.label) ?? (pages.length === 0 ? base.pages[0].navLabel : undefined), sections });
  }
  if (!pages.length) return null;

  // The opening and the contact form are never lost, and neither is a section the owner had hidden.
  const all = () => pages.flatMap((p) => p.sections);
  if (!all().some((s) => s.type === "hero")) {
    const hero = take("hero", "hero");
    if (hero) {
      // A full first page gives up its last section, or the whole reply would be thrown away for being one too long.
      if (pages[0].sections.length >= LIMITS.sections) pages[0].sections.pop();
      pages[0].sections.unshift({ ...hero, id: uniqueId(hero.id, sectionIds) });
    }
  }
  for (const s of unused.filter((u) => u.hidden || (u.type === "contact" && !all().some((x) => x.type === "contact")))) {
    if (pages[pages.length - 1].sections.length < LIMITS.sections) pages[pages.length - 1].sections.push({ ...s, id: uniqueId(s.id, sectionIds) });
  }
  return pages;
}

/** Drop buttons that point at a section or page which no longer exists. */
function pruneLinks(spec: SiteSpec): SiteSpec {
  const sections = new Set(spec.pages.flatMap((p) => p.sections.map((s) => s.id)));
  const pages = new Set(spec.pages.map((p) => p.id));
  const live = (l: Link) => (l.kind === "section" ? sections.has(l.section) : l.kind === "page" ? pages.has(l.page) : true);
  return {
    ...spec,
    nav: spec.nav.cta && live(spec.nav.cta) ? spec.nav : {},
    pages: spec.pages.map((p) => ({ ...p, sections: p.sections.map((s) => ({ ...s, actions: s.actions.filter(live), items: s.items.map((i) => (i.link && !live(i.link) ? { ...i, link: undefined } : i)) })) })),
  };
}

/** `changed` is false when nothing in the reply could be used; say so rather than claiming the site was updated. */
export function applyAiDraft(base: SiteSpec, draft: unknown, data: BusinessData): { spec: SiteSpec; changed: boolean } {
  const d = obj(draft);
  const b = obj(d.brand);
  const artDirection = oneOf(d.artDirection ?? b.artDirection, ART_DIRECTION_IDS) ?? base.brand.artDirection;
  const direction = ART_DIRECTIONS[artDirection];
  const switched = artDirection !== base.brand.artDirection;
  const from = switched ? direction : base.brand;
  const mode = oneOf(b.mode, ["light", "dark"] as const) ?? from.mode;
  const primary = normaliseHex(b.primary);
  const accent = normaliseHex(b.accent);
  const background = normaliseHex(b.background);
  const recolour = Boolean(primary || accent || background) || mode !== base.brand.mode;
  const meta = obj(d.meta);
  const rawPages = Array.isArray(d.pages) ? d.pages : Array.isArray(d.sections) ? [{ sections: d.sections }] : null;

  const candidate: SiteSpec = pruneLinks({
    ...base,
    meta: {
      ...base.meta,
      tagline: clip(meta.tagline, 160) ?? base.meta.tagline,
      description: clip(meta.description, 300) ?? base.meta.description,
    },
    brand: {
      artDirection,
      mode,
      palette: recolour
        ? derivePalette({ primary: primary ?? base.brand.palette.primary, accent: accent ?? base.brand.palette.accent, background: background ?? (mode === base.brand.mode ? base.brand.palette.background : null), mode })
        : base.brand.palette,
      fonts: oneOf(b.fonts, FONT_PAIRING_IDS) ?? from.fonts,
      shape: oneOf(b.shape, SHAPES) ?? from.shape,
      spacing: oneOf(b.spacing, SPACINGS) ?? from.spacing,
      ornament: oneOf(b.ornament, ORNAMENTS) ?? from.ornament,
    },
    pages: (rawPages && draftPages(rawPages, base, direction, data)) || base.pages,
  });

  const parsed = SiteSpecSchema.safeParse(candidate);
  if (!parsed.success) return { spec: base, changed: false };
  return { spec: parsed.data, changed: JSON.stringify(parsed.data) !== JSON.stringify(SiteSpecSchema.parse(base)) };
}

/** The facts the model may write from. No reviews' text, staff names or contact details: it does not need them. */
export function briefForAi(data: BusinessData): string {
  const names = (xs: Array<{ name?: string; title?: string }>) => xs.slice(0, 12).map((x) => x.name ?? x.title).join("; ");
  const direction = ART_DIRECTIONS[detectArtDirection(data)];
  const lines: Array<[string, string | null | undefined]> = [
    ["Business", data.name],
    ["Kind", kindWords(data)],
    ["Area", data.area],
    ["About", clip(data.description, 800)],
    ["Services", names(data.services)],
    ["Menu sections", names(data.menus.flatMap((m) => m.sections))],
    ["Products", names(data.products)],
    ["Memberships", names(data.plans)],
    ["Classes", names(data.classes)],
    ["Courses", names(data.courses)],
    ["Events", names(data.events)],
    ["Appeals", names(data.campaigns)],
    ["Places to stay or rent", names([...data.stays, ...data.homes])],
    ["Open roles", names(data.jobs)],
    ["Published reviews", data.reviews.items.length ? String(data.reviews.items.length) : null],
    ["Features you may link to", Object.keys(data.links).join(", ")],
    ["Suggested art direction", `${direction.id}: ${direction.feel}. Voice: ${direction.voice}`],
  ];
  return lines.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
}
