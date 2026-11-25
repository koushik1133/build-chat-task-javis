import { query } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { getContext, parseList, RestaurantError, type RestaurantContext } from "./db";
import { currentPrice, localMoment, MenuError, priceMenuItem, windowOpen, type Allergen, type Dietary, type HappyHour, type ModifierGroup, type ModifierOption, type PriceableItem, type PricedItem } from "./pure";

/** The menu as the floor, the kitchen and guests see it. Prices always come from here, never from a request. */

export interface MenuItemDTO extends PriceableItem {
  description: string | null;
  /** Price right now (happy hour included). */
  price_minor: number;
  happy: string | null;
  station_id: string | null;
  course: number;
  allergens: Allergen[];
  dietary: Dietary[];
  active: boolean;
  currency: string;
  /** The product is missing, archived or priced in another currency, so the item cannot be ordered. */
  blocked: string | null;
}

export interface MenuSectionDTO {
  id: string;
  menu_id: string;
  name: string;
  items: MenuItemDTO[];
}

export interface MenuDTO {
  id: string;
  name: string;
  days: number[];
  start_min: number;
  end_min: number;
  qr: boolean;
  active: boolean;
  open_now: boolean;
  sections: MenuSectionDTO[];
}

export interface FullMenu {
  menus: MenuDTO[];
  groups: Map<string, ModifierGroup>;
  hours: HappyHour[];
  items: Map<string, MenuItemDTO>;
  ctx: RestaurantContext;
  weekday: number;
  minute: number;
}

interface ItemRow {
  id: string; section_id: string; product_id: string; name: string; description: string | null; price_minor: string | number | null; happy_price_minor: string | number | null; station_id: string | null;
  course: number; allergens: string; dietary: string; group_ids: string; sold_out: boolean; active: boolean; p_price: string | number | null; p_currency: string | null; p_active: boolean | null; p_deleted: string | Date | null;
}

export async function loadMenu(dataId: string, now: Date = new Date(), context?: RestaurantContext): Promise<FullMenu> {
  const ctx = context ?? (await getContext(dataId));
  const [menuRows, sectionRows, itemRows, groupRows, hourRows] = await Promise.all([
    query<{ id: string; name: string; days: string; start_min: number; end_min: number; qr: boolean; active: boolean }>(`SELECT id, name, days, start_min, end_min, qr, active FROM rest_menus WHERE user_id = $1 ORDER BY sort ASC, created_at ASC LIMIT 200`, [dataId]),
    query<{ id: string; menu_id: string; name: string }>(`SELECT id, menu_id, name FROM rest_sections WHERE user_id = $1 ORDER BY sort ASC, created_at ASC LIMIT 1000`, [dataId]),
    query<ItemRow>(
      `SELECT i.id, i.section_id, i.product_id, i.name, i.description, i.price_minor, i.happy_price_minor, i.station_id, i.course, i.allergens, i.dietary, i.group_ids, i.sold_out, i.active,
              p.unit_price_minor AS p_price, p.currency AS p_currency, p.active AS p_active, p.deleted_at AS p_deleted
         FROM rest_items i LEFT JOIN products p ON p.id = i.product_id AND p.user_id = i.user_id WHERE i.user_id = $1 ORDER BY i.sort ASC, i.created_at ASC LIMIT 3000`,
      [dataId]
    ),
    query<{ id: string; name: string; required: boolean; min_choices: number; max_choices: number; options: string }>(`SELECT id, name, required, min_choices, max_choices, options FROM rest_modifier_groups WHERE user_id = $1 ORDER BY sort ASC, created_at ASC LIMIT 500`, [dataId]),
    query<{ id: string; name: string; days: string; start_min: number; end_min: number; percent_off: number; section_ids: string; active: boolean }>(`SELECT id, name, days, start_min, end_min, percent_off, section_ids, active FROM rest_happy_hours WHERE user_id = $1 LIMIT 200`, [dataId]),
  ]);
  const { weekday, minute } = localMoment(now, ctx.timezone);
  const groups = new Map<string, ModifierGroup>(groupRows.map((g) => [g.id, { id: g.id, name: g.name, required: g.required === true, min_choices: Number(g.min_choices), max_choices: Number(g.max_choices), options: parseList<ModifierOption>(g.options) }]));
  const hours: HappyHour[] = hourRows.map((h) => ({ id: h.id, name: h.name, days: parseList<number>(h.days), start_min: Number(h.start_min), end_min: Number(h.end_min), percent_off: Number(h.percent_off), section_ids: parseList(h.section_ids), active: h.active === true }));
  const items = new Map<string, MenuItemDTO>();
  const bySection = new Map<string, MenuItemDTO[]>();
  for (const r of itemRows) {
    const base = r.price_minor === null ? Number(r.p_price ?? 0) : Number(r.price_minor);
    const core: PriceableItem = { id: r.id, section_id: r.section_id, product_id: r.product_id, name: r.name, base_minor: base, happy_price_minor: r.happy_price_minor === null ? null : Number(r.happy_price_minor), group_ids: parseList(r.group_ids), sold_out: r.sold_out === true };
    const blocked = r.p_currency === null || r.p_deleted ? "Its product no longer exists" : r.p_active === false ? "Its product is archived" : r.p_currency.toUpperCase() !== ctx.currency ? `Its product is priced in ${r.p_currency}` : null;
    const dto: MenuItemDTO = { ...core, ...currentPrice(core, hours, weekday, minute), description: r.description, station_id: r.station_id, course: Number(r.course), allergens: parseList<Allergen>(r.allergens), dietary: parseList<Dietary>(r.dietary), active: r.active === true, currency: ctx.currency, blocked };
    items.set(r.id, dto);
    const list = bySection.get(r.section_id);
    if (list) list.push(dto);
    else bySection.set(r.section_id, [dto]);
  }
  const sections = sectionRows.map((s): MenuSectionDTO => ({ ...s, items: bySection.get(s.id) ?? [] }));
  const menus = menuRows.map((m): MenuDTO => {
    const days = parseList<number>(m.days);
    const w = { days, start_min: Number(m.start_min), end_min: Number(m.end_min) };
    return { id: m.id, name: m.name, ...w, qr: m.qr === true, active: m.active === true, open_now: m.active === true && windowOpen(w, weekday, minute), sections: sections.filter((s) => s.menu_id === m.id) };
  });
  return { menus, groups, hours, items, ctx, weekday, minute };
}

