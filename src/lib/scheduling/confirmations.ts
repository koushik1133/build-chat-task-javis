import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { deleteInBatches } from "@/lib/db/batch";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { orgSlugFor } from "@/lib/memberships/plans";
import { getBookingType } from "@/lib/calendar/booking";
import { appOrigin } from "@/lib/share-tokens";
import { logger } from "@/lib/log/logger";
import { classPayPlan, paymentLinkForSeat } from "./class-payments";
import { bookSeat, calendarTimezone, ClassError, fmtWhen, getSession, newToken, sha, type BookedSeat, type SeatRow, type SessionRow } from "./classes";
import { consumeCreditForEmail, refundCredit } from "./packs";
import { findMembership, loadAccessRule } from "@/lib/memberships/class-access";
import { seatTerms, type AccessMode } from "./class-access-pure";

/**
 * Prepaid session credits are only spent by someone who can read the address they belong to.
 *
 * A public booking form accepts any email, so it never looks at credits: every request to a pay-first
 * class gets the same answer and one email, whatever the address holds. The link in that email books
 * the seat and spends the credit (`kind = seat`). For other classes the seat is booked at once and the
 * confirmation email carries an optional link that puts a credit on it (`kind = credit`).
 *
 * Tokens are single use, hashed and expire at the start of the class or after a day.
 */

export const CONFIRM_TTL_MS = 24 * 3_600_000;
const KEEP_EXPIRED_MS = 7 * 86_400_000;

type ConfirmKind = "seat" | "credit";

interface ConfirmationRow {
  id: string;
  user_id: string;
  session_id: string;
  kind: ConfirmKind;
  seat_id: string | null;
  name: string;
  email: string;
  phone: string | null;
  marketing: boolean | null;
  status: "pending" | "confirmed";
  expires_at: string | Date;
}

const COLS = "id, user_id, session_id, kind, seat_id, name, email, phone, marketing, status, expires_at";

interface Requester {
  name: string;
  email: string;
  phone?: string | null;
  marketing?: boolean | null;
}

async function insertConfirmation(dataId: string, session: SessionRow, kind: ConfirmKind, seatId: string | null, who: Requester, now: Date): Promise<{ token: string; expires: Date }> {
  const token = newToken();
  const expires = new Date(Math.min(now.getTime() + CONFIRM_TTL_MS, new Date(session.starts_at).getTime()));
  await query(
    `INSERT INTO class_confirmations (id, user_id, session_id, kind, seat_id, name, email, phone, marketing, token_hash, status, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', $11, NOW())`,
    [randomUUID(), dataId, session.id, kind, seatId, who.name.trim().slice(0, 200), who.email.trim().toLowerCase().slice(0, 320), who.phone?.trim().slice(0, 40) || null, who.marketing ?? null, sha(token), expires.toISOString()]
  );
  // Housekeeping: names and addresses do not outlive their link by more than a week.
  await deleteInBatches("class_confirmations", "user_id = $1 AND expires_at < $2", [dataId, new Date(now.getTime() - KEEP_EXPIRED_MS).toISOString()], 200).catch(() => 0);
  return { token, expires };
}

async function confirmUrl(dataId: string, token: string): Promise<string> {
  return `${appOrigin()}/book/${(await orgSlugFor(dataId)) ?? "org"}/classes?confirm=${token}`;
}

/**
 * Pay-first class, public form: nothing is booked or spent; the address gets a confirmation link.
 * Deliberately independent of what the address holds (credits, an existing seat).
 */
