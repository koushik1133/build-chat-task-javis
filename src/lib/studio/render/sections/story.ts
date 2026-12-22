/** Sections made of the owner's own words: about, text, features, steps, figures, questions, calls to action, gallery. */
import type { Section } from "../../spec";
import type { Ornament } from "../../theme";
import { artPanel, icon, tile } from "../art";
import { actions, eyebrow, head, paragraphs, textLink, type Rendered } from "../blocks";
import { esc, img, linkHref, type Ctx } from "../context";

/** A second drawing for further down the page, so it does not repeat the opening's. */
const SECOND: Record<Ornament, Ornament> = { none: "blobs", arches: "arches", rules: "frame", stripes: "grid", grid: "dots", dots: "blobs", blobs: "dots", frame: "rules" };

const sentences = (text: string) => text.replace(/\s+/g, " ").match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [text];

function more(ctx: Ctx, item: Section["items"][number]): string {
  return item.link ? textLink(ctx, linkHref(ctx, item.link), item.link.label) : "";
}

export function about(ctx: Ctx, s: Section): Rendered {
  const body = s.body ?? "";
  if (s.variant === "statement") {
    const [first, ...rest] = sentences(body);
    return {
      html: `<div class="wrap statement">${eyebrow(s) || (s.heading ? `<p class="eyebrow">${esc(s.heading)}</p>` : "")}<h2 class="big">${esc(body ? first : s.heading ?? "")}</h2><div class="statement-rest">${rest.length ? `<p>${esc(rest.join(" "))}</p>` : ""}${actions(ctx, s)}</div>${items(ctx, s)}</div>`,
    };
  }
  if (s.variant === "columns") {
    return { html: `<div class="wrap about-cols"><header class="head">${eyebrow(s)}${s.heading ? `<h2>${esc(s.heading)}</h2>` : ""}</header><div${body.length > 360 ? ' class="cols"' : ""}>${paragraphs(body)}${actions(ctx, s)}</div>${items(ctx, s)}</div>` };
  }
  if (s.variant === "timeline") {
    const marks = s.items.length ? s.items.map((i) => ({ title: i.title, text: i.text, meta: i.meta })) : sentences(body).slice(0, 6).map((t) => ({ title: "", text: t, meta: undefined }));
    return {
      html: `<div class="wrap narrow">${head(s.items.length ? s : { ...s, body: undefined })}<ol class="timeline">${marks.map((m) => `<li>${m.meta ? `<p class="when">${esc(m.meta)}</p>` : ""}${m.title ? `<h3>${esc(m.title)}</h3>` : ""}${m.text ? `<p>${esc(m.text)}</p>` : ""}</li>`).join("")}</ol>${actions(ctx, s)}</div>`,
    };
  }
  const photo = img(ctx, s.image, "", { w: 900, h: 1100 });
  return {
    html: `<div class="wrap about-split"><div class="about-visual">${photo ? `<div class="art">${photo}</div>` : artPanel(SECOND[ctx.spec.brand.ornament], "", "")}</div><div class="about-copy">${head({ ...s, body: undefined })}${paragraphs(body)}${items(ctx, s)}${actions(ctx, s)}</div></div>`,
  };
}

/** Short points under an about section (skills, experience and the like). */
function items(ctx: Ctx, s: Section): string {
  if (!s.items.length) return "";
  return `<ul class="points">${s.items.map((i) => `<li>${i.meta ? `<span class="when">${esc(i.meta)}</span>` : ""}<strong>${esc(i.title)}</strong>${i.text ? `<span>${esc(i.text)}</span>` : ""}${more(ctx, i)}</li>`).join("")}</ul>`;
}

export function textSection(ctx: Ctx, s: Section): Rendered {
  const photo = img(ctx, s.image, "", { w: 1200, h: 700 });
  if (s.variant === "two-column") {
    return { html: `<div class="wrap about-cols"><header class="head">${eyebrow(s)}${s.heading ? `<h2>${esc(s.heading)}</h2>` : ""}</header><div>${photo}${paragraphs(s.body)}${items(ctx, s)}${actions(ctx, s)}</div></div>` };
  }
  return { html: `<div class="wrap narrow prose">${head({ ...s, body: undefined })}${photo}${paragraphs(s.body)}${items(ctx, s)}${actions(ctx, s)}</div>` };
}

