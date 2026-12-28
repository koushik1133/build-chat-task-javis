/**
 * The Studio site specification: what a site says and how it looks, as data. The model writes (a draft of) this, the
 * owner edits it, and our own renderer turns it into HTML. It never holds HTML, CSS, script or stylesheet addresses.
 * Pure and client-safe.
 */
import { z } from "zod";
import { safeImageSrc, safeUrl } from "./safety";
import { FONT_PAIRING_IDS, HEX_RE, ORNAMENTS, SHAPES, SPACINGS, paletteProblems } from "./theme";

export const SPEC_VERSION = 1;

export const ART_DIRECTION_IDS = [
  "salon", "restaurant", "trades", "education", "nonprofit", "consultant",
  "retail", "fitness", "events", "stays", "health", "creative", "general",
] as const;
export type ArtDirectionId = (typeof ART_DIRECTION_IDS)[number];

/** Public pages of the app a site can send visitors to. */
export const FEATURE_IDS = ["booking", "classes", "shop", "join", "give", "events", "courses", "dine", "stay", "homes", "careers", "help", "form", "reviews"] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

/** Lists in the business data that a section can show live. */
export const DATA_KEYS = ["services", "menus", "products", "plans", "classes", "events", "courses", "campaigns", "stays", "homes", "jobs", "reviews", "team", "hours"] as const;
export type DataKey = (typeof DATA_KEYS)[number];

interface SectionKind {
  label: string;
  /** Lists this section may show from the business data. The first is the default. */
  data: readonly DataKey[];
  /** Layouts that differ in structure, not just colour. The first is the default. */
  variants: Readonly<Record<string, string>>;
}

export const SECTION_CATALOG = {
  hero: { label: "Opening", data: [], variants: {
    split: "Headline and buttons beside a large image or drawn ornament panel",
    centered: "Centred headline with buttons under it and a wide ornament below",
    editorial: "Oversized headline across the full width, intro in a narrow side column",
    cover: "Full-height image or colour field with the text anchored at the bottom",
    "booking-card": "Headline on the left, a raised card with phone, hours and the main button on the right" } },
  about: { label: "About", data: [], variants: {
    split: "Image or ornament beside the story", statement: "One large statement with small supporting text",
    columns: "Story in two text columns with a side heading", timeline: "Milestones down a line" } },
  services: { label: "Services", data: ["services"], variants: {
    cards: "Cards with price, length and a book button", "price-list": "Printed price list with dotted leaders",
    "numbered-rows": "Large numbered rows separated by rules", alternating: "Wide rows with the visual swapping sides" } },
  menu: { label: "Menu", data: ["menus"], variants: {
    "two-column": "Printed menu in two columns", cards: "A card per course", board: "Large blackboard-style list" } },
  products: { label: "Products", data: ["products"], variants: {
    grid: "Product grid", spotlight: "One large product, the rest beside it", rows: "Compact rows with thumbnails" } },
  plans: { label: "Memberships", data: ["plans"], variants: {
    tiers: "Side-by-side price cards", comparison: "Table of plans and benefits", rows: "One horizontal band per plan" } },
  classes: { label: "Timetable", data: ["classes"], variants: {
    timetable: "Rows by date and time", "day-columns": "A column per day", cards: "Upcoming class cards" } },
  events: { label: "Events", data: ["events"], variants: {
    "date-list": "List led by large date blocks", cards: "Event cards with images", featured: "Next event large, the rest listed" } },
  courses: { label: "Courses", data: ["courses"], variants: { cards: "Course cards", syllabus: "Numbered programme list" } },
  causes: { label: "Appeals", data: ["campaigns"], variants: {
    "progress-cards": "Cards with progress bars", "featured-story": "One appeal told large with its progress", rows: "Compact rows" } },
  stays: { label: "Places", data: ["stays", "homes"], variants: { cards: "Unit cards with price", "feature-rows": "Large alternating rows" } },
  jobs: { label: "Jobs", data: ["jobs"], variants: { list: "Plain list of openings", cards: "Opening cards" } },
  reviews: { label: "Reviews", data: ["reviews"], variants: {
    quotes: "Three quotes side by side", wall: "Masonry wall with the average rating", spotlight: "One large quote with stars" } },
  team: { label: "Team", data: ["team"], variants: { portraits: "Initial portraits in a grid", list: "Names and roles in a list" } },
  gallery: { label: "Gallery", data: [], variants: { mosaic: "Uneven mosaic", strip: "Sideways-scrolling strip", grid: "Even grid" } },
  features: { label: "Why us", data: [], variants: {
    "icon-grid": "Icons with short points", checklist: "Ticked list beside a heading", bento: "Mixed-size tiles" } },
  steps: { label: "How it works", data: [], variants: { numbered: "Numbered columns", timeline: "Vertical line of steps", cards: "Step cards" } },
  stats: { label: "Numbers", data: [], variants: { band: "Full-width band of figures", inline: "Figures beside text" } },
  faq: { label: "Questions", data: [], variants: { accordion: "Open one at a time", "two-column": "All answers in two columns" } },
  cta: { label: "Call to action", data: [], variants: { banner: "Full-width colour band", split: "Text left, buttons right", boxed: "Framed box" } },
  contact: { label: "Contact", data: [], variants: {
    split: "Details beside the form", stacked: "Centred form with details under it", card: "Form in a raised card over a colour field" } },
  visit: { label: "Hours and location", data: ["hours"], variants: { "hours-table": "Hours table with the address beside it", cards: "Hours, address and contact cards" } },
  text: { label: "Text", data: [], variants: { prose: "Readable single column", "two-column": "Heading left, text right" } },
} as const satisfies Record<string, SectionKind>;

