/**
 * One art direction per kind of business. They differ in structure (opening layout, section order, list layouts,
 * type, shape, spacing, ornament), not only in colour. Pure and client-safe.
 */
import type { BusinessData } from "./data-types";
import type { ArtDirectionId, FeatureId, SectionType, TONES } from "./spec";
import type { FontPairingId, Mode, Ornament, Shape, Spacing } from "./theme";

export interface ArtDirection {
  id: ArtDirectionId;
  label: string;
  /** For the owner's picker and the model's brief. */
  feel: string;
  /** How the copy should sound. */
  voice: string;
  mode: Mode;
  seed: { primary: string; accent: string; background?: string };
  fonts: FontPairingId;
  shape: Shape;
  spacing: Spacing;
  ornament: Ornament;
  /** Home page sections, in order. Sections with nothing to show are left out. */
  order: SectionType[];
  variants: Partial<Record<SectionType, string>>;
  tones: Partial<Record<SectionType, (typeof TONES)[number]>>;
  headings: Partial<Record<SectionType, string>>;
  /** Preferred main button, first one the business actually offers. Otherwise a button to the contact form. */
  ctas: Array<[FeatureId, string]>;
  contactLabel: string;
}

export const ART_DIRECTIONS: Record<ArtDirectionId, ArtDirection> = {
  salon: {
    id: "salon", label: "Salon and beauty", feel: "Soft, editorial and unhurried, with arched frames and a printed price list",
    voice: "Warm, calm and personal. Short sentences.",
    mode: "light", seed: { primary: "#8a5266", accent: "#b98567", background: "#fbf6f3" }, fonts: "cormorant-jost", shape: "pill", spacing: "airy", ornament: "arches",
    order: ["hero", "services", "about", "team", "reviews", "plans", "products", "visit", "contact"],
    variants: { hero: "split", services: "price-list", about: "statement", reviews: "spotlight", visit: "cards", contact: "card", plans: "rows" },
    tones: { services: "surface", reviews: "primary" },
    headings: { services: "Treatments and prices", about: "About us", reviews: "Kind words", visit: "Visit", contact: "Get in touch" },
    ctas: [["booking", "Book an appointment"], ["classes", "Book a class"]], contactLabel: "Enquire",
  },
  restaurant: {
    id: "restaurant", label: "Restaurant and cafe", feel: "Dark, warm and menu-led, with printed rules and a full-height opening",
    voice: "Sensory and specific about food. Never salesy.",
    mode: "dark", seed: { primary: "#c4622d", accent: "#dcae5a", background: "#17100c" }, fonts: "playfair-karla", shape: "sharp", spacing: "comfortable", ornament: "rules",
    order: ["hero", "about", "menu", "events", "reviews", "gallery", "visit", "contact"],
    variants: { hero: "cover", about: "split", menu: "two-column", reviews: "spotlight", visit: "hours-table", contact: "split", events: "date-list" },
    tones: { menu: "surface", visit: "surface" },
    headings: { menu: "The menu", about: "Our kitchen", visit: "Find us", contact: "Say hello", events: "What's on", reviews: "From our guests" },
    ctas: [["dine", "Reserve a table"], ["shop", "Order online"]], contactLabel: "Contact us",
  },
  trades: {
    id: "trades", label: "Trades and home services", feel: "Bold and practical, signage type, a get-a-quote card up front",
    voice: "Plain, direct and reassuring. Say what you do and where.",
    mode: "light", seed: { primary: "#0b4f8a", accent: "#f2b01e" }, fonts: "barlow-condensed", shape: "sharp", spacing: "compact", ornament: "stripes",
    order: ["hero", "services", "features", "steps", "reviews", "about", "visit", "contact"],
    variants: { hero: "booking-card", services: "cards", features: "checklist", steps: "numbered", reviews: "wall", about: "split", visit: "cards", contact: "split" },
    tones: { features: "contrast", steps: "surface", contact: "surface" },
    headings: { services: "What we do", steps: "How it works", reviews: "What customers say", about: "Who we are", contact: "Get a quote", visit: "Where and when" },
    ctas: [["booking", "Book a visit"]], contactLabel: "Get a quote",
  },
  education: {
    id: "education", label: "School and training", feel: "Bright, structured and friendly, with rounded tiles and a clear programme",
    voice: "Encouraging and clear. Speak to learners and families.",
    mode: "light", seed: { primary: "#2a48a8", accent: "#ee8a2a", background: "#fdfbf5" }, fonts: "lexend-source", shape: "round", spacing: "comfortable", ornament: "grid",
    order: ["hero", "courses", "classes", "about", "steps", "events", "team", "reviews", "plans", "jobs", "visit", "contact"],
    variants: { hero: "centered", courses: "cards", classes: "day-columns", about: "columns", steps: "timeline", events: "date-list", team: "portraits", contact: "stacked" },
    tones: { courses: "surface", steps: "surface", events: "contrast" },
    headings: { courses: "What you can study", classes: "Timetable", steps: "How to join", events: "Dates for the diary", contact: "Ask about a place", about: "About the school", jobs: "Work with us" },
    ctas: [["courses", "See courses"], ["classes", "See the timetable"], ["booking", "Arrange a visit"]], contactLabel: "Enquire",
  },
  nonprofit: {
    id: "nonprofit", label: "Charity and community", feel: "Human and story-first, an oversized headline and the appeal told large",
    voice: "Honest and concrete about who is helped. No guilt, no hype.",
    mode: "light", seed: { primary: "#1f6a50", accent: "#c9541f", background: "#fbf9f3" }, fonts: "source-serif", shape: "soft", spacing: "comfortable", ornament: "blobs",
    order: ["hero", "about", "causes", "events", "reviews", "plans", "jobs", "cta", "visit", "contact"],
    variants: { hero: "editorial", about: "statement", causes: "featured-story", events: "cards", reviews: "spotlight", cta: "banner", contact: "stacked" },
    tones: { causes: "surface", cta: "primary" },
    headings: { about: "Why we do this", causes: "Where your gift goes", events: "Join in", reviews: "In their words", plans: "Become a member", cta: "Stand with us", contact: "Talk to us", jobs: "Get involved" },
    ctas: [["give", "Donate"], ["join", "Become a member"], ["events", "Join an event"]], contactLabel: "Get involved",
  },
  consultant: {
    id: "consultant", label: "Consultant and professional", feel: "Restrained and authoritative, generous white space, numbered services",
    voice: "Measured and precise. Outcomes over adjectives.",
    mode: "light", seed: { primary: "#17233f", accent: "#8c6d33", background: "#fbfaf7" }, fonts: "newsreader-inter", shape: "sharp", spacing: "airy", ornament: "rules",
    order: ["hero", "services", "about", "steps", "reviews", "team", "courses", "events", "jobs", "contact"],
    variants: { hero: "editorial", services: "numbered-rows", about: "columns", steps: "numbered", reviews: "quotes", team: "list", contact: "stacked" },
    tones: { about: "surface", contact: "contrast" },
    headings: { services: "How we help", about: "About", steps: "Working together", reviews: "Clients say", contact: "Start a conversation" },
    ctas: [["booking", "Book a call"]], contactLabel: "Start a conversation",
  },
  retail: {
    id: "retail", label: "Shop", feel: "A crisp shopfront that leads with products",
    voice: "Lively and concrete about the goods.",
    mode: "light", seed: { primary: "#1c1c1c", accent: "#d94b25" }, fonts: "archivo", shape: "soft", spacing: "compact", ornament: "frame",
    order: ["hero", "products", "about", "plans", "events", "reviews", "visit", "contact"],
    variants: { hero: "split", products: "spotlight", about: "split", reviews: "quotes", visit: "hours-table", contact: "split" },
    tones: { products: "surface", about: "contrast" },
    headings: { products: "In the shop", about: "Our story", visit: "Come by", contact: "Ask us anything" },
    ctas: [["shop", "Shop now"]], contactLabel: "Contact us",
  },
  fitness: {
    id: "fitness", label: "Gym and fitness", feel: "Dark and high energy, tall type and a live timetable",
    voice: "Energetic, direct, welcoming to beginners.",
    mode: "dark", seed: { primary: "#c3ee36", accent: "#ff5a36", background: "#0d0f0c" }, fonts: "oswald-inter", shape: "sharp", spacing: "compact", ornament: "stripes",
    order: ["hero", "classes", "plans", "services", "team", "about", "reviews", "visit", "contact"],
    variants: { hero: "cover", classes: "timetable", plans: "tiers", services: "alternating", team: "portraits", reviews: "wall", contact: "card" },
    tones: { plans: "surface", about: "primary" },
    headings: { classes: "Timetable", plans: "Memberships", services: "Training", contact: "Start here", team: "Your coaches" },
    ctas: [["classes", "Book a class"], ["join", "Join now"], ["booking", "Book a session"]], contactLabel: "Ask a coach",
  },
  events: {
    id: "events", label: "Events and venue", feel: "Poster-like and loud, the next date is the hero",
    voice: "Excited but exact about dates and places.",
    mode: "dark", seed: { primary: "#7c4dff", accent: "#ffb020", background: "#100c1c" }, fonts: "space-dm", shape: "round", spacing: "comfortable", ornament: "blobs",
    order: ["hero", "events", "about", "services", "gallery", "reviews", "faq", "visit", "contact"],
    variants: { hero: "cover", events: "featured", services: "cards", about: "statement", gallery: "strip", contact: "card" },
    tones: { events: "surface" },
    headings: { events: "Coming up", services: "What we offer", contact: "Plan something" },
    ctas: [["events", "Get tickets"], ["booking", "Book a date"]], contactLabel: "Plan an event",
  },
  stays: {
    id: "stays", label: "Stays and property", feel: "Calm and classical, large rows for each place",
    voice: "Quiet and descriptive. Let the places speak.",
    mode: "light", seed: { primary: "#2e4a46", accent: "#a87942", background: "#faf7f1" }, fonts: "marcellus-mulish", shape: "soft", spacing: "airy", ornament: "frame",
    order: ["hero", "stays", "about", "reviews", "faq", "visit", "contact"],
    variants: { hero: "cover", stays: "feature-rows", about: "split", reviews: "quotes", visit: "cards", contact: "split" },
    tones: { reviews: "surface" },
    headings: { stays: "Where you can stay", about: "About", contact: "Ask about dates" },
    ctas: [["stay", "Check availability"], ["homes", "See homes to rent"]], contactLabel: "Enquire",
  },
  health: {
    id: "health", label: "Clinic and wellbeing", feel: "Clear and calm, rounded cards and easy-to-find hours",
    voice: "Reassuring and factual. Never promise results.",
    mode: "light", seed: { primary: "#0e6f68", accent: "#3161c4" }, fonts: "manrope", shape: "round", spacing: "comfortable", ornament: "dots",
    order: ["hero", "services", "team", "steps", "about", "faq", "reviews", "visit", "contact"],
    variants: { hero: "booking-card", services: "cards", team: "portraits", steps: "cards", about: "split", faq: "two-column", visit: "hours-table", contact: "split" },
    tones: { services: "surface", visit: "surface" },
    headings: { services: "Appointments", team: "Who you will see", steps: "Your visit", visit: "Hours and location", contact: "Contact the practice" },
    ctas: [["booking", "Book an appointment"]], contactLabel: "Contact us",
  },
  creative: {
    id: "creative", label: "Creative and portfolio", feel: "Expressive type, uneven mosaic of work, very little ornament",
    voice: "Confident and specific. First person is fine.",
    mode: "light", seed: { primary: "#121212", accent: "#e8430a", background: "#f6f4ef" }, fonts: "syne-inter", shape: "sharp", spacing: "airy", ornament: "none",
    order: ["hero", "gallery", "services", "about", "reviews", "events", "contact"],
    variants: { hero: "editorial", gallery: "mosaic", services: "numbered-rows", about: "columns", reviews: "quotes", contact: "stacked" },
    tones: { services: "contrast" },
    headings: { gallery: "Selected work", services: "What I do", contact: "Work together" },
    ctas: [["booking", "Book a session"]], contactLabel: "Get in touch",
  },
  general: {
    id: "general", label: "General business", feel: "Balanced and clean",
    voice: "Clear and friendly.",
    mode: "light", seed: { primary: "#2f4f7f", accent: "#c7702e" }, fonts: "manrope", shape: "soft", spacing: "comfortable", ornament: "dots",
    order: ["hero", "services", "products", "plans", "classes", "courses", "events", "about", "steps", "reviews", "jobs", "visit", "contact"],
    variants: { hero: "split", services: "cards", about: "split", steps: "cards", reviews: "quotes", visit: "cards", contact: "split" },
    tones: { services: "surface", steps: "surface" },
    headings: { services: "Services", about: "About us", steps: "How it works", contact: "Contact us" },
    ctas: [["booking", "Book online"], ["shop", "Shop online"]], contactLabel: "Contact us",
  },
};

