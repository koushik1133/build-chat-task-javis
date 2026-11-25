import { z } from "zod";
import { FULFIL_STATUSES, ITEM_STATUSES, RESERVATION_STATUSES, TAB_KINDS, TAB_STATUSES } from "@/lib/restaurant/pure";
import { SearchListQuery } from "./schemas";

/** /api/v1 schemas for the restaurant module. Response shapes document the lib DTOs. */

const Id = z.string().min(1).max(100);
const Money = z.number().int().describe("Minor units (cents)");
const When = z.string().min(1).max(40).describe("ISO-8601 timestamp");

export const Reservation = z.object({
  id: Id, status: z.enum(RESERVATION_STATUSES), source: z.string(), name: z.string(), email: z.string().nullable(), phone: z.string().nullable(), contact_id: z.string().nullable(), party: z.number().int(), starts_at: When, ends_at: When,
  table_ids: z.array(z.string()), note: z.string().nullable(), staff_note: z.string().nullable(), tab_id: z.string().nullable(), deposit_status: z.string(), deposit_minor: Money, currency: z.string().nullable(), confirmed_at: When.nullable(), seated_at: When.nullable(), cancelled_at: When.nullable(), created_at: When,
});
export const ReservationListQuery = SearchListQuery.extend({ status: z.enum(RESERVATION_STATUSES).optional(), from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional() });

export const Tab = z.object({
  id: Id, number: z.string(), kind: z.enum(TAB_KINDS), status: z.enum(TAB_STATUSES), table_ids: z.array(z.string()), covers: z.number().int(), register_id: z.string().nullable(), currency: z.string().length(3), contact_id: z.string().nullable(), reservation_id: z.string().nullable(),
  customer_name: z.string().nullable(), customer_phone: z.string().nullable(), customer_address: z.string().nullable(), promised_at: When.nullable(), fulfil_status: z.enum(FULFIL_STATUSES).nullable(), note: z.string().nullable(), opened_at: When, bill_at: When.nullable(), closed_at: When.nullable(), created_at: When,
  items_minor: Money, unpaid_minor: Money,
  items: z.array(z.object({ id: Id, item_id: z.string().nullable(), product_id: z.string().nullable(), name: z.string(), qty: z.number().int(), unit_minor: Money, total_minor: Money, seat: z.number().int().nullable(), course: z.number().int(), status: z.enum(ITEM_STATUSES), bill_id: z.string().nullable(), note: z.string().nullable() }).passthrough()),
  bills: z.array(z.object({ id: Id, label: z.string(), status: z.string(), sale_id: z.string().nullable(), total_minor: Money, tip_minor: Money, paid_at: When.nullable() }).passthrough()),
});
export const TabListQuery = SearchListQuery.extend({ status: z.enum(TAB_STATUSES).optional(), kind: z.enum(TAB_KINDS).optional() });
