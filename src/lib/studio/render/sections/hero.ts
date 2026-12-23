/** The five opening layouts. */
import type { Section } from "../../spec";
import { artPanel, icon, stars } from "../art";
import { actions, eyebrow, paragraphs, type Rendered } from "../blocks";
import { addressText, appUrl, esc, hoursRows, img, linkAttrs, listedPrice, mapHref, telHref, type Ctx } from "../context";

/** A score is only worth opening with when it is good and enough people gave one. Every review still shows further down. */
const HEADLINE_REVIEWS = 5;
const HEADLINE_AVERAGE = 4;

function rating(ctx: Ctx): string {
  const { average, count } = ctx.data.reviews;
  if (!average || average < HEADLINE_AVERAGE || count < HEADLINE_REVIEWS) return "";
  return `<p class="proof">${stars(average)}<span><strong>${esc(average.toFixed(1))}</strong> from ${count} reviews</span></p>`;
}

/** Up to four real things the business offers, for the strip and index in some openings. */
function highlights(ctx: Ctx): Array<{ name: string; note: string; href: string | null }> {
  const d = ctx.data;
  const lists = [
    d.courses.map((c) => ({ name: c.title, note: c.summary ?? "", url: c.url })),
    d.services.map((s) => ({ name: s.name, note: s.priceMinor ? listedPrice(ctx, s) : "", url: s.url })),
    d.classes.map((c) => ({ name: c.name, note: c.priceMinor ? listedPrice(ctx, c) : "", url: c.url })),
    d.campaigns.map((c) => ({ name: c.title, note: c.summary ?? "", url: c.url })),
    d.menus.flatMap((m) => m.sections).map((s) => ({ name: s.name, note: "", url: d.links.dine ?? "" })),
  ];
  const best = lists.find((l) => l.length >= 3) ?? lists.find((l) => l.length) ?? [];
  const seen = new Set<string>();
  return best.filter((x) => !seen.has(x.name) && seen.add(x.name)).slice(0, 4).map((x) => ({ name: x.name, note: x.note.slice(0, 70), href: appUrl(ctx, x.url) }));
}

function title(ctx: Ctx, s: Section, className = ""): string {
  const text = s.heading ?? ctx.spec.meta.name;
  const size = text.length > 70 ? " long" : text.length < 22 ? " short" : "";
  return `<h1 class="${className}${size}">${esc(text)}</h1>`;
}

function visual(ctx: Ctx, s: Section, className: string): string {
  const photo = img(ctx, s.image, s.heading ?? ctx.spec.meta.name, { w: 1000, h: 1200 });
  return photo ? `<div class="art ${className}">${photo}</div>` : artPanel(ctx.spec.brand.ornament, ctx.spec.meta.name, className);
}

