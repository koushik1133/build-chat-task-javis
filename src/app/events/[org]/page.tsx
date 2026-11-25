import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, MapPin, Video } from "lucide-react";
import { eventPlace } from "@/components/events/event-text";
import { getLayoutI18n } from "@/lib/i18n/document";
import { formatEventWhen } from "@/lib/ticketing/pure";
import { listPublicEvents, resolveOrgBySlug } from "@/lib/ticketing/store";

// Rendering mode: dynamic — live list of an org's upcoming public events.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org } = await params;
  const o = await resolveOrgBySlug(org).catch(() => null);
  const { t } = await getLayoutI18n(o?.dataId);
  return { title: o ? t("public.events.metaTitle", { org: o.name }) : t("public.events.title") };
}

/* eslint-disable @next/next/no-img-element -- cover images are org-supplied URLs; next/image needs an allow-list */
export default async function OrgEventsPage({ params }: Props) {
  const { org } = await params;
  const o = await resolveOrgBySlug(org).catch(() => null);
  if (!o) notFound();
  const [events, { t, tag }] = await Promise.all([listPublicEvents(o.dataId), getLayoutI18n(o.dataId)]);
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t("public.events.heading")}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{o.name}</p>
      {events.length === 0 ? (
        <div className="mt-10 rounded-lg border border-dashed border-border p-10 text-center">
          <CalendarDays className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden />
          <p className="mt-3 font-medium">{t("public.events.empty")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("public.events.checkBack")}</p>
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
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t(`public.events.kind.${e.kind}`)}</p>
                  <h2 className="mt-1 font-semibold group-hover:underline">{e.title}</h2>
                  {e.summary && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{e.summary}</p>}
                  <p className="mt-3 inline-flex items-start gap-1.5 text-sm"><CalendarDays className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {formatEventWhen(e, tag)}</p>
                  <p className="mt-1 inline-flex items-start gap-1.5 text-sm text-muted-foreground">
                    {e.location_kind === "online" ? <Video className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />} {eventPlace(t, e)}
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
