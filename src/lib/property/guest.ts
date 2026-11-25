import { query, queryOne } from "@/lib/dsql";
import { createPayLink, getInvoice } from "@/lib/money/invoices";
import { policyRefund, listGuests, stayByToken, type StayDTO, type StayGuest } from "./stays";
import { todayIn } from "./pure";
import { orgFor, requireUnit } from "./store";

/** What the holder of a guest link sees. Check-in instructions and the address appear only once the stay is paid. */
export interface GuestStayView {
  code: string;
  status: StayDTO["status"];
  unit_name: string;
  property_name: string;
  guest_name: string;
  guests: number;
  check_in: string;
  check_out: string;
  nights: number;
  checkin_time: string;
  checkout_time: string;
  currency: string;
  total_minor: number;
  paid_minor: number;
  refund_minor: number;
  policy: string;
  refund_if_cancelled_minor: number;
  can_cancel: boolean;
  can_register: boolean;
  hold_expires_at: string | null;
  pay_path: string | null;
  address: string | null;
  instructions: string | null;
  register: Array<Pick<StayGuest, "full_name" | "nationality" | "document_type" | "document_last4">>;
  business: string;
}

export async function guestView(token: string): Promise<{ dataId: string; stayId: string; contactId: string | null; view: GuestStayView } | null> {
  const found = await stayByToken(token);
  if (!found) return null;
  const { dataId, stay } = found;
  const [unit, inv, org, guests] = await Promise.all([requireUnit(dataId, stay.unit_id), stay.invoice_id ? getInvoice(dataId, stay.invoice_id) : null, orgFor(dataId), listGuests(dataId, stay.id)]);
  const paid = inv ? inv.paid_minor : 0;
  const open = stay.status === "confirmed" || stay.status === "checked_in";
  const address = open ? await queryOne<{ address: string | null }>(`SELECT address FROM prop_properties WHERE user_id = $1 AND id = $2`, [dataId, stay.property_id]) : null;
  let line: string | null = null;
  try {
    const a = JSON.parse(address?.address ?? "null") as Record<string, unknown> | null;
    if (a) line = ["line1", "line2", "city", "state", "postal_code", "country"].map((k) => a[k]).filter((v): v is string => typeof v === "string" && v.length > 0).join(", ") || null;
  } catch {
    line = null;
  }
  return {
    dataId, stayId: stay.id, contactId: stay.contact_id,
    view: {
      code: stay.code, status: stay.status, unit_name: stay.unit_name, property_name: stay.property_name, guest_name: stay.guest_name, guests: stay.guests, check_in: stay.check_in, check_out: stay.check_out, nights: stay.nights, checkin_time: unit.checkin_time, checkout_time: unit.checkout_time,
      currency: stay.currency, total_minor: stay.total_minor, paid_minor: paid, refund_minor: stay.refund_minor, policy: stay.policy, refund_if_cancelled_minor: policyRefund(stay, paid, todayIn(unit.timezone)), can_cancel: stay.status === "held" || (stay.status === "confirmed" && stay.check_in >= todayIn(unit.timezone)),
      can_register: open, hold_expires_at: stay.hold_expires_at, pay_path: stay.status === "held" ? await payPath(dataId, stay) : null, address: line, instructions: open ? unit.checkin_instructions : null,
      register: guests.map((g) => ({ full_name: g.full_name, nationality: g.nationality, document_type: g.document_type, document_last4: g.document_last4 })), business: org?.name ?? "",
    },
  };
}

/**
 * The payment page for a hold that is still running, so a guest who closed the checkout can finish paying. Never the
 * invoice itself: the guest typed the address, and the invoice and its PDF carry the details on file for it.
 */
async function payPath(dataId: string, stay: StayDTO): Promise<string | null> {
  if (!stay.invoice_id) return null;
  const live = await query<{ n: string }>(`SELECT COUNT(*) AS n FROM share_tokens WHERE user_id = $1 AND kind = 'pay' AND entity_id = $2 AND revoked_at IS NULL AND expires_at > NOW()`, [dataId, stay.invoice_id]);
  // Bounded: reloading the page must not mint links without end.
  if (Number(live[0]?.n ?? 0) > 20) return null;
  const link = await createPayLink(dataId, stay.invoice_id).catch(() => null);
  return link ? new URL(link.url).pathname : null;
}