export function hero(ctx: Ctx, s: Section): Rendered {
  switch (s.variant) {
    case "centered": {
      const items = highlights(ctx);
      const photo = img(ctx, s.image, "", { w: 1600, h: 700 });
      const band = photo
        ? `<div class="hero-band photo">${photo}</div>`
        : items.length >= 2
          ? `<ul class="hero-band picks">${items.map((x, i) => `<li class="pick pick-${i}">${x.href ? `<a ${linkAttrs(ctx, x.href)}>` : "<div>"}<span class="pick-n" aria-hidden="true">${String(i + 1).padStart(2, "0")}</span><strong>${esc(x.name)}</strong>${x.note ? `<small>${esc(x.note)}</small>` : ""}${x.href ? `${icon("arrow")}</a>` : "</div>"}</li>`).join("")}</ul>`
          : `<div class="hero-band drawn">${artPanel(ctx.spec.brand.ornament, ctx.spec.meta.name)}</div>`;
      return { html: `<div class="wrap hero-center">${eyebrow(s)}${title(ctx, s)}${paragraphs(s.body, "lede")}${actions(ctx, s)}${rating(ctx)}</div><div class="wrap">${band}</div>` };
    }
    case "editorial": {
      const photo = img(ctx, s.image, "", { w: 1600, h: 700 });
      const index = [...ctx.spec.pages[0].sections]
        .filter((x) => x.type !== "hero" && x.heading && ctx.sections.has(x.id))
        .slice(0, 4);
      return {
        html: `<div class="wrap">${eyebrow(s)}${title(ctx, s, "giant")}<div class="ed-row"><div class="ed-intro">${paragraphs(s.body, "lede")}${actions(ctx, s)}${rating(ctx)}</div>${index.length ? `<ol class="ed-index" aria-label="On this page">${index.map((x, i) => `<li><a href="#s-${x.id}"><span aria-hidden="true">${String(i + 1).padStart(2, "0")}</span>${esc(x.heading!)}${icon("arrow")}</a></li>`).join("")}</ol>` : `<div class="ed-mark">${artPanel(ctx.spec.brand.ornament, ctx.spec.meta.name)}</div>`}</div>${photo ? `<div class="ed-photo">${photo}</div>` : ""}</div>`,
      };
    }
    case "cover": {
      const photo = img(ctx, s.image, "", { w: 1920, h: 1200, className: "cover-img" });
      const next = ctx.data.events[0];
      const address = addressText(ctx);
      const map = mapHref(ctx);
      const hours = hoursRows(ctx);
      const facts = [
        next ? `<li><span>Next up</span><a ${linkAttrs(ctx, appUrl(ctx, next.url) ?? "#")}>${esc(next.title)}</a></li>` : "",
        address ? `<li><span>Find us</span>${map ? `<a ${linkAttrs(ctx, map)}>${esc(address)}</a>` : `<b>${esc(address)}</b>`}</li>` : "",
        hours.length ? `<li><span>Appointment times</span><b>${esc(hours[0].days)}, ${esc(hours[0].time)}</b></li>` : "",
      ].join("");
      return {
        className: photo ? "has-photo" : "",
        html: `${photo ? `${photo}<div class="scrim" aria-hidden="true"></div>` : artPanel(ctx.spec.brand.ornament, ctx.spec.meta.name, "cover-art")}<div class="wrap cover-body">${eyebrow(s)}${title(ctx, s)}${paragraphs(s.body, "lede")}${actions(ctx, s)}${rating(ctx)}${facts ? `<ul class="facts">${facts}</ul>` : ""}</div>`,
      };
    }
    case "booking-card": {
      const { phone, email } = ctx.spec.contact;
      const tel = telHref(phone);
      const address = addressText(ctx);
      const hours = hoursRows(ctx).slice(0, 4);
      const main = s.actions[0];
      const rest = { ...s, actions: s.actions.slice(0, 1) };
      const rows = [
        tel ? `<li>${icon("phone")}<a ${linkAttrs(ctx, tel)}>${esc(phone)}</a></li>` : "",
        email ? `<li>${icon("mail")}<a ${linkAttrs(ctx, `mailto:${email}`)}>${esc(email)}</a></li>` : "",
        address ? `<li>${icon("map-pin")}<span>${esc(address)}</span></li>` : "",
      ].join("");
      const services = ctx.data.services.slice(0, 3);
      const list = hours.length
        ? `<h3>Appointment times</h3><dl class="mini-hours">${hours.map((h) => `<div><dt>${esc(h.days)}</dt><dd>${esc(h.time)}</dd></div>`).join("")}</dl>`
        : services.length
          ? `<h3>Popular</h3><dl class="mini-hours">${services.map((v) => `<div><dt>${esc(v.name)}</dt><dd>${v.priceMinor ? esc(listedPrice(ctx, v)) : ""}</dd></div>`).join("")}</dl>`
          : "";
      const card = rows || list;
      const photo = img(ctx, s.image, "", { w: 900, h: 600 });
      return {
        html: `<div class="wrap bc"><div class="bc-copy">${eyebrow(s)}${title(ctx, s)}${paragraphs(s.body, "lede")}${actions(ctx, s)}${rating(ctx)}</div><aside class="bc-card" aria-label="Contact details">${photo}${card ? `${list}${rows ? `<ul class="bc-rows">${rows}</ul>` : ""}` : `${artPanel(ctx.spec.brand.ornament, ctx.spec.meta.name, "bc-art")}<p class="bc-note">${esc(ctx.spec.meta.tagline ?? ctx.spec.meta.name)}</p>`}${main ? actions(ctx, rest, "bc-cta") : ""}</aside></div>`,
      };
    }
    default:
      return {
        html: `<div class="wrap hero-split"><div class="hero-copy">${eyebrow(s)}${title(ctx, s)}${paragraphs(s.body, "lede")}${actions(ctx, s)}${rating(ctx)}</div><div class="hero-visual">${visual(ctx, s, "hero-art")}</div></div>`,
      };
  }
}