// Order matters: the first kind whose words appear wins.
const KEYWORDS: Array<[ArtDirectionId, RegExp]> = [
  ["salon", /\b(salon|beauty|hair(dress\w*)?|barbers?|spa|nails?|lash\w*|brows?|aesthetics?)\b/],
  ["health", /\b(clinic\w*|dental|dentists?|physio\w*|therap\w*|medical|doctors?|health\s?care|veterinary|vets?|optician\w*|chiroprac\w*)\b/],
  ["fitness", /\b(gym|fitness|yoga|pilates|crossfit|martial arts|personal train\w*)\b/],
  ["restaurant", /\b(restaurants?|cafes?|bakery|bistro|catering|caterers?|pizz\w*|coffee|takeaway|diner|bar and grill)\b/],
  ["trades", /\b(plumb\w*|electrici?\w*|hvac|heating|roof\w*|carpent\w*|joiner\w*|clean(ing|ers?)|landscap\w*|garden\w*|repairs?|builders?|construction|handyman|contractors?|paint(ers?|ing)|removals?|locksmith\w*)\b/],
  ["education", /\b(schools?|academy|tutor\w*|education\w*|nursery|college|training|lessons)\b/],
  ["nonprofit", /\b(charit\w*|non-?profit|foundation|ngo|church|mosque|temple|community (group|trust|centre|center)|shelter)\b/],
  ["stays", /\b(hotels?|hostels?|guest ?house|holiday (let|home|park)s?|rentals?|lettings|real estate|property|b&b)\b/],
  ["creative", /\b(photograph\w*|design(er)?s? studio|graphic design\w*|artists?|portfolio|architect\w*|illustrat\w*|videograph\w*)\b/],
  ["events", /\b(events?|weddings?|venue|festivals?)\b/],
  ["consultant", /\b(consult\w*|advis(or|er|ory)s?|law(yers?)?|legal|solicitors?|accountan\w*|agency|coach(ing)?|strategy)\b/],
  ["retail", /\b(shop|store|retail\w*|boutique|florist\w*)\b/],
];

const BY_TYPE: Partial<Record<string, ArtDirectionId>> = { retail: "retail", restaurant: "restaurant", salon: "salon", fitness: "fitness", trades: "trades", events: "events", school: "education", nonprofit: "nonprofit" };

export function detectArtDirection(data: Pick<BusinessData, "businessType" | "industry" | "name" | "description" | "menus" | "campaigns" | "stays" | "homes" | "courses">): ArtDirectionId {
  const chosen = data.businessType ? BY_TYPE[data.businessType] : undefined;
  if (chosen) return chosen;
  // What the owner calls the business says more than a passing word in its description.
  for (const source of [`${data.industry ?? ""} ${data.name}`, data.description ?? ""]) {
    const plain = source.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const hit = KEYWORDS.find(([, re]) => re.test(plain));
    if (hit) return hit[0];
  }
  if (data.menus.length) return "restaurant";
  if (data.campaigns.length) return "nonprofit";
  if (data.stays.length || data.homes.length) return "stays";
  if (data.courses.length) return "education";
  return "general";
}
