/** Reviews and the team. */
import type { Section } from "../../spec";
import { stars, tile } from "../art";
import { actions, head, textLink, type Rendered } from "../blocks";
import { appUrl, esc, img, type Ctx } from "../context";

export function reviews(ctx: Ctx, s: Section): Rendered {
  const business = s.source === "business";
  const rows = (business ? ctx.data.reviews.items : s.items.map((i) => ({ author: i.title, rating: null, text: i.text ?? "" }))).filter((r) => r.text).slice(0, s.limit ?? (s.variant === "wall" ? 9 : 3));
  type R = (typeof rows)[number];
  const quote = (r: R) => `<figure class="quote">${stars(r.rating)}<blockquote><p>${esc(r.text)}</p></blockquote><figcaption>${esc(r.author)}</figcaption></figure>`;
  const all = business ? textLink(ctx, appUrl(ctx, ctx.data.links.reviews), "Read all reviews") : "";
  const { average, count } = ctx.data.reviews;
  const summary = business && average && count > 0 ? `<p class="average"><strong>${esc(average.toFixed(1))}</strong>${stars(average)}<span>${count} ${count === 1 ? "review" : "reviews"}</span></p>` : "";
  let list: string;
  if (s.variant === "spotlight") {
    const best = [...rows].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0];
    list = best ? `<div class="spot-quote">${quote(best)}</div>` : "";
    return { html: `<div class="wrap narrow center">${head(s)}${list}${summary}${all}${actions(ctx, s)}</div>` };
  }
  if (s.variant === "wall") list = `${summary}<div class="wall${rows.length === 2 || rows.length === 4 ? " few" : ""}">${rows.map(quote).join("")}</div>`;
  else list = `<div class="quotes">${rows.map(quote).join("")}</div>`;
  return { html: `<div class="wrap has-head">${head(s)}${list}${all}${actions(ctx, s)}</div>` };
}

export function team(ctx: Ctx, s: Section): Rendered {
  const rows = (s.source === "business" ? ctx.data.team.map((m) => ({ name: m.name, role: m.role ?? "", image: null as string | null })) : s.items.map((i) => ({ name: i.title, role: i.meta ?? i.text ?? "", image: i.image ?? null }))).slice(0, s.limit ?? 12);
  const list =
    s.variant === "list"
      ? `<ul class="team-list">${rows.map((m) => `<li><h3>${esc(m.name)}</h3><span class="leader" aria-hidden="true"></span><p>${esc(m.role)}</p></li>`).join("")}</ul>`
      : `<ul class="portraits">${rows.map((m, n) => `<li>${img(ctx, m.image, m.name, { w: 320, h: 320 }) || tile(m.name, n)}<h3>${esc(m.name)}</h3>${m.role ? `<p>${esc(m.role)}</p>` : ""}</li>`).join("")}</ul>`;
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}
