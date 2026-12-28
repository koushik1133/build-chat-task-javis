import { publicTax } from "@/lib/money/public-tax";
import type { PublicTax } from "@/lib/money/public-tax.shared";
import { encodeQr, qrToSvg } from "@/lib/qr/encode";
import { formatTicketCode, resolveAvailability, type AgendaItem, type EventDTO, type EventKind, type LocationKind, type PricingKind, type Question, type SaleState, type TicketStatus } from "./pure";
import { signTicketPayload } from "./qr-sign";
import { eventRemaining, listTicketTypes } from "./store";
import type { TicketAccess } from "./tickets";

/** What anonymous visitors and ticket holders may see. No internal ids beyond what checkout needs; never the join URL on public pages. */

export interface PublicTicketType {
  id: string;
  name: string;
  description: string | null;
  pricing: PricingKind;
  price_minor: number;
  min_price_minor: number | null;
  /** Tax still to be added to the price; null when the price is what the buyer pays. */
  tax: PublicTax | null;
  currency: string;
  min_per_order: number;
  max_per_order: number;
  state: SaleState;
  purchasable: boolean;
  /** Exact count only when low (≤ 10), otherwise null, so competitors can't read sales off the page. */
  remaining_hint: number | null;
  sales_end: string | null;
  sales_start: string | null;
  tier_group: string | null;
  hidden: boolean;
}

export interface PublicEvent {
  slug: string;
  title: string;
  summary: string | null;
  description_md: string | null;
  kind: EventKind;
  cover_url: string | null;
  location_kind: LocationKind;
  venue_name: string | null;
  venue_address: string | null;
  map_url: string | null;
  timezone: string;
  starts_at: string;
  ends_at: string;
  status: EventDTO["status"];
  sold_out: boolean;
  on_sale: boolean;
  currency: string;
  organiser_name: string | null;
  organiser_email: string | null;
  organiser_phone: string | null;
  refund_policy: string | null;
  agenda: AgendaItem[];
  questions: Question[];
  ticket_types: PublicTicketType[];
  has_hidden_types: boolean;
}

export function publicEventSummary(e: EventDTO): Omit<PublicEvent, "ticket_types" | "questions" | "agenda" | "has_hidden_types" | "sold_out" | "on_sale" | "description_md"> {
  return {
    slug: e.slug, title: e.title, summary: e.summary, kind: e.kind, cover_url: e.cover_url, location_kind: e.location_kind, venue_name: e.venue_name, venue_address: e.venue_address, map_url: e.map_url,
    timezone: e.timezone, starts_at: e.starts_at, ends_at: e.ends_at, status: e.status, currency: e.currency, organiser_name: e.organiser_name, organiser_email: e.organiser_email, organiser_phone: e.organiser_phone, refund_policy: e.refund_policy,
  };
}

/**
 * Public event detail with live availability. Hidden types appear only when
 * `unlocked` contains them (the visitor entered the right access code).
 */
export async function buildPublicEvent(dataId: string, e: EventDTO, unlocked: ReadonlySet<string> = new Set(), now: Date = new Date()): Promise<PublicEvent> {
  const types = await listTicketTypes(dataId, e.id);
  const open = e.status === "published" && new Date(e.ends_at).getTime() > now.getTime();
  const avail = resolveAvailability(types, { now, eventRemaining: eventRemaining(e), eventOpen: open });
  const visible = types.filter((t) => t.active && (!t.hidden || unlocked.has(t.id)));
  const taxes = new Map<string | null, PublicTax | null>();
  for (const id of new Set(visible.filter((t) => t.price_minor > 0 || t.pricing === "pwyw").map((t) => t.tax_rate_id))) taxes.set(id, await publicTax(dataId, { tax_rate_id: id }));
  const out: PublicTicketType[] = visible.map((t) => {
    const a = avail.get(t.id) ?? { state: "inactive" as const, purchasable: false, remaining: 0 };
    return {
      id: t.id, name: t.name, description: t.description, pricing: t.pricing, price_minor: t.price_minor, min_price_minor: t.min_price_minor, tax: taxes.get(t.tax_rate_id) ?? null, currency: t.currency,
      min_per_order: t.min_per_order, max_per_order: t.max_per_order, state: a.state, purchasable: a.purchasable, remaining_hint: a.remaining !== null && a.remaining <= 10 ? a.remaining : null,
      sales_end: t.sales_end, sales_start: t.sales_start, tier_group: t.tier_group, hidden: t.hidden,
    };
  });
  const anyLeft = types.some((t) => t.active && !t.hidden && (avail.get(t.id)?.state === "on_sale" || avail.get(t.id)?.state === "not_started" || avail.get(t.id)?.state === "upcoming_tier"));
  return {
    ...publicEventSummary(e),
    description_md: e.description_md,
    agenda: e.agenda,
    questions: e.questions,
    ticket_types: out,
    has_hidden_types: types.some((t) => t.active && t.hidden && t.access_code_hash),
    on_sale: open && out.some((t) => t.purchasable),
    sold_out: open && !anyLeft && types.some((t) => t.active && !t.hidden),
  };
}

export interface HolderTicket {
  id: string;
  code: string;
  holder_name: string;
  holder_email: string;
  ticket_type: string | null;
  seat_no: number;
  status: TicketStatus;
  checked_in_at: string | null;
  qr_svg: string | null;
  transferable: boolean;
}

export interface HolderView {
  kind: "ticket" | "ticket_order";
  /** Buyer view: "pending_payment" until the payment lands (no tickets yet). */
  order_status: string | null;
  event: ReturnType<typeof publicEventSummary> & { online_url: string | null; questions: Question[] };
  tickets: HolderTicket[];
}

/** Ticket page payload: the signed QR per live seat; the join URL only while at least one seat is live. */
export function buildHolderView(a: TicketAccess, now: Date = new Date()): HolderView {
  const live = (s: TicketStatus) => s === "valid" || s === "checked_in";
  const beforeStart = a.event.status === "published" && new Date(a.event.starts_at).getTime() > now.getTime();
  const anyLive = a.event.status !== "cancelled" && a.tickets.some((t) => live(t.status));
  return {
    kind: a.kind,
    order_status: a.orderStatus,
    event: { ...publicEventSummary(a.event), online_url: anyLive && a.event.location_kind !== "venue" ? a.event.online_url : null, questions: a.event.questions },
    tickets: a.tickets.map((t) => ({
      id: t.id,
      code: formatTicketCode(t.code),
      holder_name: t.holder_name,
      holder_email: t.holder_email,
      ticket_type: t.ticket_type_name,
      seat_no: t.seat_no,
      status: t.status,
      checked_in_at: t.checked_in_at,
      qr_svg: live(t.status) && a.event.status !== "cancelled" ? qrToSvg(encodeQr(signTicketPayload(t.code), { ecc: "M" }), { scale: 6, title: `Ticket ${formatTicketCode(t.code)}` }) : null,
      transferable: beforeStart && t.status === "valid",
    })),
  };
}