export interface OrderLineInput {
  item_id: string;
  qty: number;
  option_ids?: string[];
  seat?: number | null;
  course?: number;
  note?: string | null;
}

export interface ResolvedLine {
  item_id: string;
  product_id: string;
  name: string;
  qty: number;
  seat: number | null;
  course: number;
  station_id: string | null;
  note: string | null;
  priced: PricedItem;
}

/**
 * Server price for order lines. Guests (`qr`) may only order from menus that
 * are open now and offered by QR code; staff may order anything active.
 */
export function resolveLines(menu: FullMenu, lines: readonly OrderLineInput[], opts: { qr?: boolean } = {}): ResolvedLine[] {
  const orderable = new Set<string>();
  if (opts.qr) for (const m of menu.menus) if (m.open_now && m.qr) for (const s of m.sections) for (const i of s.items) orderable.add(i.id);
  return lines.map((l) => {
    const item = menu.items.get(l.item_id);
    if (!item || !item.active || (opts.qr && !orderable.has(item.id))) throw new RestaurantError(409, "unavailable", "An item is no longer on the menu", { item_id: l.item_id });
    if (item.blocked) throw new RestaurantError(409, "unavailable", `${item.name}: ${item.blocked}`, { item_id: item.id });
    try {
      const priced = priceMenuItem(item, menu.groups, l.option_ids ?? [], menu.hours, menu.weekday, menu.minute);
      return { item_id: item.id, product_id: item.product_id, name: item.name, qty: l.qty, seat: l.seat ?? null, course: l.course ?? item.course, station_id: item.station_id, note: l.note?.trim() || null, priced };
    } catch (err) {
      if (err instanceof MenuError) throw new RestaurantError(err.code === "sold_out" ? 409 : 400, err.code, err.message, { item_id: item.id });
      throw err;
    }
  });
}

/** The sold out switch (floor staff). */
export async function setSoldOut(dataId: string, itemId: string, soldOut: boolean): Promise<void> {
  const rows = await query<{ id: string; name: string }>(`UPDATE rest_items SET sold_out = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING id, name`, [itemId, dataId, soldOut]);
  if (rows.length === 0) throw new RestaurantError(404, "not_found", "Menu item not found");
  if (soldOut) void emitEvent(dataId, { type: "restaurant.item_sold_out", entity: "rest_item", entityId: itemId, data: { name: rows[0].name } });
}

/** What a guest may see: open QR menus, no station, product or cost data. */
export function publicMenu(menu: FullMenu): {
  menus: Array<{ id: string; name: string; sections: Array<{ id: string; name: string; items: Array<{ id: string; name: string; description: string | null; price_minor: number; regular_minor: number; happy: string | null; allergens: Allergen[]; dietary: Dietary[]; sold_out: boolean; groups: Array<{ id: string; name: string; required: boolean; min: number; max: number; options: Array<{ id: string; name: string; price_minor: number; sold_out: boolean }> }> }> }> }>;
  currency: string;
} {
  return {
    currency: menu.ctx.currency,
    menus: menu.menus
      .filter((m) => m.open_now && m.qr)
      .map((m) => ({
        id: m.id,
        name: m.name,
        sections: m.sections
          .map((s) => ({
            id: s.id,
            name: s.name,
            items: s.items
              .filter((i) => i.active && !i.blocked)
              .map((i) => ({
                id: i.id,
                name: i.name,
                description: i.description,
                price_minor: i.price_minor,
                regular_minor: i.base_minor,
                happy: i.happy,
                allergens: i.allergens,
                dietary: i.dietary,
                sold_out: i.sold_out,
                groups: i.group_ids.flatMap((gid) => {
                  const g = menu.groups.get(gid);
                  return g ? [{ id: g.id, name: g.name, required: g.required, min: g.required ? Math.max(1, g.min_choices) : g.min_choices, max: g.max_choices, options: g.options.map((o) => ({ id: o.id, name: o.name, price_minor: o.product_id ? Math.max(0, o.price_minor) : o.price_minor, sold_out: o.sold_out === true })) }] : [];
                }),
              })),
          }))
          .filter((s) => s.items.length > 0),
      })),
  };
}
