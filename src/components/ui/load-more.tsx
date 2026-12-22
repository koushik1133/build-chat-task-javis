"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useT } from "@/components/i18n/provider";

/**
 * Infinite-scroll footer for keyset-paginated lists (`?cursor=&limit=`).
 *
 *  - An IntersectionObserver sentinel requests the next page when it scrolls
 *    into view; the explicit button is the keyboard / reduced-data fallback.
 *  - The visible count is announced through `aria-live="polite"` so screen
 *    reader users hear "Showing 100 of many" after each page lands.
 *
 * Usage:
 *   <LoadMore hasMore={Boolean(cursor)} loading={loadingMore} count={rows.length} onMore={loadMore} noun="contacts" />
 */
export function LoadMore({
  hasMore,
  loading,
  count,
  onMore,
  noun = "items",
  className,
  auto = true,
}: {
  hasMore: boolean;
  loading: boolean;
  /** Rows currently rendered. */
  count: number;
  onMore: () => void | Promise<void>;
  /** Plural noun for the live-region text. */
  noun?: string;
  className?: string;
  /** Disable the IntersectionObserver (manual button only). */
  auto?: boolean;
}) {
  const sentinel = useRef<HTMLDivElement | null>(null);
  const t = useT();
  const onMoreRef = useRef(onMore);
  onMoreRef.current = onMore;
  // One request at a time: the sentinel and the button share this guard so a
  // click while the observer already fired (or vice versa) never double-fetches.
  const inFlight = useRef(false);
  const request = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await onMoreRef.current();
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (!auto || !hasMore || loading) return;
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void request();
      },
      { rootMargin: "240px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [auto, hasMore, loading, count, request]);

  // Nouns are passed as plurals; say "1 project", not "1 projects".
  const word = count === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun;

  // "Showing 0" under an empty state says nothing.
  if (count === 0 && !hasMore) return null;

  return (
    <div className={cn("flex flex-col items-center gap-2 py-3", className)}>
      <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
        {t("ui.showing", { count, noun: word })}
        {hasMore ? t("ui.moreAvailable") : count > 0 ? t("ui.endOfList") : ""}
      </p>
      {hasMore && (
        <Button variant="outline" size="sm" touch onClick={() => void request()} disabled={loading} aria-busy={loading || undefined}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
          {loading ? t("ui.loading") : t("ui.loadMore")}
        </Button>
      )}
      <div ref={sentinel} aria-hidden className="h-px w-full" />
    </div>
  );
}

export interface PagedState<T> {
  rows: T[];
  cursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

/**
 * Small state machine for cursor-paginated fetches. `fetchPage(cursor)` must
 * return the page rows and the next cursor. `reload()` fetches the first page
 * (used when filters change); `more()` appends the next one. Requests that
 * are superseded (filters changed mid-flight) are ignored.
 */
export function usePagedList<T>(fetchPage: (cursor: string | null) => Promise<{ rows: T[]; next_cursor: string | null }>): PagedState<T> & {
  reload: () => Promise<void>;
  more: () => Promise<void>;
  setRows: React.Dispatch<React.SetStateAction<T[]>>;
} {
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const [rows, setRows] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gen = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;

  const reload = useCallback(async () => {
    const my = ++gen.current;
    setLoading(true);
    setError(null);
    try {
      const r = await fetchRef.current(null);
      if (my !== gen.current) return;
      setRows(r.rows);
      setCursor(r.next_cursor);
    } catch (e) {
      if (my !== gen.current) return;
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(e instanceof Error ? e.message : tRef.current("ui.couldNotLoad"));
    } finally {
      if (my === gen.current) setLoading(false);
    }
  }, []);

  const moreInFlight = useRef(false);
  const more = useCallback(async () => {
    if (!cursor || loadingMore || moreInFlight.current) return;
    moreInFlight.current = true;
    const my = gen.current;
    setLoadingMore(true);
    try {
      const r = await fetchRef.current(cursor);
      if (my !== gen.current) return;
      setRows((prev) => {
        const seen = new Set(prev.map((x) => (x as { id?: unknown }).id));
        return [...prev, ...r.rows.filter((x) => !seen.has((x as { id?: unknown }).id))];
      });
      setCursor(r.next_cursor);
    } catch (e) {
      if (my !== gen.current) return;
      setError(e instanceof Error ? e.message : tRef.current("ui.couldNotLoadMore"));
    } finally {
      moreInFlight.current = false;
      if (my === gen.current) setLoadingMore(false);
    }
  }, [cursor, loadingMore]);

  return { rows, cursor, loading, loadingMore, error, reload, more, setRows };
}
