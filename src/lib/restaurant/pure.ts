import { z } from "zod";
import { zonedParts, zonedToUtc } from "@/lib/calendar/slots";

/** Hospitality rules (pure, client-safe: no DB, no clock). */

export const TABLE_STATUSES = ["free", "reserved", "seated", "ordered", "bill", "cleaning"] as const;
export type TableStatus = (typeof TABLE_STATUSES)[number];
export const RESERVATION_STATUSES = ["pending_deposit", "booked", "confirmed", "seated", "completed", "cancelled", "no_show", "expired"] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];
/** Statuses that still hold a table. */
export const LIVE_RESERVATION = ["pending_deposit", "booked", "confirmed"] as const;
export const TAB_KINDS = ["dine_in", "takeaway", "delivery"] as const;
export type TabKind = (typeof TAB_KINDS)[number];
export const TAB_STATUSES = ["open", "closed", "merged", "void"] as const;
export type TabStatus = (typeof TAB_STATUSES)[number];
export const ITEM_STATUSES = ["held", "fired", "ready", "served", "void"] as const;
export type TabItemStatus = (typeof ITEM_STATUSES)[number];
export const FULFIL_STATUSES = ["new", "preparing", "ready", "out", "done"] as const;
export type FulfilStatus = (typeof FULFIL_STATUSES)[number];
export const WAITLIST_STATUSES = ["waiting", "ready", "seated", "left"] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];
export const ALLERGENS = ["gluten", "crustaceans", "eggs", "fish", "peanuts", "soy", "milk", "nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs"] as const;
export type Allergen = (typeof ALLERGENS)[number];
export const DIETARY = ["vegetarian", "vegan", "gluten_free", "halal", "kosher", "spicy"] as const;
export type Dietary = (typeof DIETARY)[number];
export const MAX_COURSE = 6;

/* ── time windows ────────────────────────────────────────────────────────── */

export interface DayWindow {
  days: readonly number[];
  start_min: number;
  end_min: number;
}

/** Is a window open at this local weekday (0 = Sunday) and minute? A window whose end is not after its start runs past midnight. */
export function windowOpen(w: DayWindow, weekday: number, minute: number): boolean {
  if (w.end_min > w.start_min) return w.days.includes(weekday) && minute >= w.start_min && minute < w.end_min;
  const prev = (weekday + 6) % 7;
  return (w.days.includes(weekday) && minute >= w.start_min) || (w.days.includes(prev) && minute < w.end_min);
}

