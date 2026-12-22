/** Pieces most sections share: the heading block, buttons and simple text. */
import type { Link, Section } from "../spec";
import { icon } from "./art";
import { esc, linkAttrs, linkHref, type Ctx } from "./context";

export function paragraphs(text: string | undefined, className = ""): string {
  if (!text) return "";
  return text
    .split(/\n\s*\n|\n/)
    .filter((p) => p.trim())
    .map((p) => `<p${className ? ` class="${className}"` : ""}>${esc(p.trim())}</p>`)
    .join("");
}

export function eyebrow(s: Section): string {
  return s.eyebrow ? `<p class="eyebrow">${esc(s.eyebrow)}</p>` : "";
}

export function head(s: Section, className = ""): string {
  if (!s.heading && !s.eyebrow) return "";
  return `<header class="head ${className}">${eyebrow(s)}${s.heading ? `<h2 id="h-${s.id}">${esc(s.heading)}</h2>` : ""}${paragraphs(s.body, "lede")}</header>`;
}

export function button(ctx: Ctx, link: Link, style: "solid" | "ghost" = "solid"): string {
  const href = linkHref(ctx, link);
  if (!href) return "";
  const lead = link.kind === "phone" ? icon("phone") : link.kind === "email" ? icon("mail") : "";
  return `<a class="btn btn-${style}" ${linkAttrs(ctx, href)}>${lead}<span>${esc(link.label)}</span></a>`;
}

/** The section's own buttons: the first filled, the second outlined. */
export function actions(ctx: Ctx, s: Section, className = ""): string {
  const links = s.actions.filter((l) => linkHref(ctx, l));
  if (!links.length) return "";
  return `<div class="actions ${className}">${links.map((l, i) => button(ctx, l, i ? "ghost" : "solid")).join("")}</div>`;
}

export function textLink(ctx: Ctx, href: string | null, label: string, about = ""): string {
  if (!href) return "";
  return `<a class="more" ${linkAttrs(ctx, href)}${about ? ` aria-label="${esc(`${label}: ${about}`)}"` : ""}><span>${esc(label)}</span>${icon("arrow")}</a>`;
}

export interface Rendered {
  /** Inner markup of the section. */
  html: string;
  /** Extra class on the section element. */
  className?: string;
}