export type SectionType = keyof typeof SECTION_CATALOG;
export const SECTION_TYPES = Object.keys(SECTION_CATALOG) as [SectionType, ...SectionType[]];

export function variantsOf(type: SectionType): string[] {
  return Object.keys(SECTION_CATALOG[type].variants);
}

/** Background rhythm: plain, tinted, brand fill, or inverted. */
export const TONES = ["default", "surface", "primary", "contrast"] as const;
export const ICONS = ["check", "star", "clock", "map-pin", "phone", "shield", "heart", "leaf", "spark", "tool", "calendar", "users", "book", "gift", "home", "cup"] as const;
export const SOCIAL_NETWORKS = ["instagram", "facebook", "x", "linkedin", "youtube", "tiktok", "whatsapp", "google", "website"] as const;
export const FORM_FIELDS = ["name", "email", "phone", "message"] as const;

export const LIMITS = { pages: 6, sections: 20, items: 24, heading: 140, body: 2000, itemText: 600, label: 40 } as const;

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

const text = (max: number) => z.string().trim().min(1).max(max);
const slug = z.string().regex(SLUG_RE);
const imageSrc = z.string().max(2000).refine((v) => safeImageSrc(v) !== null, "Images must be https addresses");
const linkUrl = z.string().max(2000).refine((v) => safeUrl(v) !== null, "Links must be https, http, mailto or tel");
const hex = z.string().regex(HEX_RE);
const label = text(LIMITS.label);

export const LinkSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("page"), page: slug, label }).strict(),
  z.object({ kind: z.literal("section"), section: slug, label }).strict(),
  z.object({ kind: z.literal("feature"), feature: z.enum(FEATURE_IDS), slug: z.string().regex(/^[a-z0-9-]{1,80}$/).optional(), label }).strict(),
  z.object({ kind: z.literal("phone"), label }).strict(),
  z.object({ kind: z.literal("email"), label }).strict(),
  z.object({ kind: z.literal("url"), url: linkUrl, label }).strict(),
]);
export type Link = z.infer<typeof LinkSchema>;

export const ItemSchema = z
  .object({
    title: text(120),
    text: text(LIMITS.itemText).optional(),
    price: text(40).optional(),
    meta: text(80).optional(),
    image: imageSrc.optional(),
    icon: z.enum(ICONS).optional(),
    link: LinkSchema.optional(),
  })
  .strict();
export type Item = z.infer<typeof ItemSchema>;

export const SectionSchema = z
  .object({
    id: slug,
    type: z.enum(SECTION_TYPES),
    variant: z.string(),
    tone: z.enum(TONES).default("default"),
    eyebrow: text(60).optional(),
    heading: text(LIMITS.heading).optional(),
    body: text(LIMITS.body).optional(),
    image: imageSrc.optional(),
    /** "business" shows the live list from the business data; "custom" shows `items`. */
    source: z.enum(["business", "custom"]).default("custom"),
    /** Which list, when a section type can show more than one. */
    data: z.enum(DATA_KEYS).optional(),
    limit: z.number().int().min(1).max(48).optional(),
    items: z.array(ItemSchema).max(LIMITS.items).default([]),
    actions: z.array(LinkSchema).max(2).default([]),
    hidden: z.boolean().default(false),
  })
  .strict()
  .superRefine((s, ctx) => {
    const kind: SectionKind = SECTION_CATALOG[s.type];
    if (!Object.hasOwn(kind.variants, s.variant)) ctx.addIssue({ code: "custom", path: ["variant"], message: `No "${s.variant}" layout for ${s.type}` });
    if (s.source === "business" && kind.data.length === 0) ctx.addIssue({ code: "custom", path: ["source"], message: `${s.type} has no business data` });
    if (s.data && !kind.data.includes(s.data)) ctx.addIssue({ code: "custom", path: ["data"], message: `${s.type} cannot show ${s.data}` });
  });
