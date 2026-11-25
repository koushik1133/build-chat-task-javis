import { CalendarDays, CalendarPlus, Download, MapPin, Ticket, Video } from "lucide-react";
import { buildHolderView } from "@/lib/ticketing/public";
import { eventLocationText, formatEventWhen, TICKET_STATUS_LABEL } from "@/lib/ticketing/pure";
import { resolveTicketAccess } from "@/lib/ticketing/tickets";
import { TransferForm } from "./transfer-form";
import { PendingRefresh } from "./pending-refresh";

// Rendering mode: dynamic — token-scoped, never cached.
export const dynamic = "force-dynamic";

export default async function TicketPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const access = await resolveTicketAccess(token).catch(() => null);
  if (!access) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <Ticket className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden />
        <h1 className="mt-4 text-xl font-semibold">Ticket link not valid</h1>
        <p className="mt-2 text-sm text-muted-foreground">The link is mistyped, expired, or the ticket was transferred. Check your latest ticket email or contact the organiser.</p>
      </div>
    );
  }
  const view = buildHolderView(access);
  const e = view.event;
  const enc = encodeURIComponent(token);
  const pending = view.kind === "ticket_order" && view.tickets.length === 0;
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <h1 className="text-2xl font-semibold tracking-tight">{e.title}</h1>
      {e.status === "cancelled" && <p role="status" className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">This event was cancelled. Paid tickets are being refunded to your original payment method.</p>}
      <dl className="mt-3 space-y-1.5 text-sm">
        <div className="flex items-start gap-2"><dt className="sr-only">When</dt><CalendarDays className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>{formatEventWhen(e)}</dd></div>
        <div className="flex items-start gap-2"><dt className="sr-only">Where</dt>{e.location_kind === "online" ? <Video className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}<dd className="min-w-0 break-words">{eventLocationText(e)}{e.map_url && <> · <a className="underline underline-offset-2" href={e.map_url} target="_blank" rel="noopener noreferrer">Map</a></>}</dd></div>
      </dl>
      {e.online_url && (
        <p className="mt-3 text-sm">
          <a href={e.online_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><Video className="h-4 w-4" aria-hidden /> Join online</a>
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <a href={`/api/ticketing/t/${enc}/ics`} className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"><CalendarPlus className="h-4 w-4" aria-hidden /> Add to calendar</a>
        {view.tickets.length > 0 && <a href={`/api/ticketing/t/${enc}/pdf`} className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"><Download className="h-4 w-4" aria-hidden /> Download PDF</a>}
      </div>
      {pending ? (
        <div className="mt-8 rounded-lg border border-border bg-card p-6 text-center">
          <p className="font-medium">{view.order_status === "pending_payment" ? "Waiting for your payment…" : view.order_status === "cancelled" ? "This order was cancelled." : "Your tickets are being issued…"}</p>
          <p className="mt-1 text-sm text-muted-foreground">Tickets appear here (and in your inbox) as soon as payment is confirmed.</p>
          {view.order_status === "pending_payment" && <PendingRefresh />}
        </div>
      ) : (
        <ul className="mt-6 grid gap-4 sm:grid-cols-2">
          {view.tickets.map((t) => (
            <li key={t.id} className="flex flex-col items-center rounded-lg border border-border bg-card p-4 text-center">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t.ticket_type ?? "Ticket"} · seat {t.seat_no}</p>
              <p className="mt-1 font-semibold">{t.holder_name}</p>
              {t.qr_svg ? (
                // Server-generated SVG from our own encoder (no user markup); white background keeps it scannable in dark mode.
                <div className="mt-3 w-full max-w-[240px] rounded-md bg-white p-1 [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: t.qr_svg }} />
              ) : (
                <p className="mt-3 flex aspect-square w-full max-w-[240px] items-center justify-center rounded-md border border-dashed border-border text-sm font-semibold uppercase text-muted-foreground">{TICKET_STATUS_LABEL[t.status]}</p>
              )}
              <p className="mt-2 font-mono text-lg font-semibold tracking-wider">{t.code}</p>
              {t.status === "checked_in" && t.checked_in_at && <p className="text-xs text-muted-foreground">Checked in {new Date(t.checked_in_at).toLocaleString()}</p>}
              {t.transferable && <TransferForm token={token} ticketId={t.id} label={`${t.ticket_type ?? "ticket"} for ${t.holder_name}`} />}
            </li>
          ))}
        </ul>
      )}
      {e.refund_policy && <p className="mt-6 text-xs text-muted-foreground">Refund policy: {e.refund_policy}</p>}
      <p className="mt-2 text-xs text-muted-foreground">Keep this link private — anyone with it can use or transfer these tickets.</p>
    </div>
  );
}
