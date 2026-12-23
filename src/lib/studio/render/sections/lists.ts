/** Sections that list what the business sells or runs. Each reads live data, or the owner's own items. */
import type { DataKey, Item, Section } from "../../spec";
import { icon, tile } from "../art";
import { actions, head, textLink, type Rendered } from "../blocks";
import { appUrl, esc, img, intl, linkAttrs, linkHref, listedPrice, money, type Ctx } from "../context";

export interface Row {
  name: string;
  text: string;
  price: string;
  meta: string;
  image: string | null;
  href: string | null;
  cta: string;
}

const row = (over: Partial<Row> & { name: string }): Row => ({ text: "", price: "", meta: "", image: null, href: null, cta: "View", ...over });

const own = (ctx: Ctx, items: Item[]): Row[] =>
  items.map((i) => row({ name: i.title, text: i.text ?? "", price: i.price ?? "", meta: i.meta ?? "", image: i.image ?? null, href: i.link ? linkHref(ctx, i.link) : null, cta: i.link?.label ?? "" }));

export const duration = (minutes: number): string => {
  if (!minutes || minutes <= 0) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h} hr ${m} min` : `${h} hr`) : `${m} min`;
};

function every(interval: string, count: number): string {
  const unit = interval.replace(/ly$/, "").toLowerCase() || "month";
  return count > 1 ? `every ${count} ${unit}s` : `per ${unit}`;
}

const pct = (raised: number, goal: number | null) => (goal && goal > 0 ? Math.max(0, Math.min(100, Math.round((raised / goal) * 100))) : null);

/** The list a section reads, limited as the owner asked. */
export function dataKey(s: Section): DataKey | undefined {
  const fallback: Partial<Record<Section["type"], DataKey>> = { services: "services", menu: "menus", products: "products", plans: "plans", classes: "classes", events: "events", courses: "courses", causes: "campaigns", stays: "stays", jobs: "jobs", reviews: "reviews", team: "team", visit: "hours" };
  return s.data ?? fallback[s.type];
}

const limited = <T>(list: T[], limit: number | undefined, max: number) => list.slice(0, limit ?? max);

export function serviceRows(ctx: Ctx, s: Section): Row[] {
  if (s.source !== "business") return own(ctx, s.items);
  return limited(ctx.data.services, s.limit, 12).map((v) =>
    row({ name: v.name, text: v.description ?? "", price: listedPrice(ctx, v), meta: duration(v.durationMinutes), href: appUrl(ctx, v.url), cta: "Book" }));
}

function priceTag(r: Row): string {
  return r.price ? `<span class="price">${esc(r.price)}</span>` : "";
}

export function services(ctx: Ctx, s: Section): Rendered {
  const rows = serviceRows(ctx, s);
  let list: string;
  if (s.variant === "price-list") {
    list = `<ul class="price-list${rows.length > 5 ? " two" : ""}">${rows.map((r) => `<li><div class="pl-top"><h3>${esc(r.name)}</h3><span class="leader" aria-hidden="true"></span>${priceTag(r)}</div>${r.text ? `<p>${esc(r.text)}</p>` : ""}${r.meta || r.href ? `<div class="pl-foot">${r.meta ? `<span class="meta">${esc(r.meta)}</span>` : ""}${textLink(ctx, r.href, r.cta, r.name)}</div>` : ""}</li>`).join("")}</ul>`;
  } else if (s.variant === "numbered-rows") {
    list = `<ol class="num-rows">${rows.map((r, n) => `<li><span class="num" aria-hidden="true">${String(n + 1).padStart(2, "0")}</span><h3>${esc(r.name)}</h3><div>${r.text ? `<p>${esc(r.text)}</p>` : ""}<p class="meta">${[r.meta, r.price].filter(Boolean).map(esc).join(" · ")}</p></div>${textLink(ctx, r.href, r.cta, r.name)}</li>`).join("")}</ol>`;
  } else if (s.variant === "alternating") {
    list = `<ul class="alt-rows">${rows.map((r, n) => `<li><div class="alt-visual">${img(ctx, r.image, r.name, { w: 800, h: 560 }) || tile(r.name, n)}</div><div class="alt-copy">${r.meta ? `<p class="meta">${esc(r.meta)}</p>` : ""}<h3>${esc(r.name)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ""}<div class="alt-foot">${priceTag(r)}${textLink(ctx, r.href, r.cta, r.name)}</div></div></li>`).join("")}</ul>`;
  } else {
    list = `<ul class="cards n${rows.length}">${rows.map((r) => `<li class="card">${r.image ? img(ctx, r.image, r.name, { w: 600, h: 400 }) : ""}<div class="card-body">${r.meta ? `<p class="meta">${icon("clock")}${esc(r.meta)}</p>` : ""}<h3>${esc(r.name)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ""}<div class="card-foot">${priceTag(r) || "<span></span>"}${textLink(ctx, r.href, r.cta, r.name)}</div></div></li>`).join("")}</ul>`;
  }
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}

interface Course {
  name: string;
  items: Array<{ name: string; text: string; price: string; tags: string[]; allergens: string[] }>;
}

function courses_(ctx: Ctx, s: Section): Course[] {
  if (s.source !== "business") {
    const groups = new Map<string, Course["items"]>();
    for (const i of s.items) {
      const key = i.meta ?? "";
      groups.set(key, [...(groups.get(key) ?? []), { name: i.title, text: i.text ?? "", price: i.price ?? "", tags: [], allergens: [] }]);
    }
    return [...groups].map(([name, items]) => ({ name, items }));
  }
  const many = ctx.data.menus.length > 1;
  return ctx.data.menus.flatMap((m) =>
    m.sections.map((c) => ({
      name: many ? `${m.name}: ${c.name}` : c.name,
      items: limited(c.items, s.limit, 24).map((i) => ({ name: i.name, text: i.description ?? "", price: listedPrice(ctx, i), tags: i.dietary, allergens: i.allergens })),
    })));
}

export function menu(ctx: Ctx, s: Section): Rendered {
  const list = courses_(ctx, s);
  const dish = (i: Course["items"][number]) =>
    `<li><div class="pl-top"><h4>${esc(i.name)}</h4><span class="leader" aria-hidden="true"></span>${i.price ? `<span class="price">${esc(i.price)}</span>` : ""}</div>${i.text ? `<p>${esc(i.text)}</p>` : ""}${i.tags.length || i.allergens.length ? `<p class="tags">${i.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}${i.allergens.length ? `<small>Contains ${esc(i.allergens.join(", "))}</small>` : ""}</p>` : ""}</li>`;
  const block = (c: Course) => `<div class="course">${c.name ? `<h3>${esc(c.name)}</h3>` : ""}<ul>${c.items.map(dish).join("")}</ul></div>`;
  const cls = s.variant === "cards" ? "menu-cards" : s.variant === "board" ? "menu-board" : "menu-two";
  const note = s.source === "business" && ctx.data.menuTaxExtra ? `<p class="fine">Tax is added to the bill.</p>` : "";
  return { html: `<div class="wrap has-head">${head(s)}<div class="${cls}">${list.map(block).join("")}</div>${note}${actions(ctx, s)}</div>` };
}

export function products(ctx: Ctx, s: Section): Rendered {
  const rows =
    s.source !== "business"
      ? own(ctx, s.items)
      : limited(ctx.data.products, s.limit, 9).map((p) =>
          row({ name: p.name, text: p.description ?? "", price: listedPrice(ctx, p), meta: p.inStock ? "" : "Sold out", image: p.imageUrl, href: appUrl(ctx, p.url), cta: p.inStock ? "Buy" : "View" }));
  const card = (r: Row, n: number, big = false) =>
    `<li class="product${big ? " big" : ""}"><div class="product-img">${img(ctx, r.image, r.name, big ? { w: 900, h: 900 } : { w: 500, h: 500 }) || tile(r.name, n)}${r.meta ? `<span class="flag">${esc(r.meta)}</span>` : ""}</div><div class="product-body"><h3>${esc(r.name)}</h3>${big && r.text ? `<p>${esc(r.text)}</p>` : ""}<div class="card-foot">${priceTag(r) || "<span></span>"}${textLink(ctx, r.href, r.cta, r.name)}</div></div></li>`;
  let list: string;
  if (s.variant === "spotlight" && rows.length > 1) {
    const [first, ...rest] = rows;
    list = `<div class="spot"><ul class="spot-main">${card(first, 0, true)}</ul><ul class="spot-rest">${rest.slice(0, 4).map((r, n) => card(r, n + 1)).join("")}</ul></div>`;
  } else if (s.variant === "rows") {
    list = `<ul class="prod-rows">${rows.map((r, n) => `<li><div class="thumb">${img(ctx, r.image, r.name, { w: 160, h: 160 }) || tile(r.name, n)}</div><div><h3>${esc(r.name)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ""}${r.meta ? `<p class="meta">${esc(r.meta)}</p>` : ""}</div>${priceTag(r) || "<span></span>"}${textLink(ctx, r.href, r.cta, r.name)}</li>`).join("")}</ul>`;
  } else {
    list = `<ul class="prod-grid">${rows.map((r, n) => card(r, n)).join("")}</ul>`;
  }
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}

export function plans(ctx: Ctx, s: Section): Rendered {
  const rows =
    s.source !== "business"
      ? s.items.map((i) => ({ name: i.title, text: i.text ?? "", price: i.price ?? "", per: i.meta ?? "", benefits: [] as string[], href: i.link ? linkHref(ctx, i.link) : null, cta: i.link?.label ?? "" }))
      : limited(ctx.data.plans, s.limit, 6).map((p) => ({ name: p.name, text: p.description ?? "", price: listedPrice(ctx, p), per: every(p.interval, p.intervalCount), benefits: p.benefits, href: appUrl(ctx, p.url), cta: "Join" }));
  const join = (r: (typeof rows)[number], solid: boolean) =>
    r.href ? `<a class="btn btn-${solid ? "solid" : "ghost"}" ${linkAttrs(ctx, r.href)} aria-label="${esc(`${r.cta} ${r.name}`)}">${esc(r.cta)}</a>` : "";
  const amount = (r: (typeof rows)[number]) => (r.price ? `<p class="plan-price"><strong>${esc(r.price)}</strong>${r.per ? `<span>${esc(r.per)}</span>` : ""}</p>` : "");
  const perks = (r: (typeof rows)[number]) => (r.benefits.length ? `<ul class="perks">${r.benefits.map((b) => `<li>${icon("check")}${esc(b)}</li>`).join("")}</ul>` : "");
  let list: string;
  if (s.variant === "comparison" && rows.some((r) => r.benefits.length)) {
    const all = [...new Set(rows.flatMap((r) => r.benefits))];
    list = `<div class="scroll-x" tabindex="0" role="region" aria-label="Compare plans"><table class="compare"><thead><tr><th scope="col"><span class="sr">Benefit</span></th>${rows.map((r) => `<th scope="col"><span class="plan-name">${esc(r.name)}</span>${amount(r)}</th>`).join("")}</tr></thead><tbody>${all.map((b) => `<tr><th scope="row">${esc(b)}</th>${rows.map((r) => `<td>${r.benefits.includes(b) ? `${icon("check")}<span class="sr">Yes</span>` : '<span aria-hidden="true">–</span><span class="sr">No</span>'}</td>`).join("")}</tr>`).join("")}</tbody><tfoot><tr><td></td>${rows.map((r) => `<td>${join(r, true)}</td>`).join("")}</tr></tfoot></table></div>`;
  } else if (s.variant === "rows") {
    list = `<ul class="plan-rows">${rows.map((r) => `<li><div><h3>${esc(r.name)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ""}${perks(r)}</div>${amount(r)}${join(r, false)}</li>`).join("")}</ul>`;
  } else {
    const featured = rows.length === 3 ? 1 : -1;
    list = `<ul class="tiers">${rows.map((r, n) => `<li class="tier${n === featured ? " featured" : ""}"><h3>${esc(r.name)}</h3>${amount(r)}${r.text ? `<p>${esc(r.text)}</p>` : ""}${perks(r)}${join(r, n === featured || featured < 0)}</li>`).join("")}</ul>`;
  }
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}

interface Session {
  name: string;
  day: string;
  dayKey: string;
  time: string;
  price: string;
  href: string | null;
}

function sessions(ctx: Ctx, s: Section): Session[] {
  if (s.source !== "business") return s.items.map((i) => ({ name: i.title, day: i.meta ?? "", dayKey: i.meta ?? "", time: i.text ?? "", price: i.price ?? "", href: i.link ? linkHref(ctx, i.link) : null }));
  return limited(ctx.data.classes, s.limit, s.variant === "cards" ? 8 : 18).map((c) => ({
    name: c.name,
    day: intl(ctx, c.startsAt, { weekday: "long", day: "numeric", month: "short" }),
    dayKey: intl(ctx, c.startsAt, { year: "numeric", month: "2-digit", day: "2-digit" }),
    time: `${intl(ctx, c.startsAt, { hour: "numeric", minute: "2-digit" })} – ${intl(ctx, c.endsAt, { hour: "numeric", minute: "2-digit" })}`,
    price: listedPrice(ctx, c),
    href: appUrl(ctx, c.url),
  }));
}

export function classes(ctx: Ctx, s: Section): Rendered {
  const rows = sessions(ctx, s);
  const days = [...new Set(rows.map((r) => r.dayKey))].map((key) => ({ label: rows.find((r) => r.dayKey === key)!.day, rows: rows.filter((r) => r.dayKey === key) }));
  let list: string;
  if (s.variant === "day-columns") {
    list = `<div class="day-cols">${days.slice(0, 6).map((d) => `<div class="day"><h3>${esc(d.label)}</h3><ul>${d.rows.map((r) => `<li>${r.href ? `<a ${linkAttrs(ctx, r.href)}>` : "<div>"}<span class="time">${esc(r.time)}</span><strong>${esc(r.name)}</strong>${r.price ? `<small>${esc(r.price)}</small>` : ""}${r.href ? "</a>" : "</div>"}</li>`).join("")}</ul></div>`).join("")}</div>`;
  } else if (s.variant === "cards") {
    list = `<ul class="cards">${rows.map((r) => `<li class="card"><div class="card-body"><p class="meta">${icon("calendar")}${esc(r.day)}</p><h3>${esc(r.name)}</h3><p class="time">${esc(r.time)}</p><div class="card-foot">${r.price ? `<span class="price">${esc(r.price)}</span>` : "<span></span>"}${textLink(ctx, r.href, "Book", `${r.name}, ${r.day}`)}</div></div></li>`).join("")}</ul>`;
  } else {
    list = `<div class="timetable">${days.map((d) => `<div class="tt-day"><h3>${esc(d.label)}</h3><ul>${d.rows.map((r) => `<li><span class="time">${esc(r.time)}</span><strong>${esc(r.name)}</strong><span class="price">${esc(r.price)}</span>${textLink(ctx, r.href, "Book", `${r.name}, ${r.day}`)}</li>`).join("")}</ul></div>`).join("")}</div>`;
  }
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}

export function events(ctx: Ctx, s: Section): Rendered {
  const rows =
    s.source !== "business"
      ? s.items.map((i, n) => ({ name: i.title, text: i.text ?? "", dayNum: String(n + 1), month: "", when: i.meta ?? "", where: "", image: i.image ?? null, href: i.link ? linkHref(ctx, i.link) : null, iso: "" }))
      : limited(ctx.data.events, s.limit, 6).map((e) => ({
          name: e.title,
          text: e.summary ?? "",
          dayNum: intl(ctx, e.startsAt, { day: "numeric" }, e.timezone),
          month: intl(ctx, e.startsAt, { month: "short" }, e.timezone),
          when: intl(ctx, e.startsAt, { weekday: "short", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }, e.timezone),
          where: e.venue ?? "",
          image: e.imageUrl,
          href: appUrl(ctx, e.url),
          iso: e.startsAt,
        }));
  type E = (typeof rows)[number];
  const date = (e: E) => `<div class="date" aria-hidden="true"><strong>${esc(e.dayNum)}</strong>${e.month ? `<span>${esc(e.month)}</span>` : ""}</div>`;
  const facts = (e: E) => `<p class="meta">${e.iso ? `<time datetime="${esc(e.iso)}">${esc(e.when)}</time>` : esc(e.when)}${e.where ? ` · ${esc(e.where)}` : ""}</p>`;
  const line = (e: E) => `<li>${date(e)}<div><h3>${esc(e.name)}</h3>${facts(e)}${e.text ? `<p>${esc(e.text)}</p>` : ""}</div>${textLink(ctx, e.href, "Details", e.name)}</li>`;
  let list: string;
  if (s.variant === "cards") {
    list = `<ul class="cards">${rows.map((e, n) => `<li class="card"><div class="card-img">${img(ctx, e.image, e.name, { w: 640, h: 400 }) || tile(e.name, n)}${date(e)}</div><div class="card-body">${facts(e)}<h3>${esc(e.name)}</h3>${e.text ? `<p>${esc(e.text)}</p>` : ""}<div class="card-foot"><span></span>${textLink(ctx, e.href, "Details", e.name)}</div></div></li>`).join("")}</ul>`;
  } else if (s.variant === "featured" && rows.length) {
    const [first, ...rest] = rows;
    list = `<div class="ev-feature"><div class="ev-main"><div class="card-img">${img(ctx, first.image, first.name, { w: 900, h: 700 }) || tile(first.name, 0)}</div><div class="ev-main-body">${date(first)}<div>${facts(first)}<h3>${esc(first.name)}</h3>${first.text ? `<p>${esc(first.text)}</p>` : ""}${first.href ? `<a class="btn btn-solid" ${linkAttrs(ctx, first.href)} aria-label="${esc(`Tickets and details: ${first.name}`)}">Tickets and details</a>` : ""}</div></div></div>${rest.length ? `<ul class="ev-list">${rest.map(line).join("")}</ul>` : ""}</div>`;
  } else {
    list = `<ul class="ev-list">${rows.map(line).join("")}</ul>`;
  }
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}

export function courses(ctx: Ctx, s: Section): Rendered {
  const rows =
    s.source !== "business"
      ? own(ctx, s.items)
      : limited(ctx.data.courses, s.limit, 9).map((c) => row({ name: c.title, text: c.summary ?? "", href: appUrl(ctx, c.url), cta: "View course" }));
  const list =
    s.variant === "syllabus"
      ? `<ol class="num-rows">${rows.map((r, n) => `<li><span class="num" aria-hidden="true">${String(n + 1).padStart(2, "0")}</span><h3>${esc(r.name)}</h3><div>${r.text ? `<p>${esc(r.text)}</p>` : ""}${r.meta ? `<p class="meta">${esc(r.meta)}</p>` : ""}</div>${textLink(ctx, r.href, r.cta, r.name)}</li>`).join("")}</ol>`
      : `<ul class="cards course-cards">${rows.map((r, n) => `<li class="card"><div class="card-img short">${img(ctx, r.image, r.name, { w: 600, h: 300 }) || tile(r.name, n)}</div><div class="card-body">${r.meta ? `<p class="meta">${esc(r.meta)}</p>` : ""}<h3>${esc(r.name)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ""}<div class="card-foot">${priceTag(r) || "<span></span>"}${textLink(ctx, r.href, r.cta, r.name)}</div></div></li>`).join("")}</ul>`;
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}

export function causes(ctx: Ctx, s: Section): Rendered {
  const rows =
    s.source !== "business"
      ? s.items.map((i) => ({ name: i.title, text: i.text ?? "", raised: i.price ?? "", goal: i.meta ?? "", pct: null as number | null, image: i.image ?? null, href: i.link ? linkHref(ctx, i.link) : null }))
      : limited(ctx.data.campaigns, s.limit, 6).map((c) => ({ name: c.title, text: c.summary ?? "", raised: money(ctx, c.raisedMinor, c.currency), goal: c.goalMinor ? money(ctx, c.goalMinor, c.currency) : "", pct: pct(c.raisedMinor, c.goalMinor), image: c.imageUrl, href: appUrl(ctx, c.url) }));
  type C = (typeof rows)[number];
  const progress = (c: C) =>
    c.raised || c.goal
      ? `<div class="progress">${c.pct === null ? "" : `<div class="bar" role="progressbar" aria-label="${esc(`Raised for ${c.name}`)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${c.pct}"><span style="width:${c.pct}%"></span></div>`}<p><strong>${esc(c.raised)}</strong> ${s.source === "business" ? "raised" : ""}${c.goal ? ` <span>of ${esc(c.goal)}</span>` : ""}</p></div>`
      : "";
  const give = (c: C) => (c.href ? `<a class="btn btn-solid" ${linkAttrs(ctx, c.href)} aria-label="${esc(`Donate to ${c.name}`)}">Donate</a>` : "");
  const card = (c: C, n: number) => `<li class="card"><div class="card-img">${img(ctx, c.image, c.name, { w: 640, h: 400 }) || tile(c.name, n)}</div><div class="card-body"><h3>${esc(c.name)}</h3>${c.text ? `<p>${esc(c.text)}</p>` : ""}${progress(c)}${give(c)}</div></li>`;
  let list: string;
  if (s.variant === "featured-story" && rows.length) {
    const [first, ...rest] = rows;
    const causeRow = (c: C) => `<li><div><h3>${esc(c.name)}</h3>${c.text ? `<p>${esc(c.text)}</p>` : ""}</div>${progress(c)}${give(c)}</li>`;
    list = `<div class="story"><div class="story-img">${img(ctx, first.image, first.name, { w: 900, h: 700 }) || tile(first.name, 0)}</div><div class="story-copy"><h3>${esc(first.name)}</h3>${first.text ? `<p>${esc(first.text)}</p>` : ""}${progress(first)}${give(first)}</div></div>${rest.length ? `<ul class="cause-rows">${rest.map(causeRow).join("")}</ul>` : ""}`;
  } else if (s.variant === "rows") {
    list = `<ul class="cause-rows">${rows.map((c) => `<li><div><h3>${esc(c.name)}</h3>${c.text ? `<p>${esc(c.text)}</p>` : ""}</div>${progress(c)}${give(c)}</li>`).join("")}</ul>`;
  } else {
    list = `<ul class="cards n${rows.length}">${rows.map(card).join("")}</ul>`;
  }
  const charity = s.source === "business" && ctx.data.charity?.registrationNumber ? `<p class="fine">${esc([ctx.data.charity.legalName, `Registered charity ${ctx.data.charity.registrationNumber}`].filter(Boolean).join(" · "))}</p>` : "";
  return { html: `<div class="wrap has-head">${head(s)}${list}${charity}${actions(ctx, s)}</div>` };
}

export function stayRows(ctx: Ctx, s: Section): Row[] {
  if (s.source !== "business") return own(ctx, s.items);
  const key = dataKey(s) === "homes" ? "homes" : "stays";
  return limited(ctx.data[key], s.limit, 8).map((u) =>
    row({ name: u.name, text: u.description ?? "", price: u.priceMinor ? listedPrice(ctx, u, key === "stays" ? "a night" : "a month") : "", meta: u.city ?? "", image: u.imageUrl, href: appUrl(ctx, u.url), cta: key === "stays" ? "Check dates" : "View home" }));
}

export function stays(ctx: Ctx, s: Section): Rendered {
  const rows = stayRows(ctx, s);
  const list =
    s.variant === "feature-rows"
      ? `<ul class="alt-rows">${rows.map((r, n) => `<li><div class="alt-visual">${img(ctx, r.image, r.name, { w: 900, h: 640 }) || tile(r.name, n)}</div><div class="alt-copy">${r.meta ? `<p class="meta">${icon("map-pin")}${esc(r.meta)}</p>` : ""}<h3>${esc(r.name)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ""}<div class="alt-foot">${priceTag(r)}${textLink(ctx, r.href, r.cta, r.name)}</div></div></li>`).join("")}</ul>`
      : `<ul class="cards">${rows.map((r, n) => `<li class="card"><div class="card-img">${img(ctx, r.image, r.name, { w: 640, h: 420 }) || tile(r.name, n)}</div><div class="card-body">${r.meta ? `<p class="meta">${icon("map-pin")}${esc(r.meta)}</p>` : ""}<h3>${esc(r.name)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ""}<div class="card-foot">${priceTag(r) || "<span></span>"}${textLink(ctx, r.href, r.cta, r.name)}</div></div></li>`).join("")}</ul>`;
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}

export function jobs(ctx: Ctx, s: Section): Rendered {
  const rows =
    s.source !== "business"
      ? own(ctx, s.items)
      : limited(ctx.data.jobs, s.limit, 12).map((j) => row({ name: j.title, meta: [j.department, j.location].filter(Boolean).join(" · "), href: appUrl(ctx, j.url), cta: "Apply" }));
  const list =
    s.variant === "cards"
      ? `<ul class="cards">${rows.map((r) => `<li class="card"><div class="card-body">${r.meta ? `<p class="meta">${esc(r.meta)}</p>` : ""}<h3>${esc(r.name)}</h3>${r.text ? `<p>${esc(r.text)}</p>` : ""}<div class="card-foot"><span></span>${textLink(ctx, r.href, r.cta, r.name)}</div></div></li>`).join("")}</ul>`
      : `<ul class="job-list">${rows.map((r) => `<li><div><h3>${esc(r.name)}</h3>${r.meta || r.text ? `<p class="meta">${esc(r.meta || r.text)}</p>` : ""}</div>${textLink(ctx, r.href, r.cta, r.name)}</li>`).join("")}</ul>`;
  return { html: `<div class="wrap has-head">${head(s)}${list}${actions(ctx, s)}</div>` };
}
