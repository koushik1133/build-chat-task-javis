"use client";

import Link from "next/link";
import type { ReputationSummary } from "@/lib/reputation/reviews";
import { fmtDate } from "@/lib/money/format";
import { RatingStars } from "./shared";

interface FeedbackRow { id: string; contact_name: string | null; message: string; ticket_id: string | null; created_at: string }

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

const monthName = (month: string) => new Date(`${month.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString(undefined, { month: "short" });

/** Rating trend by month, spread of ratings, sources and private feedback. */
export function OverviewTab({ summary, feedback }: { summary: ReputationSummary; feedback: FeedbackRow[] }) {
  const avg = (n: number | null) => (n === null ? "–" : n.toFixed(2));
  const max = Math.max(1, ...Object.values(summary.distribution));
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Average rating" value={avg(summary.average)} note={`${summary.total} reviews`} />
        <Stat label="Last 30 days" value={avg(summary.last_30_days.average)} note={`${summary.last_30_days.count} reviews`} />
        <Stat label="Waiting for a reply" value={String(summary.unreplied)} />
        <Stat label="Low ratings open" value={String(summary.low_open)} />
      </div>

      <section className="rounded-xl border border-border bg-card p-4" aria-labelledby="trend-h">
        <h2 id="trend-h" className="text-sm font-semibold">Average by month</h2>
        <ol className="mt-4 flex h-40 items-end gap-1 sm:gap-2">
          {summary.trend.map((b) => (
            <li key={b.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${b.month}: ${avg(b.average)} from ${b.count}`}>
              <span className="text-[10px] tabular-nums text-muted-foreground">{b.average === null ? "" : b.average.toFixed(1)}</span>
              <span className="w-full rounded-t bg-primary/70" style={{ height: `${b.average === null ? 2 : Math.max(4, ((b.average - 1) / 4) * 100)}%`, opacity: b.average === null ? 0.2 : 1 }} aria-hidden />
              <span className="text-[10px] text-muted-foreground">{monthName(b.month)}</span>
              <span className="sr-only">{b.month}: average {avg(b.average)}, {b.count} reviews</span>
            </li>
          ))}
        </ol>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-4" aria-labelledby="spread-h">
          <h2 id="spread-h" className="text-sm font-semibold">Ratings</h2>
          <ul className="mt-3 space-y-2">
            {(["5", "4", "3", "2", "1"] as const).map((k) => (
              <li key={k} className="flex items-center gap-3 text-sm">
                <RatingStars rating={Number(k)} />
                <span className="h-2 flex-1 overflow-hidden rounded bg-secondary" aria-hidden><span className="block h-full bg-primary" style={{ width: `${(summary.distribution[k] / max) * 100}%` }} /></span>
                <span className="w-8 text-end tabular-nums">{summary.distribution[k]}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-xl border border-border bg-card p-4" aria-labelledby="src-h">
          <h2 id="src-h" className="text-sm font-semibold">By source</h2>
          {summary.by_source.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No reviews yet.</p> : (
            <ul className="mt-3 divide-y divide-border text-sm">
              {summary.by_source.map((s) => <li key={s.source_id} className="flex justify-between gap-3 py-2"><span className="truncate">{s.name}</span><span className="tabular-nums">{avg(s.average)} · {s.count}</span></li>)}
            </ul>
          )}
        </section>
      </div>

      <section className="rounded-xl border border-border bg-card p-4" aria-labelledby="fb-h">
        <h2 id="fb-h" className="text-sm font-semibold">Private feedback</h2>
        {feedback.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Messages customers send you privately from a review request appear here.</p> : (
          <ul className="mt-3 divide-y divide-border text-sm">
            {feedback.map((f) => (
              <li key={f.id} className="py-3">
                <p className="text-muted-foreground"><bdi>{f.contact_name ?? "A customer"}</bdi> · {fmtDate(f.created_at)} {f.ticket_id && <Link className="underline underline-offset-2" href={`/helpdesk?ticket=${f.ticket_id}`}>Ticket</Link>}</p>
                <p dir="auto" className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">{f.message}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
