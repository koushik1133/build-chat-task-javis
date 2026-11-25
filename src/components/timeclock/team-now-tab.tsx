"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { fmtDateTime, jsonFetch } from "@/components/workforce/shared";
import type { OnClock } from "@/lib/timeclock/clock";

const SOURCE: Record<string, string> = { kiosk: "Kiosk", crew: "Crew link", self: "Own login", manual: "Added by a manager", fix: "Approved fix", shift: "Shift" };

function LocationPill({ p }: { p: OnClock }) {
  if (!p.location) return <span className="text-muted-foreground">Not checked</span>;
  if (p.location.result === "kiosk") return <span>{p.location.site}</span>;
  if (p.location.result === "inside") return <Pill tone="success">{p.location.site ?? "At a site"}</Pill>;
  if (p.location.result === "outside") return <Pill tone="warning">{p.location.distance_m !== null ? `About ${p.location.distance_m} m away` : "Not at a site"}</Pill>;
  return <Pill tone="neutral">Not shared</Pill>;
}

export function TeamNowTab({ timezone }: { timezone: string }) {
  const [people, setPeople] = useState<OnClock[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setPeople((await jsonFetch<{ people: OnClock[] }>("/api/time-clock/on-clock", { fallback: "Could not load who is in" })).people);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load who is in");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!people) return <SkeletonList count={4} itemClassName="h-12" label="Loading who is in…" />;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{people.length === 1 ? "1 person is clocked in" : `${people.length} people are clocked in`}</p>
        <Button variant="outline" size="sm" touch onClick={() => void load()}><RefreshCw className="h-4 w-4" aria-hidden /> Refresh</Button>
      </div>
      {people.length === 0 ? (
        <Empty icon={<Users className="h-6 w-6" aria-hidden />} title="Nobody is clocked in" text="People clock in on a kiosk, on their crew link or on this page." />
      ) : (
        <TableScroller label="People on the clock">
          <table className="w-full min-w-[36rem] text-sm">
            <thead className={THEAD}><tr><th scope="col" className={TH}>Who</th><th scope="col" className={TH}>Since</th><th scope="col" className={TH}>Status</th><th scope="col" className={TH}>Location</th><th scope="col" className={TH}>How</th></tr></thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.attendance_id} className="border-t border-border">
                  <td className="px-3 py-2 font-medium">{p.name}</td>
                  <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(p.clock_in, timezone)}</td>
                  <td className="px-3 py-2">{p.overdue ? <Pill tone="danger">Missed clock out?</Pill> : p.on_break ? <Pill tone="warning">On a break</Pill> : <Pill tone="success">Working</Pill>}</td>
                  <td className="px-3 py-2"><LocationPill p={p} /></td>
                  <td className="px-3 py-2 text-muted-foreground">{SOURCE[p.source] ?? p.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
    </div>
  );
}
