/**
 * Changes by chat that need no model: "make the hero darker", "add opening hours", "remove reviews".
 * Pure and client-safe. It only ever rearranges and restyles, or writes words the owner typed themselves, and it says
 * plainly when it could not do something. Anything it does not understand is left for the AI writer.
 */
import { ART_DIRECTIONS } from "./art-direction";
import { seedSection } from "./compose";
import { featureHref, type BusinessData } from "./data-types";
import { toneColors } from "./render/tones";
import { ContactSchema, LIMITS, PHONE_RE, SiteSpecSchema, TONES, type Section, type SectionType, type SiteSpec } from "./spec";
import { splitSentences } from "./text";
import { derivePalette, FONT_PAIRINGS, FONT_PAIRING_IDS, luminance, SHAPES, SPACINGS } from "./theme";

export interface EditResult {
  spec: SiteSpec;
  changed: boolean;
  /** Every part of the request was recognised (even if it could not be carried out). */
  understood: boolean;
  /** Things the owner should be told. */
  notes: string[];
}

const NOUNS: Array<[SectionType, RegExp, string]> = [
  ["steps", /\bhow it works\b|\bsteps\b/i, "how it works"],
  ["cta", /\bcall[- ]to[- ]action\b|\bcta\b/i, "call to action"],
  ["visit", /\b(?:opening |business )?hours\b|\bopening times\b|\blocation\b|\bmap\b|\baddress\b|\bfind us\b|\bvisit(?: us)?\b/i, "opening hours and location"],
  ["features", /\bfeatures?\b|\bwhy (?:choose|us)\b|\bbenefits\b/i, "highlights"],
  ["faq", /\bfaqs?\b|\bquestions\b/i, "common questions"],
  ["reviews", /\breviews?\b|\btestimonials?\b/i, "reviews"],
  ["team", /\bteam\b|\bstaff\b/i, "team"],
  ["gallery", /\bgallery\b|\bphotos?\b/i, "gallery"],
  ["services", /\bservices?\b|\btreatments?\b|\bprice list\b/i, "services"],
  ["menu", /\bmenu\b/i, "menu"],
  ["products", /\bproducts?\b|\bshop\b/i, "products"],
  ["plans", /\bmemberships?\b|\bplans?\b|\bpackages\b|\bpricing\b/i, "memberships"],
  ["classes", /\bclasses\b|\btimetable\b|\bschedule\b/i, "timetable"],
  ["courses", /\bcourses?\b/i, "courses"],
  ["events", /\bevents?\b|\bwhat'?s on\b/i, "events"],
  ["causes", /\bappeals?\b|\bcauses?\b|\bcampaigns?\b|\bdonations?\b/i, "appeals"],
  ["stays", /\bstays\b|\brooms\b|\bproperties\b|\bplaces to stay\b/i, "places"],
  ["jobs", /\bjobs?\b|\bcareers?\b|\bvacanc\w*\b|\bopen roles\b/i, "open roles"],
  ["contact", /\bcontact(?: form)?\b|\benquiry form\b/i, "contact form"],
  ["about", /\babout(?: us| section)?\b|\bour story\b/i, "about"],
  ["hero", /\bhero\b|\bheader\b|\bbanner\b|\bopening section\b|\btop section\b|\bfirst section\b/i, "opening"],
  ["text", /\btext section\b/i, "text"],
];

/** What the workspace would need before a list section has anything to show. */
const WHERE_FROM: Partial<Record<SectionType, string>> = {
  visit: "no opening hours or address are saved for this workspace yet",
  reviews: "there are no published reviews yet",
  team: "no team members are listed yet",
  gallery: "a gallery needs at least three photos on your products, places or events",
  services: "no services are set up yet",
  menu: "no menu is published yet",
  products: "no products are on sale yet",
  plans: "no memberships are on sale yet",
  classes: "no upcoming classes are scheduled",
  events: "no upcoming events are published",
  courses: "no courses are published",
  causes: "no fundraising appeals are running",
  stays: "no places are listed",
  jobs: "no open roles are published",
  about: "your business has no description saved yet",
};

const COLOURS: Record<string, string> = {
  red: "#b3261e", orange: "#c2570c", amber: "#a86a00", yellow: "#9a7b00", gold: "#8a6d1d", green: "#1f6f43", teal: "#0f766e",
  blue: "#1d4ed8", navy: "#1e2f55", indigo: "#3f3d99", purple: "#6b21a8", violet: "#6d4bd1", pink: "#b4245f", rose: "#9f3a55",
  brown: "#7a4a2b", black: "#181818", grey: "#4b5563", gray: "#4b5563",
};

const ADD = /\b(?:add|include|insert|show|put|bring back|unhide|create)\b/i;
const REMOVE = /\b(?:remove|delete|hide|drop|take out|take off|get rid of)\b/i;
const MOVE = /\bmove\b/i;

type Found = { type: SectionType; name: string };
export const nounsIn = (text: string): Found[] => {
  let rest = text;
  return NOUNS.flatMap(([type, re, name]) => {
    if (!re.test(rest)) return [];
    rest = rest.replace(new RegExp(re.source, "gi"), " ");
    return [{ type, name }];
  });
};

/** Words that carry no meaning of their own in a request about a whole section. */
const FILLER = /\b(?:please|can|could|would|you|i|we|want|like|to|the|a|an|our|my|its|it|this|that|them|new|some|back|again|also|section|sections|block|area|part|panel|page|site|website|list|entire|whole|all|altogether|completely|from|on|off|of|out|too|now|just|thanks|thank)\b/gi;

/**
 * What is left of a clause once the section names, the filler and `understood` are taken away. When something is left
 * ("remove the word cheap from the hero"), the request is about something a rule cannot do, so no rule acts on it.
 */
function leftOver(clause: string, ...understood: RegExp[]): string {
  let rest = clause;
  for (const re of [...NOUNS.map((n) => n[1]), ...understood]) rest = rest.replace(new RegExp(re.source, "gi"), " ");
  return rest.replace(FILLER, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const PLACES = /\b(?:above|below|after|under|before|up|down|higher|lower|top|bottom|start|end|first|last|put|and)\b/i;
const COLOUR_TALK = /#[0-9a-f]{6}\b|\b(?:colou?rs?|theme|brand|accent|buttons?|make|use|go|change|set|switch|everything|main|primary|scheme|palette|more|with|in|as|shade|look|version|dark|light|deep|bright|pale)\b/i;
/** Parts of a page that no rule can shade or shorten on its own. */
const SINGLE_WORDS = /\b(?:headline|heading|title|tagline|button|label|logo|photos?|images?|pictures?|text(?! section))\b/i;

const unquote = (s: string) => s.trim().replace(/^["'“‘]+|["'”’.]+$/g, "").trim();
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trim()}…`);
const sectionsOf = (spec: SiteSpec) => spec.pages.flatMap((p) => p.sections);
const step = <T>(list: readonly T[], current: T, by: 1 | -1): T => list[Math.max(0, Math.min(list.length - 1, list.indexOf(current) + by))];

function uniqueId(spec: SiteSpec, wanted: string): string {
  const used = new Set(sectionsOf(spec).map((s) => s.id));
  let id = wanted;
  for (let n = 2; used.has(id); n++) id = `${wanted}-${n}`;
  return id;
}

/** New sections go on the first page, just above the contact form when it is there. */
function insert(spec: SiteSpec, section: Section) {
  const page = spec.pages.find((p) => p.sections.some((s) => s.type === "contact")) ?? spec.pages[0];
  const at = page.sections.findIndex((s) => s.type === "contact");
  page.sections.splice(at < 0 ? page.sections.length : at, 0, { ...section, id: uniqueId(spec, section.id) });
}

/** Answers built only from facts the workspace holds. */
function factsFaq(spec: SiteSpec, data: BusinessData): Section["items"] {
  const items: Section["items"] = [];
  const address = spec.contact.address ?? data.contact.addresses[0]?.address;
  if (address) items.push({ title: "Where are you?", text: clip(address, LIMITS.itemText) });
  if (featureHref(data, "booking")) items.push({ title: "How do I book?", text: "Use the booking button on this page to choose a time that suits you." });
  if (data.hours.length) items.push({ title: "When are you open?", text: "Our current times are listed on this page." });
  if (featureHref(data, "join")) items.push({ title: "Do you offer memberships?", text: "Yes. The options and prices are listed on this page." });
  if (spec.contact.phone || spec.contact.email) items.push({ title: "How do I ask something else?", text: `Send the form on this page${spec.contact.email ? `, or write to ${spec.contact.email}` : ""}.` });
  return items;
}

function addSection(spec: SiteSpec, data: BusinessData, { type, name }: Found, notes: string[]) {
  const existing = sectionsOf(spec).find((s) => s.type === type);
  // "Add a contact form" also means the form itself, which can be switched off while its section stays.
  if (type === "contact" && !spec.form.enabled) {
    spec.form.enabled = true;
    if (existing) {
      existing.hidden = false;
      return;
    }
  }
  if (existing) {
    if (existing.hidden) {
      existing.hidden = false;
      return;
    }
    notes.push(`The site already has a section for ${name}.`);
    return;
  }
  const direction = ART_DIRECTIONS[spec.brand.artDirection];
  let section = seedSection(type, direction, data, true);
  if (type === "faq") {
    const items = factsFaq(spec, data);
    section = items.length
      ? { id: "faq", type, variant: direction.variants.faq ?? "accordion", tone: "default", heading: direction.headings.faq ?? "Common questions", source: "custom", items, actions: [], hidden: false }
      : null;
    if (section) notes.push("I wrote the answers from your saved details. Check them under Sections.");
  }
  // Highlights and free text are the owner's claims to make, so they are never invented.
  if (!section) {
    notes.push(
      WHERE_FROM[type]
        ? `I did not add ${name}: ${WHERE_FROM[type]}.`
        : `I did not add ${name}, because I would have to make it up. Add it under Sections and write the points yourself.`,
    );
    return;
  }
  if (type === "visit" && !data.hours.length) notes.push("I added your location. No opening hours are saved yet, so none are shown.");
  insert(spec, section);
}

function hideSection(spec: SiteSpec, { type, name }: Found, notes: string[]) {
  const hits = sectionsOf(spec).filter((s) => s.type === type && !s.hidden);
  if (!hits.length) return void notes.push(`There is no visible section for ${name}.`);
  if (hits.length === sectionsOf(spec).filter((s) => !s.hidden).length) return void notes.push("That is the only section left, so it stays.");
  for (const s of hits) s.hidden = true;
  notes.push(`Hidden: ${name}. You can switch it back on under Sections.`);
}

function moveSection(spec: SiteSpec, clause: string, found: Found[], notes: string[]) {
  const subject = found.length ? found.reduce((a, b) => (clause.search(NOUNS.find((n) => n[0] === a.type)![1]) <= clause.search(NOUNS.find((n) => n[0] === b.type)![1]) ? a : b)) : null;
  if (!subject) return false;
  const page = spec.pages.find((p) => p.sections.some((s) => s.type === subject.type));
  if (!page) {
    notes.push(`There is no section for ${subject.name}.`);
    return true;
  }
  const list = page.sections;
  const from = list.findIndex((s) => s.type === subject.type);
  const other = found.find((f) => f !== subject);
  const first = list[0].type === "hero" ? 1 : 0;
  const [section] = list.splice(from, 1);
  let to = from;
  const target = other ? list.findIndex((s) => s.type === other.type) : -1;
  if (target >= 0) to = /\b(?:below|after|under)\b/i.test(clause) ? target + 1 : target;
  else if (/\b(?:to the )?(?:top|start|first)\b/i.test(clause)) to = first;
  else if (/\b(?:to the )?(?:bottom|end|last)\b/i.test(clause)) to = list.length;
  else if (/\b(?:down|lower)\b/i.test(clause)) to = from + 1;
  else if (/\b(?:up|higher)\b/i.test(clause)) to = from - 1;
  list.splice(Math.max(0, Math.min(list.length, to)), 0, section);
  return true;
}

function shade(spec: SiteSpec, found: Found[], darker: boolean, notes: string[]) {
  const word = darker ? "darker" : "lighter";
  if (!found.length) {
    const mode = darker ? "dark" : "light";
    if (spec.brand.mode === mode) return void notes.push(`The site already uses the ${mode} look.`);
    spec.brand.mode = mode;
    spec.brand.palette = derivePalette({ primary: spec.brand.palette.primary, accent: spec.brand.palette.accent, background: null, mode });
    return;
  }
  const light = (s: Section, tone: (typeof TONES)[number]) => {
    // The photo-less cover opening is drawn in the brand colour even when its tone says default.
    const drawn = s.type === "hero" && s.variant === "cover" && tone === "default" && !s.image && spec.brand.mode === "light" ? "primary" : tone;
    return luminance(toneColors(spec.brand.palette, drawn).background);
  };
  for (const { type, name } of found) {
    const hits = sectionsOf(spec).filter((s) => s.type === type);
    if (!hits.length) notes.push(`There is no section for ${name}.`);
    for (const s of hits) {
      const now = light(s, s.tone);
      const best = [...TONES].sort((a, b) => (darker ? light(s, a) - light(s, b) : light(s, b) - light(s, a)))[0];
      if (darker ? light(s, best) < now - 0.01 : light(s, best) > now + 0.01) s.tone = best;
      else notes.push(`The ${name} section is already as ${word.replace("er", "")} as these colours allow. Ask to make the whole site ${word}, or change the colours under Design.`);
    }
  }
}

/** Requests that set words. Matched against the whole instruction so that "and" or commas inside the words survive. */
function setWords(spec: SiteSpec, instruction: string, notes: string[]): boolean {
  const value = (re: RegExp) => {
    const m = re.exec(instruction);
    return m ? unquote(m[1]) : null;
  };
  const VERB = "(?:change|set|update|make|rewrite|use)";
  const headline = value(new RegExp(`^(?:please )?${VERB} (?:the |our )?(?:main )?(?:headline|heading|hero title|title)\\s*(?:to|:|say|read)\\s+(.+)$`, "i"));
  if (headline) {
    const hero = sectionsOf(spec).find((s) => s.type === "hero");
    if (!hero) notes.push("There is no opening section to put a headline on.");
    else hero.heading = clip(headline, LIMITS.heading);
    return true;
  }
  const tagline = value(new RegExp(`^(?:please )?${VERB} (?:the |our )?tagline\\s*(?:to|:)\\s+(.+)$`, "i"));
  if (tagline) {
    spec.meta.tagline = clip(tagline, 160);
    return true;
  }
  const button = value(new RegExp(`^(?:please )?${VERB} (?:the |our )?(?:main )?button(?: text| label)?\\s*(?:to|:|say|read)\\s+(.+)$`, "i"));
  if (button) {
    const text = clip(button, LIMITS.label);
    if (spec.nav.cta) spec.nav.cta.label = text;
    const first = sectionsOf(spec).find((s) => s.type === "hero")?.actions[0];
    if (first) first.label = text;
    if (!first && !spec.nav.cta) notes.push("There is no button to rename.");
    return true;
  }
  const phone = value(/^(?:please )?(?:(?:add|change|set|update|use) )?(?:the |our |my )?(?:phone(?: number)?|telephone)(?: number)?\s*(?:is|to|:)?\s+([+(]?\d[\d ()+./-]{4,28}\d)\.?$/i);
  if (phone) {
    if (PHONE_RE.test(phone)) spec.contact.phone = phone;
    else notes.push("That does not look like a phone number.");
    return true;
  }
  const email = value(/^(?:please )?(?:(?:add|change|set|update|use) )?(?:the |our |my )?e-?mail(?: address)?\s*(?:is|to|:)?\s+([^\s@]+@[^\s@]+\.[a-z]{2,})\.?$/i);
  if (email) {
    if (ContactSchema.shape.email.safeParse(email).success) spec.contact.email = email;
    else notes.push("That email address cannot be used on a site. Check it and try again.");
    return true;
  }
  return false;
}

/** One clause of a request. False when it means nothing here. */
function applyClause(spec: SiteSpec, data: BusinessData, clause: string, verb: "add" | "remove" | null, notes: string[]): boolean {
  const found = nounsIn(clause);

  if (MOVE.test(clause)) return !leftOver(clause, MOVE, PLACES) && moveSection(spec, clause, found, notes);
  const darker = /\bdarker\b|\bdark (?:mode|theme|look|background)\b/i.test(clause);
  if (darker || /\blighter\b|\bbrighter\b|\blight (?:mode|theme|look|background)\b/i.test(clause)) {
    if (!found.length && SINGLE_WORDS.test(clause)) return false;
    return shade(spec, found, darker, notes), true;
  }

  if (/\b(?:less (?:space|spacing|white ?space|padding)|more compact|compact|tighter|denser)\b/i.test(clause)) {
    const next = step(SPACINGS, spec.brand.spacing, -1);
    if (next === spec.brand.spacing) notes.push("The spacing is already as tight as it goes.");
    spec.brand.spacing = next;
    return true;
  }
  if (/\b(?:more (?:space|spacing|white ?space|breathing room|padding)|spacious|roomier|airy|airier)\b/i.test(clause)) {
    const next = step(SPACINGS, spec.brand.spacing, 1);
    if (next === spec.brand.spacing) notes.push("The spacing is already as open as it goes.");
    spec.brand.spacing = next;
    return true;
  }
  if (/\b(?:rounder|rounded|softer) (?:corners|buttons|edges|shapes)\b|\brounder\b/i.test(clause)) {
    spec.brand.shape = step(SHAPES, spec.brand.shape, 1);
    return true;
  }
  if (/\b(?:sharper|square[rd]?) (?:corners|buttons|edges|shapes)\b|\bsharper corners\b/i.test(clause)) {
    spec.brand.shape = step(SHAPES, spec.brand.shape, -1);
    return true;
  }
  // A rule can swap the typefaces, not change their size or weight.
  if (/\b(?:fonts?|typeface|typography|lettering)\b/i.test(clause) && !/\b(?:bigger|larger|smaller|size|bold(?:er)?|italic|colou?r)\b/i.test(clause)) {
    const want = /\bsans\b/i.test(clause) ? "sans-serif" : /\b(?:serif|elegant|classic|traditional)\b/i.test(clause) ? "serif" : /\b(?:modern|clean|simple)\b/i.test(clause) ? "sans-serif" : null;
    const pool = FONT_PAIRING_IDS.filter((id) => !want || FONT_PAIRINGS[id].displayFallback === want);
    spec.brand.fonts = pool[(pool.indexOf(spec.brand.fonts) + 1) % pool.length];
    return true;
  }

  const hex = /#[0-9a-f]{6}\b/i.exec(clause)?.[0].toLowerCase();
  const colour = hex ?? Object.entries(COLOURS).find(([name]) => new RegExp(`\\b${name}\\b`, "i").test(clause))?.[1];
  const colourWords = new RegExp(`\\b(?:${Object.keys(COLOURS).join("|")})\\b`, "i");
  if (colour && /\b(?:colou?rs?|theme|brand|accent|buttons?|make (?:it|the site|everything)|use|go)\b/i.test(clause) && !leftOver(clause, colourWords, COLOUR_TALK)) {
    const accent = /\baccent\b/i.test(clause);
    spec.brand.palette = derivePalette({
      primary: accent ? spec.brand.palette.primary : colour,
      accent: accent ? colour : spec.brand.palette.accent,
      background: spec.brand.palette.background,
      mode: spec.brand.mode,
    });
    return true;
  }

  const acting = REMOVE.test(clause) ? "remove" : ADD.test(clause) ? "add" : verb;
  if (acting && found.length) {
    // Hiding is only done when the whole request is about the section itself.
    if (acting === "remove" && (leftOver(clause, REMOVE) || (found.length > 1 && /\b(?:from|in|inside|within)\b/i.test(clause)))) return false;
    // "Add more detail to the about section" is a change inside a section that is already there.
    const there = found.every((f) => sectionsOf(spec).some((s) => s.type === f.type && !s.hidden));
    if (acting === "add" && there && leftOver(clause, ADD)) return false;
    for (const f of found) {
      if (acting === "add") addSection(spec, data, f, notes);
      else hideSection(spec, f, notes);
    }
    return true;
  }

  if (/\b(?:shorten|shorter|less text|more concise|trim)\b/i.test(clause) && !/\b(?:headline|heading|title|tagline|button|label|name)\b/i.test(clause)) {
    let cut = false;
    for (const s of sectionsOf(spec)) {
      if (!s.body || (found.length && !found.some((f) => f.type === s.type))) continue;
      const sentences = splitSentences(s.body);
      if (sentences.length > 1) {
        s.body = sentences[0];
        cut = true;
      }
    }
    if (!cut) notes.push("The text is already short.");
    return true;
  }
  return false;
}

export function applyInstruction(base: SiteSpec, instruction: string, data: BusinessData): EditResult {
  const spec: SiteSpec = structuredClone(base);
  const notes: string[] = [];
  const text = instruction.replace(/\s+/g, " ").trim();
  // "Add a "FAQ" section. <why>" comes from the ideas list; the reason after it is not part of the request.
  const idea = /^add an? "([^"]{1,80})" section\b/i.exec(text);
  let understood = true;

  if (idea) {
    const found = nounsIn(idea[1]);
    if (!found.length) understood = false;
    for (const f of found) addSection(spec, data, f, notes);
  } else if (!setWords(spec, text, notes)) {
    let verb: "add" | "remove" | null = null;
    const clauses = text.split(/\s*(?:[;,]|\.(?=\s|$)|\band\b|\bthen\b|\balso\b)\s*/i).filter((c) => c && !/^(?:please|thanks?|thank you)$/i.test(c.trim()));
    for (const clause of clauses) {
      if (!applyClause(spec, data, clause, verb, notes)) understood = false;
      if (REMOVE.test(clause)) verb = "remove";
      else if (ADD.test(clause)) verb = "add";
    }
    if (!clauses.length) understood = false;
  }

  const parsed = SiteSpecSchema.safeParse(spec);
  if (!parsed.success) return { spec: base, changed: false, understood, notes: [...notes, "That change would have broken the page, so nothing was changed."] };
  const changed = JSON.stringify(parsed.data) !== JSON.stringify(SiteSpecSchema.parse(base));
  return { spec: parsed.data, changed, understood, notes };
}
