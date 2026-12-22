/**
 * `renderSite(spec, data, options)`: a validated spec and the business's live data in, one complete HTML document out.
 * Pure and client-safe. Every printed string is escaped, every address allow-listed, and there is no script.
 */
import type { BusinessData } from "../data-types";
import { safeUrl } from "../safety";
import type { DataKey, Section, SectionType, SiteSpec } from "../spec";
import { fontsHref } from "../theme";
import { button, type Rendered } from "./blocks";
import { addressText, appUrl, esc, imageUrl, linkAttrs, linkHref, originOf, telHref, type Ctx, type RenderOptions } from "./context";
import { stylesheet } from "./css";
import { contact, socialList, visit } from "./sections/contact";
import { hero } from "./sections/hero";
import { causes, classes, courses, dataKey, events, jobs, menu, plans, products, services, stays } from "./sections/lists";
import { reviews, team } from "./sections/people";
import { about, cta, faq, features, gallery, stats, steps, textSection } from "./sections/story";

export type { RenderOptions } from "./context";

const RENDERERS: Record<SectionType, (ctx: Ctx, s: Section) => Rendered> = {
  hero, about, services, menu, products, plans, classes, events, courses, causes, stays, jobs, reviews, team, gallery,
  features, steps, stats, faq, cta, contact, visit, text: textSection,
};

const BUSINESS_TYPES: readonly SectionType[] = ["services", "menu", "products", "plans", "classes", "events", "courses", "causes", "stays", "jobs", "reviews", "team"];

function listLength(data: BusinessData, key: DataKey): number {
  if (key === "reviews") return data.reviews.items.length;
  if (key === "hours") return data.hours.length + data.contact.addresses.length;
  return data[key].length;
}

/** Whether a section has anything to show. An empty one is left out rather than printed as a bare heading. */
export function isVisible(spec: SiteSpec, data: BusinessData, s: Section): boolean {
  if (s.hidden) return false;
  if (BUSINESS_TYPES.includes(s.type)) {
    if (s.source !== "business") return s.items.length > 0;
    const key = dataKey(s);
    return key ? listLength(data, key) > 0 : false;
  }
  switch (s.type) {
    case "hero": return true;
    case "about": case "text": return Boolean(s.body || s.items.length || s.image);
    case "features": case "steps": case "stats": case "faq": case "gallery": return s.items.length > 0;
    case "cta": return Boolean(s.heading || s.body || s.actions.length);
    case "contact": return spec.form.enabled || Boolean(spec.contact.phone || spec.contact.email || spec.contact.address || spec.contact.social.length);
    case "visit":
      return Boolean(spec.contact.address || spec.contact.phone || spec.contact.email || data.contact.addresses.length || (s.source === "business" ? data.hours.length : s.items.length));
    default: return false;
  }
}

const NAV_LABELS: Partial<Record<SectionType, string>> = {
  about: "About", services: "Services", menu: "Menu", products: "Shop", plans: "Memberships", classes: "Timetable", events: "Events",
  courses: "Courses", causes: "Appeals", stays: "Stays", jobs: "Jobs", reviews: "Reviews", team: "Team", gallery: "Gallery", faq: "FAQ",
  contact: "Contact", visit: "Visit",
};

/** schema.org types, written as microdata so no script block is needed. */
const SCHEMA: Record<SiteSpec["brand"]["artDirection"], string> = {
  salon: "BeautySalon", restaurant: "Restaurant", trades: "HomeAndConstructionBusiness", education: "EducationalOrganization",
  nonprofit: "NGO", consultant: "ProfessionalService", retail: "Store", fitness: "ExerciseGym", events: "LocalBusiness",
  stays: "LodgingBusiness", health: "MedicalBusiness", creative: "ProfessionalService", general: "LocalBusiness",
};

function structured(ctx: Ctx): string {
  const { spec } = ctx;
  const meta = (prop: string, value: string | null | undefined) => (value ? `<meta itemprop="${prop}" content="${esc(value)}">` : "");
  return [
    meta("name", spec.meta.name),
    meta("description", spec.meta.description),
    meta("telephone", spec.contact.phone),
    meta("email", spec.contact.email),
    meta("address", addressText(ctx)),
    meta("logo", imageUrl(ctx, spec.meta.logo)),
    meta("image", shareImage(ctx)),
    ...spec.contact.social.map((s) => (safeUrl(s.url) ? `<link itemprop="sameAs" href="${esc(s.url)}">` : "")),
  ].join("");
}

