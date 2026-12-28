"use client";

import { PAYMENT_ERROR_KEYS } from "@/lib/payments/reason-keys";
import { Fragment, useCallback, useMemo } from "react";
import type { LucideIcon } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import type { MessageKey } from "@/lib/i18n";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** "past_due" → "Past due" — last-resort label for a value the catalog does not know. */
export const humanize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : s);

/**
 * Locale-bound formatters for the portal tabs. Dates use the org timezone from
 * the provider unless one is passed; bare `YYYY-MM-DD` dates are calendar days
 * and are formatted in UTC so they never shift by a day.
 */
export function usePortalFormat() {
  const fmt = useFormat();
  return useMemo(() => {
    let list: Intl.ListFormat | null = null;
    try {
      list = new Intl.ListFormat(fmt.tag, { style: "long", type: "conjunction" });
    } catch {
      list = null;
    }
    return {
      ...fmt,
      money: (minor: number, currency?: string | null) => fmt.money(minor, currency),
      whenIn: (iso: string, tz?: string | null) => fmt.date(iso, { dateStyle: "medium", timeStyle: "short", ...(tz ? { timeZone: tz } : {}) }),
      dateOnly: (iso: string) => fmt.date(iso, { dateStyle: "medium", ...(DATE_ONLY.test(iso) ? { timeZone: "UTC" } : {}) }),
      percent: (whole: number) => fmt.number(whole / 100, { style: "percent", maximumFractionDigits: 0 }),
      list: (items: string[]) => (list ? list.format(items) : items.join(", ")),
    };
  }, [fmt]);
}

/** `t` for a key built at runtime (status, kind…): returns `fallback` when the catalog has no such key. */
export function useTOr() {
  const t = useT();
  return useCallback(
    (key: string, fallback: string, vars?: Record<string, string | number>) => {
      const out = t(key as MessageKey, vars);
      return out === key ? fallback : out;
    },
    [t]
  );
}

/** Localized label for a record status (`public.portal.status.*`), humanized when unknown. */
export function useStatusLabel() {
  const tOr = useTOr();
  return useCallback((status: string) => tOr(`public.portal.status.${status}`, humanize(status)), [tOr]);
}

/**
 * Error text for a failed portal API call. 429 is always the shared "too many
 * attempts" line. A server-supplied message is English, so it is shown only to
 * English readers; everyone else gets the localized `fallback`.
 */
export function useApiErrorText() {
  const t = useT();
  const locale = useLocale();
  return useCallback(
    (status: number, body: unknown, fallback: string) => {
      if (status === 429) return t("public.common.tooManyRequests");
      const code = (body as { error?: unknown } | null)?.error;
      const known = typeof code === "string" ? PAYMENT_ERROR_KEYS[code] : undefined;
      if (known) return t(known);
      if (locale !== "en") return fallback;
      const b = (body ?? {}) as { message?: unknown; detail?: unknown; error?: unknown };
      const msg = typeof b.message === "string" ? b.message : typeof b.detail === "string" ? b.detail : typeof b.error === "string" && b.error.includes(" ") ? b.error : null;
      return msg ?? fallback;
    },
    [t, locale]
  );
}

/** Substitute React nodes into a translated template: `rich(t("…{link}…"), { link: <a … /> })`. */
export function rich(text: string, nodes: Record<string, React.ReactNode>): React.ReactNode[] {
  return text.split(/(\{\w+\})/g).map((seg, i) => {
    const name = /^\{(\w+)\}$/.exec(seg)?.[1];
    return <Fragment key={i}>{name && name in nodes ? nodes[name] : seg}</Fragment>;
  });
}

/** Titled card used by every portal tab. */
export function Section({ icon: Icon, title, id, children, aside }: { icon: LucideIcon; title: string; id: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={id} className="flex items-center gap-2 text-sm font-semibold">
          <Icon className="h-4 w-4 text-primary" aria-hidden /> {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export const EmptyNote = ({ text }: { text: string }) => <p className="text-sm text-muted-foreground">{text}</p>;

export function ProgressBar({ percent, label }: { percent: number; label: string }) {
  return (
    <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={label} className="h-2 w-full overflow-hidden rounded-full bg-secondary">
      <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${percent}%` }} />
    </div>
  );
}
