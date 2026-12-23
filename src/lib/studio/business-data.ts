/**
 * Server only. Collects the public-safe facts about one workspace for its website.
 *
 * Rules: every query is scoped to `dataId`; columns are named one by one (never `*`); visibility rules match the
 * app's own public pages (published, public, active). A part that cannot be read is left out, never guessed.
 */
import { query, queryOne } from "@/lib/dsql";
import { getBranding, isPlainEmail, isSafeAssetUrl } from "@/lib/branding";
import { getOrgSettings, parseOrgSettings } from "@/lib/org-settings";
import { listTestimonials, publicAuthorName } from "@/lib/engagement/reviews";
import { publicWall } from "@/lib/reputation/reviews";
import { publicCampaigns } from "@/lib/fundraising/public";
import { publicServiceTax, publicTax } from "@/lib/money/public-tax";
import { priceWithTax, type PublicTax } from "@/lib/money/public-tax.shared";
import { getBillingSettings } from "@/lib/money/settings";
import { listStayUnits, listVacancies } from "@/lib/property/public";
import { listPublicPostings } from "@/lib/recruiting/postings";
import { publicImageUrl } from "@/lib/storefront/catalog";
import { emptyBusinessData, type BusinessData } from "./data-types";
import { safeImageSrc } from "./safety";

export type { BusinessData } from "./data-types";