function shareImage(ctx: Ctx): string | null {
  const first = ctx.spec.pages[0].sections.find((s) => s.type === "hero")?.image;
  const d = ctx.data;
  return imageUrl(ctx, first) ?? imageUrl(ctx, d.products[0]?.imageUrl) ?? imageUrl(ctx, d.events[0]?.imageUrl) ?? imageUrl(ctx, d.stays[0]?.imageUrl) ?? imageUrl(ctx, ctx.spec.meta.logo);
}

function header(ctx: Ctx, multiPage: boolean, shown: Section[][]): string {
  const { spec } = ctx;
  const logo = imageUrl(ctx, spec.meta.logo);
  const brand = `<a class="brand" href="#${multiPage ? `p-${spec.pages[0].id}` : "top"}">${logo ? `<img src="${esc(logo)}" alt="" width="96" height="38">` : ""}<span>${esc(spec.meta.name)}</span></a>`;
  const seen = new Set<string>();
  const links = multiPage
    ? spec.pages.filter((p) => ctx.pages.has(p.id)).map((p) => ({ href: `#p-${p.id}`, label: p.navLabel ?? p.title }))
    : shown[0]
        .flatMap((s) => {
          const label = s.type === "stays" && dataKey(s) === "homes" ? "Homes" : NAV_LABELS[s.type];
          if (!label || seen.has(label)) return [];
          seen.add(label);
          return [{ href: `#s-${s.id}`, label, type: s.type }];
        })
        // Contact is the one link a visitor must always find.
        .filter((l, i, all) => i < 4 || l.type === "contact" || all.length <= 5);
  const cta = spec.nav.cta && linkHref(ctx, spec.nav.cta) ? button(ctx, spec.nav.cta) : "";
  return `<header class="top"><div class="wrap">${brand}${links.length > 1 ? `<nav class="nav" aria-label="Main">${links.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join("")}</nav>` : ""}${cta}</div></header>`;
}

const FEATURE_LINKS: Array<[keyof BusinessData["links"], string]> = [
  ["booking", "Book an appointment"], ["classes", "Class timetable"], ["shop", "Shop online"], ["dine", "Order or reserve"], ["join", "Become a member"],
  ["give", "Donate"], ["events", "Events"], ["courses", "Courses"], ["stay", "Places to stay"], ["homes", "Homes to rent"], ["careers", "Work with us"],
  ["help", "Help centre"], ["reviews", "Reviews"],
];

function footer(ctx: Ctx, multiPage: boolean): string {
  const { spec } = ctx;
  const { phone, email } = spec.contact;
  const tel = telHref(phone);
  const address = addressText(ctx);
  const reach = [
    tel ? `<p><a ${linkAttrs(ctx, tel)}>${esc(phone)}</a></p>` : "",
    email ? `<p><a ${linkAttrs(ctx, `mailto:${email}`)}>${esc(email)}</a></p>` : "",
    address ? `<p>${esc(address)}</p>` : "",
  ].join("");
  const features = FEATURE_LINKS.flatMap(([key, label]) => {
    const href = appUrl(ctx, ctx.data.links[key]);
    return href ? [`<li><a ${linkAttrs(ctx, href)}>${label}</a></li>`] : [];
  });
  const pages = multiPage ? spec.pages.filter((p) => ctx.pages.has(p.id)).map((p) => `<li><a href="#p-${p.id}">${esc(p.navLabel ?? p.title)}</a></li>`) : [];
  const links = [...pages, ...features];
  const tone = spec.brand.mode === "dark" ? "surface" : "contrast";
  return `<footer class="foot t-${tone}"><div class="wrap"><div class="foot-grid"><div><h2>${esc(spec.meta.name)}</h2>${spec.meta.tagline ? `<p>${esc(spec.meta.tagline)}</p>` : ""}${socialList(ctx)}</div>${reach ? `<div><h3>Contact</h3>${reach}</div>` : ""}${links.length ? `<div><h3>Explore</h3><ul>${links.join("")}</ul></div>` : ""}</div><p class="foot-end">© ${new Date().getUTCFullYear()} ${esc(spec.meta.name)}${spec.footer.note ? ` · ${esc(spec.footer.note)}` : ""}</p></div></footer>`;
}

