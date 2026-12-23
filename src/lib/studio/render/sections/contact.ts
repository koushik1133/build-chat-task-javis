/** The contact form and the hours-and-location block. */
import { safeUrl } from "../../safety";
import type { Section } from "../../spec";
import { icon } from "../art";
import { actions, head, type Rendered } from "../blocks";
import { addressText, esc, hoursRows, linkAttrs, mapHref, telHref, type Ctx } from "../context";

const SOCIAL: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", x: "X", linkedin: "LinkedIn", youtube: "YouTube", tiktok: "TikTok", whatsapp: "WhatsApp", google: "Google", website: "Website" };

export function socialList(ctx: Ctx): string {
  // The editor's preview and download draw drafts that have not been checked yet, so each address is checked again here.
  const links = ctx.spec.contact.social.filter((l) => safeUrl(l.url));
  if (!links.length) return "";
  return `<ul class="social">${links.map((l) => `<li><a ${linkAttrs(ctx, l.url)}>${esc(SOCIAL[l.network])}</a></li>`).join("")}</ul>`;
}

export function detailList(ctx: Ctx): string {
  const { phone, email } = ctx.spec.contact;
  const tel = telHref(phone);
  const address = addressText(ctx);
  const map = mapHref(ctx);
  const rows = [
    tel ? `<li>${icon("phone")}<div><span>Phone</span><a ${linkAttrs(ctx, tel)}>${esc(phone)}</a></div></li>` : "",
    email ? `<li>${icon("mail")}<div><span>Email</span><a ${linkAttrs(ctx, `mailto:${email}`)}>${esc(email)}</a></div></li>` : "",
    address ? `<li>${icon("map-pin")}<div><span>Address</span>${map ? `<a ${linkAttrs(ctx, map)}>${esc(address)}</a>` : `<p>${esc(address)}</p>`}</div></li>` : "",
  ].join("");
  return `${rows ? `<ul class="details">${rows}</ul>` : ""}${socialList(ctx)}`;
}

function form(ctx: Ctx, s: Section): string {
  const f = ctx.spec.form;
  const id = /^[A-Za-z0-9-]{1,64}$/.test(ctx.opts.siteId) ? ctx.opts.siteId : "";
  if (!f.enabled || !ctx.origin || !id) return "";
  const has = (x: (typeof f.fields)[number]) => f.fields.includes(x);
  const uid = (x: string) => `f-${s.id}-${x}`;
  const input = (name: string, label: string, type: string, auto: string, required: boolean, max: number) =>
    `<div class="field"><label for="${uid(name)}">${label}${required ? "" : " <small>optional</small>"}</label>${type === "textarea" ? `<textarea id="${uid(name)}" name="${name}" rows="5" maxlength="${max}"${required ? " required" : ""}></textarea>` : `<input id="${uid(name)}" name="${name}" type="${type}" autocomplete="${auto}" maxlength="${max}"${required ? " required" : ""}>`}</div>`;
  return `<form class="form" method="post" action="${esc(`${ctx.origin}/api/leads/${id}`)}" accept-charset="utf-8">
${has("name") ? input("name", "Name", "text", "name", true, 120) : ""}${has("email") ? input("email", "Email", "email", "email", true, 200) : ""}${has("phone") ? input("phone", "Phone", "tel", "tel", !has("email"), 40) : ""}${has("message") ? input("message", "Message", "textarea", "off", false, 1000) : ""}
<div class="hp" aria-hidden="true"><label for="${uid("website")}">Leave this empty</label><input id="${uid("website")}" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<button class="btn btn-solid" type="submit">${esc(f.submitLabel)}</button></form>`;
}

export function contact(ctx: Ctx, s: Section): Rendered {
  const details = detailList(ctx);
  const fields = form(ctx, s);
  const extra = actions(ctx, s);
  // With no phone, email or address there is nothing to put beside the form, so it takes the middle.
  if (s.variant === "stacked" || (!details && !extra && !s.body)) return { html: `<div class="wrap narrow center">${head(s)}${fields}${extra}${details}</div>`, className: "c-stacked" };
  if (s.variant === "card") return { html: `<div class="wrap"><div class="c-card"><div class="c-card-copy">${head(s)}${details}${extra}</div>${fields ? `<div class="c-card-form">${fields}</div>` : ""}</div></div>`, className: "c-field" };
  return { html: `<div class="wrap c-split"><div>${head(s)}${details}${extra}</div>${fields ? `<div class="c-form-box">${fields}</div>` : ""}</div>` };
}

export function visit(ctx: Ctx, s: Section): Rendered {
  const hours = s.source === "business" ? hoursRows(ctx) : s.items.map((i) => ({ days: i.title, time: i.text ?? i.meta ?? "" }));
  // These come from the booking calendar, so they are not claimed to be opening hours. Typed rows are the owner's words.
  const label = s.source === "business" ? "Appointment times" : "Hours";
  const places = ctx.data.contact.addresses;
  const main = addressText(ctx);
  const map = mapHref(ctx);
  const address = main
    ? `<p class="addr">${esc(main)}</p>${places.length > 1 ? `<ul class="places">${places.slice(1, 6).map((p) => `<li><strong>${esc(p.name)}</strong> ${esc(p.address)}</li>`).join("")}</ul>` : ""}${map ? `<a class="btn btn-ghost" ${linkAttrs(ctx, map)}>${icon("map-pin")}<span>Get directions</span></a>` : ""}`
    : "";
  const table = hours.length ? `<dl class="hours">${hours.map((h) => `<div><dt>${esc(h.days)}</dt><dd>${esc(h.time)}</dd></div>`).join("")}</dl>` : "";
  const { phone, email } = ctx.spec.contact;
  const tel = telHref(phone);
  const reach = [tel ? `<p><a ${linkAttrs(ctx, tel)}>${esc(phone)}</a></p>` : "", email ? `<p><a ${linkAttrs(ctx, `mailto:${email}`)}>${esc(email)}</a></p>` : ""].join("");
  if (s.variant === "cards") {
    const card = (name: "clock" | "map-pin" | "phone", title: string, body: string) => (body ? `<li class="card"><div class="card-body"><span class="badge">${icon(name)}</span><h3>${title}</h3>${body}</div></li>` : "");
    return { html: `<div class="wrap has-head">${head(s)}<ul class="visit-cards">${card("clock", label, table)}${card("map-pin", "Where we are", address)}${card("phone", tel && email ? "Call or write" : tel ? "Call us" : "Write to us", reach)}</ul>${actions(ctx, s)}</div>` };
  }
  return { html: `<div class="wrap has-head">${head(s)}<div class="visit-table">${table ? `<div><h3>${label}</h3>${table}</div>` : ""}<div class="visit-where">${address ? `<h3>Address</h3>${address}` : ""}${reach}</div></div>${actions(ctx, s)}</div>` };
}
