"use client";

import { useMemo } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT, useTn } from "@/components/i18n/provider";
import { firstDayOfWeek, weekdayNames } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` key (calendar-timezone day, as the API groups slots) for a day of `month` (0-based). */
export const dayKey = (year: number, month: number, day: number) => `${year}-${pad(month + 1)}-${pad(day)}`;

/** Calendar-date label for a `YYYY-MM-DD` key — pinned to UTC so the key's date never shifts. */
export function formatDayKey(key: string, tag: string, opts: Intl.DateTimeFormatOptions): string {
  const [y, m, d] = key.split("-").map(Number);
  try {
    return new Intl.DateTimeFormat(tag, { ...opts, timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return key;
  }
}

/**
 * Month grid for the public booking page. Weeks start on the locale's first
 * day; only days with openings are selectable.
 */
export function BookingCalendar({
  tag,
  year,
  month,
  openings,
  selected,
  loading,
  canPrev,
  canNext,
  onPrev,
  onNext,
  onSelect,
}: {
  /** Intl tag of the page locale. */
  tag: string;
  year: number;
  /** 0-based month. */
  month: number;
  /** Open slot count per `YYYY-MM-DD` key. */
  openings: Record<string, number>;
  selected: string | null;
  loading: boolean;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onSelect: (key: string) => void;
}) {
  const t = useT();
  const tn = useTn();

  const { monthLabel, shortDays, longDays, leading, cells } = useMemo(() => {
    const first = firstDayOfWeek(tag);
    const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const num = new Intl.NumberFormat(tag);
    let label: string;
    try {
      label = new Intl.DateTimeFormat(tag, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month, 1)));
    } catch {
      label = `${year}-${pad(month + 1)}`;
    }
    return {
      monthLabel: label,
      shortDays: weekdayNames(tag, "short"),
      longDays: weekdayNames(tag, "long"),
      leading: (firstWeekday - first + 7) % 7,
      cells: Array.from({ length: daysInMonth }, (_, i) => {
        const key = dayKey(year, month, i + 1);
        return { key, label: num.format(i + 1), full: formatDayKey(key, tag, { dateStyle: "full" }) };
      }),
    };
  }, [tag, year, month]);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="min-w-0 text-sm font-semibold" aria-live="polite">
          {monthLabel}
        </span>
        <div className="flex gap-1">
          <Button variant="ghost" size="icon" className="h-11 w-11" onClick={onPrev} disabled={!canPrev} aria-label={t("public.booking.prevMonth")}>
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
          </Button>
          <Button variant="ghost" size="icon" className="h-11 w-11" onClick={onNext} disabled={!canNext} aria-label={t("public.booking.nextMonth")}>
            <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-muted-foreground" aria-hidden>
        {shortDays.map((d, i) => (
          <abbr key={`${i}-${d}`} title={longDays[i]} className="py-1 no-underline">
            {d}
          </abbr>
        ))}
      </div>

      <div role="group" aria-label={t("public.booking.calendarLabel")} aria-busy={loading} className="relative mt-1 grid grid-cols-7 gap-1">
        {Array.from({ length: leading }, (_, i) => (
          <span key={`blank-${i}`} aria-hidden />
        ))}
        {cells.map((c) => {
          const count = openings[c.key] ?? 0;
          const open = !loading && count > 0;
          const isSelected = selected === c.key;
          return (
            <button
              type="button"
              key={c.key}
              disabled={!open}
              onClick={() => onSelect(c.key)}
              aria-pressed={isSelected}
              aria-label={
                count > 0
                  ? tn("public.booking.dayOpenings", count, { date: c.full })
                  : t("public.booking.dayUnavailable", { date: c.full })
              }
              className={cn(
                "flex aspect-square min-h-10 flex-col items-center justify-center rounded-lg border text-sm tabular-nums transition-colors",
                isSelected
                  ? "border-primary bg-primary text-primary-foreground"
                  : open
                    ? "border-border font-medium hover:bg-secondary/60"
                    : "cursor-default border-transparent text-muted-foreground/50"
              )}
            >
              {c.label}
              {open && !isSelected && <span className="mt-0.5 h-1 w-1 rounded-full bg-primary" aria-hidden />}
            </button>
          );
        })}
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-card/60">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
            <span className="sr-only">{t("common.loading")}</span>
          </div>
        )}
      </div>
    </div>
  );
}
