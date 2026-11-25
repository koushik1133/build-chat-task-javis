import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { CalendarDays, Mail, MapPin, Phone, Video } from "lucide-react";
import { renderMarkdown } from "@/lib/privacy/markdown";
import { buildPublicEvent } from "@/lib/ticketing/public";
import { EVENT_KIND_LABEL, eventLocationText, formatEventWhen } from "@/lib/ticketing/pure";
import { getEventBySlug, resolveOrgBySlug } from "@/lib/ticketing/store";
import { TicketSelector } from "./ticket-selector";

// Rendering mode: dynamic — live availability; the selector polls for updates.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string; slug: string }> };

const load = cache(async (org: string, slug: string) => {
  const o = await resolveOrgBySlug(org).catch(() => null);
  if (!o) return null;
  const e = await getEventBySlug(o.dataId, slug);
  if (!e || e.status === "draft") return null;
  return { org: o, event: await buildPublicEvent(o.dataId, e) };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org, slug } = await params;
  const r = await load(org, slug);
  if (!r) return { title: "Event not found" };
  return {
    title: `${r.event.title} · ${r.org.name}`,
    description: r.event.summary ?? undefined,
    robots: r.event.status === "published" ? undefined : { index: false, follow: false },
    openGraph: { title: r.event.title, description: r.event.summary ?? undefined, images: r.event.cover_url ? [{ url: r.event.cover_url }] : undefined },
  };
}

function fmtTime(iso: string | null | undefined, tz: string): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

/* eslint-disable @next/next/no-img-element -- cover images are org-supplied URLs; next/image needs an allow-list */
export default async function EventPage({ params }: Props) {
  const { org, slug } = await params;
  const r = await load(org, slug);
  if (!r) notFound();
  const e = r.event;
  const cancelled = e.status === "cancelled";
  const ended = e.status === "completed" || new Date(e.ends_at).getTime() < Date.now();
  return (
    <article className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
      {e.cover_url && <img src={e.cover_url} alt="" className="mb-6 aspect-[3/1] w-full rounded-lg object-cover" />}
      <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{EVENT_KIND_LABEL[e.kind]}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">{e.title}</h1>
          {e.summary && <p className="mt-2 text-muted-foreground">{e.summary}</p>}
          {cancelled && <p role="status" className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">This event has been cancelled. Ticket holders have been refunded.</p>}
          <dl className="mt-5 space-y-2 text-sm">
            <div className="flex items-start gap-2"><dt className="sr-only">When</dt><CalendarDays className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>{formatEventWhen(e)}</dd></div>
            <div className="flex items-start gap-2">
              <dt className="sr-only">Where</dt>
              {e.location_kind === "online" ? <Video className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
              <dd className="min-w-0 break-words">
                {eventLocationText(e)}
                {e.map_url && <> · <a href={e.map_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Map</a></>}
                {e.location_kind !== "venue" && <span className="block text-xs text-muted-foreground">The join link is on your ticket.</span>}
              </dd>
            </div>
          </dl>
          {e.description_md && <div className="prose prose-sm mt-6 max-w-prose dark:prose-invert" dangerouslySetInnerHTML={{ __html: renderMarkdown(e.description_md) }} />}
          {e.agenda.length > 0 && (
            <section className="mt-8" aria-labelledby="agenda-h">
              <h2 id="agenda-h" className="text-lg font-semibold">Agenda</h2>
              <ol className="mt-3 divide-y divide-border rounded-lg border border-border">
                {e.agenda.map((a, i) => (
                  <li key={a.id ?? i} className="flex flex-col gap-1 p-3 sm:flex-row sm:gap-4">
                    <p className="w-32 shrink-0 text-sm tabular-nums text-muted-foreground">{a.starts_at ? `${fmtTime(a.starts_at, e.timezone)}${a.ends_at ? ` – ${fmtTime(a.ends_at, e.timezone)}` : ""}` : ""}</p>
                    <div className="min-w-0">
                      <p className="font-medium">{a.title}</p>
                      {a.speaker && <p className="text-sm text-muted-foreground">{a.speaker}</p>}
                      {a.description && <p className="mt-1 text-sm">{a.description}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {(e.organiser_name || e.organiser_email || e.organiser_phone) && (
            <section className="mt-8 text-sm" aria-labelledby="org-h">
              <h2 id="org-h" className="text-lg font-semibold">Organiser</h2>
              {e.organiser_name && <p className="mt-2 font-medium">{e.organiser_name}</p>}
              {e.organiser_email && <p className="mt-1 inline-flex items-center gap-1.5"><Mail className="h-4 w-4" aria-hidden /><a className="underline underline-offset-2" href={`mailto:${e.organiser_email}`}>{e.organiser_email}</a></p>}
              {e.organiser_phone && <p className="mt-1 flex items-center gap-1.5"><Phone className="h-4 w-4" aria-hidden /><a className="underline underline-offset-2" href={`tel:${e.organiser_phone}`}>{e.organiser_phone}</a></p>}
            </section>
          )}
          {e.refund_policy && (
            <section className="mt-6 text-sm" aria-labelledby="refund-h">
              <h2 id="refund-h" className="font-semibold">Refund policy</h2>
              <p className="mt-1 whitespace-pre-line text-muted-foreground">{e.refund_policy}</p>
            </section>
          )}
        </div>
        <aside className="lg:sticky lg:top-6 lg:self-start" aria-label="Tickets">
          {cancelled || ended ? (
            <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">{cancelled ? "Ticket sales are closed." : "This event has ended."}</div>
          ) : (
            <TicketSelector org={r.org.slug} slug={e.slug} initial={e} />
          )}
        </aside>
      </div>
    </article>
  );
}
