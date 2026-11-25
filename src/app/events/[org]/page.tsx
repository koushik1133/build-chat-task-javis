import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, MapPin, Video } from "lucide-react";
import { EVENT_KIND_LABEL, eventLocationText, formatEventWhen } from "@/lib/ticketing/pure";
import { listPublicEvents, resolveOrgBySlug } from "@/lib/ticketing/store";

// Rendering mode: dynamic — live list of an org's upcoming public events.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org } = await params;
  const o = await resolveOrgBySlug(org).catch(() => null);
  return { title: o ? `Events · ${o.name}` : "Events" };
}

/* eslint-disable @next/next/no-img-element -- cover images are org-supplied URLs; next/image needs an allow-list */
export default async function OrgEventsPage({ params }: Props) {
  const { org } = await params;
  const o = await resolveOrgBySlug(org).catch(() => null);
  if (!o) notFound();
  const events = await listPublicEvents(o.dataId);
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">Upcoming events</h1>
      <p className="mt-1 text-sm text-muted-foreground">{o.name}</p>
      {events.length === 0 ? (
        <div className="mt-10 rounded-lg border border-dashed border-border p-10 text-center">
          <CalendarDays className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden />
          <p className="mt-3 font-medium">No upcoming events</p>
          <p className="mt-1 text-sm text-muted-foreground">Check back soon.</p>
        </div>
      ) : (
        <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {events.map((e) => (
            <li key={e.id}>
              <Link href={`/events/${encodeURIComponent(o.slug)}/${encodeURIComponent(e.slug)}`} className="group flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {e.cover_url ? (
                  <img src={e.cover_url} alt="" className="aspect-[2/1] w-full object-cover" loading="lazy" />
                ) : (
                  <div aria-hidden className="aspect-[2/1] w-full" style={{ background: "linear-gradient(135deg, var(--brand-primary), var(--brand-accent, var(--brand-primary)))" }} />
                )}
                <div className="flex flex-1 flex-col p-4">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{EVENT_KIND_LABEL[e.kind]}</p>
                  <h2 className="mt-1 font-semibold group-hover:underline">{e.title}</h2>
                  {e.summary && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{e.summary}</p>}
                  <p className="mt-3 inline-flex items-start gap-1.5 text-sm"><CalendarDays className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {formatEventWhen(e)}</p>
                  <p className="mt-1 inline-flex items-start gap-1.5 text-sm text-muted-foreground">
                    {e.location_kind === "online" ? <Video className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />} {eventLocationText(e)}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
