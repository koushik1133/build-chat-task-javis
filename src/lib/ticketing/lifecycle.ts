import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { emailText } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { ticketMail, ticketMoney, ticketWhen } from "./messages";
import { dailySeries, type EventDTO } from "./pure";
import { releaseHold } from "./holds";
import { getEvent, listTicketTypes, TicketingError } from "./store";

/** Event lifecycle (publish / cancel → refund everything / complete) and the sales summary. */

export async function publishEvent(dataId: string, id: string, actorId: string | null = null): Promise<EventDTO> {
  const e = await getEvent(dataId, id);
  if (!e) throw new TicketingError("not_found", "Event not found", 404);
  if (e.status === "published") return e;
  if (e.status !== "draft") throw new TicketingError("not_draft", `A ${e.status} event cannot be published`, 409);
  if (new Date(e.ends_at).getTime() <= Date.now()) throw new TicketingError("event_over", "The event has already ended", 409);
  const types = await listTicketTypes(dataId, id);
  if (!types.some((t) => t.active)) throw new TicketingError("no_ticket_types", "Add at least one ticket type before publishing", 409);
  if ((e.location_kind === "online" || e.location_kind === "hybrid") && !e.online_url) throw new TicketingError("online_url_required", "Online events need a join link (it is shown to ticket holders only)", 400);
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE ticketed_events SET status = 'published', published_at = COALESCE(published_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft' RETURNING id`, [id, dataId]));
  const fresh = (await getEvent(dataId, id)) as EventDTO;
  if (rows.length > 0) void emitEvent(dataId, { type: "event.published", entity: "ticketed_event", entityId: id, data: { slug: fresh.slug, title: fresh.title, starts_at: fresh.starts_at, actor: actorId } });
  return fresh;
}

/** Back to draft (sales stop) — only while nothing has been sold or held. */
export async function unpublishEvent(dataId: string, id: string): Promise<EventDTO> {
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE ticketed_events SET status = 'draft', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'published' AND seats_taken = 0 RETURNING id`, [id, dataId]));
  if (rows.length === 0) throw new TicketingError("has_sales", "Events with sales cannot go back to draft; cancel instead", 409);
  return (await getEvent(dataId, id)) as EventDTO;
}

export interface CancelEventResult {
  event: EventDTO;
  orders: number;
  refunded_minor: number;
  tickets: number;
  failures: Array<{ order_id: string; error: string }>;
}

/**
 * Cancel an event and unwind every sale through the existing order paths:
 * pending orders are cancelled (invoice voided), paid orders refunded in full
 * via cancelOrder → refundOrder → provider refund; free orders are closed.
 * Safe to re-run: it picks up whatever is left (failed refunds are reported).
 */
export async function cancelEvent(dataId: string, id: string, opts: { reason?: string | null; notify?: boolean; actorId?: string | null } = {}): Promise<CancelEventResult> {
  const e = await getEvent(dataId, id);
  if (!e) throw new TicketingError("not_found", "Event not found", 404);
  if (e.status === "completed") throw new TicketingError("completed", "A completed event cannot be cancelled", 409);
  const moved = await withRetry(() =>
    query<{ id: string }>(`UPDATE ticketed_events SET status = 'cancelled', cancelled_at = NOW(), cancel_reason = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('draft', 'published') RETURNING id`, [id, dataId, opts.reason ?? null])
  );

  // Unpaid carts first: seats go back (the event is closed, but the counters stay truthful).
  const holds = await query<{ id: string }>(`SELECT id FROM ticket_holds WHERE user_id = $1 AND event_id = $2 AND status = 'active'`, [dataId, id]);
  for (const h of holds) await releaseHold(dataId, h.id, "released", ["active"]).catch(() => undefined);

  const { cancelOrder, getOrder } = await import("@/lib/storefront/orders");
  const orderIds = (await query<{ order_id: string }>(`SELECT DISTINCT order_id FROM ticket_order_lines WHERE user_id = $1 AND event_id = $2`, [dataId, id])).map((r) => r.order_id);
  let refunded = 0;
  let orders = 0;
  const failures: CancelEventResult["failures"] = [];
  for (const orderId of orderIds) {
    try {
      const o = await getOrder(dataId, orderId);
      if (!o) continue;
      const gross = Number((await queryOne<{ g: string | null }>(`SELECT SUM(qty * unit_minor) AS g FROM ticket_order_lines WHERE user_id = $1 AND order_id = $2`, [dataId, orderId]))?.g ?? 0);
      if (o.status === "pending_payment") {
        await cancelOrder(dataId, orderId, { reason: opts.reason ?? "Event cancelled", actorId: opts.actorId ?? null });
        const h = await queryOne<{ id: string }>(`SELECT id FROM ticket_holds WHERE user_id = $1 AND order_id = $2 AND status = 'ordered'`, [dataId, orderId]);
        if (h) await releaseHold(dataId, h.id, "released", ["ordered"]);
        orders++;
      } else if ((o.status === "paid" || o.status === "fulfilled") && !o.invoice_id) {
        await query(`UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = $3`, [orderId, dataId, o.status]);
        orders++;
      } else if (o.status === "paid" || o.status === "fulfilled") {
        const r = await cancelOrder(dataId, orderId, { reason: opts.reason ?? "Event cancelled", actorId: opts.actorId ?? null });
        refunded += r.refunded_minor;
        orders++;
      }
      // Seats of this order: refunded when money came back, void otherwise; refund share spread pro rata.
      const after = await getOrder(dataId, orderId);
      const paidBack = Boolean(after?.invoice_id) && (after?.status === "refunded" || o.status === "paid" || o.status === "fulfilled");
      const ratio = gross > 0 && after ? after.total_minor / gross : 0;
      await query(
        `UPDATE event_tickets SET status = $3, refunded_minor = CASE WHEN $3 = 'refunded' THEN GREATEST(refunded_minor, ROUND(price_minor * $4::numeric)) ELSE refunded_minor END, updated_at = NOW()
          WHERE user_id = $1 AND order_id = $2 AND status IN ('valid', 'checked_in')`,
        [dataId, orderId, paidBack ? "refunded" : "void", ratio]
      );
    } catch (err) {
      failures.push({ order_id: orderId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const tickets = await query<{ holder_email: string; holder_name: string }>(`SELECT DISTINCT holder_email, holder_name FROM event_tickets WHERE user_id = $1 AND event_id = $2 AND status IN ('refunded', 'void')`, [dataId, id]);
  const fresh = (await getEvent(dataId, id)) as EventDTO;
  if (moved.length > 0) {
    void emitEvent(dataId, { type: "event.cancelled", entity: "ticketed_event", entityId: id, data: { slug: e.slug, title: e.title, reason: opts.reason ?? null, orders, refunded_minor: refunded, tickets: tickets.length, actor: opts.actorId ?? null } });
    if (opts.notify !== false) {
      const seen = new Set<string>();
      for (const t of tickets) {
        if (seen.has(t.holder_email)) continue;
        seen.add(t.holder_email);
        const i18n = await getRecipientI18n(dataId, { email: t.holder_email });
        const mail = ticketMail(i18n, "ticketCancelled", {
          name: t.holder_name,
          event: e.title,
          when: ticketWhen(i18n, e),
          reasonLine: opts.reason ? emailText("email.ticketCancelled.reasonLine", i18n.locale, { reason: opts.reason }) : "",
          totalLine: refunded > 0 ? emailText("email.ticketCancelled.totalLine", i18n.locale, { amount: ticketMoney(i18n, refunded, e.currency) }) : "",
          from: e.organiser_name ?? "",
        });
        await enqueueNotification(dataId, {
          channel: "email",
          recipient: t.holder_email,
          subject: mail.subject,
          body: mail.body,
          data: { kind: "event_cancelled", category: "orders", event_id: id },
        }).catch((err) => console.error("[ticketing] cancel email failed:", err));
      }
    }
  }
  return { event: fresh, orders, refunded_minor: refunded, tickets: tickets.length, failures };
}

export async function completeEvent(dataId: string, id: string): Promise<boolean> {
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE ticketed_events SET status = 'completed', completed_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'published' RETURNING id`, [id, dataId]));
  return rows.length > 0;
}