export function localMoment(at: Date, timezone: string): { weekday: number; minute: number; ymd: string } {
  const p = zonedParts(at, timezone);
  return { weekday: p.weekday, minute: p.hour * 60 + p.minute, ymd: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}` };
}

/* ── menu pricing ────────────────────────────────────────────────────────── */

export interface ModifierOption {
  id: string;
  name: string;
  price_minor: number;
  /** Optional stocked product consumed with the option (needs a price of zero or more). */
  product_id?: string | null;
  sold_out?: boolean;
}
export interface ModifierGroup {
  id: string;
  name: string;
  required: boolean;
  min_choices: number;
  max_choices: number;
  options: ModifierOption[];
}
export interface HappyHour extends DayWindow {
  id: string;
  name: string;
  percent_off: number;
  section_ids: readonly string[];
  active: boolean;
}
export interface PriceableItem {
  id: string;
  section_id: string;
  product_id: string;
  name: string;
  /** Regular price (menu price, else the product's). */
  base_minor: number;
  happy_price_minor: number | null;
  group_ids: readonly string[];
  sold_out: boolean;
}
export interface ChosenModifier {
  group_id: string;
  option_id: string;
  name: string;
  price_minor: number;
  product_id: string | null;
}
export interface PricedItem {
  list_minor: number;
  /** Charged per unit on the item's own product: price now plus modifiers without a product. Never negative. */
  unit_minor: number;
  modifiers: ChosenModifier[];
  /** Per unit, everything included (what the guest sees). */
  total_minor: number;
  happy: string | null;
}

export class MenuError extends Error {
  constructor(
    public readonly code: "sold_out" | "modifier_required" | "modifier_min" | "modifier_max" | "modifier_unknown",
    message: string
  ) {
    super(message);
    this.name = "MenuError";
  }
}

/** Price of an item right now: an open happy hour uses the item's own happy price, else its section's percentage. The lowest wins, never above the regular price. */
export function currentPrice(item: Pick<PriceableItem, "section_id" | "base_minor" | "happy_price_minor">, hours: readonly HappyHour[], weekday: number, minute: number): { price_minor: number; happy: string | null } {
  let best = item.base_minor;
  let happy: string | null = null;
  for (const h of hours) {
    if (!h.active || !windowOpen(h, weekday, minute)) continue;
    const covered = h.section_ids.length === 0 || h.section_ids.includes(item.section_id);
    if (!covered) continue;
    const candidate = item.happy_price_minor !== null ? item.happy_price_minor : h.percent_off > 0 ? Math.round((item.base_minor * (100 - Math.min(h.percent_off, 100))) / 100) : item.base_minor;
    if (candidate < best) {
      best = candidate;
      happy = h.name;
    }
  }
  return { price_minor: Math.max(0, best), happy };
}

/** Check the chosen options against the item's groups. Throws MenuError; unknown or foreign options are refused, never ignored. */
export function resolveModifiers(item: Pick<PriceableItem, "group_ids" | "name">, groups: ReadonlyMap<string, ModifierGroup>, optionIds: readonly string[]): ChosenModifier[] {
  const wanted = new Set(optionIds);
  if (wanted.size !== optionIds.length) throw new MenuError("modifier_unknown", `${item.name}: an option was chosen twice`);
  const out: ChosenModifier[] = [];
  for (const gid of item.group_ids) {
    const g = groups.get(gid);
    if (!g) continue;
    const picked = g.options.filter((o) => wanted.has(o.id));
    for (const o of picked) {
      if (o.sold_out) throw new MenuError("sold_out", `${o.name} is sold out`);
      wanted.delete(o.id);
      out.push({ group_id: g.id, option_id: o.id, name: o.name, price_minor: o.product_id ? Math.max(0, o.price_minor) : o.price_minor, product_id: o.product_id ?? null });
    }
    const min = g.required ? Math.max(1, g.min_choices) : g.min_choices;
    if (g.required && picked.length === 0) throw new MenuError("modifier_required", `${item.name}: choose ${g.name}`);
    if (picked.length < min && (g.required || picked.length > 0)) throw new MenuError("modifier_min", `${item.name}: choose at least ${min} for ${g.name}`);
    if (g.max_choices > 0 && picked.length > g.max_choices) throw new MenuError("modifier_max", `${item.name}: choose at most ${g.max_choices} for ${g.name}`);
  }
  if (wanted.size > 0) throw new MenuError("modifier_unknown", `${item.name}: an option is not available`);
  return out;
}

export function priceMenuItem(item: PriceableItem, groups: ReadonlyMap<string, ModifierGroup>, optionIds: readonly string[], hours: readonly HappyHour[], weekday: number, minute: number): PricedItem {
  if (item.sold_out) throw new MenuError("sold_out", `${item.name} is sold out`);
  const { price_minor, happy } = currentPrice(item, hours, weekday, minute);
  const modifiers = resolveModifiers(item, groups, optionIds);
  const own = modifiers.filter((m) => !m.product_id).reduce((s, m) => s + m.price_minor, 0);
  const stocked = modifiers.filter((m) => m.product_id).reduce((s, m) => s + m.price_minor, 0);
  const unit = Math.max(0, price_minor + own);
  return { list_minor: item.base_minor, unit_minor: unit, modifiers, total_minor: unit + stocked, happy };
}

export interface SaleableItem {
  product_id: string | null;
  name: string;
  qty: number;
  unit_minor: number;
  modifiers: ChosenModifier[];
  note: string | null;
}

/** What a guest pays for a line, modifiers with a product included. */
export function lineTotal(i: Pick<SaleableItem, "qty" | "unit_minor" | "modifiers">): number {
  return i.qty * (i.unit_minor + i.modifiers.filter((m) => m.product_id).reduce((s, m) => s + m.price_minor, 0));
}

export interface SaleLineOut {
  product_id?: string;
  name?: string;
  unit_minor?: number;
  qty: number;
  override_minor?: number;
  note?: string;
}

/** Tab lines as POS sale lines: the item's product at its menu price, plus one line per stocked option. */
export function toSaleLines(items: readonly SaleableItem[]): SaleLineOut[] {
  const out: SaleLineOut[] = [];
  for (const i of items) {
    const note = [...i.modifiers.filter((m) => !m.product_id).map((m) => m.name), ...(i.note ? [i.note] : [])].join("; ").slice(0, 300);
    if (i.product_id) out.push({ product_id: i.product_id, qty: i.qty, override_minor: i.unit_minor, ...(note ? { note } : {}) });
    else out.push({ name: i.name, unit_minor: i.unit_minor, qty: i.qty, ...(note ? { note } : {}) });
    for (const m of i.modifiers) if (m.product_id) out.push({ product_id: m.product_id, qty: i.qty, override_minor: m.price_minor, note: `${i.name}: ${m.name}`.slice(0, 300) });
  }
  return out;
}

/* ── tables and time ─────────────────────────────────────────────────────── */

export const BUCKET_MS = 15 * 60_000;

/** 15 minute buckets covered by [from, to). */
export function bucketsBetween(from: Date, to: Date): number[] {
  const first = Math.floor(from.getTime() / BUCKET_MS);
  const last = Math.ceil(to.getTime() / BUCKET_MS) - 1;
  const out: number[] = [];
  for (let b = first; b <= last; b++) out.push(b);
  return out;
}

export interface TurnTime {
  max_party: number;
  minutes: number;
}

export function turnMinutes(turns: readonly TurnTime[], party: number): number {
  const sorted = [...turns].sort((a, b) => a.max_party - b.max_party);
  const hit = sorted.find((t) => party <= t.max_party) ?? sorted[sorted.length - 1];
  return hit ? Math.max(15, hit.minutes) : 90;
}

export interface Seating {
  table_ids: string[];
  seats: number;
  min_party: number;
  online: boolean;
}

/** Seatings that fit a party, best fit first: single tables before joined ones, then the fewest spare seats. */
export function fitSeatings(seatings: readonly Seating[], party: number, onlineOnly: boolean): Seating[] {
  return seatings
    .filter((s) => s.seats >= party && s.min_party <= party && (!onlineOnly || s.online))
    .sort((a, b) => Number(a.table_ids.length > 1) - Number(b.table_ids.length > 1) || a.seats - b.seats || a.table_ids.join().localeCompare(b.table_ids.join()));
}

export interface ServiceWindow extends DayWindow {
  name: string;
}

/** Bookable start times for one local day. `end_min` is the last seating. */
export function daySlots(ymd: string, services: readonly ServiceWindow[], stepMin: number, timezone: string): Date[] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return [];
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const weekday = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  const seen = new Set<number>();
  for (const s of services) {
    if (!s.days.includes(weekday)) continue;
    const end = s.end_min > s.start_min ? s.end_min : s.end_min + 1440;
    for (let t = s.start_min; t <= end; t += stepMin) seen.add(zonedToUtc(y, mo, d, t, timezone).getTime());
  }
  return [...seen].sort((a, b) => a - b).map((t) => new Date(t));
}

/** Minutes a walk-in should expect to wait: tables that fit, in the order they come free, minus the parties ahead. */
export function quoteWait(freeNow: number, freeInMin: readonly number[], partiesAhead: number): number {
  const order = [...Array.from({ length: freeNow }, () => 0), ...[...freeInMin].map((m) => Math.max(5, m)).sort((a, b) => a - b)];
  if (order.length === 0) return 60;
  const slot = order[partiesAhead % order.length] + Math.floor(partiesAhead / order.length) * 60;
  return slot <= 0 ? 0 : Math.ceil(slot / 5) * 5;
}

/* ── bills ───────────────────────────────────────────────────────────────── */

/** Equal parts that add up exactly; the first parts carry the odd cents. */
export function equalParts(totalMinor: number, parts: number): number[] {
  const n = Math.max(1, Math.trunc(parts));
  const base = Math.floor(totalMinor / n);
  const extra = totalMinor - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

/** The amount still owed after a list of payments, split over the payments still to come. */
export function nextPart(totalMinor: number, parts: number, taken: readonly number[]): number {
  const left = Math.max(0, totalMinor - taken.reduce((s, x) => s + x, 0));
  const remaining = Math.max(1, parts - taken.length);
  return equalParts(left, remaining)[0];
}

/* ── kitchen ─────────────────────────────────────────────────────────────── */

export type TicketAge = "fresh" | "warn" | "late";

export function ticketAge(firedAt: string | Date, now: Date, warnMin: number, lateMin: number): { minutes: number; age: TicketAge } {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(firedAt).getTime()) / 60_000));
  return { minutes, age: minutes >= lateMin ? "late" : minutes >= warnMin ? "warn" : "fresh" };
}

/** Which courses go to the kitchen when an order is sent: the first one waiting, plus anything at or before a course already fired. */
export function coursesToFire(held: readonly number[], fired: readonly number[]): number[] {
  if (held.length === 0) return [];
  const reached = fired.length > 0 ? Math.max(...fired) : Math.min(...held);
  return [...new Set(held.filter((c) => c <= reached))].sort((a, b) => a - b);
}

export function nextCourse(held: readonly number[]): number | null {
  return held.length > 0 ? Math.min(...held) : null;
}

/* ── settings ────────────────────────────────────────────────────────────── */

const Days = z.array(z.number().int().min(0).max(6)).min(1).max(7);
const Minute = z.number().int().min(0).max(1440);

export const SettingsPatchSchema = z
  .object({
    register_id: z.string().max(100).nullable().optional(),
    online: z.boolean().optional(),
    intro: z.string().trim().max(600).optional(),
    services: z.array(z.object({ name: z.string().trim().min(1).max(60), days: Days, start_min: Minute, end_min: Minute }).strict()).max(12).optional(),
    slot_minutes: z.union([z.literal(15), z.literal(30), z.literal(60)]).optional(),
    pacing_covers: z.number().int().min(0).max(1000).optional(),
    turn_times: z.array(z.object({ max_party: z.number().int().min(1).max(100), minutes: z.number().int().min(15).max(600) }).strict()).min(1).max(10).optional(),
    min_party: z.number().int().min(1).max(50).optional(),
    max_party: z.number().int().min(1).max(50).optional(),
    min_notice_min: z.number().int().min(0).max(10_080).optional(),
    max_days_ahead: z.number().int().min(1).max(365).optional(),
    deposit_mode: z.enum(["none", "per_guest", "flat"]).optional(),
    deposit_minor: z.number().int().min(0).max(10_000_000).optional(),
    deposit_min_party: z.number().int().min(1).max(50).optional(),
    deposit_hold_min: z.number().int().min(5).max(240).optional(),
    cancel_hours: z.number().int().min(0).max(336).optional(),
    reminder_hours: z.number().int().min(0).max(168).optional(),
    auto_no_show_min: z.number().int().min(0).max(240).optional(),
    reserved_lead_min: z.number().int().min(0).max(240).optional(),
    qr_ordering: z.boolean().optional(),
    qr_approval: z.boolean().optional(),
    kitchen_warn_min: z.number().int().min(1).max(120).optional(),
    kitchen_late_min: z.number().int().min(1).max(240).optional(),
    delivery_fee_minor: z.number().int().min(0).max(10_000_000).optional(),
    tip_presets: z.array(z.number().min(0).max(100)).max(4).optional(),
  })
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export interface RestaurantSettings {
  register_id: string | null;
  online: boolean;
  intro: string;
  services: ServiceWindow[];
  slot_minutes: 15 | 30 | 60;
  /** Guests allowed to arrive in one slot. 0 = no limit. */
  pacing_covers: number;
  turn_times: TurnTime[];
  min_party: number;
  max_party: number;
  min_notice_min: number;
  max_days_ahead: number;
  deposit_mode: "none" | "per_guest" | "flat";
  deposit_minor: number;
  deposit_min_party: number;
  deposit_hold_min: number;
  /** Cancelling at least this long before gives the deposit back. */
  cancel_hours: number;
  /** 0 = no reminder. */
  reminder_hours: number;
  /** 0 = staff mark no shows by hand. */
  auto_no_show_min: number;
  reserved_lead_min: number;
  qr_ordering: boolean;
  qr_approval: boolean;
  kitchen_warn_min: number;
  kitchen_late_min: number;
  delivery_fee_minor: number;
  tip_presets: number[];
}

export const DEFAULT_SETTINGS: RestaurantSettings = {
  register_id: null,
  online: false,
  intro: "",
  services: [{ name: "Dinner", days: [0, 1, 2, 3, 4, 5, 6], start_min: 17 * 60, end_min: 21 * 60 }],
  slot_minutes: 30,
  pacing_covers: 0,
  turn_times: [
    { max_party: 2, minutes: 90 },
    { max_party: 4, minutes: 105 },
    { max_party: 8, minutes: 120 },
  ],
  min_party: 1,
  max_party: 8,
  min_notice_min: 60,
  max_days_ahead: 60,
  deposit_mode: "none",
  deposit_minor: 0,
  deposit_min_party: 1,
  deposit_hold_min: 20,
  cancel_hours: 24,
  reminder_hours: 24,
  auto_no_show_min: 0,
  reserved_lead_min: 45,
  qr_ordering: false,
  qr_approval: true,
  kitchen_warn_min: 8,
  kitchen_late_min: 15,
  delivery_fee_minor: 0,
  tip_presets: [10, 12, 15],
};

/** Stored JSON merged over the defaults; any invalid field falls back. */
export function parseSettings(raw: string | null | undefined): RestaurantSettings {
  let v: Record<string, unknown> = {};
  try {
    const p: unknown = raw ? JSON.parse(raw) : {};
    if (p && typeof p === "object" && !Array.isArray(p)) v = p as Record<string, unknown>;
  } catch {
    v = {};
  }
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const [k, schema] of Object.entries(SettingsPatchSchema.shape)) {
    if (v[k] === undefined) continue;
    const r = (schema as z.ZodTypeAny).safeParse(v[k]);
    if (r.success) out[k] = r.data;
  }
  return out as unknown as RestaurantSettings;
}

export function depositFor(s: Pick<RestaurantSettings, "deposit_mode" | "deposit_minor" | "deposit_min_party">, party: number): number {
  if (s.deposit_mode === "none" || s.deposit_minor <= 0 || party < s.deposit_min_party) return 0;
  return s.deposit_mode === "per_guest" ? s.deposit_minor * party : s.deposit_minor;
}

/** A guest may change their mind for free until this long before they arrive. */
export function refundable(startsAt: Date, now: Date, cancelHours: number): boolean {
  return startsAt.getTime() - now.getTime() >= cancelHours * 3_600_000;
}

/* ── reports ─────────────────────────────────────────────────────────────── */

export function foodCostPct(costMinor: number, revenueMinor: number): number | null {
  return revenueMinor > 0 ? Math.round((costMinor / revenueMinor) * 1000) / 10 : null;
}