const RTL = new Set(["ar", "he", "fa", "ur"]);

export function renderSite(spec: SiteSpec, data: BusinessData, options: RenderOptions): string {
  const origin = originOf(options.appOrigin);
  const lang = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(spec.meta.language) ? spec.meta.language : "en";

  const visible = spec.pages.map((p) => p.sections.filter((s) => isVisible(spec, data, s)));
  const pages = spec.pages.map((page, i) => ({ page, sections: visible[i] })).filter((p, i) => i === 0 || p.sections.length > 0);
  const multiPage = pages.length > 1;
  const ctx: Ctx = {
    spec, data, opts: options, origin, lang,
    sections: new Set(pages.flatMap((p) => p.sections.map((s) => s.id))),
    pages: new Set(multiPage ? pages.map((p) => p.page.id) : []),
    css: new Set(),
    firstImage: true,
  };

  const top = header(ctx, multiPage, pages.map((p) => p.sections));
  const body = pages
    .map(({ page, sections }, index) => {
      let hasTitle = sections.some((s) => s.type === "hero");
      const markup = sections
        .map((s) => {
          ctx.css.add(s.type);
          const out = RENDERERS[s.type](ctx, s);
          // A sub-page without an opening still needs a top-level heading: its first heading becomes it.
          let html = out.html;
          if (index > 0 && !hasTitle && /<h2[\s>]/.test(html)) {
            html = html.replace(/<h2([\s>])/, "<h1$1").replace("</h2>", "</h1>");
            hasTitle = true;
          }
          // "Make it darker" and friends act on the section's tone. A light-mode cover with no photo and no chosen tone
          // is a field of the brand colour.
          const tone = s.type === "hero" && s.variant === "cover" && s.tone === "default" && !s.image && spec.brand.mode === "light" ? "primary" : s.tone;
          return `<section id="s-${s.id}" class="sec t-${tone} sec-${s.type} v-${s.variant}${out.className ? ` ${out.className}` : ""}">${html}</section>`;
        })
        .join("\n");
      return multiPage ? `<div class="page${index === 0 ? " home" : ""}" id="p-${page.id}">${markup}</div>` : markup;
    })
    .join("\n");
  const end = footer(ctx, multiPage);

  const title = spec.meta.tagline && !spec.meta.tagline.toLowerCase().includes(spec.meta.name.toLowerCase()) ? `${spec.meta.name} | ${spec.meta.tagline}` : spec.meta.name;
  const description = spec.meta.description ?? spec.meta.tagline ?? spec.meta.name;
  const share = shareImage(ctx);
  const favicon = imageUrl(ctx, spec.meta.favicon);
  const b = spec.brand;

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${RTL.has(lang.slice(0, 2)) ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
${options.mode === "preview" ? '<base href="about:srcdoc">\n' : ""}<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="${b.palette.background}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:site_name" content="${esc(spec.meta.name)}">
${share ? `<meta property="og:image" content="${esc(share)}">\n<meta name="twitter:card" content="summary_large_image">` : '<meta name="twitter:card" content="summary">'}
${favicon ? `<link rel="icon" href="${esc(favicon)}">` : '<link rel="icon" href="data:,">'}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${esc(fontsHref(b.fonts))}">
<style>${stylesheet(spec, ctx.css, multiPage)}</style>
</head>
<body id="top" class="ad-${b.artDirection} orn-${b.ornament} f-${b.fonts} hd-${headStyle(b.artDirection)} m-${b.mode}" itemscope itemtype="https://schema.org/${SCHEMA[b.artDirection]}">
${structured(ctx)}
<a class="skip" href="#main">Skip to content</a>
${top}
<main id="main">
${body}
</main>
${end}
</body>
</html>`;
}

/** Where section headings sit: centred, above on the left, or in a side column. */
function headStyle(direction: SiteSpec["brand"]["artDirection"]): "center" | "left" | "aside" {
  if (direction === "salon" || direction === "restaurant" || direction === "events" || direction === "education") return "center";
  if (direction === "consultant" || direction === "creative" || direction === "nonprofit") return "aside";
  return "left";
}