/* ── sales summary ──────────────────────────────────────────────────────── */

export interface SalesSummary {
  event_id: string;
  currency: string;
  sold: number;
  checked_in: number;
  refunded: number;
  capacity: number | null;
  remaining: number | null;
  held: number;
  pending_orders: number;
  revenue_minor: number;
  refunded_minor: number;
  by_type: Array<{ id: string; name: string; sold: number; remaining: number | null; quantity: number | null; revenue_minor: number; active: boolean }>;
  series: Array<{ day: string; n: number }>;
}

export async function salesSummary(dataId: string, eventId: string, days = 30): Promise<SalesSummary> {
  const e = await getEvent(dataId, eventId);
  if (!e) throw new TicketingError("not_found", "Event not found", 404);
  const orderScope = `SELECT DISTINCT order_id FROM ticket_order_lines WHERE user_id = $1 AND event_id = $2`;
  const [types, counts, money, held, pending, seriesRows, byTypeRevenue] = await Promise.all([
    listTicketTypes(dataId, eventId),
    query<{ status: string; n: string }>(`SELECT status, COUNT(*) AS n FROM event_tickets WHERE user_id = $1 AND event_id = $2 GROUP BY status`, [dataId, eventId]),
    queryOne<{ net: string | null; refunded: string | null }>(
      `SELECT SUM(ip.amount_minor - COALESCE(ip.refunded_minor, 0)) AS net, SUM(COALESCE(ip.refunded_minor, 0)) AS refunded
         FROM invoice_payments ip JOIN orders o ON o.invoice_id = ip.invoice_id
        WHERE o.user_id = $1 AND ip.status = 'succeeded' AND o.id IN (${orderScope})`,
      [dataId, eventId]
    ),
    queryOne<{ n: string | null }>(`SELECT SUM(seats) AS n FROM ticket_holds WHERE user_id = $1 AND event_id = $2 AND status IN ('active', 'ordered')`, [dataId, eventId]),
    queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM orders WHERE user_id = $1 AND status = 'pending_payment' AND id IN (${orderScope})`, [dataId, eventId]),
    query<{ day: string; n: string }>(
      `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*) AS n FROM event_tickets
        WHERE user_id = $1 AND event_id = $2 AND transfer_count = 0 AND created_at >= NOW() - ($3 || ' days')::interval GROUP BY 1`,
      [dataId, eventId, String(days)]
    ),
    query<{ ticket_type_id: string; revenue: string | null }>(`SELECT ticket_type_id, SUM(price_minor - refunded_minor) AS revenue FROM event_tickets WHERE user_id = $1 AND event_id = $2 AND status IN ('valid', 'checked_in') GROUP BY ticket_type_id`, [dataId, eventId]),
  ]);
  const c = (s: string) => Number(counts.find((x) => x.status === s)?.n ?? 0);
  const rev = new Map(byTypeRevenue.map((r) => [r.ticket_type_id, Number(r.revenue ?? 0)]));
  return {
    event_id: eventId,
    currency: e.currency,
    sold: c("valid") + c("checked_in"),
    checked_in: c("checked_in"),
    refunded: c("refunded") + c("void"),
    capacity: e.capacity,
    remaining: e.capacity === null ? (types.every((t) => t.remaining !== null) ? types.filter((t) => t.active).reduce((s, t) => s + Math.max(0, t.remaining ?? 0), 0) : null) : Math.max(0, e.capacity - e.seats_taken),
    held: Number(held?.n ?? 0),
    pending_orders: Number(pending?.n ?? 0),
    revenue_minor: Number(money?.net ?? 0),
    refunded_minor: Number(money?.refunded ?? 0),
    by_type: types.map((t) => ({ id: t.id, name: t.name, sold: t.sold, remaining: t.remaining, quantity: t.quantity, revenue_minor: rev.get(t.id) ?? 0, active: t.active })),
    series: dailySeries(seriesRows.map((r) => ({ day: r.day, n: Number(r.n) })), days),
  };
}

/** Sold / checked-in counts for a page of events (events list). */
export async function eventListStats(dataId: string, eventIds: string[]): Promise<Map<string, { sold: number; checked_in: number }>> {
  const out = new Map<string, { sold: number; checked_in: number }>();
  if (eventIds.length === 0) return out;
  const rows = await query<{ event_id: string; status: string; n: string }>(`SELECT event_id, status, COUNT(*) AS n FROM event_tickets WHERE user_id = $1 AND event_id = ANY($2) AND status IN ('valid', 'checked_in') GROUP BY event_id, status`, [dataId, eventIds]);
  for (const r of rows) {
    const cur = out.get(r.event_id) ?? { sold: 0, checked_in: 0 };
    cur.sold += Number(r.n);
    if (r.status === "checked_in") cur.checked_in += Number(r.n);
    out.set(r.event_id, cur);
  }
  return out;
}

/* ── attendee communications ────────────────────────────────────────────── */

/**
 * Operational update to ticket holders (venue change, timings): transactional,
 * about the purchase itself, so it goes to every live holder once per address.
 * Promotional mail goes through Marketing instead (see `createAttendeeAudience`).
 */
export async function messageAttendees(dataId: string, eventId: string, input: { subject: string; body: string; include_checked_in?: boolean }): Promise<{ sent: number }> {
  const e = await getEvent(dataId, eventId);
  if (!e) throw new TicketingError("not_found", "Event not found", 404);
  const statuses = input.include_checked_in === false ? ["valid"] : ["valid", "checked_in"];
  const holders = await query<{ holder_email: string; holder_name: string }>(`SELECT DISTINCT holder_email, holder_name FROM event_tickets WHERE user_id = $1 AND event_id = $2 AND status = ANY($3) LIMIT 5000`, [dataId, eventId, statuses]);
  const seen = new Set<string>();
  let sent = 0;
  for (const h of holders) {
    if (seen.has(h.holder_email)) continue;
    seen.add(h.holder_email);
    const i18n = await getRecipientI18n(dataId, { email: h.holder_email });
    const id = await enqueueNotification(dataId, {
      channel: "email",
      recipient: h.holder_email,
      subject: `${e.title}: ${input.subject}`,
      body: emailText("email.ticketUpdate.wrap", i18n.locale, { name: h.holder_name, message: input.body, from: e.organiser_name ?? e.title, event: e.title }),
      data: { kind: "event_update", category: "orders", event_id: eventId },
    }).catch(() => "skipped:");
    if (!id.startsWith("skipped:")) sent++;
  }
  return { sent };
}

/**
 * Marketing audience of this event's attendees: contacts tagged for the event
 * that hold a current marketing-email consent grant. Campaigns sent to it
 * still pass the marketing send gate (opt-outs, tombstones).
 */
export async function createAttendeeAudience(dataId: string, eventId: string): Promise<{ id: string; name: string; size: number | null }> {
  const e = await getEvent(dataId, eventId);
  if (!e) throw new TicketingError("not_found", "Event not found", 404);
  const { createAudience, refreshAudienceSize } = await import("@/lib/marketing/audiences");
  const { attendeeTag } = await import("./pure");
  const a = await createAudience(dataId, { name: `Attendees: ${e.title}`.slice(0, 120), definition: { tags: [attendeeTag(e.slug)], consent_purpose: "marketing_email", has_email: true }, is_dynamic: true });
  const size = await refreshAudienceSize(dataId, a.id).catch(() => null);
  return { id: a.id, name: a.name, size };
}