export type Section = z.infer<typeof SectionSchema>;

export const PaletteSchema = z
  .object({ background: hex, surface: hex, text: hex, muted: hex, primary: hex, onPrimary: hex, link: hex, accent: hex, onAccent: hex, border: hex })
  .strict()
  .superRefine((p, ctx) => {
    for (const problem of paletteProblems(p)) ctx.addIssue({ code: "custom", message: `Not readable: ${problem}` });
  });

export const BrandSchema = z
  .object({
    artDirection: z.enum(ART_DIRECTION_IDS),
    mode: z.enum(["light", "dark"]),
    palette: PaletteSchema,
    fonts: z.enum(FONT_PAIRING_IDS),
    shape: z.enum(SHAPES),
    spacing: z.enum(SPACINGS),
    ornament: z.enum(ORNAMENTS),
  })
  .strict();
export type Brand = z.infer<typeof BrandSchema>;

export const PHONE_RE = /^\+?[0-9][0-9 ().-]{4,28}[0-9)]$/;

export const ContactSchema = z
  .object({
    phone: z.string().regex(PHONE_RE).optional(),
    email: z.string().email().max(200).regex(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/).optional(),
    address: text(300).optional(),
    mapUrl: linkUrl.optional(),
    social: z.array(z.object({ network: z.enum(SOCIAL_NETWORKS), url: linkUrl }).strict()).max(8).default([]),
  })
  .strict();
export type Contact = z.infer<typeof ContactSchema>;

export const FormSchema = z
  .object({
    enabled: z.boolean(),
    fields: z
      .array(z.enum(FORM_FIELDS))
      .min(1)
      .max(4)
      .refine((f) => f.includes("name") && (f.includes("email") || f.includes("phone")), "A form needs a name and a way to reply"),
    submitLabel: label,
    successMessage: text(200),
  })
  .strict();
export type FormSpec = z.infer<typeof FormSchema>;

export const PageSchema = z
  .object({
    id: slug,
    title: text(80),
    navLabel: label.optional(),
    description: text(300).optional(),
    sections: z.array(SectionSchema).min(1).max(LIMITS.sections),
  })
  .strict();
export type Page = z.infer<typeof PageSchema>;

export const SiteSpecSchema = z
  .object({
    version: z.literal(SPEC_VERSION),
    meta: z
      .object({
        name: text(80),
        tagline: text(160).optional(),
        description: text(300).optional(),
        language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/),
        currency: z.string().regex(/^[A-Z]{3}$/),
        timezone: z.string().max(60).regex(/^[A-Za-z0-9_+/-]+$/),
        logo: imageSrc.optional(),
        favicon: imageSrc.optional(),
      })
      .strict(),
    brand: BrandSchema,
    contact: ContactSchema,
    form: FormSchema,
    nav: z.object({ cta: LinkSchema.optional() }).strict(),
    footer: z.object({ note: text(300).optional() }).strict(),
    pages: z.array(PageSchema).min(1).max(LIMITS.pages),
  })
  .strict()
  .superRefine((spec, ctx) => {
    const pages = spec.pages.map((p) => p.id);
    if (new Set(pages).size !== pages.length) ctx.addIssue({ code: "custom", path: ["pages"], message: "Page ids must be unique" });
    const sections = spec.pages.flatMap((p) => p.sections.map((s) => s.id));
    if (new Set(sections).size !== sections.length) ctx.addIssue({ code: "custom", path: ["pages"], message: "Section ids must be unique across the site" });
  });
export type SiteSpec = z.infer<typeof SiteSpecSchema>;

/** A stored `sites.spec` value. Null means "no usable spec": treat the site as older free-form HTML. */
export function parseStoredSpec(raw: string | null | undefined): SiteSpec | null {
  if (!raw) return null;
  try {
    const parsed = SiteSpecSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
