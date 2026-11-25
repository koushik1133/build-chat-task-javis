import type { RestaurantContext } from "./db";
import type { ReservationDTO } from "./reservations";
import { depositFor, refundable } from "./pure";

/** What guests may know about the house rules. */
export interface PublicInfo {
  open: boolean;
  intro: string;
  min_party: number;
  max_party: number;
  max_days_ahead: number;
  cancel_hours: number;
  hold_min: number;
  currency: string;
  timezone: string;
  /** Deposit by party size (0 = none). */
  deposits: Record<string, number>;
}

export function publicInfo({ settings: s, currency, timezone }: RestaurantContext): PublicInfo {
  const deposits: Record<string, number> = {};
  for (let n = s.min_party; n <= s.max_party; n++) deposits[String(n)] = depositFor(s, n);
  return { open: s.online, intro: s.intro, min_party: s.min_party, max_party: s.max_party, max_days_ahead: s.max_days_ahead, cancel_hours: s.cancel_hours, hold_min: s.deposit_hold_min, currency, timezone, deposits };
}

/** A guest's own reservation, without table names or staff notes. */
export interface PublicReservation {
  status: string;
  name: string;
  party: number;
  starts_at: string;
  timezone: string;
  deposit_minor: number;
  deposit_status: string;
  currency: string | null;
  can_confirm: boolean;
  can_cancel: boolean;
  refund_on_cancel: boolean;
}

export function publicReservation(r: ReservationDTO, ctx: RestaurantContext, now: Date = new Date()): PublicReservation {
  const upcoming = new Date(r.starts_at).getTime() > now.getTime();
  return {
    status: r.status, name: r.name, party: r.party, starts_at: r.starts_at, timezone: ctx.timezone, deposit_minor: r.deposit_minor, deposit_status: r.deposit_status, currency: r.currency,
    can_confirm: upcoming && r.status === "booked",
    can_cancel: upcoming && (r.status === "booked" || r.status === "confirmed" || r.status === "pending_deposit"),
    refund_on_cancel: r.deposit_status === "paid" && refundable(new Date(r.starts_at), now, ctx.settings.cancel_hours),
  };
}
