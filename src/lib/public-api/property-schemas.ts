import { z } from "zod";
import { CHARGE_KINDS, HIRE_KINDS, HIRE_STATUSES, LEASE_STATUSES, STAY_STATUSES } from "@/lib/property/pure";
import { ListQuery } from "./schemas";

/** /api/v1 schemas for property, stays and hire (Phase 14). Response shapes document the lib DTOs. */

const Id = z.string().min(1).max(100);
const Money = z.number().int().describe("Minor units (cents)");
const Currency = z.string().length(3);
const Day = z.string().describe("YYYY-MM-DD");
const When = z.string().describe("ISO-8601 timestamp");

export const Property = z.object({
  id: Id, name: z.string(), kind: z.string(), address: z.record(z.string(), z.string().nullable()).nullable(), description: z.string().nullable(), amenities: z.array(z.string()), currency: Currency, timezone: z.string(),
  mgmt_fee_bp: z.number().int(), maintenance_limit_minor: Money, status: z.string(), units: z.number().int(), created_at: When, updated_at: When,
});

export const Unit = z.object({
  id: Id, property_id: Id, property_name: z.string(), name: z.string(), slug: z.string(), kind: z.string(), bedrooms: z.number().int(), bathrooms: z.number().int(), size_sqm: z.number().int().nullable(), max_guests: z.number().int(), amenities: z.array(z.string()),
  description: z.string().nullable(), currency: Currency, rent_minor: Money, deposit_minor: Money, listed: z.boolean(), available_from: Day.nullable(), stays_enabled: z.boolean(), nightly_minor: Money, min_nights: z.number().int(), max_nights: z.number().int(),
  status: z.string(), lease_id: z.string().nullable(), tenant_name: z.string().nullable(), created_at: When, updated_at: When,
});
export const UnitListQuery = ListQuery.extend({ property_id: Id.optional() });

export const Lease = z.object({
  id: Id, number: z.string(), property_id: Id, property_name: z.string(), unit_id: Id, unit_name: z.string(), contact_id: Id, tenant_name: z.string().nullable(), status: z.enum(LEASE_STATUSES), start_date: Day, end_date: Day.nullable(), frequency: z.enum(["weekly", "monthly"]),
  rent_day: z.number().int(), rent_minor: Money, deposit_minor: Money, currency: Currency, notice_days: z.number().int(), contract_id: z.string().nullable(), created_at: When, updated_at: When,
});
export const LeaseListQuery = ListQuery.extend({ status: z.enum(LEASE_STATUSES).optional(), unit_id: Id.optional(), contact_id: Id.optional() });

export const RentCharge = z.object({
  id: Id, lease_id: Id, lease_number: z.string(), unit_id: Id, unit_name: z.string(), property_id: Id, property_name: z.string(), contact_id: Id, kind: z.enum(CHARGE_KINDS), period_start: Day.nullable(), period_end: Day.nullable(), due_date: Day, description: z.string().nullable(),
  amount_minor: Money, paid_minor: Money, outstanding_minor: Money, currency: Currency, status: z.string(), invoice_id: z.string().nullable(), created_at: When,
});
export const RentChargeListQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).optional(), lease_id: Id.optional(), from: Day.optional(), to: Day.optional() });

export const Stay = z.object({
  id: Id, code: z.string(), property_id: Id, property_name: z.string(), unit_id: Id, unit_name: z.string(), contact_id: z.string().nullable(), status: z.enum(STAY_STATUSES), source: z.string(), guest_name: z.string(), guest_email: z.string(), guests: z.number().int(), check_in: Day, check_out: Day,
  nights: z.number().int(), currency: Currency, total_minor: Money, invoice_id: z.string().nullable(), refund_minor: Money, created_at: When, updated_at: When,
});
export const StayListQuery = ListQuery.extend({ status: z.enum(STAY_STATUSES).optional(), unit_id: Id.optional(), from: Day.optional(), to: Day.optional() });

export const HireItem = z.object({ id: Id, kind: z.enum(HIRE_KINDS), name: z.string(), registration: z.string().nullable(), product_id: z.string().nullable(), qty: z.number().int(), currency: Currency, hourly_minor: Money, daily_minor: Money, deposit_minor: Money, usage_unit: z.string().nullable(), status: z.string(), created_at: When });
export const HireBooking = z.object({
  id: Id, number: z.string(), item_id: Id, item_name: z.string(), qty: z.number().int(), contact_id: z.string().nullable(), customer_name: z.string(), status: z.enum(HIRE_STATUSES), starts_at: When, ends_at: When, currency: Currency, total_minor: Money, invoice_id: z.string().nullable(),
  out_at: When.nullable(), out_reading: z.number().int().nullable(), in_at: When.nullable(), in_reading: z.number().int().nullable(), extra_minor: Money, damage_minor: Money, created_at: When,
});
export const HireBookingListQuery = ListQuery.extend({ status: z.enum(HIRE_STATUSES).optional(), item_id: Id.optional() });