export async function requestSeat(dataId: string, sessionId: string, who: Requester, now = new Date()): Promise<void> {
  const session = await getSession(dataId, sessionId);
  if (!session) throw new ClassError("not_found", "Session not found", 404);
  if (session.status !== "scheduled" || new Date(session.starts_at).getTime() <= now.getTime()) throw new ClassError("closed", "This session is not open for booking.", 409);
  const held = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM waitlist_entries WHERE user_id = $1 AND session_id = $2 AND status = 'offered' AND offer_expires_at > NOW()`, [dataId, sessionId]);
  if (Number(session.booked_count) + Number(held?.n ?? 0) >= Number(session.capacity)) throw new ClassError("full", "This session is full.", 409);
  const { token, expires } = await insertConfirmation(dataId, session, "seat", null, who, now);
  const i18n = await getRecipientI18n(dataId, { email: who.email });
  const type = await getBookingType(dataId, session.booking_type_id);
  const timezone = type ? await calendarTimezone(dataId, type) : "UTC";
  const slug = await orgSlugFor(dataId);
  const mail = renderEmail("classConfirm", i18n.locale, {
    name: who.name.trim(),
    class: type?.name ?? emailText("email.class.name", i18n.locale),
    when: fmtWhen(session.starts_at, timezone, i18n),
    url: await confirmUrl(dataId, token),
    expires: fmtWhen(expires, timezone, i18n),
    shopLine: slug ? emailText("email.classConfirm.shopLine", i18n.locale, { url: `${appOrigin()}/shop/${slug}` }) : "",
  });
  // A class that members get for nothing must not tell them that confirming spends a prepaid session.
  const { mode } = await loadAccessRule(dataId, session.booking_type_id);
  // Paid online when nothing on the account covers it: say so, instead of promising a session will be used.
  const paid = mode !== "members_only" && Boolean(await classPayPlan(dataId, session.booking_type_id));
  const memberKey = paid ? "email.classConfirm.payBody" : mode === "members_only" ? "email.classConfirm.membersOnlyBody" : mode === "members_free" ? "email.classConfirm.membersFreeBody" : null;
  const body = memberKey
    ? emailText(memberKey, i18n.locale, {
        name: who.name.trim(),
        class: type?.name ?? emailText("email.class.name", i18n.locale),
        when: fmtWhen(session.starts_at, timezone, i18n),
        url: await confirmUrl(dataId, token),
        expires: fmtWhen(expires, timezone, i18n),
        shopLine: mode === "members_free" && slug ? emailText("email.classConfirm.shopLine", i18n.locale, { url: `${appOrigin()}/shop/${slug}` }) : "",
      })
    : mail.body;
  await enqueueNotification(dataId, { channel: "email", recipient: who.email, subject: mail.subject, body, data: { sessionId, kind: "class.confirm" } });
}

/**
 * Link that puts one credit on a seat already booked through the public form, or null when this workspace
 * sells no packs at all. Never depends on the address, so the email cannot be used to find out about one.
 */
export async function creditLinkForSeat(dataId: string, session: SessionRow, seatId: string, who: Requester, now = new Date()): Promise<string | null> {
  if (new Date(session.starts_at).getTime() <= now.getTime()) return null;
  const sells = await queryOne<{ id: string }>(`SELECT id FROM session_packs WHERE user_id = $1 AND remaining > 0 LIMIT 1`, [dataId]).catch(() => null);
  if (!sells) return null;
  const { token } = await insertConfirmation(dataId, session, "credit", seatId, who, now);
  return confirmUrl(dataId, token);
}

export interface ConfirmationView {
  kind: ConfirmKind;
  name: string;
  className: string;
  startsAt: string;
  timezone: string;
  /** The class's membership rule (never anything about the visitor), so the page can word the question correctly. */
  access: AccessMode;
  /** The class can also be paid online. */
  online: boolean;
}

type Found = { state: "ok"; row: ConfirmationRow; session: SessionRow } | { state: "expired" } | { state: "not_found" };

async function find(dataId: string, token: string, now: Date): Promise<Found> {
  const row = await queryOne<ConfirmationRow>(`SELECT ${COLS} FROM class_confirmations WHERE token_hash = $1 AND user_id = $2`, [sha(token), dataId]);
  if (!row) return { state: "not_found" };
  if (row.status !== "pending" || new Date(row.expires_at).getTime() <= now.getTime()) return { state: "expired" };
  const session = await getSession(dataId, row.session_id);
  return session && session.status === "scheduled" ? { state: "ok", row, session } : { state: "expired" };
}

/** What a link would do. Reading it changes nothing, so mail scanners that open links are harmless. */
export async function peekConfirmation(dataId: string, token: string, now = new Date()): Promise<{ state: "ok"; view: ConfirmationView } | { state: "expired" | "not_found" }> {
  const f = await find(dataId, token, now);
  if (f.state !== "ok") return f;
  const type = await getBookingType(dataId, f.session.booking_type_id);
  const { mode } = await loadAccessRule(dataId, f.session.booking_type_id);
  const online = mode !== "members_only" && Boolean(await classPayPlan(dataId, f.session.booking_type_id));
  return { state: "ok", view: { online, kind: f.row.kind, name: f.row.name, className: type?.name ?? "Class", startsAt: new Date(f.session.starts_at).toISOString(), timezone: type ? await calendarTimezone(dataId, type) : "UTC", access: mode } };
}

export type ConfirmOutcome = { kind: "seat"; booked: BookedSeat; marketing: boolean | null } | { kind: "credit"; seatId: string } | { kind: "member"; seatId: string };

/** Use a link: books the seat with one credit, or puts one credit on the seat. Each link works once. */
export async function confirmByToken(dataId: string, token: string, now = new Date()): Promise<ConfirmOutcome> {
  const f = await find(dataId, token, now);
  if (f.state === "not_found") throw new ClassError("not_found", "This link is not valid.", 404);
  if (f.state === "expired") throw new ClassError("expired", "This link has expired or was already used.", 410);
  const { row, session } = f;
  const claimed = await withRetry(() =>
    query<{ id: string }>(`UPDATE class_confirmations SET status = 'confirmed', confirmed_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending' AND expires_at > $3 RETURNING id`, [row.id, dataId, now.toISOString()])
  );
  if (!claimed[0]) throw new ClassError("expired", "This link has expired or was already used.", 410);
  try {
    if (row.kind === "seat") {
      try {
        const booked = await bookSeat(dataId, row.session_id, { name: row.name, email: row.email, phone: row.phone, source: "public", provenEmail: row.email });
        return { kind: "seat", booked, marketing: row.marketing };
      } catch (err) {
        // The address is proven: a place of theirs still waiting for payment gets its pay link here.
        const waiting = err instanceof ClassError && err.code === "already_booked" ? await queryOne<{ id: string }>(`SELECT id FROM class_bookings WHERE user_id = $1 AND session_id = $2 AND LOWER(email) = $3 AND status = 'booked' LIMIT 1`, [dataId, row.session_id, row.email]) : null;
        const payment = waiting ? await paymentLinkForSeat(dataId, waiting.id) : null;
        if (!waiting || !payment) throw err;
        const seat = await queryOne<SeatRow>(`SELECT id, user_id, session_id, contact_id, name, email, phone, status, pack_id FROM class_bookings WHERE user_id = $1 AND id = $2`, [dataId, waiting.id]);
        const cancelToken = newToken();
        await query(`UPDATE class_bookings SET cancel_token_hash = $3 WHERE user_id = $1 AND id = $2`, [dataId, waiting.id, sha(cancelToken)]);
        return { kind: "seat", booked: { seat: seat as SeatRow, cancelToken, packId: null, contactCreated: false, payment }, marketing: row.marketing };
      }
    }
    // The address is proven now. A member whose membership covers this class keeps their prepaid session.
    const rule = await loadAccessRule(dataId, session.booking_type_id);
    const cover = await findMembership(dataId, rule, { email: row.email });
    if (cover && seatTerms(rule, true).included) {
      const marked = await query<{ id: string }>(`UPDATE class_bookings SET subscription_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND pack_id IS NULL AND status = 'booked' RETURNING id`, [dataId, row.seat_id, cover.subscriptionId]);
      if (!marked[0]) throw new ClassError("closed", "This booking can no longer be changed.", 409);
      return { kind: "member", seatId: row.seat_id as string };
    }
    const packId = await consumeCreditForEmail(dataId, row.email, session.booking_type_id, now);
    if (!packId) throw new ClassError("payment_required", "There is no session credit left on your account.", 402);
    let applied = false;
    try {
      await withRetry(() =>
        transaction(async (client) => {
          const r = await client.query(`UPDATE class_bookings SET pack_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND pack_id IS NULL AND status = 'booked'`, [dataId, row.seat_id, packId]);
          applied = (r.rowCount ?? 0) > 0;
        })
      );
    } finally {
      if (!applied) await refundCredit(dataId, packId).catch((err) => logger.error("class credit could not be returned", { packId, err: err instanceof Error ? err.message : String(err) }));
    }
    if (!applied) throw new ClassError("closed", "This booking can no longer be changed.", 409);
    return { kind: "credit", seatId: row.seat_id as string };
  } catch (err) {
    // Not used up: no seat left or no credit yet. The link keeps working until it expires.
    await query(`UPDATE class_confirmations SET status = 'pending', confirmed_at = NULL WHERE id = $1 AND user_id = $2 AND status = 'confirmed'`, [row.id, dataId]).catch(() => undefined);
    throw err;
  }
}
