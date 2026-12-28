"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarDays, Plus, Ticket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { Tabs } from "@/components/ui/tabs";
import { useDebouncedValue } from "@/components/ui/hooks";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { EventDetail, EVENT_TONE } from "@/components/events/event-detail";
import { EventFormDialog } from "@/components/events/event-form";
import { cn } from "@/lib/utils";
import { EVENT_KIND_LABEL, EVENT_STATUS_LABEL, eventLocationText, formatEventWhen } from "@/lib/ticketing/pure.shared";
import type { EventDTO } from "@/lib/ticketing/pure";

type Notice = { tone: "success" | "error"; text: string };
type Row = EventDTO & { sold: number; checked_in: number };
type Filter = "upcoming" | "draft" | "past" | "all";

export default function EventsPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Events"><Loading label="Loading events…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const selected = search.get("event");
  const [notice, setNotice] = useState<Notice | null>(null);
  const open = (id: string | null) => router.replace(id ? `/events?event=${encodeURIComponent(id)}` : "/events");
  return (
    <PageContainer wide title="Events" description="Sell tickets to conferences, workshops, concerts, meetups and webinars: early-bird tiers, door check-in by QR, refunds and attendee messages." icon={<Ticket className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      {selected ? <EventDetail id={selected} onBack={() => open(null)} notify={setNotice} /> : <EventList onOpen={open} notify={setNotice} />}
    </PageContainer>
  );
}

function EventList({ onOpen, notify }: { onOpen: (id: string) => void; notify: (n: Notice) => void }) {
  const [filter, setFilter] = useState<Filter>("upcoming");
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 300);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams();
      if (filter === "draft") p.set("status", "draft");
      if (filter === "upcoming") p.set("upcoming", "1");
      if (dq.trim()) p.set("q", dq.trim());
      const r = await api<{ events: Row[] }>(`/api/ticketing/events?${p.toString()}`);
      const now = Date.now();
      setRows(filter === "past" ? r.events.filter((e) => new Date(e.ends_at).getTime() < now || e.status === "completed" || e.status === "cancelled") : r.events);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load events");
    }
  }, [filter, dq]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Tabs id="ev-filter" label="Filter events" value={filter} onChange={setFilter} className="w-fit max-w-full overflow-x-auto" tabs={[{ id: "upcoming", label: "Upcoming" }, { id: "draft", label: "Drafts" }, { id: "past", label: "Past" }, { id: "all", label: "All" }]} />
        <div className="flex flex-wrap items-end gap-2">
          <SearchField value={q} onChange={setQ} label="Search events" placeholder="Title" className="w-56" />
          <Button touch onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden /> New event</Button>
        </div>
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !rows ? (
        <Loading label="Loading events…" />
      ) : rows.length === 0 ? (
        <Empty
          icon={<CalendarDays className="h-5 w-5" aria-hidden />}
          title={dq.trim() ? "No events match" : filter === "upcoming" ? "No upcoming events" : filter === "draft" ? "No drafts" : filter === "past" ? "No past events" : "No events yet"}
          text={dq.trim() ? "Try a different title, or look under All." : filter === "draft" ? "Events you have not published yet are kept here." : filter === "past" ? "Events show here once they have ended or been cancelled." : "Create an event, add ticket types, then publish it to start selling."}
          action={filter === "past" || dq.trim() ? undefined : <Button data-creates touch onClick={() => setCreating(true)}>Create an event</Button>}
        />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((e) => {
            const pct = e.capacity ? Math.min(100, Math.round((e.sold / e.capacity) * 100)) : null;
            return (
              <li key={e.id}>
                <button type="button" onClick={() => onOpen(e.id)} className={cn("flex h-full w-full flex-col rounded-lg border border-border bg-card p-4 text-start transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", e.status === "cancelled" && "opacity-70")}>
                  <div className="flex w-full items-start justify-between gap-2">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{EVENT_KIND_LABEL[e.kind]}</p>
                    <Pill tone={EVENT_TONE[e.status]}>{EVENT_STATUS_LABEL[e.status]}</Pill>
                  </div>
                  <h3 className="mt-1 font-semibold">{e.title}</h3>
                  <p className="mt-1 text-sm">{formatEventWhen(e)}</p>
                  <p className="text-sm text-muted-foreground">{eventLocationText(e)}</p>
                  <p className="mt-3 text-sm tabular-nums">{e.sold} sold{e.capacity ? ` of ${e.capacity}` : ""}{e.checked_in > 0 ? ` · ${e.checked_in} checked in` : ""}</p>
                  {pct !== null && (
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-secondary" aria-hidden>
                      <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {creating && (
        <EventFormDialog
          event={null}
          onClose={() => setCreating(false)}
          onSaved={(ev) => {
            setCreating(false);
            notify({ tone: "success", text: "Draft created. Add ticket types, then publish." });
            onOpen(ev.id);
          }}
        />
      )}
    </div>
  );
}
