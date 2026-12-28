import { query, queryOne } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import type { Area } from "@/lib/auth/roles";
import { formatMinor, type NeedsYouItem } from "./kpis";

/**
 * The "Needs you" kinds that come from running the business day to day: a new enquiry nobody has answered,
 * stock that has run low, a supplier bill coming due, bookings today and shop orders nobody has paid for.
 * Each builder is read-only, never throws (the caller treats a failure as "nothing to show") and links to the
 * screen where the owner resolves it. A builder only runs when the role may open that screen.
 */

export interface NeedsCtx {
  dataId: string;
  nowIso: string;
  currency: string;
  /** Local day boundaries in the workspace timezone. */
  day: { start: Date; end: Date };
  timezone: string;
  locale?: string;
  /** Today's bookings when the caller has already asked for them; read here otherwise. */
  todayBookings?: () => Promise<TodayBooking[]>;
}

export interface TodayBooking {
  id: string;
  name: string;
  starts_at: string | Date;
  ends_at: string | Date;
  notes: string | null;
  type_name: string | null;
  /** Bookings on the whole day, which can be more than the rows returned. */
  total: string | number;
}

/** Confirmed bookings on the local day, earliest first. One read serves Home's tile, its timeline and "Needs you". */
export function loadTodayBookings(dataId: string, day: { start: Date; end: Date }): Promise<TodayBooking[]> {
  return query<TodayBooking>(
    `SELECT b.id, b.name, b.starts_at, b.ends_at, b.notes, t.name AS type_name, COUNT(*) OVER () AS total
       FROM bookings b LEFT JOIN booking_types t ON t.id = b.booking_type_id
      WHERE b.user_id = $1 AND b.status = 'confirmed' AND b.starts_at >= $2 AND b.starts_at < $3 ORDER BY b.starts_at ASC LIMIT 500`,
    [dataId, day.start.toISOString(), day.end.toISOString()]
  );
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The area each builder needs. Home asks `can(area)` before running it. */
export const NEEDS_AREA: Record<"lead" | "low_stock" | "bill" | "booking" | "shop_order", Area> = {
  lead: "leads",
  low_stock: "billing",
  bill: "billing",
  booking: "calendar",
  shop_order: "billing",
};

/** Website enquiries nobody has replied to yet (new, or a draft that was never sent) from the last 30 days. */
export async function newLeadItems(ctx: NeedsCtx): Promise<NeedsYouItem[]> {
  if (!(await tableExists("site_leads"))) return [];
  const rows = await query<{ id: string; data: string | null; created_at: string | Date }>(
    `SELECT id, data, created_at FROM site_leads
      WHERE user_id = $1 AND COALESCE(status, 'new') IN ('new', 'draft_ready') AND created_at >= $2::timestamptz - INTERVAL '30 days'
      ORDER BY created_at DESC LIMIT 5`,
    [ctx.dataId, ctx.nowIso]
  );
  return rows.map((r) => {
    let d: Record<string, unknown> = {};
    try {
      const p = JSON.parse(r.data ?? "{}");
      if (p && typeof p === "object") d = p as Record<string, unknown>;
    } catch {
      /* unreadable enquiry: still shown, just without a name */
    }
    const text = (k: string) => (typeof d[k] === "string" ? (d[k] as string).trim() : "");
    const who = text("name") || text("email") || "Someone";
    const hours = Math.max(0, Math.floor((Date.parse(ctx.nowIso) - Date.parse(iso(r.created_at))) / 3_600_000));
    const when = hours < 1 ? "just now" : hours < 24 ? `${plural(hours, "hour")} ago` : `${plural(Math.floor(hours / 24), "day")} ago`;
    const msg = text("message");
    return {
      kind: "lead" as const,
      id: r.id,
      title: `New enquiry from ${who}`,
      detail: `${when}${msg ? ` · ${msg.slice(0, 80)}` : ""}`,
      href: `/leads?lead=${encodeURIComponent(r.id)}`,
      rank: 2,
    };
  });
}

/** Tracked products at or under their reorder point, as one item that names a few of them. */
export async function lowStockItems(ctx: NeedsCtx): Promise<NeedsYouItem[]> {
  if (!(await tableExists("products"))) return [];
  const LOW = `user_id = $1 AND track_stock = TRUE AND active = TRUE AND deleted_at IS NULL AND kind = 'product' AND (stock_on_hand - stock_reserved) <= reorder_point`;
  const rows = await query<{ name: string; avail: string | number; total: string | number }>(
    `SELECT name, (stock_on_hand - stock_reserved) AS avail, COUNT(*) OVER () AS total FROM products WHERE ${LOW} ORDER BY (stock_on_hand - stock_reserved) ASC, name ASC LIMIT 3`,
    [ctx.dataId]
  );
  if (rows.length === 0) return [];
  const total = Math.max(rows.length, Number(rows[0].total ?? rows.length));
  const names = rows.map((r) => `${r.name} (${Math.max(0, Number(r.avail))} left)`).join(", ");
  return [
    {
      kind: "low_stock",
      id: "low-stock",
      title: total === 1 ? "1 product is low on stock" : `${total} products are low on stock`,
      detail: total > rows.length ? `${names} and ${total - rows.length} more` : names,
      href: "/inventory?low=1",
      rank: 3,
    },
  ];
}

/** Supplier bills still owing that fall due within the week (or already did). */
export async function billsDueItems(ctx: NeedsCtx): Promise<NeedsYouItem[]> {
  if (!(await tableExists("supplier_bills"))) return [];
  const weekEnd = new Date(Date.parse(ctx.nowIso) + 7 * 86_400_000).toISOString();
  const rows = await query<{ id: string; number: string; owing: string | number; due_at: string | Date; currency: string | null; supplier_name: string | null }>(
    `SELECT b.id, b.number, (b.total_minor - COALESCE(b.paid_minor, 0) - COALESCE(b.credited_minor, 0)) AS owing, b.due_at, b.currency, s.name AS supplier_name
       FROM supplier_bills b LEFT JOIN suppliers s ON s.id = b.supplier_id AND s.user_id = b.user_id
      WHERE b.user_id = $1 AND b.status IN ('open', 'partially_paid') AND b.due_at IS NOT NULL AND b.due_at <= $2 AND (b.total_minor - COALESCE(b.paid_minor, 0) - COALESCE(b.credited_minor, 0)) > 0
      ORDER BY b.due_at ASC LIMIT 3`,
    [ctx.dataId, weekEnd]
  ).catch(() => []);
  return rows.map((r) => {
    const days = Math.floor((Date.parse(iso(r.due_at)) - Date.parse(ctx.nowIso)) / 86_400_000);
    const late = Date.parse(iso(r.due_at)) < Date.parse(ctx.nowIso);
    const dueText = late ? "overdue" : days <= 0 ? "due today" : `due in ${plural(days, "day")}`;
    return {
      kind: "bill" as const,
      id: r.id,
      title: `Bill ${r.number}${r.supplier_name ? ` from ${r.supplier_name}` : ""} ${dueText}`,
      detail: `${formatMinor(Number(r.owing), r.currency || ctx.currency, ctx.locale)} to pay`,
      href: "/procurement?tab=bills",
      rank: late ? 2 : 4,
    };
  });
}

/** Bookings on today's calendar, as one item that names the next one. */
export async function bookingsTodayItems(ctx: NeedsCtx): Promise<NeedsYouItem[]> {
  const rows = await (ctx.todayBookings ?? (() => loadTodayBookings(ctx.dataId, ctx.day)))().catch(() => []);
  // Counted over the whole day, shown for what is still ahead.
  const n = Number(rows[0]?.total ?? 0);
  if (n === 0) return [];
  const next = rows.find((r) => Date.parse(iso(r.ends_at)) >= Date.parse(ctx.nowIso));
  // A day with more bookings than were read cannot be called finished.
  let detail = rows.length < n ? "Open the calendar to see what is next" : "All done for today";
  if (next) {
    let time: string;
    try {
      time = new Intl.DateTimeFormat(ctx.locale ?? "en", { hour: "numeric", minute: "2-digit", timeZone: ctx.timezone }).format(new Date(iso(next.starts_at)));
    } catch {
      time = iso(next.starts_at).slice(11, 16);
    }
    detail = `Next: ${time}${next.name ? ` · ${next.name}` : ""}`;
  }
  return [{ kind: "booking", id: "bookings-today", title: `${plural(n, "booking")} today`, detail, href: "/calendar", rank: 4 }];
}

/** Shop orders waiting for payment, placed in the last 14 days (older ones are abandoned checkouts, not work). */
export async function unpaidShopOrderItems(ctx: NeedsCtx): Promise<NeedsYouItem[]> {
  if (!(await tableExists("orders"))) return [];
  const r = await queryOne<{ n: string | number; total: string | number | null; currency: string | null }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(total_minor), 0) AS total, MIN(currency) AS currency FROM orders
      WHERE user_id = $1 AND status = 'pending_payment' AND COALESCE(channel, 'shop') NOT IN ('pos', 'events')
        AND created_at >= $2::timestamptz - INTERVAL '14 days' AND created_at < $2::timestamptz - INTERVAL '1 hour'`,
    [ctx.dataId, ctx.nowIso]
  ).catch(() => null);
  const n = Number(r?.n ?? 0);
  if (n === 0) return [];
  return [
    {
      kind: "shop_order",
      id: "unpaid-shop-orders",
      title: `${plural(n, "shop order")} not paid yet`,
      detail: `${formatMinor(Number(r?.total ?? 0), r?.currency || ctx.currency, ctx.locale)} waiting on the customer`,
      href: "/orders?status=pending_payment",
      rank: 3,
    },
  ];
}