export function features(ctx: Ctx, s: Section): Rendered {
  if (s.variant === "checklist") {
    return {
      html: `<div class="wrap about-cols"><header class="head">${eyebrow(s)}${s.heading ? `<h2>${esc(s.heading)}</h2>` : ""}${paragraphs(s.body, "lede")}${actions(ctx, s)}</header><ul class="checks">${s.items.map((i) => `<li>${icon("check")}<div><h3>${esc(i.title)}</h3>${i.text ? `<p>${esc(i.text)}</p>` : ""}${more(ctx, i)}</div></li>`).join("")}</ul></div>`,
    };
  }
  const bento = s.variant === "bento";
  return {
    html: `<div class="wrap has-head">${head(s)}<ul class="${bento ? "bento" : "grid-3 icon-grid"}">${s.items.map((i, n) => `<li${bento ? ` class="b${n % 5}"` : ""}>${i.image ? img(ctx, i.image, i.title, { w: 600, h: 400 }) : ""}<span class="badge">${icon(i.icon ?? (["spark", "check", "heart", "shield", "clock", "star"] as const)[n % 6])}</span><h3>${esc(i.title)}</h3>${i.text ? `<p>${esc(i.text)}</p>` : ""}${more(ctx, i)}</li>`).join("")}</ul>${actions(ctx, s)}</div>`,
  };
}

export function steps(ctx: Ctx, s: Section): Rendered {
  const cls = s.variant === "timeline" ? "timeline" : s.variant === "cards" ? "grid-3 step-cards" : "grid-3 step-nums";
  return {
    html: `<div class="wrap has-head${s.variant === "timeline" ? " narrow" : ""}">${head(s)}<ol class="${cls}">${s.items.map((i, n) => `<li><span class="step-n" aria-hidden="true">${n + 1}</span><div><h3>${esc(i.title)}</h3>${i.text ? `<p>${esc(i.text)}</p>` : ""}${more(ctx, i)}</div></li>`).join("")}</ol>${actions(ctx, s)}</div>`,
  };
}

export function stats(ctx: Ctx, s: Section): Rendered {
  const list = `<dl class="stat-list">${s.items.map((i) => `<div><dt>${esc(i.text ?? i.meta ?? "")}</dt><dd>${esc(i.title)}</dd></div>`).join("")}</dl>`;
  return s.variant === "inline"
    ? { html: `<div class="wrap stats-inline">${head(s)}${list}</div>` }
    : { html: `<div class="wrap">${head(s)}${list}${actions(ctx, s)}</div>`, className: "stats-band" };
}

export function faq(ctx: Ctx, s: Section): Rendered {
  if (s.variant === "two-column") {
    return { html: `<div class="wrap">${head(s)}<dl class="faq-cols">${s.items.map((i) => `<div><dt>${esc(i.title)}</dt><dd>${esc(i.text ?? "")}${more(ctx, i)}</dd></div>`).join("")}</dl>${actions(ctx, s)}</div>` };
  }
  return {
    html: `<div class="wrap narrow">${head(s)}<div class="faq">${s.items.map((i, n) => `<details name="faq-${s.id}"${n ? "" : " open"}><summary>${esc(i.title)}<span aria-hidden="true"></span></summary><div>${paragraphs(i.text)}${more(ctx, i)}</div></details>`).join("")}</div>${actions(ctx, s)}</div>`,
  };
}

export function cta(ctx: Ctx, s: Section): Rendered {
  const copy = `<div class="cta-copy">${eyebrow(s)}${s.heading ? `<h2>${esc(s.heading)}</h2>` : ""}${paragraphs(s.body, "lede")}</div>`;
  const box = s.variant === "boxed" ? "cta cta-boxed" : s.variant === "split" ? "cta cta-split" : "cta cta-banner";
  return { html: `<div class="wrap"><div class="${box}">${copy}${actions(ctx, s)}</div></div>` };
}

export function gallery(ctx: Ctx, s: Section): Rendered {
  const cls = s.variant === "strip" ? "strip" : s.variant === "grid" ? "gal-grid" : "mosaic";
  return {
    html: `<div class="wrap has-head">${head(s)}<ul class="${cls}"${cls === "strip" ? ' tabindex="0" aria-label="Gallery, scrolls sideways"' : ""}>${s.items
      .map((i, n) => `<li class="g${n % 6}"><figure>${img(ctx, i.image, i.title, { w: 800, h: 800 }) || tile(i.title, n)}<figcaption>${esc(i.title)}${i.text ? `<span>${esc(i.text)}</span>` : ""}</figcaption></figure></li>`)
      .join("")}</ul>${actions(ctx, s)}</div>`,
  };
}