/** Plain text from owner-written markdown, cut at a word. */
export function plainText(value: string | null | undefined, max = 600): string | null {
  const t = (value ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-*+])[ \t]+/gm, "")
    .replace(/(\*\*|__|\*|`|~~)/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
  if (!t) return null;
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).trim()}…`;
}

const MISSING_SCHEMA = new Set(["42P01", "42703"]);
const isMissingSchema = (err: unknown) => MISSING_SCHEMA.has((err as { code?: string })?.code ?? "");

async function safe<T>(part: string, fallback: T, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (err) {
    if (!isMissingSchema(err)) console.error(`[studio] ${part} left out:`, err instanceof Error ? err.message.slice(0, 200) : "error");
    return fallback;
  }
}

const price = (v: unknown): number | null => (v === null || v === undefined || Number(v) <= 0 ? null : Number(v));
const iso = (v: string | Date) => new Date(v).toISOString();
const clock = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

function stringList(raw: string | null | undefined): string[] {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function addressLine(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as Record<string, unknown>;
    const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
    return [s("line1"), s("line2"), s("city"), [s("region"), s("postal_code")].filter(Boolean).join(" "), s("country")].filter(Boolean).join(", ") || null;
  } catch {
    return null;
  }
}

async function loadServices(dataId: string, org: string) {
  // Interview slots are booking types too. If we cannot tell which they are, publish no services at all.
  const hidden = new Set<string>();
  try {
    const rows = await query<{ booking_type_id: string }>(`SELECT booking_type_id FROM job_postings WHERE user_id = $1 AND booking_type_id IS NOT NULL`, [dataId]);
    for (const r of rows) hidden.add(r.booking_type_id);
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
  }
  const rows = await query<{ id: string; calendar_id: string; slug: string; name: string; description: string | null; duration_minutes: number; price_minor: number | string | null; currency: string | null; capacity: number | null }>(
    `SELECT id, calendar_id, slug, name, description, duration_minutes, price_minor, currency, capacity
       FROM booking_types WHERE user_id = $1 AND active = TRUE ORDER BY created_at ASC LIMIT 48`,
    [dataId]
  );
  const open = rows.filter((r) => !hidden.has(r.id));
  return { rows: open, url: (slug: string) => `/book/${org}/${encodeURIComponent(slug)}` };
}

async function loadHours(dataId: string, calendarIds: string[]): Promise<BusinessData["hours"]> {
  if (calendarIds.length === 0) return [];
  const rows = await query<{ weekday: number; from_min: number; to_min: number }>(
    `SELECT r.weekday, MIN(r.start_minute) AS from_min, MAX(r.end_minute) AS to_min
       FROM availability_rules r JOIN calendars c ON c.id = r.calendar_id
      WHERE c.user_id = $1 AND c.id = ANY($2::text[]) GROUP BY r.weekday ORDER BY r.weekday`,
    [dataId, calendarIds]
  );
  return rows.map((r) => ({ weekday: Number(r.weekday), from: clock(Number(r.from_min)), to: clock(Number(r.to_min)) }));
}

async function loadMenus(dataId: string, currency: string): Promise<{ menus: BusinessData["menus"]; taxed: boolean }> {
  const [menus, sections, items] = await Promise.all([
    query<{ id: string; name: string }>(`SELECT id, name FROM rest_menus WHERE user_id = $1 AND active = TRUE ORDER BY sort ASC, created_at ASC LIMIT 8`, [dataId]),
    query<{ id: string; menu_id: string; name: string }>(`SELECT id, menu_id, name FROM rest_sections WHERE user_id = $1 ORDER BY sort ASC, created_at ASC LIMIT 100`, [dataId]),
    query<{ section_id: string; name: string; description: string | null; price_minor: number | string | null; product_price: number | string | null; product_tax?: number | string | null; allergens: string | null; dietary: string | null }>(
      `SELECT i.section_id, i.name, i.description, i.price_minor, p.unit_price_minor AS product_price, p.tax_rate_bp AS product_tax, i.allergens, i.dietary
         FROM rest_items i LEFT JOIN products p ON p.id = i.product_id AND p.user_id = i.user_id
        WHERE i.user_id = $1 AND i.active = TRUE AND i.sold_out = FALSE AND (i.product_id IS NULL OR (p.active = TRUE AND p.deleted_at IS NULL))
        ORDER BY i.sort ASC, i.created_at ASC LIMIT 200`,
      [dataId]
    ),
  ]);
  const shown = menus
    .map((m) => ({
      name: m.name,
      sections: sections
        .filter((s) => s.menu_id === m.id)
        .map((s) => ({
          name: s.name,
          items: items
            .filter((i) => i.section_id === s.id)
            .map((i) => ({ name: i.name, description: plainText(i.description, 240), priceMinor: price(i.price_minor ?? i.product_price), currency, dietary: stringList(i.dietary), allergens: stringList(i.allergens) })),
        }))
        .filter((s) => s.items.length > 0),
    }))
    .filter((m) => m.sections.length > 0);
  return { menus: shown, taxed: shown.length > 0 && items.some((i) => Number(i.product_tax ?? 0) > 0) };
}

/** `{ priceWithTaxMinor }` when tax is added on top of the price, otherwise nothing. */
function taxed(minor: number | null, tax: PublicTax | null): { priceWithTaxMinor?: number } {
  const total = priceWithTax(minor, tax);
  return total ? { priceWithTaxMinor: total } : {};
}

/** Restaurant bills follow the till: tax is added unless every till's prices already include it. */
async function billsAddTax(dataId: string): Promise<boolean> {
  const tills = await safe("tills", [], () => query<{ default_tax_inclusive: boolean | null }>(`SELECT default_tax_inclusive FROM pos_registers WHERE user_id = $1 AND active = TRUE`, [dataId]));
  if (tills.length > 0) return tills.some((t) => !t.default_tax_inclusive);
  return !(await getBillingSettings(dataId)).prices_include_tax;
}

async function loadShop(dataId: string): Promise<{ url: string; intro: string | null; products: BusinessData["products"] } | null> {
  const shop = await queryOne<{ slug: string; enabled: boolean; intro_md: string | null }>(`SELECT slug, enabled, intro_md FROM storefronts WHERE user_id = $1`, [dataId]);
  if (!shop?.enabled) return null;
  const rows = await query<{ name: string; description: string | null; description_md: string | null; unit_price_minor: number | string; tax_rate_bp?: number | string | null; currency: string; image_url: string | null; track_stock: boolean; stock_on_hand: number | string | null; stock_reserved: number | string | null }>(
    `SELECT p.name, p.description, sp.description_md, p.unit_price_minor, p.tax_rate_bp, p.currency, sp.image_url, p.track_stock, p.stock_on_hand, p.stock_reserved
       FROM storefront_products sp JOIN products p ON p.id = sp.product_id AND p.user_id = sp.user_id
      WHERE sp.user_id = $1 AND sp.visible = TRUE AND p.active = TRUE AND p.deleted_at IS NULL ORDER BY sp.sort ASC, p.name ASC LIMIT 24`,
    [dataId]
  );
  const url = `/shop/${encodeURIComponent(shop.slug)}`;
  const byRate = new Map<number, PublicTax | null>();
  for (const bp of new Set(rows.map((r) => Number(r.tax_rate_bp ?? 0)))) byRate.set(bp, await publicTax(dataId, { tax_rate_bp: bp }));
  const taxes = rows.map((r) => byRate.get(Number(r.tax_rate_bp ?? 0)) ?? null);
  return {
    url,
    intro: plainText(shop.intro_md, 400),
    products: rows.map((r, n) => ({
      ...taxed(price(r.unit_price_minor), taxes[n]),
      name: r.name,
      description: plainText(r.description_md ?? r.description, 240),
      priceMinor: price(r.unit_price_minor),
      currency: r.currency,
      imageUrl: safeImageSrc(publicImageUrl(shop.slug, r.image_url)),
      url,
      inStock: !r.track_stock || Number(r.stock_on_hand ?? 0) - Number(r.stock_reserved ?? 0) > 0,
    })),
  };
}

async function loadReviews(dataId: string): Promise<BusinessData["reviews"]> {
  const [wall, testimonials] = await Promise.all([
    safe("reviews", null, () => publicWall(dataId)),
    safe("testimonials", [], () => listTestimonials(dataId, { publishedOnly: true, limit: 12 })),
  ]);
  const items = [
    ...testimonials.map((t) => ({ author: publicAuthorName(t.author_name), rating: t.rating, text: plainText(t.quote, 400) ?? "" })),
    ...(wall?.items ?? []).map((r) => ({ author: r.author_name, rating: r.rating, text: plainText(r.body, 400) ?? "" })),
  ].filter((r) => r.text).slice(0, 12);
  const rated = testimonials.filter((t) => t.rating !== null);
  const average = wall?.average ?? (rated.length ? Math.round((rated.reduce((s, t) => s + (t.rating ?? 0), 0) / rated.length) * 10) / 10 : null);
  return { average, count: wall?.count ?? rated.length, items };
}

/** Collect what `dataId`'s website may show. `dataId` must come from `requireScope()`, never from the request. */
export async function collectBusinessData(dataId: string): Promise<BusinessData> {
  if (!dataId) throw new Error("collectBusinessData needs a workspace id");
  const org = await queryOne<{ name: string; slug: string; settings: string | null }>(
    `SELECT name, slug, settings FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [dataId]
  );
  if (!org) return emptyBusinessData();
  const slug = encodeURIComponent(org.slug);
  const [settings, branding, profile] = await Promise.all([
    getOrgSettings(dataId),
    safe("branding", null, () => getBranding(dataId)),
    safe("profile", null, async () =>
      (await queryOne<{ company_name: string | null; industry: string | null; product_desc: string | null; geography: string | null }>(
        `SELECT company_name, industry, product_desc, geography FROM business_profile WHERE user_id = $1`,
        [dataId]
      )) ?? null
    ),
  ]);
  const currency = settings.currency;

  const [services, menuData, shop, plans, classes, events, courses, campaigns, stays, homes, jobs, forms, reviews, team, locations, restaurant, help] = await Promise.all([
    safe("services", null, () => loadServices(dataId, slug)),
    safe("menu", { menus: [], taxed: false }, () => loadMenus(dataId, currency)),
    safe("shop", null, () => loadShop(dataId)),
    safe("memberships", [], () =>
      query<{ slug: string; name: string; description_md: string | null; amount_minor: number | string; currency: string; interval: string; interval_count: number; benefits: string | null; tax_rate_id?: string | null }>(
        `SELECT slug, name, description_md, amount_minor, currency, interval, interval_count, benefits, tax_rate_id
           FROM membership_plans WHERE user_id = $1 AND active = TRUE AND visibility = 'public' ORDER BY sort ASC, created_at ASC LIMIT 12`,
        [dataId]
      )
    ),
    safe("classes", [], () =>
      query<{ name: string; starts_at: string | Date; ends_at: string | Date; price_minor: number | string | null; currency: string | null }>(
        `SELECT t.name, s.starts_at, s.ends_at, t.price_minor, t.currency
           FROM class_sessions s JOIN booking_types t ON t.id = s.booking_type_id AND t.user_id = s.user_id
          WHERE s.user_id = $1 AND s.status = 'scheduled' AND t.active = TRUE AND s.starts_at >= NOW() AND s.starts_at < NOW() + INTERVAL '28 days'
          ORDER BY s.starts_at ASC LIMIT 40`,
        [dataId]
      )
    ),
    safe("events", [], () =>
      query<{ slug: string; title: string; summary: string | null; starts_at: string | Date; timezone: string | null; venue_name: string | null; venue_address: string | null; cover_url: string | null }>(
        `SELECT slug, title, summary, starts_at, timezone, venue_name, venue_address, cover_url
           FROM ticketed_events WHERE user_id = $1 AND status = 'published' AND visibility = 'public' AND ends_at >= NOW() ORDER BY starts_at ASC LIMIT 12`,
        [dataId]
      )
    ),
    safe("courses", [], () =>
      query<{ slug: string; title: string; summary: string | null }>(
        `SELECT slug, title, summary FROM courses WHERE user_id = $1 AND status = 'published' AND visibility = 'public' ORDER BY sort ASC, published_at DESC LIMIT 12`,
        [dataId]
      )
    ),
    safe("appeals", [], async () => (await publicCampaigns(dataId)).filter((c) => c.open).slice(0, 6)),
    safe("stays", [], async () => (await listStayUnits(dataId)).slice(0, 12)),
    safe("homes", [], async () => (await listVacancies(dataId)).slice(0, 12)),
    safe("jobs", [], async () => (await listPublicPostings(dataId)).slice(0, 12)),
    safe("forms", [], () => query<{ slug: string; name: string }>(`SELECT slug, name FROM forms WHERE user_id = $1 AND status = 'published' ORDER BY created_at DESC LIMIT 12`, [dataId])),
    loadReviews(dataId),
    safe("team", [], () =>
      query<{ display_name: string; role_title: string | null }>(
        `SELECT display_name, role_title FROM staff_profiles WHERE user_id = $1 AND active = TRUE ORDER BY created_at ASC LIMIT 24`,
        [dataId]
      )
    ),
    // Only places customers visit. Warehouses and vans stay private.
    safe("locations", [], () => query<{ name: string; address: string | null }>(`SELECT name, address FROM locations WHERE user_id = $1 AND active = TRUE AND kind = 'store' ORDER BY is_default DESC, name ASC LIMIT 12`, [dataId])),
    safe("restaurant settings", null, async () => (await queryOne<{ data: string | null }>(`SELECT data FROM rest_settings WHERE user_id = $1`, [dataId])) ?? null),
    safe("help centre", null, async () => (await queryOne<{ id: string }>(`SELECT id FROM kb_articles WHERE user_id = $1 AND is_public = TRUE AND status = 'published' LIMIT 1`, [dataId])) ?? null),
  ]);

  const charity = campaigns.length
    ? await safe("charity", null, async () => {
        const f = await queryOne<{ legal_name: string | null; registration_number: string | null }>(`SELECT legal_name, registration_number FROM fund_settings WHERE user_id = $1`, [dataId]);
        return f ? { legalName: f.legal_name, registrationNumber: f.registration_number } : null;
      })
    : null;

  const menus = menuData.menus;
  const menuTaxExtra = menuData.taxed && (await safe("menu tax", false, () => billsAddTax(dataId)));
  // Listed prices that will have tax added when billed say what they come to.
  const serviceTax = (services?.rows ?? []).length || classes.length ? await publicServiceTax(dataId) : null;
  const planTaxes = new Map<string | null, PublicTax | null>();
  for (const id of new Set(plans.map((p) => p.tax_rate_id ?? null))) planTaxes.set(id, await publicTax(dataId, { tax_rate_id: id }));
  const serviceRows = services?.rows ?? [];
  const hours = await safe("hours", [], () => loadHours(dataId, [...new Set(serviceRows.map((s) => s.calendar_id))]));
  const rest = parseOrgSettings(restaurant?.data);
  const rawType = parseOrgSettings(org.settings).business_type;

  const data = emptyBusinessData({
    orgSlug: org.slug,
    name: (branding?.configured ? branding.brand_name : "") || profile?.company_name?.trim() || org.name,
    description: plainText(profile?.product_desc, 600) ?? (menus.length ? plainText(typeof rest.intro === "string" ? rest.intro : null, 600) : null) ?? shop?.intro ?? null,
    industry: profile?.industry?.trim() || null,
    area: profile?.geography?.trim() || null,
    businessType: typeof rawType === "string" ? rawType : null,
    locale: settings.locale,
    currency,
    timezone: settings.timezone,
    brand: branding?.configured
      ? { logoUrl: safeImageSrc(branding.logo_url), faviconUrl: safeImageSrc(branding.favicon_url), primary: branding.primary_color, accent: branding.accent_color }
      : { logoUrl: null, faviconUrl: null, primary: null, accent: null },
    contact: {
      email: branding && isPlainEmail(branding.support_email) ? branding.support_email : null,
      addresses: locations.flatMap((l) => {
        const address = addressLine(l.address);
        return address ? [{ name: l.name, address }] : [];
      }),
    },
    hours,
    services: serviceRows.map((s) => ({ slug: s.slug, name: s.name, description: plainText(s.description, 300), durationMinutes: Number(s.duration_minutes), priceMinor: price(s.price_minor), ...taxed(price(s.price_minor), serviceTax), currency: s.currency ?? currency, url: services!.url(s.slug) })),
    classes: classes.map((c) => ({ name: c.name, startsAt: iso(c.starts_at), endsAt: iso(c.ends_at), priceMinor: price(c.price_minor), ...taxed(price(c.price_minor), serviceTax), currency: c.currency ?? currency, url: `/book/${slug}/classes` })),
    menus,
    ...(menuTaxExtra ? { menuTaxExtra: true } : {}),
    products: shop?.products ?? [],
    plans: plans.map((p) => ({ slug: p.slug, name: p.name, description: plainText(p.description_md, 300), priceMinor: Number(p.amount_minor), ...taxed(Number(p.amount_minor), planTaxes.get(p.tax_rate_id ?? null) ?? null), currency: p.currency, interval: p.interval, intervalCount: Number(p.interval_count), benefits: parseBenefitLabels(p.benefits), url: `/join/${slug}/${encodeURIComponent(p.slug)}` })),
    events: events.map((e) => ({ slug: e.slug, title: e.title, summary: plainText(e.summary, 240), startsAt: iso(e.starts_at), timezone: e.timezone ?? settings.timezone, venue: e.venue_name, address: e.venue_address, imageUrl: isSafeAssetUrl(e.cover_url) ? safeImageSrc(e.cover_url) : null, url: `/events/${slug}/${encodeURIComponent(e.slug)}` })),
    courses: courses.map((c) => ({ slug: c.slug, title: c.title, summary: plainText(c.summary, 240), url: `/learn/${slug}/${encodeURIComponent(c.slug)}` })),
    campaigns: campaigns.map((c) => ({ slug: c.slug, title: c.title, summary: plainText(c.summary, 240), goalMinor: price(c.goal_minor), raisedMinor: c.progress.total_minor, currency: c.currency, imageUrl: safeImageSrc(c.cover_url), url: `/give/${slug}/${encodeURIComponent(c.slug)}` })),
    charity,
    stays: stays.map((u) => ({ name: u.name, description: plainText(u.description, 300), priceMinor: price(u.nightly_minor), ...(u.nightly_with_tax_minor ? { priceWithTaxMinor: u.nightly_with_tax_minor } : {}), currency: u.currency, city: u.city, imageUrl: safeImageSrc(u.photos[0]), url: `/stay/${slug}/${encodeURIComponent(u.slug)}` })),
    homes: homes.map((u) => ({ name: u.name, description: plainText(u.description, 300), priceMinor: price(u.rent_minor), currency: u.currency, city: u.city, imageUrl: safeImageSrc(u.photos[0]), url: `/homes/${slug}/${encodeURIComponent(u.slug)}` })),
    jobs: jobs.map((j) => ({ slug: j.slug, title: j.title, department: j.department, location: j.location, url: `/careers/${slug}/${encodeURIComponent(j.slug)}` })),
    forms: forms.map((f) => ({ slug: f.slug, name: f.name, url: `/f/${slug}/${encodeURIComponent(f.slug)}` })),
    reviews,
    team: team.map((m) => ({ name: m.display_name, role: m.role_title })),
  });

  data.links = {
    ...(data.services.length ? { booking: data.services[0].url } : {}),
    ...(data.classes.length ? { classes: `/book/${slug}/classes` } : {}),
    ...(shop && data.products.length ? { shop: shop.url } : {}),
    ...(data.plans.length ? { join: data.plans[0].url } : {}),
    ...(data.campaigns.length ? { give: `/give/${slug}` } : {}),
    ...(data.events.length ? { events: `/events/${slug}` } : {}),
    ...(data.courses.length ? { courses: `/learn/${slug}` } : {}),
    ...(rest.online === true ? { dine: `/dine/${slug}` } : {}),
    ...(data.stays.length ? { stay: `/stay/${slug}` } : {}),
    ...(data.homes.length ? { homes: `/homes/${slug}` } : {}),
    ...(data.jobs.length ? { careers: `/careers/${slug}` } : {}),
    ...(help ? { help: `/help/${slug}` } : {}),
    ...(data.forms.length ? { form: data.forms[0].url } : {}),
    ...(data.reviews.count > 0 ? { reviews: `/reviews/${slug}` } : {}),
  };
  return data;
}

function parseBenefitLabels(raw: string | null): string[] {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v)
      ? v.flatMap((b) => (b && typeof (b as { label?: unknown }).label === "string" ? [(b as { label: string }).label] : [])).slice(0, 8)
      : [];
  } catch {
    return [];
  }
}
