/** When a customer is due back, counted in calendar days of the calendar's own time zone. No server imports. */
import { instantToZonedWall } from "./zoned";

/** Visits due longer ago than this are left alone, so switching the setting on does not chase years of old customers. */
export const DUE_BACK_WINDOW_DAYS = 180;
/** Most people one request can write to. */
export const DUE_BACK_SEND_MAX = 100;

export type DueBackSkip = "no_consent" | "opted_out" | "no_address" | "preferences" | "already_asked" | "not_due" | "booking_off" | "failed";

/** Why somebody was not written to, in words. */
export const DUE_BACK_SKIP_TEXT: Record<DueBackSkip, string> = {
  no_consent: "has not agreed to marketing emails",
  opted_out: "has opted out of marketing emails",
  no_address: "has no email address",
  preferences: "has turned these messages off",
  already_asked: "was already asked after this visit",
  not_due: "is no longer due back",
  booking_off: "online booking is off for this booking type",
  failed: "could not be sent, try again",
};

export interface DueBackPerson {
  booking_id: string;
  contact_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  booking_type_id: string;
  service: string;
  last_visit: string;
  days_overdue: number;
  asked_at: string | null;
  /** False when the booking type is off, so there is no page to send people to. */
  bookable: boolean;
}

const dayNumber = (iso: string, timezone: string): number => Date.parse(`${instantToZonedWall(iso, timezone).date}T00:00:00Z`) / 86_400_000;

/** Days past the date the customer usually returns: 0 on the day itself, negative before it. */
export function daysOverdue(lastVisit: string, rebookAfterDays: number, now: Date, timezone: string): number {
  return dayNumber(now.toISOString(), timezone) - dayNumber(lastVisit, timezone) - rebookAfterDays;
}

export function isDueBack(overdue: number): boolean {
  return overdue >= 0 && overdue <= DUE_BACK_WINDOW_DAYS;
}
