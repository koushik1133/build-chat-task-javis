import { query } from "@/lib/dsql";
import { getContext, iso, parseList, type RestaurantContext } from "./db";
import { listGuestOrders, type GuestOrderDTO } from "./guest";
import { listReservations, type ReservationDTO } from "./reservations";
import { listEntity } from "./setup";
import { listTables } from "./tables";
import { listTabs, type TabDTO } from "./tabs";
import { listWaitlist, type WaitlistDTO } from "./waitlist";
import { LIVE_RESERVATION, localMoment, type TableStatus } from "./pure";
import { zonedToUtc } from "@/lib/calendar/slots";

/** The live floor: every table's state, the open tabs, tonight's book, the waitlist and guest orders. */

export interface FloorTable {
  id: string;
  area_id: string | null;
  name: string;
  seats: number;
  status: TableStatus;
  status_at: string | null;
  tab_id: string | null;
  next: { reservation_id: string; name: string; party: number; starts_at: string } | null;
}

export interface FloorView {
  now: string;
  timezone: string;
  currency: string;
  areas: Array<{ id: string; name: string }>;
  tables: FloorTable[];
  tabs: TabDTO[];
  reservations: ReservationDTO[];
  waitlist: WaitlistDTO[];
  guest_orders: GuestOrderDTO[];
}

/** Start and end of the local service day (4 am to 4 am, so a late service stays together). */
export function serviceDay(now: Date, timezone: string, ymd?: string): { from: Date; to: Date } {
  const key = ymd ?? localMoment(new Date(now.getTime() - 4 * 3_600_000), timezone).ymd;
  const [y, m, d] = key.split("-").map(Number);
  return { from: zonedToUtc(y, m, d, 240, timezone), to: zonedToUtc(y, m, d, 240 + 1440, timezone) };
}

export async function floorView(dataId: string, now: Date = new Date(), context?: RestaurantContext): Promise<FloorView> {
  const ctx = context ?? (await getContext(dataId));
  const day = serviceDay(now, ctx.timezone);
  const [areas, tables, tabs, reservations, waitlist, guest] = await Promise.all([listEntity(dataId, "areas"), listTables(dataId), listTabs(dataId, { status: "open", limit: 300 }), listReservations(dataId, { from: day.from, to: day.to, limit: 500 }), listWaitlist(dataId), listGuestOrders(dataId)]);
  const live = reservations.filter((r) => (LIVE_RESERVATION as readonly string[]).includes(r.status));
  const lead = ctx.settings.reserved_lead_min * 60_000;
  return {
    now: now.toISOString(),
    timezone: ctx.timezone,
    currency: ctx.currency,
    areas: areas.filter((a) => a.active !== false).map((a) => ({ id: a.id, name: String(a.name) })),
    tables: tables.map((t): FloorTable => {
      const next = live.filter((r) => r.table_ids.includes(t.id)).sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];
      const soon = next && new Date(next.starts_at).getTime() - now.getTime() <= lead;
      return { id: t.id, area_id: t.area_id, name: t.name, seats: t.seats, status: t.status === "free" && soon ? "reserved" : (t.status as TableStatus), status_at: iso(t.status_at), tab_id: t.tab_id, next: next ? { reservation_id: next.id, name: next.name, party: next.party, starts_at: next.starts_at } : null };
    }),
    tabs,
    reservations,
    waitlist,
    guest_orders: guest,
  };
}

/** Summary for the agent tool and the page header. */
export async function tonight(dataId: string, now: Date = new Date()): Promise<{ date: string; reservations: number; covers_booked: number; covers_seated: number; no_shows: number; tables_free: number; tables_in_use: number; open_tabs: number; open_total_minor: number; waiting: number; pending_guest_orders: number; currency: string; next: Array<{ name: string; party: number; starts_at: string; status: string; tables: string[] }> }> {
  const ctx = await getContext(dataId);
  const f = await floorView(dataId, now, ctx);
  const name = new Map(f.tables.map((t) => [t.id, t.name]));
  const upcoming = f.reservations.filter((r) => r.status === "booked" || r.status === "confirmed" || r.status === "pending_deposit");
  return {
    date: localMoment(new Date(now.getTime() - 4 * 3_600_000), ctx.timezone).ymd,
    reservations: upcoming.length,
    covers_booked: upcoming.reduce((s, r) => s + r.party, 0),
    covers_seated: f.tabs.filter((t) => t.kind === "dine_in").reduce((s, t) => s + t.covers, 0),
    no_shows: f.reservations.filter((r) => r.status === "no_show").length,
    tables_free: f.tables.filter((t) => t.status === "free").length,
    tables_in_use: f.tables.filter((t) => t.tab_id).length,
    open_tabs: f.tabs.length,
    open_total_minor: f.tabs.reduce((s, t) => s + t.unpaid_minor, 0),
    waiting: f.waitlist.length,
    pending_guest_orders: f.guest_orders.length,
    currency: f.currency,
    next: upcoming.slice(0, 20).map((r) => ({ name: r.name, party: r.party, starts_at: r.starts_at, status: r.status, tables: r.table_ids.map((t) => name.get(t) ?? "?") })),
  };
}

/** Tables with an open tab that has run past the time held for it keep their place in the book. */
export async function extendOverstays(now: Date, limit = 500): Promise<number> {
  const { inTx } = await import("./db");
  const { claimWhatIsFree } = await import("./tables");
  const rows = await query<{ id: string; user_id: string; table_ids: string }>(`SELECT id, user_id, table_ids FROM rest_tabs WHERE status = 'open' AND kind = 'dine_in' AND opened_at > $1 ORDER BY opened_at ASC LIMIT $2`, [new Date(now.getTime() - 24 * 3_600_000).toISOString(), limit]);
  for (const t of rows) {
    const ids = parseList(t.table_ids);
    if (ids.length > 0) await inTx((tx) => claimWhatIsFree(tx, t.user_id, ids, now, new Date(now.getTime() + 30 * 60_000), { kind: "tab", id: t.id })).catch((err) => console.error(`[restaurant] overstay for ${t.id} failed:`, err));
  }
  return rows.length;
}
